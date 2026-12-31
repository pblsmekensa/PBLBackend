import type { Request } from 'express';
import { and, eq, or } from 'drizzle-orm';
import { session } from '../database/drizzle/schema';
import { Utils } from './Utils';

/*
 * Kondisi query untuk sesi login dari COOKIE_KEY atau COOKIE_KEY_TICM.
 * Mengembalikan undefined jika request tidak membawa keduanya.
 */
export function loginSessionFilter(req: Request) {
  const conditions = [process.env['COOKIE_KEY'], process.env['COOKIE_KEY_TICM']]
    .filter((key): key is string => !!key)
    .flatMap((key) => {
      const id = Utils.getCookie(req, key);
      return id ? [and(eq(session.id, id), eq(session.key, key))] : [];
    });

  return conditions.length ? or(...conditions) : undefined;
}
