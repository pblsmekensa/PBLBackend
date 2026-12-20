/*
 * Kumpulan fungsi bantu umum: format respons API yang seragam, pembuat ID acak,
 * pembaca cookie, serta pengecekan tahun final dan izin (permission).
 */
import { HttpStatus } from '@nestjs/common';
import type { Request, Response } from 'express';

export class Utils {
  /*
   * Semua endpoint membalas dengan bentuk yang sama: { status_code, ok, error_code, message, result }.
   */
  static response(
    res: Response,
    status_code: HttpStatus,
    ok: boolean,
    message: string | Error | null = null,
    error_code: string | null = null,
    result: any = null,
  ): void {
    const responseData = this.cleanJSON({
      status_code,
      ok,
      error_code,
      message: message instanceof Error ? message.message : message,

      result,
    });

    res.status(status_code).json(responseData);
  }

  /* Membuang field bernilai null/undefined supaya JSON respons tidak berisi field kosong. */
  static cleanJSON<T extends Record<string, any>>(data: T): Partial<T> {
    return Object.fromEntries(
      Object.entries(data).filter(
        ([_, value]) => value !== undefined && value !== null,
      ),
    ) as Partial<T>;
  }

  /*
   * Membuat string acak alfanumerik (dipakai untuk ID sesi dan token websocket).
   * Catatan: memakai Math.random(), yang bukan generator acak kriptografis.
   */
  static generateID = (length: number) => {
    const characters =
      'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    const panjangKarakter = characters.length;
    let result = '';

    for (let i = 0; i < length; i++) {
      result += characters.charAt(Math.floor(Math.random() * panjangKarakter));
    }

    return result;
  };

  /*
   * Membaca cookie dari req.cookies (cookie-parser); jika kosong, header Cookie di-parse manual sebagai cadangan.
   */
  static getCookie(req: Request, cookieKey: string): string | null {
    if (req.cookies?.[cookieKey]) return req.cookies[cookieKey];

    const header = req.headers.cookie;
    if (!header) return null;

    for (const part of header.split(';')) {
      const [name, ...rest] = part.trim().split('=');
      if (name === cookieKey) {
        return decodeURIComponent(rest.join('='));
      }
    }
    return null;
  }

  static getThisYear(): string {
    return String(new Date().getFullYear());
  }

  /*
   * Nilai config IS_FINAL berisi daftar tahun dipisah koma (mis. "2026,2027"), atau "-" jika belum ada.
   * Fungsi ini mengecek apakah `year` termasuk di dalamnya.
   */
  static isFinalYear(value: unknown, year: number | string): boolean {
    return String(value ?? '')
      .split(',')
      .some((t) => t.trim() === String(year));
  }

  /*
   * `permissions` berformat daftar dipisah koma (kolom specific_permissions); true jika `required` ada di dalamnya.
   */
  static checkPermissions(permissions: string, required: string): boolean {
    const spl = permissions
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    return spl.includes(required);
  }
}
