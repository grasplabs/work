import {
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";

export { auditOutbox } from "../object-outbox.ts";

export const authority = sqliteTable("authority", {
  principal: text().primaryKey(),
  generation: integer().notNull(),
  status: text().notNull(),
  sponsor: text().notNull(),
  synced: integer().notNull().default(0),
});
export const inbox = sqliteTable("inbox", {
  id: text().primaryKey(),
  badge: text().notNull(),
});
export const wakeups = sqliteTable("wakeups", {
  id: text().primaryKey(),
  phase: text().notNull(),
  attempts: integer().notNull().default(0),
  nextAt: integer("next_at"),
});
export const proposals = sqliteTable("proposals", {
  id: text().primaryKey(),
  attempt: integer().notNull().default(0),
  at: integer().notNull().default(0),
  edited: integer({ mode: "boolean" }).notNull().default(false),
  trust: text({ enum: ["asks_first"] })
    .notNull()
    .default("asks_first"),
  draft: text().notNull(),
  digest: text().notNull(),
  status: text().notNull(),
});
export const receipts = sqliteTable("receipts", {
  id: text().primaryKey(),
  status: text().notNull(),
  delivery: text(),
});
export const threads = sqliteTable(
  "mail_threads",
  {
    id: text().notNull(),
    contact: text().notNull(),
    shared: integer({ mode: "boolean" }).notNull().default(false),
  },
  (table) => [primaryKey({ columns: [table.id, table.contact] })]
);
export const messages = sqliteTable("mail_messages", {
  id: text().primaryKey(),
  thread: text().notNull(),
  content: text().notNull(),
});
