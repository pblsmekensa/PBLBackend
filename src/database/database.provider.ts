/*
 * Membuat koneksi PostgreSQL (pool) dan instance drizzle ORM yang di-inject ke
 * service lewat token `DB`.
 */
import { Pool } from 'pg';
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from './drizzle/schema';

/* Token injeksi: PG_POOL = pool mentah `pg`, DB = instance drizzle yang dibangun di atasnya. */
export const PG_POOL = 'PG_POOL';
export const DB = 'DB';
export type Database = NodePgDatabase<typeof schema>;

export const databaseProviders = [
  {
    provide: PG_POOL,
    useFactory: () => {
      const pool = new Pool({
        connectionString: process.env['DATABASE_URL']!,
        /* Maksimal 10 koneksi bersamaan. */
        max: 10,
        idleTimeoutMillis: 30_000,
        /* Gagal jika tidak bisa mendapat koneksi dalam 5 detik. */
        connectionTimeoutMillis: 5_000,
        /* Query yang berjalan lebih dari 10 detik dibatalkan oleh PostgreSQL. */
        statement_timeout: 10_000,
        keepAlive: true,
      });

      /* Tanpa handler ini, error pada koneksi idle bisa mematikan proses Node. */
      pool.on('error', (e) => console.error('PG pool error:', e.message));

      return pool;
    },
  },
  {
    provide: DB,
    inject: [PG_POOL],
    useFactory: (pool: Pool): Database => drizzle(pool, { schema }),
  },
];
