/*
 * Gateway socket.io untuk namespace /stream: meneruskan frame kamera dari
 * aplikasi scanner ke dashboard admin (viewer) secara live. Ada dua peran:
 * `scanner` (pengirim frame, lihat services/frameStreamer.ts di aplikasi) dan
 * `viewer` (penonton). Pengelompokan memakai room socket.io:
 * "scanners", "viewers", "<deviceId>:scanner", dan "<deviceId>:viewer".
 */
import {
  Inject,
  OnModuleDestroy,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { and, eq, gt } from 'drizzle-orm';
import { timingSafeEqual } from 'crypto';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Namespace, Socket } from 'socket.io';
import { DB } from '../database/database.provider';
import type { Database } from '../database/database.provider';
import { session } from '../database/drizzle/schema';
import type { Subscription } from 'rxjs';
import { DevicesService } from '../routes/devices/devices.service';
import type { DeviceMeta } from '../routes/devices/devices.service';
import { Logger } from '@nestjs/common';
type Role = 'scanner' | 'viewer';
interface Claims {
  role: Role;
  room: string;
}

/* Format ID stream (room) yang diterima. */
const DEVICE_ID = /^[A-Za-z0-9_-]{1,64}$/;
/* Frame lebih besar dari ~150 KB ditolak. */
const MAX_FRAME_BYTES = 150_000;
/* Jarak minimal antar frame per scanner (~33 fps maksimum); frame yang terlalu rapat diabaikan. */
const MIN_FRAME_GAP_MS = 30;

@WebSocketGateway({
  namespace: 'stream',
  cors: {
    origin: (process.env.ALLOWED_ORIGINS ?? '').split(',').filter(Boolean),
  },
  /* Batas ukuran satu pesan socket (256 KB), sedikit di atas batas frame. */
  maxHttpBufferSize: 256 * 1024,
})
export class StreamGateway
  implements
    OnGatewayConnection,
    OnGatewayDisconnect,
    OnModuleInit,
    OnModuleDestroy
{
  @WebSocketServer() server!: Namespace;
  private sub?: Subscription;
  private readonly logger = new Logger(StreamGateway.name);

  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly devices: DevicesService,
  ) {}

  /*
   * Saat perangkat diblokir, socket scanner-nya diputus; setiap perubahan blokir juga memberi tahu viewer agar daftar perangkat dimuat ulang.
   */
  onModuleInit() {
    this.sub = this.devices.events$.subscribe((e) => {
      if (e.type === 'blocked') void this.kick(e.id);
      this.notifyDevicesChanged();
    });
  }

  onModuleDestroy() {
    this.sub?.unsubscribe();
  }

  private notifyDevicesChanged() {
    this.server?.to('viewers').emit('devices-changed');
  }

  private async kick(fp: string) {
    const sockets = await this.server.in('scanners').fetchSockets();
    for (const s of sockets) {
      if (s.data?.fp !== fp) continue;
      /* Alasan ikut dikirim agar aplikasi bisa membedakan "diblokir" dan "menunggu". */
      this.devices.getBlock(fp, (_, state) => {
        s.emit('blocked', { reason: state?.reason ?? null });
        setTimeout(() => s.disconnect(true), 100);
      });
    }
  }

  private touchDevice(
    fp: string,
    meta: DeviceMeta,
  ): Promise<{ blocked: boolean; reason: string | null }> {
    return new Promise((resolve, reject) => {
      this.devices.touch(fp, meta, (err, state) => {
        if (err || !state) return reject(new Error(err ?? 'touch failed'));
        return resolve(state);
      });
    });
  }

  async handleConnection(client: Socket) {
    console.log(
      '[stream] connection',
      client.id,
      Object.keys(client.handshake.auth ?? {}),
    );
    try {
      const { role, room } = await this.authenticate(client);
      /*
       * Klien bisa saja sudah putus selama menunggu proses async; hentikan agar tidak mengurus socket yang sudah mati.
       */
      if (!client.connected) return;

      if (role === 'scanner') {
        if (!DEVICE_ID.test(room)) throw new Error('room');

        /* Scanner wajib punya hwId yang valid; tanpa itu koneksi ditolak. */
        const fp = this.devices.fingerprint(client.handshake.auth?.hwId);
        if (!fp) throw new Error('hwId');

        const label =
          /*
           * Label perangkat dibersihkan dari karakter aneh dan dibatasi 40 karakter sebelum disimpan/ditampilkan.
           */
          String(client.handshake.auth?.label ?? '')
            .replace(/[^\w .-]/g, '')
            .slice(0, 40) || room;

        const appVersion = String(client.handshake.auth?.appVersion ?? '')
          .slice(0, 20)
          .trim();

        const state = await this.touchDevice(fp, {
          label,
          deviceId: room,
          appVersion: appVersion || null,
          ip: this.ipOf(client),
        });
        if (!client.connected) return;

        if (state.blocked) {
          client.emit('blocked', { reason: state.reason });
          setTimeout(() => client.disconnect(true), 100);
          this.notifyDevicesChanged();
          return;
        }

        /*
         * Satu perangkat hanya boleh punya satu koneksi aktif: koneksi lama (room sama atau fingerprint sama) diputus setelah yang baru bergabung.
         */
        const old = await this.server.in(`${room}:scanner`).fetchSockets();
        client.data = { role, room, label, fp };
        client.join([`${room}:scanner`, 'scanners']);

        old.forEach((s) => s.disconnect(true));
        const same = await this.server.in('scanners').fetchSockets();
        same
          .filter((s) => s.data?.fp === fp && s.id !== client.id)
          .forEach((s) => s.disconnect(true));

        this.server
          .to('viewers')
          .emit('scanner-online', { deviceId: room, label, fp });
        this.notifyDevicesChanged();

        const watchers = await this.server.in(`${room}:viewer`).fetchSockets();
        /*
         * Memberi tahu scanner yang baru tersambung tentang penonton yang sudah ada; frame hanya dikirim bila ada penonton.
         */
        watchers.forEach((v) =>
          client.emit('viewer-joined', { viewerId: v.id }),
        );
      } else if (role === 'viewer') {
        client.data = { role, room };
        client.join('viewers');
        client.emit('scanners', await this.listScanners());
        if (room !== '*') await this.watch(client, room);
      } else {
        throw new Error('role');
      }
    } catch (e) {
      this.logger.error(
        `stream ditolak ${client.id}: ${e instanceof Error ? e.message : e}`,
      );
      client.disconnect(true);
    }
  }

  /*
   * Scanner masuk dengan scannerKey, viewer dengan wsToken. Hasilnya adalah peran dan room awal ('*' = boleh menonton semua perangkat).
   */
  private async authenticate(client: Socket): Promise<Claims> {
    const auth = client.handshake.auth ?? {};

    if (auth['scannerKey']) {
      this.assertKey(auth['scannerKey']);
      return { role: 'scanner', room: String(auth['deviceId'] ?? '') };
    }

    if (auth['wsToken']) {
      await this.verifyWsToken(auth['wsToken']);
      return { role: 'viewer', room: '*' };
    }

    this.reject();
  }

  private assertKey(key: unknown): void {
    const expected = process.env['SCANNER_KEY'] ?? '';
    if (typeof key !== 'string') this.reject();
    const a = Buffer.from(key);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) this.reject();
  }

  private async verifyWsToken(wsToken: unknown): Promise<void> {
    if (typeof wsToken !== 'string') this.reject();
    const rows = await this.db
      .select({ id: session.id })
      .from(session)
      .where(
        and(
          eq(session.id, wsToken),
          gt(session.expiredAt, new Date().toISOString()),
          eq(session.key, String(process.env['COOKIE_WS'])),
        ),
      )
      .limit(1);
    if (!rows.length) this.reject();
  }

  private reject(): never {
    throw new UnauthorizedException({
      status: false,
      message: 'Unauthorized',
      code: 'UNAUTHORIZED',
    });
  }

  async handleDisconnect(client: Socket) {
    const { role, room } = (client.data ?? {}) as Partial<Claims>;
    if (!room) return;
    if (role === 'viewer') {
      this.unwatch(client);
    } else if (role === 'scanner') {
      const remaining = await this.server.in(`${room}:scanner`).fetchSockets();
      if (remaining.length === 0) {
        this.server.to('viewers').emit('scanner-offline', { deviceId: room });
        this.notifyDevicesChanged();
      }
    }
  }

  @SubscribeMessage('watch')
  async onWatch(
    @ConnectedSocket() client: Socket,
    @MessageBody() deviceId: unknown,
  ) {
    const { role, room } = (client.data ?? {}) as Partial<Claims>;
    if (
      role !== 'viewer' ||
      typeof deviceId !== 'string' ||
      !DEVICE_ID.test(deviceId)
    ) {
      this.logger.warn(
        `watch ditolak role=${role} deviceId=${String(deviceId)}`,
      );
      return;
    }
    if (room !== '*' && room !== deviceId) return;
    await this.watch(client, deviceId);
  }

  @SubscribeMessage('unwatch')
  onUnwatch(
    @ConnectedSocket() client: Socket,
    @MessageBody() deviceId?: unknown,
  ) {
    if (client.data?.role !== 'viewer') return;
    this.unwatch(client, typeof deviceId === 'string' ? deviceId : undefined);
  }

  @SubscribeMessage('frame')
  /*
   * Hanya scanner yang boleh mengirim frame. Nilai balik { ok } dikirim sebagai acknowledgement; aplikasi memakainya untuk
   * mengetahui kapan boleh mengirim frame berikutnya.
   */
  onFrame(@ConnectedSocket() client: Socket, @MessageBody() frame: unknown) {
    const { role, room } = (client.data ?? {}) as Partial<Claims>;
    if (role !== 'scanner' || !room) return { ok: false };
    if (!Buffer.isBuffer(frame) || frame.length > MAX_FRAME_BYTES) {
      if (!client.data.frameWarned) {
        client.data.frameWarned = true;
        this.logger.warn(
          `frame ditolak room=${room} type=${typeof frame} size=${
            Buffer.isBuffer(frame) ? frame.length : '-'
          }`,
        );
      }
      return { ok: false };
    }

    const now = Date.now();
    if (now - (client.data.lastFrameAt ?? 0) < MIN_FRAME_GAP_MS)
      return { ok: true };
    client.data.lastFrameAt = now;

    /*
     * `volatile`: frame boleh dibuang untuk penonton yang lambat sehingga tidak menumpuk dan menambah delay.
     */
    this.server.to(`${room}:viewer`).volatile.emit('frame', room, frame);
    return { ok: true };
  }

  private async listScanners() {
    const sockets = await this.server.in('scanners').fetchSockets();
    return sockets.map((s) => ({
      deviceId: s.data.room as string,
      label: s.data.label as string,
      fp: s.data.fp as string,
    }));
  }

  /*
   * IP asli diambil dari X-Forwarded-For (server berada di belakang proxy), lalu cadangan alamat koneksi langsung.
   */
  private ipOf(client: Socket): string | null {
    const fwd = client.handshake.headers['x-forwarded-for'];
    const raw = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim();
    return (raw || client.handshake.address || '').slice(0, 64) || null;
  }

  /* Daftar perangkat yang sedang ditonton oleh sebuah viewer, disimpan di data socket. */
  private watchSet(client: Socket): Set<string> {
    return (client.data.watching ??= new Set<string>());
  }

  private async watch(client: Socket, deviceId: string) {
    const watching = this.watchSet(client);
    if (watching.has(deviceId)) return;

    const viewers = await this.server.in(`${deviceId}:viewer`).fetchSockets();
    client.join(`${deviceId}:viewer`);
    watching.add(deviceId);
    this.server
      .to(`${deviceId}:scanner`)
      .emit('viewer-joined', { viewerId: client.id });
  }

  private unwatch(client: Socket, deviceId?: string) {
    const watching = client.data?.watching as Set<string> | undefined;
    if (!watching) return;

    for (const id of deviceId ? [deviceId] : [...watching]) {
      if (!watching.delete(id)) continue;
      client.leave(`${id}:viewer`);
      this.server
        .to(`${id}:scanner`)
        .emit('viewer-left', { viewerId: client.id });
    }
  }
}
