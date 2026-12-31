/*
 * Logika autentikasi admin berbasis sesi di database: login (verifikasi password
 * argon2 lalu membuat sesi + cookie), logout, cek status login, dan penerbitan
 * token websocket.
 */
import { Injectable, Inject, Logger, HttpStatus } from '@nestjs/common';
import type { Response, Request } from 'express';
import { Utils } from '../../utils/Utils';
import { DB } from '../../database/database.provider';
import type { Database } from '../../database/database.provider';
import { session, user } from '../../database/drizzle/schema';
import { toCallback, Callback } from '../../types/types.dto';
import { eq, lt, and, gt, or } from 'drizzle-orm';
import { loginSessionFilter } from '../../utils/loginSession';
import { Password } from '../../utils/Password';

/* Masa berlaku sesi/cookie dalam milidetik. */
const maxAge = Number(process.env['COOKIE_MAXAGE']);

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(@Inject(DB) private readonly db: Database) {}

  isLoggedIn(req: Request, res: Response) {
    this.checkInfoLog(req, (err, logInfo) => {
      if (err) return this.fail(res, err);
      if (!logInfo) {
        return Utils.response(
          res,
          HttpStatus.UNAUTHORIZED,
          false,
          'Belum login atau sesi sudah berakhir',
          'UNAUTHORIZED',
        );
      }

      /*
       * Izin disimpan sebagai teks dipisah koma; "-" berarti tidak ada, dikembalikan ke klien sebagai array.
       */
      const perm = String(logInfo['specific_permissions']);
      const spl = perm !== '-' ? perm.split(',') : [];
      return Utils.response(res, HttpStatus.OK, true, 'Success!', null, {
        'user.Info': {
          username: logInfo['username'],
          specific_permissions: spl,
        },
      });
    });
  }

  checkUser(res: Response, username: string) {
    if (!username) {
      return Utils.response(
        res,
        HttpStatus.BAD_REQUEST,
        false,
        'Parameter username wajib diisi',
        'BAD_REQUEST',
      );
    }

    toCallback(
      this.db
        .select({ username: user.username })
        .from(user)
        .where(eq(user.username, username))
        .limit(1),
      (err, rows) => {
        if (err) return this.fail(res, err);
        return Utils.response(res, HttpStatus.OK, true, 'Success!', null, {
          exists: !!rows?.length,
        });
      },
    );
  }

  signIn(res: Response, username: string, pwd: string, app?: string) {
    const cookieKey = String(
      process.env[app === 'ticm' ? 'COOKIE_KEY_TICM' : 'COOKIE_KEY'] ?? '',
    );
    if (!cookieKey) return this.fail(res, 'Nama cookie login belum diatur');
    if (!username || !pwd) {
      return Utils.response(
        res,
        HttpStatus.BAD_REQUEST,
        false,
        'Parameter username dan pwd wajib diisi',
        'BAD_REQUEST',
      );
    }
    if (origin && !/(dash|ticm)/i.exec(String(origin))) {
      return Utils.response(
        res,
        HttpStatus.BAD_REQUEST,
        false,
        'Invalid value untuk parameter origin',
        'BAD_REQUEST',
      );
    }

    toCallback(
      this.db
        .select({ username: user.username, password: user.password })
        .from(user)
        .where(eq(user.username, username)),
      (err, rows) => {
        if (err) return this.fail(res, err);
        if (!rows?.length) {
          return Utils.response(
            res,
            HttpStatus.NOT_FOUND,
            false,
            'User tidak ada',
            'NOT_FOUND',
          );
        }
        Password.verify(String(rows[0].password), pwd, (err, verifyResult) => {
          if (!verifyResult) {
            return Utils.response(
              res,
              HttpStatus.UNAUTHORIZED,
              false,
              'Invalid password',
              'INVALID_PASSWORD',
            );
          }

          /* ID sesi acak 100 karakter; inilah isi cookie login. */
          const logId = Utils.generateID(100);
          const now = Date.now();
          const nowIso = new Date(now).toISOString();

          toCallback(
            /* Sekalian membersihkan sesi yang sudah kedaluwarsa setiap ada login baru. */
            this.db.delete(session).where(lt(session.expiredAt, nowIso)),
            (err) => {
              if (err) return this.fail(res, err);

              const getKey =
                String(origin) === 'ticm'
                  ? process.env['COOKIE_KEY_TICM']
                  : process.env['COOKIE_KEY'];
              toCallback(
                this.db.insert(session).values({
                  id: logId,
                  loginAt: nowIso,
                  expiredAt: new Date(now + maxAge).toISOString(),
                  key: cookieKey,
                  username: rows[0].username,
                }),
                (err) => {
                  if (err) return this.fail(res, err);

                  res.cookie(String(getKey), logId, {
                    /*
                     * Atribut domain (COOKIE_DOMAIN) hanya dipasang di luar mode dev (parameter kedua).
                     */
                    ...this.cookieOptions(
                      String(process.env['COOKIE_SAMESITE']) as
                        'lax' | 'strict' | 'none',
                      String(process.env['ENV']) !== 'dev',
                    ),
                    maxAge,
                  });

                  return Utils.response(res, HttpStatus.OK, true, 'Success!');
                },
              );
            },
          );
        });
      },
    );
  }

  /* Menghapus sesi login dan token websocket sekaligus, baik di database maupun di cookie browser. */
  signOut(res: Response, req: Request) {
    const loginKey = String(process.env['COOKIE_KEY']);
    const wsKey = String(process.env['COOKIE_WS']);
    const sessionId = req.cookies?.[loginKey];
    const ticmKey = String(process.env['COOKIE_KEY_TICM'] ?? '');
    const ticmId = req.cookies?.[ticmKey];
    const wsToken = req.cookies?.[wsKey];

    const done = () => {
      res.clearCookie(loginKey, this.cookieOptions());
      if (ticmKey) res.clearCookie(ticmKey, this.cookieOptions());
      res.clearCookie(wsKey, this.cookieOptions());
      return Utils.response(res, HttpStatus.OK, true, 'Success!');
    };

    const conditions = [];
    if (sessionId)
      conditions.push(
        and(eq(session.id, sessionId), eq(session.key, loginKey)),
      );
    if (ticmId)
      conditions.push(and(eq(session.id, ticmId), eq(session.key, ticmKey)));
    if (wsToken)
      conditions.push(and(eq(session.id, wsToken), eq(session.key, wsKey)));

    if (!conditions.length) return done();

    toCallback(this.db.delete(session).where(or(...conditions)), (err) => {
      if (err) return this.fail(res, err);
      return done();
    });
  }

  requestConnect(res: Response, req: Request) {
    const wsToken = req.cookies?.[String(process.env['COOKIE_WS'])];

    toCallback(
      this.db
        .select({ id: session.id })
        .from(session)
        .where(
          and(
            eq(session.id, wsToken!),
            gt(session.expiredAt, new Date().toISOString()),
            eq(session.key, String(process.env['COOKIE_WS'])),
          ),
        )
        .limit(1),
      (err, ro) => {
        if (err) return this.fail(res, err);
        if (ro?.length) {
          return Utils.response(
            res,
            HttpStatus.OK,
            true,
            'Already connected!',
            null,
            {
              'ws.access': ro[0].id,
            },
          );
        }
        const genId = Utils.generateID(10);
        /*
         * Token websocket lebih pendek dan berawalan ws_-; tidak terkait username, hanya membuktikan klien sudah login.
         */
        const taId = `ws_-${genId}`;
        const now = Date.now();
        const nowIso = new Date(now).toISOString();

        toCallback(
          this.db.insert(session).values({
            id: taId,
            loginAt: nowIso,
            expiredAt: new Date(now + maxAge).toISOString(),
            key: String(process.env['COOKIE_WS']),
          }),
          (err) => {
            if (err) return this.fail(res, err);

            res.cookie(String(process.env['COOKIE_WS']), taId, {
              ...this.cookieOptions(),
              maxAge,
            });

            return Utils.response(res, HttpStatus.OK, true, 'Success!', null, {
              'ws.access': taId,
            });
          },
        );
      },
    );
  }

  /*
   * Cookie: HttpOnly (tak terbaca JavaScript), Secure, dan SameSite default "none" supaya bisa dikirim lintas-origin dari frontend.
   */
  private cookieOptions(
    sameSite?: 'lax' | 'strict' | 'none',
    useDomain?: boolean,
  ) {
    return {
      secure: true,
      httpOnly: true,
      sameSite: sameSite ?? 'none',
      path: '/',
      ...(useDomain ? { domain: String(process.env['COOKIE_DOMAIN']) } : {}),
    };
  }

  private checkInfoLog(req: Request, callback: Callback<boolean | any>): void {
    const loginSession = loginSessionFilter(req);
    if (!loginSession) return callback(null, false);

    toCallback(
      this.db
        .select({ id: session.id, username: session.username })
        .from(session)
        .where(
          and(loginSession, gt(session.expiredAt, new Date().toISOString())),
        )
        .limit(1),
      (err, r) => {
        if (err || !r?.length) return callback(err, false);
        toCallback(
          this.db
            .select({
              username: user.username,
              specific_permissions: user.specific_permissions,
            })
            .from(user)
            .where(eq(user.username, String(r[0].username)))
            .limit(1),
          (err, info) => {
            if (err || !info?.length) return callback(err, false);
            return callback(null, info[0]);
          },
        );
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
