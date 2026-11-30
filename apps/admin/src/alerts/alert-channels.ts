/**
 * Where the admin alerts staff (src/alerts/alert.ts): mail through
 * Cloudflare's Email Sending, and a Discord channel through its webhook,
 * each switched on or off on Platform's Maintenance page. Defined beside
 * the table that stores them (src/db/schema.ts), which drizzle-kit loads
 * and so imports nothing marked server-only; the alerts' modules take
 * them here, and pages take only the type.
 */
import "@tanstack/react-start/server-only";

export { alertChannelIds } from "../db/schema.ts";
export type { AlertChannel } from "../db/schema.ts";
