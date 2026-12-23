/*
 * Definisi skema database (drizzle ORM): tabel Config, Session, ScanLog, User,
 * Ticket, dan Device beserta indeks dan relasinya.
 */
import {
  pgTable,
  text,
  timestamp,
  index,
  foreignKey,
  serial,
  boolean,
  pgEnum,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

/* Hasil sebuah scan: tiket sah, sudah pernah dipakai, atau tidak ditemukan. */
export const scanResult = pgEnum('ScanResult', [
  'VALID',
  'ALREADY_SCANNED',
  'NOT_FOUND',
]);

/*
 * Tabel key-value untuk pengaturan aplikasi, mis. APP_VER, APP_DESC, SCANNER_STATUS, IS_FINAL, HOME_ICON.
 */
export const config = pgTable('Config', {
  id: text().primaryKey().notNull(),
  value: text().notNull(),
});

/*
 * Sesi login dan token websocket. Kolom `key` membedakan jenisnya (COOKIE_KEY untuk login admin,
 * COOKIE_WS untuk token websocket); `username` kosong pada token websocket.
 */
export const session = pgTable('Session', {
  id: text().primaryKey().notNull(),
  loginAt: timestamp({ withTimezone: true, mode: 'string' }).notNull(),
  expiredAt: timestamp({ withTimezone: true, mode: 'string' }).notNull(),
  key: text(),
  username: text(),
});

export const scanLog = pgTable(
  'ScanLog',
  {
    id: serial().primaryKey().notNull(),
    code: text().notNull(),
    /* Null jika kode yang discan tidak cocok dengan tiket mana pun. */
    ticketId: text(),
    result: scanResult().notNull(),
    createdAt: timestamp({ precision: 3, mode: 'string' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
  },
  (table) => [
    index('ScanLog_ticketId_idx').using(
      'btree',
      table.ticketId.asc().nullsLast().op('text_ops'),
    ),
    foreignKey({
      columns: [table.ticketId],
      foreignColumns: [ticket.id],
      name: 'ScanLog_ticketId_fkey',
    })
      .onUpdate('cascade')
      /* Menghapus tiket tidak ikut menghapus lognya; ticketId log menjadi null. */
      .onDelete('set null'),
  ],
);

export const user = pgTable('User', {
  username: text().primaryKey().notNull(),
  password: text(),
  /* Daftar izin dipisah koma (mis. change_password); "-" berarti tidak punya izin khusus. */
  specific_permissions: text(),
});

export const ticket = pgTable(
  'Ticket',
  {
    id: text().primaryKey().notNull(),
    nama: text().notNull(),
    kelas: text().notNull(),
    /* Penanda tiket sudah dipakai; scannedAt mencatat waktunya (UTC). */
    scanned: boolean().default(false).notNull(),
    scannedAt: timestamp({ precision: 3, mode: 'string' }),
    createdAt: timestamp({ precision: 3, mode: 'string' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    updatedAt: timestamp({ precision: 3, mode: 'string' }).notNull(),
  },
  (table) => [
    index('Ticket_nama_idx').using(
      'btree',
      table.nama.asc().nullsLast().op('text_ops'),
    ),
    index('Ticket_scanned_idx').using(
      'btree',
      table.scanned.asc().nullsLast().op('bool_ops'),
    ),
  ],
);

/*
 * Perangkat scanner yang pernah terhubung. `id` bukan ID asli perangkat, melainkan fingerprint (HMAC) darinya;
 * admin dapat memblokir perangkat lewat kolom blocked.
 */
export const device = pgTable(
  'Device',
  {
    id: text('id').primaryKey(),
    label: text('label').notNull().default('Scanner'),
    deviceId: text('deviceId'),
    appVersion: text('appVersion'),
    lastIp: text('lastIp'),
    firstSeenAt: timestamp('firstSeenAt', { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastSeenAt: timestamp('lastSeenAt', { withTimezone: true })
      .notNull()
      .defaultNow(),
    approved: boolean('approved').notNull().default(false),
    blocked: boolean('blocked').notNull().default(false),
    blockedAt: timestamp('blockedAt', { withTimezone: true }),
    blockedBy: text('blockedBy'),
    blockReason: text('blockReason'),
  },
  (table) => [
    index('Device_blocked_idx').using(
      'btree',
      table.blocked.asc().nullsLast().op('bool_ops'),
    ),
  ],
);
