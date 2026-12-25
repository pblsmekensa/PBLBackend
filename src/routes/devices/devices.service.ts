/*
 * Manajemen perangkat scanner: membuat fingerprint perangkat, mencatat kemunculannya,
 * mengecek status blokir, serta memblokir/membuka blokir oleh admin. Perubahan
 * blokir disiarkan lewat `events$` agar gateway websocket bisa langsung memutus perangkat terkait.
 */
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { toCallback } from '../../types/types.dto';
import type { Callback } from '../../types/types.dto';
import { createHmac } from 'crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import { Subject } from 'rxjs';
import { DB } from '../../database/database.provider';
import type { Database } from '../../database/database.provider';
import { device, session } from '../../database/drizzle/schema';
import { Utils } from '../../utils/Utils';
import { DeviceBlockedException } from './device-blocked.exception';

/* Format ID perangkat mentah yang diterima dari aplikasi. */
const HW_ID = /^[A-Za-z0-9_.:-]{8,128}$/;
/*
 * Fingerprint = hasil SHA-256 dalam hex (64 karakter); inilah ID perangkat yang disimpan di database.
 */
const FINGERPRINT = /^[a-f0-9]{64}$/;
const MAX_REASON = 120;

export type DeviceRow = Omit<typeof device.$inferSelect, 'deviceId'>;
export type DeviceEvent = { type: 'blocked' | 'unblocked'; id: string };
export type DeviceMeta = {
  label: string;
  deviceId: string | null;
  appVersion: string | null;
  ip: string | null;
};
export type SeenMeta = { appVersion?: unknown; ip?: unknown };

/* Hanya kolom yang ada nilainya, supaya data lama tidak tertimpa null. */
function seen(meta: SeenMeta) {
  const clean = (v: unknown, max: number) =>
    (Array.isArray(v) ? String(v[0]) : typeof v === 'string' ? v : '')
      .split(',')[0]
      .trim()
      .slice(0, max);
  const appVersion = clean(meta.appVersion, 20);
  const lastIp = clean(meta.ip, 64);
  return { ...(appVersion && { appVersion }), ...(lastIp && { lastIp }) };
}

type BlockState = { blocked: boolean; reason: string | null };

export const PENDING_PREFIX = 'Menunggu persetujuan admin';
export const approvalRequired = () =>
  process.env['REQUIRE_APPROVAL'] === 'true';

/*
 * Perangkat ditolak bila diblokir, atau (mode persetujuan) belum disetujui.
 */
function stateOf(
  fp: string,
  row?: { blocked: boolean; approved: boolean; reason: string | null },
): BlockState {
  if (row?.blocked) return { blocked: true, reason: row.reason };
  if (approvalRequired() && !row?.approved) {
    const code = fp.slice(0, 8).toUpperCase();
    return {
      blocked: true,
      reason: `${PENDING_PREFIX}. Kode perangkat: ${code}`,
    };
  }
  return { blocked: false, reason: null };
}

@Injectable()
export class DevicesService {
  private readonly changes = new Subject<DeviceEvent>();
  private readonly logger = new Logger(DevicesService.name);
  /*
   * Aliran event blokir/buka-blokir yang dapat dilangganan service lain; hanya DevicesService yang bisa memancarkan.
   */
  readonly events$ = this.changes.asObservable();

  constructor(@Inject(DB) private readonly db: Database) {}

  /*
   * ID asli perangkat tidak disimpan. Ia di-HMAC dengan "pepper" rahasia sehingga database hanya menyimpan hash-nya.
   * Mengembalikan null jika format ID tidak valid.
   */
  fingerprint(hwId: unknown): string | null {
    if (typeof hwId !== 'string' || !HW_ID.test(hwId)) return null;
    const pepper =
      process.env['DEVICE_PEPPER'] ?? process.env['SCANNER_KEY'] ?? '';
    return createHmac('sha256', pepper).update(hwId).digest('hex');
  }

  isFingerprint(v: unknown): v is string {
    return typeof v === 'string' && FINGERPRINT.test(v);
  }

  /* Menghapus semua perangkat sekaligus mencabut aksesnya */
  flushDevice(res: Response) {
    toCallback(
      this.db.delete(device).returning({ id: device.id }),
      (err, rows) => {
        if (err || !rows) return this.fail(res, err);
        /* Event 'blocked' membuat gateway memutus socket perangkat saat itu juga. */
        rows.forEach(({ id }) => this.changes.next({ type: 'blocked', id }));
        return Utils.response(
          res,
          HttpStatus.OK,
          true,
          'Semua perangkat terhubung dihapus',
        );
      },
    );
  }

  /*
   * Mencatat perangkat (insert jika baru, update jika sudah ada) dan sekaligus mengembalikan status blokirnya.
   */
  touch(fp: string, meta: DeviceMeta, cb: Callback<BlockState>): void {
    toCallback(
      this.db
        .insert(device)
        .values({
          id: fp,
          label: meta.label,
          deviceId: meta.deviceId,
          appVersion: meta.appVersion,
          lastIp: meta.ip,
        })
        .onConflictDoUpdate({
          target: device.id,
          set: {
            label: meta.label,
            deviceId: meta.deviceId,
            appVersion: meta.appVersion,
            lastIp: meta.ip,
            lastSeenAt: sql`now()`,
          },
        })
        .returning({
          blocked: device.blocked,
          approved: device.approved,
          reason: device.blockReason,
        }),
      (err, rows) => {
        if (err || !rows) return cb(err, null);
        const row = rows[0];
        return cb(null, stateOf(fp, row));
      },
    );
  }

  getBlock(fp: string, cb: Callback<BlockState>, meta: SeenMeta = {}): void {
    const select = () =>
      this.db
        .select({
          blocked: device.blocked,
          approved: device.approved,
          reason: device.blockReason,
        })
        .from(device)
        .where(eq(device.id, fp))
        .limit(1);

    /* Mode persetujuan: perangkat baru dicatat dulu agar muncul di dashboard. */
    const query = approvalRequired()
      ? this.db
          .insert(device)
          .values({ id: fp, ...seen(meta) })
          .onConflictDoUpdate({
            target: device.id,
            set: { ...seen(meta), lastSeenAt: sql`now()` },
          })
          .then(select)
      : select();

    toCallback(query, (err, rows) => {
      if (err || !rows) return cb(err, null);
      return cb(null, stateOf(fp, rows[0]));
    });
  }

  /*
   * Dipakai guard sebelum request diproses. Diblokir dikembalikan sebagai NILAI (bukan error) agar pemanggil dapat
   * membedakan "perangkat diblokir" dari "query gagal". Perangkat tanpa ID tetap diizinkan,
   * kecuali REQUIRE_DEVICE_ID=true.
   */
  assertAllowed(
    header: unknown,
    cb: Callback<DeviceBlockedException | null>,
    meta: SeenMeta = {},
  ): void {
    const raw = Array.isArray(header) ? header[0] : header;
    const fp = this.fingerprint(raw);

    if (!fp) {
      if (process.env['REQUIRE_DEVICE_ID'] === 'true' || approvalRequired()) {
        return cb(
          null,
          new DeviceBlockedException('identitas perangkat tidak valid'),
        );
      }
      return cb(null, null);
    }

    this.getBlock(
      fp,
      (err, state) => {
        if (err || !state) return cb(err, null);
        if (state.blocked) {
          return cb(null, new DeviceBlockedException(state.reason));
        }
        return cb(null, null);
      },
      meta,
    );
  }

  list(cb: Callback<DeviceRow[]>): void {
    toCallback(
      this.db
        .select({
          id: device.id,
          label: device.label,
          appVersion: device.appVersion,
          lastIp: device.lastIp,
          firstSeenAt: device.firstSeenAt,
          lastSeenAt: device.lastSeenAt,
          approved: device.approved,
          blocked: device.blocked,
          blockedAt: device.blockedAt,
          blockedBy: device.blockedBy,
          blockReason: device.blockReason,
        })
        .from(device)
        .orderBy(desc(device.blocked), desc(device.lastSeenAt))
        /*
         * Daftar dibatasi 500 perangkat; yang diblokir dan yang terakhir aktif ditampilkan lebih dulu.
         */
        .limit(500),
      cb,
    );
  }

  block(
    fp: string,
    by: string | null,
    reason: string | null,
    cb: Callback<boolean>,
  ): void {
    toCallback(
      this.db
        .update(device)
        .set({
          blocked: true,
          blockedAt: sql`now()`,
          blockedBy: by,
          blockReason: reason,
        })
        .where(eq(device.id, fp))
        /* Dipakai untuk mengetahui apakah ada baris yang benar-benar berubah. */
        .returning({ id: device.id }),
      (err, rows) => {
        if (err || !rows) return cb(err, null);
        if (!rows.length) return cb(null, false);
        /*
         * Event hanya dipancarkan jika memang ada perubahan, supaya socket perangkat tidak diputus tanpa alasan.
         */
        this.changes.next({ type: 'blocked', id: fp });
        return cb(null, true);
      },
    );
  }

  unblock(fp: string, cb: Callback<boolean>): void {
    toCallback(
      this.db
        .update(device)
        .set({
          blocked: false,
          blockedAt: null,
          blockedBy: null,
          blockReason: null,
        })
        /* Hanya mengubah perangkat yang memang sedang diblokir. */
        .where(and(eq(device.id, fp), eq(device.blocked, true)))
        .returning({ id: device.id }),
      (err, rows) => {
        if (err || !rows) return cb(err, null);
        if (!rows.length) return cb(null, false);
        this.changes.next({ type: 'unblocked', id: fp });
        return cb(null, true);
      },
    );
  }

  approve(fp: string, cb: Callback<boolean>): void {
    toCallback(
      this.db
        .update(device)
        .set({ approved: true })
        .where(and(eq(device.id, fp), eq(device.approved, false)))
        .returning({ id: device.id }),
      (err, rows) => {
        if (err || !rows) return cb(err, null);
        if (!rows.length) return cb(null, false);
        this.changes.next({ type: 'unblocked', id: fp });
        return cb(null, true);
      },
    );
  }

  /* Cabut persetujuan: event 'blocked' memutus socket perangkat saat itu juga. */
  revoke(fp: string, cb: Callback<boolean>): void {
    toCallback(
      this.db
        .update(device)
        .set({ approved: false })
        .where(and(eq(device.id, fp), eq(device.approved, true)))
        .returning({ id: device.id }),
      (err, rows) => {
        if (err || !rows) return cb(err, null);
        if (!rows.length) return cb(null, false);
        this.changes.next({ type: 'blocked', id: fp });
        return cb(null, true);
      },
    );
  }

  revokeDevice(res: Response, id: unknown): void {
    if (!this.isFingerprint(id)) return this.badId(res);

    this.revoke(id, (err, ok) => {
      if (err) return this.fail(res, err);
      if (!ok) return this.notFound(res);
      return Utils.response(res, HttpStatus.OK, true, 'Persetujuan dicabut');
    });
  }

  approveDevice(res: Response, id: unknown): void {
    if (!this.isFingerprint(id)) return this.badId(res);

    this.approve(id, (err, ok) => {
      if (err) return this.fail(res, err);
      if (!ok) return this.notFound(res);
      return Utils.response(res, HttpStatus.OK, true, 'Perangkat disetujui');
    });
  }

  /*
   * Mencari username admin dari cookie sesi; dicatat sebagai pihak yang melakukan blokir (blockedBy).
   */
  usernameFrom(req: Request, cb: Callback<string | null>): void {
    const key = String(process.env['COOKIE_KEY']);
    const sessionId = Utils.getCookie(req, key);
    if (!sessionId) return cb(null, null);

    toCallback(
      this.db
        .select({ username: session.username })
        .from(session)
        .where(and(eq(session.id, sessionId), eq(session.key, key)))
        .limit(1),
      (err, rows) => {
        if (err || !rows) return cb(err, null);
        return cb(null, rows[0]?.username ?? null);
      },
    );
  }

  listDevices(res: Response): void {
    this.list((err, devices) => {
      if (err || !devices) return this.fail(res, err);
      return Utils.response(res, HttpStatus.OK, true, null, null, { devices });
    });
  }

  /* Alasan blokir dirapikan: baris baru dibuang, spasi dipangkas, dan dibatasi 120 karakter. */
  blockDevice(
    req: Request,
    res: Response,
    id: unknown,
    reason?: unknown,
  ): void {
    if (!this.isFingerprint(id)) return this.badId(res);

    const text =
      typeof reason === 'string'
        ? reason
            .replace(/[\r\n]+/g, ' ')
            .trim()
            .slice(0, MAX_REASON)
        : '';

    this.usernameFrom(req, (userErr, by) => {
      if (userErr) return this.fail(res, userErr);

      this.block(id, by, text || null, (err, ok) => {
        if (err) return this.fail(res, err);
        if (!ok) return this.notFound(res);
        return Utils.response(res, HttpStatus.OK, true, 'Perangkat diblokir');
      });
    });
  }

  unblockDevice(res: Response, id: unknown): void {
    if (!this.isFingerprint(id)) return this.badId(res);

    this.unblock(id, (err, ok) => {
      if (err) return this.fail(res, err);
      if (!ok) return this.notFound(res);
      return Utils.response(res, HttpStatus.OK, true, 'Blokir dibuka');
    });
  }

  private badId(res: Response): void {
    return Utils.response(
      res,
      HttpStatus.BAD_REQUEST,
      false,
      'ID perangkat tidak valid',
      'BAD_REQUEST',
    );
  }

  private notFound(res: Response): void {
    return Utils.response(
      res,
      HttpStatus.NOT_FOUND,
      false,
      'Perangkat tidak ditemukan atau statusnya sudah sesuai',
      'NOT_FOUND',
    );
  }

  private fail(res: Response, err: string | null): void {
    this.logger.error(err ?? 'unknown error');
    return Utils.response(
      res,
      HttpStatus.INTERNAL_SERVER_ERROR,
      false,
      'Something went wrong...',
      'INTERNAL_SERVER_ERROR',
    );
  }
}
