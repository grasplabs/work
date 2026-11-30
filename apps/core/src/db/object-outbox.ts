import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * A Durable Object's audit events, each stored in the same transaction as
 * the change it records, until the object has delivered it to the audit
 * log (object-outbox.ts). One table, the same in every object that uses
 * it: its schema re-exports this.
 */
export const auditOutbox = sqliteTable("audit_outbox", {
  id: text().primaryKey(),
  event: text().notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});
