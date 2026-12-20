/*
 * Membaca daftar tiket dari Google Sheets (hanya baca) memakai service account.
 * Spreadsheet adalah sumber data tiket; hasilnya disinkronkan ke database oleh TicketsService.
 */
import { Injectable } from '@nestjs/common';
import { createPrivateKey } from 'crypto';
import { JWT } from 'google-auth-library';
import { Callback, SheetTicket, toCallback } from '../types/types.dto';

/*
 * Private key dari environment sering tersimpan dengan tanda kutip, koma di ujung, atau "\n" literal.
 * Fungsi ini merapikannya menjadi format PEM yang valid.
 */
const normalizeKey = (raw: string): string =>
  raw
    .trim()
    .replace(/^["']+|["',]+$/g, '')
    .replace(/\\n/g, '\n')
    .trim();

@Injectable()
export class SheetsService {
  private readonly auth: JWT;
  private readonly url: string;

  constructor() {
    const key = normalizeKey(String(process.env['GOOGLE_PRIVATE_KEY']));
    try {
      /*
       * Validasi di awal: aplikasi langsung gagal start jika key rusak, bukan baru error saat sync pertama.
       */
      createPrivateKey(key);
    } catch {
      throw new Error('Invalid key');
    }

    this.auth = new JWT({
      email: process.env['GOOGLE_CLIENT_EMAIL']!,
      key,
      /* Izin read-only: aplikasi tidak bisa mengubah spreadsheet. */
      scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'],
    });

    const sheetId = encodeURIComponent(process.env['SHEET_ID']!);
    const range = encodeURIComponent(process.env['SHEET_RANGE']!);
    this.url = `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${range}`;
  }

  fetchTickets(cb: Callback<SheetTicket[]>): void {
    toCallback(
      this.auth
        .request<{ values?: unknown[][] }>({ url: this.url })
        .then((res) =>
          (res.data.values ?? [])
            /* Kolom A = id, B = nama, C = kelas. */
            .map((r): SheetTicket => ({
              id: String(r[0] ?? '').trim(),
              nama: String(r[1] ?? '').trim(),
              kelas: String(r[2] ?? '').trim(),
            }))
            /* Baris tanpa id dibuang. */
            .filter((t) => t.id.length > 0),
        ),
      cb,
    );
  }
}
