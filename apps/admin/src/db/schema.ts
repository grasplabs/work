/**
 * The admin's own D1 schema: what it keeps beside the deploy pipeline,
 * which the deployer keeps in its own database (apps/deployer): its links
 * of each organization to Grasp's other tools, the names it shows staff
 * by, and its own audit log.
 *
 * Unmarked server-only on purpose: the browser's build refuses `src/db/**`
 * already (vite.config.ts, server-only-check.ts), and drizzle-kit loads
 * this module, which can't resolve the marker. So it imports nothing
 * marked either.
 */

import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

const timestamp = (name: string) => integer(name, { mode: "timestamp_ms" });

/**
 * The admin's own links of each organization to Grasp's other tools, as
 * someone at Grasp made them by hand, never matched by name: kept beside
 * the deploy pipeline's records, never in them. One row an organization
 * once linked; none before.
 */
export const orgLinks = sqliteTable("org_links", {
  clientId: text("client_id").primaryKey(),
  /**
   * Its customer in Grasp's Stripe (`cus_...`; src/billing/link.ts), so
   * the admin never shows one company another's invoices. Only the id is
   * kept; what Stripe holds is read each time (src/billing/stripe.ts).
   * Null until it is linked.
   */
  stripeCustomerId: text("stripe_customer_id"),
  /**
   * Its company in Grasp's Attio: its record's id (src/crm/link.ts). Only
   * the id is kept; the company, its people and its deals are read each
   * time (src/crm/attio.ts). Null until it is linked.
   */
  attioCompanyId: text("attio_company_id"),
});

/**
 * Grasp staff, as Access names them, by the name the admin shows them by
 * (src/admin/staff-functions.ts). Access decides who reaches the admin.
 */
export const staff = sqliteTable("staff", {
  email: text().primaryKey(),
  name: text().notNull(),
  addedAt: timestamp("added_at").notNull(),
});

/**
 * Every action of the admin's own, written in the same batch as the
 * change it records (`actIfChanged`, src/db/act.ts), or before an action
 * outside the database (`audit`). Append-only; identifiers only, never
 * secrets or content (threat model R16, R17). What staff do through the
 * deployer is in the deployer's own audit log.
 */
export const auditEvents = sqliteTable(
  "audit_events",
  {
    id: text().primaryKey(),
    at: timestamp("at").notNull(),
    /** The staff member's email. */
    actor: text().notNull(),
    /** A dotted verb, such as `admin.ask`. */
    action: text().notNull(),
    /** The client it concerns, if any. */
    clientId: text("client_id"),
    /** What it acted on within that client. */
    target: text(),
    /** Identifiers and counts: JSON, never content. */
    detail: text(),
  },
  (table) => [
    index("audit_events_at_idx").on(table.at),
    index("audit_events_client_idx").on(table.clientId, table.at),
  ]
);
