import { actorOf } from "@grasp-os/shared/audit";
import type { AuditDetailValue, AuditEntry } from "@grasp-os/shared/audit";
import type { ConnectionPerson } from "@grasp-os/shared/connection-person";
import { errorFields, log } from "@grasp-os/shared/log";

import { recordEvents } from "../audit.ts";

// Connecting, reconnecting and disconnecting, as the audit log records
// them (src/credentials/oauth.ts).

/**
 * One connect, reconnect or disconnect, for the audit log: IDs, never
 * tokens. Its actor is the person core named, or core itself (`null`).
 */
export const connectionEvent = (
  person: ConnectionPerson | null,
  action:
    | "connection.connect"
    | "connection.reconnected"
    | "connection.disconnect"
    | "connection.sync_places"
    | "connector.added"
    | "connector.checked"
    | "connector.looked_up"
    | "connector.removed"
    | "connector.suggested"
    | "connector.suggestion_withdrawn"
    | "connector.tools.changed"
    | "connector.tool_blocks.changed"
    | "connector.version.proposed"
    | "connector.version.approved"
    | "connector.version.withdrawn"
    | "connection.tool.chosen",
  connectionId: string | undefined,
  detail: Record<string, AuditDetailValue>
): AuditEntry => ({
  actor: person === null ? { type: "system" } : actorOf(person),
  action,
  target:
    connectionId === undefined
      ? undefined
      : { type: "connection", id: connectionId },
  detail,
});

/** Records a refused or failed attempt; if that fails too, it is logged. */
export const auditRefusal = async (
  env: Env,
  person: ConnectionPerson,
  action:
    | "connection.connect"
    | "connection.disconnect"
    | "connection.sync_places"
    | "connector.added"
    | "connector.checked"
    | "connector.looked_up"
    | "connector.removed"
    | "connector.suggested"
    | "connector.suggestion_withdrawn"
    | "connector.tool_blocks.changed"
    | "connector.version.proposed"
    | "connector.version.approved"
    | "connector.version.withdrawn"
    | "connection.tool.chosen",
  detail: Record<string, AuditDetailValue>,
  connectionId?: string
): Promise<void> => {
  try {
    await recordEvents(env, [
      connectionEvent(person, action, connectionId, detail),
    ]);
  } catch (error) {
    log.error("audit.record_failed", errorFields(error));
  }
};
