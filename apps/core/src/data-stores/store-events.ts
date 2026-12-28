import { auditEventSchema } from "@grasp-os/shared/audit";
import type { AuditActor, AuditEvent } from "@grasp-os/shared/audit";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";

import { fileEvents } from "../db/data-store/schema.ts";

/**
 * Keeps an audit event, `action` by `actor`, in the transaction the
 * caller runs: handed to core with the store's other events
 * (file-host.ts, `flushEvents`), so it is recorded exactly when what it
 * records commits. Identifiers and counts only.
 */
export const keepStoreEvent = (
  db: DrizzleSqliteDODatabase,
  actor: AuditActor,
  action: string,
  {
    target,
    detail,
    provenance = [],
  }: {
    target: { type: string; id: string };
    detail: Record<string, string | number | null>;
    provenance?: readonly string[];
  }
): void => {
  const now = Date.now();
  const event: AuditEvent = auditEventSchema.parse({
    id: crypto.randomUUID(),
    at: new Date(now).toISOString(),
    source: "core",
    actor,
    action,
    target,
    provenance,
    detail,
  });
  db.insert(fileEvents)
    .values({ id: event.id, event: JSON.stringify(event), createdAt: now })
    .run();
};
