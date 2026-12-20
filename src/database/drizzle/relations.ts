/*
 * Relasi antar tabel untuk drizzle: satu Ticket punya banyak ScanLog, dan
 * setiap ScanLog menunjuk ke satu Ticket.
 */
import { relations } from 'drizzle-orm/relations';
import { ticket, scanLog } from './schema';

export const scanLogRelations = relations(scanLog, ({ one }) => ({
  ticket: one(ticket, {
    fields: [scanLog.ticketId],
    references: [ticket.id],
  }),
}));

export const ticketRelations = relations(ticket, ({ many }) => ({
  scanLogs: many(scanLog),
}));
