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
  private readonly baseUrl: string;
  private queue: Promise<unknown> = Promise.resolve();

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
      scopes: ['https://www.googleapis.com/auth/spreadsheets'],
    });

    const sheetId = encodeURIComponent(process.env['SHEET_ID']!);
    const range = encodeURIComponent(process.env['SHEET_RANGE']!);
    this.baseUrl = `${process.env['SHEET_BASEURL']!}/${sheetId}`;
    this.url = `${this.baseUrl}/values/${range}`;
  }

  /* metode untuk mendapatkan semua data tiket */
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

  /* metode untuk hapus tiket */
  deleteTicket(id: string, cb: Callback<number>): void {
    const job = this.queue.then(() => this.removeRows(id));
    this.queue = job.catch(() => undefined);
    toCallback(job, cb);
  }

  private async removeRows(id: string): Promise<number> {
    const { data } = await this.auth.request<{
      range: string;
      values?: unknown[][];
    }>({ url: this.url });

    const [, rawTitle, rawStart] = /^(.*)!\$?[A-Z]*\$?(\d*)/.exec(data.range)!;
    const title = rawTitle.replace(/^'|'$/g, '').replace(/''/g, "'");
    const first = Number(rawStart || 1) - 1;

    const indexes = (data.values ?? [])
      .map((r, i) => (String(r[0] ?? '').trim() === id ? first + i : -1))
      .filter((i) => i >= 0)
      .reverse(); // hapus dari bawah agar indeks tidak bergeser
    if (indexes.length === 0) return 0;

    const meta = await this.auth.request<{
      sheets: { properties: { sheetId: number; title: string } }[];
    }>({ url: `${this.baseUrl}?fields=sheets.properties(sheetId,title)` });
    const tab = meta.data.sheets.find((s) => s.properties.title === title);
    if (!tab) throw new Error(`Tab spreadsheet tidak ditemukan: ${title}`);

    await this.auth.request({
      url: `${this.baseUrl}:batchUpdate`,
      method: 'POST',
      data: {
        requests: indexes.map((i) => ({
          /* Hanya sel kolom A-C yang dihapus; sel di bawahnya naik */
          deleteRange: {
            range: {
              sheetId: tab.properties.sheetId,
              startRowIndex: i,
              endRowIndex: i + 1,
              startColumnIndex: 0, // A
              endColumnIndex: 4, // sampai D (eksklusif)
            },
            shiftDimension: 'ROWS',
          },
        })),
      },
    });
    return indexes.length;
  }
}
