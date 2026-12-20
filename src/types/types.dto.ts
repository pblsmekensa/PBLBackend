/*
 * Tipe dan helper yang dipakai bersama oleh banyak service.
 * Proyek ini memakai gaya callback (error, result) dan bukan async/await di
 * service, sehingga di sini tersedia `toCallback` untuk menjembatani Promise
 * (mis. hasil query drizzle) ke gaya callback tersebut.
 */
/*
 * Bentuk callback standar: jika gagal `error` berisi pesan dan `result` null, jika sukses sebaliknya.
 */
export type Callback<T> = (error: string | null, result: T | null) => void;

export interface SheetTicket {
  id: string;
  nama: string;
  kelas: string;
}

export type TicketRow = SheetTicket;

/*
 * Hasil pencarian tiket dari kode scan: ketemu satu, cocok ke beberapa tiket (ambigu), atau tidak ada.
 */
export type Resolution =
  | { kind: 'found'; ticket: TicketRow }
  | { kind: 'ambiguous'; candidates: TicketRow[] }
  | { kind: 'none' };

export interface SyncResult {
  total: number;
  created: number;
}

/* Mengubah error apa pun menjadi string yang aman dipakai di callback. */
export const errText = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

/*
 * Menjalankan Promise lalu memanggil `cb` sekali: (null, hasil) saat sukses atau (pesan, null) saat gagal.
 */
export function toCallback<T>(source: PromiseLike<T>, cb: Callback<T>): void {
  source.then(
    (result) => cb(null, result),
    (e: unknown) => cb(errText(e), null),
  );
}
