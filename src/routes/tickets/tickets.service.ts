/*
 * Inti logika tiket: memindai (scan) tiket, sinkronisasi data dari Google
 * Spreadsheet, statistik, hapus tiket, status scanner, dan pembersihan log.
 * Setiap perubahan data memberi tahu klien realtime lewat pg_notify / RealtimeService.
 */
import {
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import type { Response } from 'express';
import { and, count, eq, isNotNull, sql } from 'drizzle-orm';
import { DB } from '../../database/database.provider';
import type { Database } from '../../database/database.provider';
import { config, scanLog, ticket } from '../../database/drizzle/schema';
import { Utils } from '../../utils/Utils';
import { SheetsService } from '../../database/sheet.service';
import { RealtimeService } from '../../realtime/realtime.service';
import {
  Callback,
  Resolution,
  SyncResult,
  TicketRow,
  toCallback,
} from '../../types/types.dto';

type ScanLogResult = 'VALID' | 'ALREADY_SCANNED' | 'NOT_FOUND';
type TicketFull = typeof ticket.$inferSelect;

/* Kolom ringan yang dipakai untuk pencarian tiket. */
const TICKET_COLS = { id: ticket.id, nama: ticket.nama, kelas: ticket.kelas };
/* Pencarian nama secara sebagian (substring) baru dilakukan jika teks scan minimal 5 karakter. */
const MIN_PARTIAL_LENGTH = 5;
/* Sinkronisasi otomatis (bukan paksa) paling sering sekali per 30 detik. */
const SYNC_COOLDOWN_MS = 30_000;
/* Jumlah baris per batch saat upsert agar query tidak terlalu besar. */
const CHUNK = 500;
/* Catatan: meski bernama NOW_UTC, ekspresi ini menghasilkan waktu Asia/Jakarta (WIB) tanpa zona. */
const NOW_UTC = sql`(now() at time zone 'Asia/Jakarta')`;

/* Normalisasi untuk pencocokan nama: tanda baca jadi spasi, spasi berlebih dibuang, huruf besar. */
const norm = (s: string) =>
  s
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .toUpperCase();

const toIso = (v: Date | string | null): string | null => {
  if (v === null) return null;
  if (v instanceof Date) return v.toISOString();
  return `${v.replace(' ', 'T')}Z`;
};

@Injectable()
export class TicketsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(TicketsService.name);
  private lastSync = 0;
  /*
   * Callback yang menunggu sinkronisasi yang sedang berjalan, agar tidak ada dua sinkronisasi bersamaan.
   */
  private syncWaiters: Callback<SyncResult>[] | null = null;
  /*
   * Cache seluruh tiket (id, nama, kelas) untuk pencarian berdasarkan nama; allLoading menggabungkan pemuatan yang bersamaan.
   */
  private allCache: { rows: TicketRow[]; at: number } | null = null;
  private allLoading: Callback<TicketRow[]>[] | null = null;

  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly sheets: SheetsService,
    private readonly realtime: RealtimeService,
  ) {}

  /* Sinkronisasi pertama dari spreadsheet dilakukan otomatis saat aplikasi selesai start. */
  onApplicationBootstrap(): void {
    this.syncFromSheet(true, (err, r) => {
      if (err || !r) return this.logger.error(`Sync awal gagal: ${err}`);
      this.logger.log(`Sync awal: ${r.total} tiket (${r.created} baru)`);
    });
  }

  getStatus(res: Response): void {
    toCallback(
      this.db
        .select({ value: config.value })
        .from(config)
        .where(eq(config.id, 'SCANNER_STATUS'))
        .limit(1),
      (err, rows) => {
        if (err || !rows) return this.fail(res, err);
        return Utils.response(res, HttpStatus.OK, true, null, null, {
          isScannerReady: rows[0]?.value === 'true',
        });
      },
    );
  }

  /*
   * Membalik nilai config boolean ('true'/'false') bernama `code` (mis. SCANNER_STATUS), lalu menyiarkan status baru ke semua klien.
   */
  changeStatus(res: Response, code: string): void {
    if (!code) {
      return Utils.response(
        res,
        HttpStatus.BAD_REQUEST,
        false,
        'Parameter code wajib diisi',
        'BAD_REQUEST',
      );
    }

    toCallback(
      this.db
        .update(config)
        .set({
          value: sql`CASE WHEN ${config.value} = 'true' THEN 'false' ELSE 'true' END`,
        })
        .where(eq(config.id, code))
        .returning({ value: config.value }),
      (err, rows) => {
        if (err || !rows) return this.fail(res, err);
        if (rows.length === 0) {
          return Utils.response(
            res,
            HttpStatus.NOT_FOUND,
            false,
            'Config tidak ditemukan',
            'NOT_FOUND',
          );
        }
        const active = rows[0]?.value === 'true';
        this.realtime.emitScannerStatus(active);
        return Utils.response(res, HttpStatus.OK, true, null, null, {
          code,
          status: active,
        });
      },
    );
  }

  clearLog(res: Response): void {
    toCallback(
      /* Mengosongkan seluruh log scan dan mengembalikan nomor urut id ke 1. */
      this.db.execute(sql`TRUNCATE TABLE "ScanLog" RESTART IDENTITY`),
      (err) => {
        if (err) return this.fail(res, err);
        void this.db.execute(sql`select pg_notify('ticket_changed', '')`);
        return Utils.response(res, HttpStatus.OK, true, 'Log berhasil dihapus');
      },
    );
  }

  private invalidateTickets(): void {
    this.allCache = null;
    this.allLoading = null;
  }

  /*
   * Mengembalikan semua tiket dari cache (berlaku 30 detik); jika kosong, dimuat dari database satu kali untuk semua pemanggil.
   */
  private allTickets(cb: Callback<TicketRow[]>): void {
    const c = this.allCache;
    if (c && Date.now() - c.at < 30_000) return cb(null, c.rows);

    if (this.allLoading) {
      this.allLoading.push(cb);
      return;
    }

    const waiters: Callback<TicketRow[]>[] = [cb];
    this.allLoading = waiters;
    this.logger.log('tickets cache load');

    toCallback(this.db.select(TICKET_COLS).from(ticket), (err, rows) => {
      if (this.allLoading === waiters) {
        this.allLoading = null;
        if (!err && rows) this.allCache = { rows, at: Date.now() };
      }
      waiters.forEach((fn) => (err || !rows ? fn(err, null) : fn(null, rows)));
    });
  }

  private isFinal(cb: Callback<boolean>): void {
    toCallback(
      this.db
        .select({ value: config.value })
        .from(config)
        .where(eq(config.id, 'IS_FINAL'))
        .limit(1),
      (err, rows) => {
        if (err || !rows) return cb(err, null);
        const isFinal = Utils.isFinalYear(rows[0].value, Utils.getThisYear());
        return cb(null, isFinal);
      },
    );
  }

  /* Tiket hanya bisa dihapus jika tahun ini belum difinalkan dan tiketnya belum pernah discan. */
  deleteTicket(res: Response, id: string): void {
    if (!id) {
      return Utils.response(
        res,
        HttpStatus.BAD_REQUEST,
        false,
        'Parameter id wajib diisi',
        'BAD_REQUEST',
      );
    }

    this.isFinal((err, final) => {
      if (err || final === null) return this.fail(res, err);
      if (final) {
        return Utils.response(
          res,
          HttpStatus.FORBIDDEN,
          false,
          'Tiket sudah difinalkan, tidak bisa dihapus',
          'FORBIDDEN',
        );
      }

      const deletable = and(eq(ticket.id, id), eq(ticket.scanned, false));
      const notFound = () =>
        Utils.response(
          res,
          HttpStatus.NOT_FOUND,
          false,
          'Tiket tidak ditemukan atau sudah terpindai',
          'NOT_FOUND',
        );

      toCallback(
        this.db.select({ id: ticket.id }).from(ticket).where(deletable),
        (errFind, found) => {
          if (errFind || !found) return this.fail(res, errFind);
          if (found.length === 0) return notFound();

          this.sheets.deleteTicket(id, (errSheet) => {
            if (errSheet) {
              this.logger.error(`Gagal menghapus di spreadsheet: ${errSheet}`);
              return Utils.response(
                res,
                HttpStatus.BAD_GATEWAY,
                false,
                'Gagal menghapus data di spreadsheet',
                'BAD_GATEWAY',
              );
            }

            toCallback(
              this.db
                .delete(ticket)
                .where(deletable)
                .returning({ id: ticket.id }),
              (err2, rows) => {
                if (err2 || !rows) return this.fail(res, err2);
                if (rows.length === 0) return notFound();
                this.invalidateTickets();
                void this.db.execute(
                  sql`select pg_notify('ticket_changed', '')`,
                );
                return Utils.response(
                  res,
                  HttpStatus.OK,
                  true,
                  'Tiket berhasil dihapus',
                );
              },
            );
          });
        },
      );
    });
  }

  sync(res: Response): void {
    this.isFinal((err, final) => {
      if (err || final === null) return this.fail(res, err);
      if (final) {
        return Utils.response(
          res,
          HttpStatus.FORBIDDEN,
          false,
          'Tiket sudah difinalkan, tidak bisa diubah',
          'FORBIDDEN',
        );
      }

      this.syncFromSheet(true, (err, r) => {
        if (err || !r) {
          this.logger.error(`Gagal sync spreadsheet: ${err}`);
          return Utils.response(
            res,
            HttpStatus.BAD_GATEWAY,
            false,
            'Gagal mengambil data spreadsheet',
            'BAD_GATEWAY',
          );
        }
        return Utils.response(res, HttpStatus.OK, true, null, null, {
          total: r.total,
          created: r.created,
        });
      });
    });
  }

  /*
   * Alur scan: cari tiket di database; jika tidak ketemu, sinkronkan dari spreadsheet (dengan cooldown) lalu cari lagi,
   * sehingga tiket yang baru ditambahkan ke spreadsheet langsung bisa dipakai.
   */
  scan(res: Response, rawCode: string): void {
    const code = rawCode.trim();

    this.resolve(code, (err, found) => {
      if (err || !found) return this.fail(res, err);
      if (found.kind !== 'none') return this.respondResolved(res, code, found);
      this.syncFromSheet(false, (syncErr) => {
        if (syncErr) {
          this.logger.error(`Gagal membaca spreadsheet: ${syncErr}`);
          return Utils.response(
            res,
            HttpStatus.BAD_GATEWAY,
            false,
            'Gagal mengambil data spreadsheet',
            'BAD_GATEWAY',
          );
        }
        this.resolve(code, (err2, found2) => {
          if (err2 || !found2) return this.fail(res, err2);
          return this.respondResolved(res, code, found2);
        });
      });
    });
  }

  stats(res: Response, year?: number): void {
    if (year === undefined) return this.statsAll(res);

    if (
      !Number.isInteger(year) ||
      year < 2026 ||
      year > Number(Utils.getThisYear())
    ) {
      return Utils.response(
        res,
        HttpStatus.BAD_REQUEST,
        false,
        'Tahun tidak valid',
        'BAD_REQUEST',
      );
    }
    return this.statsByYear(res, year);
  }

  private fail(res: Response, error: string | null): void {
    this.logger.error(error ?? 'Unknown error');
    return Utils.response(
      res,
      HttpStatus.INTERNAL_SERVER_ERROR,
      false,
      'Terjadi kesalahan pada server',
      'INTERNAL_SERVER_ERROR',
    );
  }

  private statsByYear(res: Response, year: number): void {
    const from = new Date(`${year}-01-01T00:00:00+07:00`).toISOString();
    const to = new Date(`${year + 1}-01-01T00:00:00+07:00`).toISOString();

    /* Sama dengan daftar tiket: total dan belum dipindai memakai waktu dibuat, sudah dipindai memakai waktu scan. */
    const createdInYear = sql`(${ticket.createdAt} >= ${from}::timestamp and ${ticket.createdAt} < ${to}::timestamp)`;

    toCallback(
      this.db
        .select({
          total: count(sql`case when ${createdInYear} then 1 end`),
          scanned: count(
            sql`case when ${ticket.scanned} = true
                and ${ticket.scannedAt} >= ${from}::timestamp
                and ${ticket.scannedAt} < ${to}::timestamp
              then 1 end`,
          ),
          notScanned: count(
            sql`case when ${ticket.scanned} = false and ${createdInYear} then 1 end`,
          ),
        })
        .from(ticket),
      (err, rows) => {
        if (err || !rows) return this.fail(res, err);

        return Utils.response(res, HttpStatus.OK, true, null, null, {
          year,
          ...rows[0],
        });
      },
    );
  }

  private statsAll(res: Response): void {
    const yr = sql<number>`extract(year from (${ticket.scannedAt} at time zone 'UTC' at time zone 'Asia/Jakarta'))::int`;

    toCallback(
      this.db
        .select({
          total: count(),
          scanned: count(sql`case when ${ticket.scanned} then 1 end`),
        })
        .from(ticket),
      (err, totals) => {
        if (err || !totals) return this.fail(res, err);

        toCallback(
          this.db
            .select({ year: yr.mapWith(Number), scanned: count() })
            .from(ticket)
            .where(and(eq(ticket.scanned, true), isNotNull(ticket.scannedAt)))
            .groupBy(yr)
            .orderBy(yr),
          (err2, perYear) => {
            if (err2 || !perYear) return this.fail(res, err2);

            const { total, scanned } = totals[0];
            return Utils.response(res, HttpStatus.OK, true, null, null, {
              total,
              scanned,
              notScanned: total - scanned,
              perYear,
            });
          },
        );
      },
    );
  }

  private respondResolved(
    res: Response,
    code: string,
    found: Resolution,
  ): void {
    if (found.kind === 'none') {
      return this.log(code, null, 'NOT_FOUND', (err) => {
        if (err) return this.fail(res, err);
        return Utils.response(
          res,
          HttpStatus.NOT_FOUND,
          false,
          'Tiket tidak ditemukan',
          'NOT_FOUND',
          {
            status: 'not_found',
            valid: false,
          },
        );
      });
    }

    if (found.kind === 'ambiguous') {
      const list = found.candidates
        .map((c) => `${c.nama} (${c.kelas})`)
        .join(', ');
      return this.log(code, null, 'NOT_FOUND', (err) => {
        if (err) return this.fail(res, err);
        return Utils.response(
          res,
          HttpStatus.CONFLICT,
          false,
          `Nama cocok dengan beberapa tiket: ${list}. Gunakan QR berisi ID atau sertakan kelas.`,
          'AMBIGUOUS',
          { status: 'ambiguous', valid: false },
        );
      });
    }

    return this.claim(found.ticket, code, (err, r) => {
      if (err || !r) return this.fail(res, err);

      const info = {
        id: r.current.id,
        name: r.current.nama,
        kelas: r.current.kelas,
      };

      /*
       * Sebelum difinalkan scan hanya mengecek: tiket tidak ditandai terpakai dan tidak dicatat di log.
       */
      if (!r.final && !r.current.scanned) {
        return Utils.response(res, HttpStatus.OK, true, 'Tiket Valid', null, {
          status: 'valid',
          valid: true,
          final: false,
          ticket: info,
        });
      }

      /*
       * Berhasil menandai tiket (klaim sukses): beri tahu klien realtime agar statistik diperbarui.
       */
      if (r.claimed) {
        void this.db.execute(sql`select pg_notify('ticket_changed', '')`);
        return Utils.response(res, HttpStatus.OK, true, 'Tiket Valid', null, {
          status: 'valid',
          valid: true,
          ticket: info,
        });
      }
      return Utils.response(
        res,
        HttpStatus.CONFLICT,
        false,
        'Tiket sudah pernah di-scan',
        'ALREADY_SCANNED',
        {
          status: 'already_scanned',
          valid: false,
          ticket: info,
          scannedAt: toIso(r.current.scannedAt),
        },
      );
    });
  }

  /*
   * Menerjemahkan teks scan menjadi tiket: (1) cocok persis dengan id; (2) kode berformat PBL-xxx yang tidak ada dianggap tidak ditemukan
   * tanpa dicari sebagai nama; (3) selain itu dicocokkan berdasarkan nama.
   */
  private resolve(code: string, cb: Callback<Resolution>): void {
    toCallback(
      this.db
        .select(TICKET_COLS)
        .from(ticket)
        .where(eq(ticket.id, code))
        .limit(1),
      (err, rows) => {
        if (err || !rows) return cb(err, null);

        if (rows[0]) return cb(null, { kind: 'found', ticket: rows[0] });
        if (/^PBL-[A-Z0-9]+$/i.test(code)) return cb(null, { kind: 'none' });

        const q = norm(code);
        if (!q) return cb(null, { kind: 'none' });

        this.allTickets((err2, all) => {
          if (err2 || !all) return cb(err2, null);
          return cb(null, this.matchByName(q, all));
        });
      },
    );
  }

  /*
   * Aturan pencocokan nama: nama tiket harus muncul sebagai kata utuh di teks scan; jika banyak yang cocok, ambil nama terpanjang;
   * bila masih banyak, utamakan yang kelasnya juga disebut; bila tidak ada sama sekali dan teks cukup panjang, coba cocok sebagian.
   * Satu hasil = ketemu, lebih dari satu = ambigu (maksimal 5 kandidat ditampilkan).
   */
  private matchByName(q: string, rows: TicketRow[]): Resolution {
    const items = rows
      .map((r) => ({ r, n: norm(r.nama), k: norm(r.kelas) }))
      .filter((x) => x.n.length > 0);

    const padded = ` ${q} `;
    const has = (needle: string) =>
      needle.length > 0 && padded.includes(` ${needle} `);
    let matches = items.filter((x) => has(x.n));

    if (matches.length > 1) {
      const longest = Math.max(...matches.map((x) => x.n.length));
      matches = matches.filter((x) => x.n.length === longest);
    }
    if (matches.length > 1) {
      const byClass = matches.filter((x) => has(x.k));
      if (byClass.length > 0) matches = byClass;
    }
    if (matches.length === 0 && q.length >= MIN_PARTIAL_LENGTH) {
      matches = items.filter((x) => x.n.includes(q));
    }

    if (matches.length === 1) return { kind: 'found', ticket: matches[0].r };
    if (matches.length > 1) {
      return {
        kind: 'ambiguous',
        candidates: matches.slice(0, 5).map((x) => x.r),
      };
    }
    return { kind: 'none' };
  }

  /* Mode pra-final: hanya membaca data tiket terbaru tanpa mengubah apa pun. */
  private peek(
    t: TicketRow,
    cb: Callback<{ claimed: boolean; final: boolean; current: TicketFull }>,
  ): void {
    toCallback(
      this.db.select().from(ticket).where(eq(ticket.id, t.id)).limit(1),
      (err, rows) => {
        if (err || !rows) return cb(err, null);
        if (!rows[0]) return cb('Tiket tidak ditemukan', null);
        return cb(null, { claimed: false, final: false, current: rows[0] });
      },
    );
  }

  /*
   * Mode final: penandaan dilakukan atomik dalam satu perintah SQL. UPDATE hanya mengenai tiket yang masih scanned=false,
   * lalu hasilnya (VALID atau ALREADY_SCANNED) langsung dicatat ke ScanLog. Dengan begitu dua scanner yang memindai tiket yang sama
   * secara bersamaan tidak mungkin sama-sama dianggap berhasil.
   */
  private claim(
    t: TicketRow,
    code: string,
    cb: Callback<{ claimed: boolean; final: boolean; current: TicketFull }>,
  ): void {
    this.isFinal((errF, final) => {
      if (errF || final === null) return cb(errF, null);
      if (!final) return this.peek(t, cb);

      toCallback(
        this.db.execute<{ result: ScanLogResult }>(sql`
        WITH upd AS (
          UPDATE "Ticket"
          SET "scanned" = true, "scannedAt" = (now() at time zone 'utc')
          WHERE "id" = ${t.id} AND "scanned" = false
          RETURNING "id"
        )
        INSERT INTO "ScanLog" ("code", "ticketId", "result")
        SELECT ${code}::text, ${t.id}::text,
               (CASE WHEN EXISTS (SELECT 1 FROM upd) THEN 'VALID' ELSE 'ALREADY_SCANNED' END)::"ScanResult"
        RETURNING "result"
      `),
        (err, out) => {
          if (err || !out) return cb(err, null);
          const claimed = out.rows[0]?.result === 'VALID';

          toCallback(
            this.db.select().from(ticket).where(eq(ticket.id, t.id)).limit(1),
            (err2, rows) => {
              if (err2 || !rows) return cb(err2, null);
              if (!rows[0])
                return cb('Tiket tidak ditemukan setelah klaim', null);
              return cb(null, { claimed, final: true, current: rows[0] });
            },
          );
        },
      );
    });
  }

  private log(
    code: string,
    ticketId: string | null,
    result: ScanLogResult,
    cb: Callback<unknown>,
  ): void {
    toCallback(this.db.insert(scanLog).values({ code, ticketId, result }), cb);
  }

  /*
   * Sinkronisasi dari spreadsheet. `force` melewati cooldown; jika sinkronisasi sedang berjalan, pemanggil ikut menunggu hasilnya.
   */
  syncFromSheet(force: boolean, cb: Callback<SyncResult>): void {
    if (this.syncWaiters) {
      this.syncWaiters.push(cb);
      return;
    }
    if (!force && Date.now() - this.lastSync < SYNC_COOLDOWN_MS) {
      return cb(null, { total: 0, created: 0 });
    }

    this.syncWaiters = [cb];
    this.doSync((err, result) => {
      const waiters = this.syncWaiters ?? [];
      this.syncWaiters = null;
      waiters.forEach((fn) => fn(err, result));
    });
  }

  private doSync(cb: Callback<SyncResult>): void {
    this.sheets.fetchTickets((err: any, fetched: any) => {
      if (err || !fetched) return cb(err, null);

      /* Menghilangkan id ganda di spreadsheet; baris terakhir yang dipakai. */
      const rows = [...new Map(fetched.map((r: any) => [r.id, r])).values()];
      this.countTickets((e1, before) => {
        if (e1 || before === null) return cb(e1, null);

        /*
         * ts-ignore dipakai karena `fetched` bertipe any sehingga tipe `rows` tidak cocok dengan TicketRow[].
         */
        //@ts-ignore
        this.upsertChunks(rows, 0, (e2) => {
          if (e2) return cb(e2, null);
          this.invalidateTickets();

          this.countTickets((e3, after) => {
            if (e3 || after === null) return cb(e3, null);
            this.lastSync = Date.now();
            /* Klien realtime hanya dikabari jika jumlah tiket benar-benar berubah. */
            if (after !== before)
              void this.db.execute(sql`select pg_notify('ticket_changed', '')`);
            return cb(null, { total: rows.length, created: after - before });
          });
        });
      });
    });
  }

  private countTickets(cb: Callback<number>): void {
    toCallback(this.db.select({ n: count() }).from(ticket), (err, rows) => {
      if (err || !rows) return cb(err, null);
      return cb(null, rows[0].n);
    });
  }

  private upsertChunks(
    rows: TicketRow[],
    start: number,
    cb: Callback<boolean>,
  ): void {
    if (start >= rows.length) return cb(null, true);

    const chunk = rows.slice(start, start + CHUNK).map((r) => ({
      id: r.id,
      nama: r.nama,
      kelas: r.kelas,
      updatedAt: NOW_UTC,
    }));

    toCallback(
      this.db
        .insert(ticket)
        .values(chunk)
        .onConflictDoUpdate({
          target: ticket.id,
          set: {
            nama: sql`excluded."nama"`,
            kelas: sql`excluded."kelas"`,
            updatedAt: NOW_UTC,
          },
          /*
           * Baris hanya diperbarui jika nama atau kelas benar-benar berubah, sehingga updatedAt tidak ikut berubah tanpa alasan.
           */
          setWhere: sql`${ticket.nama} is distinct from excluded."nama" or ${ticket.kelas} is distinct from excluded."kelas"`,
        }),
      (err) => {
        if (err) return cb(err, null);
        return this.upsertChunks(rows, start + CHUNK, cb);
      },
    );
  }
}
