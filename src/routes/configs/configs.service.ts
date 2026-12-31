/*
 * Mengambil ikon Home: nama file dibaca dari config HOME_ICON, lalu file-nya
 * diambil dari bucket R2 dan dialirkan langsung ke klien.
 */
import { Injectable, Inject, HttpStatus, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { eq, inArray } from 'drizzle-orm';
import { DB } from '../../database/database.provider';
import type { Database } from '../../database/database.provider';
import { config } from '../../database/drizzle/schema';
import { Utils } from '../../utils/Utils';
import { BucketService } from '../../database/bucket.service';
import { toCallback } from '../../types/types.dto';

@Injectable()
export class ConfigsService {
  private readonly logger = new Logger(ConfigsService.name);

  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly bucket: BucketService,
  ) {}

  getHomeIcon(res: Response) {
    toCallback(
      this.db
        .select({
          id: config.id,
          value: config.value,
        })
        .from(config)
        .where(eq(config.id, 'HOME_ICON')),
      (err, rows) => {
        if (err || !rows) return this.fail(res, err);
        /* Nilai config hanya berisi nama file; lokasinya selalu di folder icon/ pada bucket. */
        const iconPath = rows[0].value;

        this.bucket.getObject({ key: `icon/${iconPath}` }, (err, obj) => {
          if (err || !obj)
            return Utils.response(
              res,
              HttpStatus.NOT_FOUND,
              false,
              'Ikon tidak ditemukan',
              'ICON_NOT_FOUND',
            );

          res.set({
            'Content-Type': obj.contentType,
            /* Selalu validasi ke server (ETag) agar ikon yang diganti admin cepat terlihat. */
            'Cache-Control': 'no-cache',
            ...(obj.contentLength && {
              'Content-Length': String(obj.contentLength),
            }),
            ...(obj.etag && { ETag: obj.etag }),
          });

          obj.stream.on('error', (e) => {
            this.logger.error(e.message);
            /*
             * Jika error terjadi sebelum respons dimulai, balas 500. Jika sudah terlanjur mengirim sebagian, koneksi diputus.
             */
            if (!res.headersSent) this.fail(res, e.message);
            else res.destroy();
          });

          /* File dialirkan langsung ke respons tanpa dimuat seluruhnya ke memori. */
          obj.stream.pipe(res);
        });
      },
    );
  }

  /* Pengaturan TicketCreatorMachine disimpan sebagai string JSON di TICM_CONFIG. */
  getTicm(res: Response) {
    toCallback(
      this.db
        .select({ value: config.value })
        .from(config)
        .where(eq(config.id, 'TICM_CONFIG'))
        .limit(1),
      (err, rows) => {
        if (err || !rows) return this.fail(res, err);
        let settings: unknown = null;
        try {
          if (rows.length) settings = JSON.parse(rows[0].value);
        } catch {
          this.logger.warn('TICM_CONFIG bukan JSON yang valid');
        }
        return Utils.response(res, HttpStatus.OK, true, 'Success!', null, {
          settings,
        });
      },
    );
  }

  setTicm(res: Response, settings: unknown) {
    const valid =
      !!settings && typeof settings === 'object' && !Array.isArray(settings);
    const value = valid ? JSON.stringify(settings) : '';
    if (!valid || value.length > 5000) {
      return Utils.response(
        res,
        HttpStatus.BAD_REQUEST,
        false,
        'Pengaturan tidak valid',
        'BAD_REQUEST',
      );
    }

    toCallback(
      this.db
        .insert(config)
        .values({ id: 'TICM_CONFIG', value })
        .onConflictDoUpdate({ target: config.id, set: { value } }),
      (err) => {
        if (err) return this.fail(res, err);
        return Utils.response(res, HttpStatus.OK, true, 'Success!');
      },
    );
  }

  getInfo(res: Response) {
    toCallback(
      this.db
        .select({ id: config.id, value: config.value })
        .from(config)
        .where(inArray(config.id, ['IS_FINAL'])),
      (err, rows) => {
        if (err || !rows) return this.fail(res, err);

        const values = new Map(rows.map((row) => [row.id, row.value]));
        const finalValue = values.get('IS_FINAL');

        return Utils.response(res, HttpStatus.OK, true, 'Success!', null, {
          isFinal: finalValue
            ? Utils.isFinalYear(finalValue, Utils.getThisYear())
            : false,
        });
      },
    );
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
}
