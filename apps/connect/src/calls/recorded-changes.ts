import { maxChangeBytes } from "@grasp-os/runtime/connector";
import { auditRetentionDays } from "@grasp-os/shared/audit-log";
import type { CapabilityClaims } from "@grasp-os/shared/capability";
import type { ConnectCall } from "@grasp-os/shared/connect";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { lt, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import type { Connection } from "../connectors/connections.ts";
import { callChanges } from "../db/schema.ts";
import { ownerErased } from "../erasure/erased-people.ts";
import type { McpToolResult } from "../mcp/mcp.ts";

// The old and new values of what a side effect changed (an Excel row's
// cells), kept for audit: the audit log holds identifiers only, never a
// call's input or output, so the values are kept here and the log holds
// their hash, in the call's own event. They go after the days the log
// keeps an event (`auditRetentionDays`). Only a native connector's are
// taken: its code says what it changed after reading it, the release's
// ours and reviewed, a client's connector's its builder's, which an admin
// approved, and kept as what that code said; whatever a remote server
// says of itself is never kept as the record of a change.

const changeSchema = z.strictObject({ before: z.json(), after: z.json() });

/** What a write changed, as connect keeps it. */
export type CallChange = z.infer<typeof changeSchema>;

/**
 * What a native connector's result says it changed, if it says; a result
 * of any other server says nothing. One that doesn't read as a change, or
 * is past `maxChangeBytes`, can't be kept: an error, so the call's answer
 * isn't kept without it.
 */
export const changeOf = (
  connection: Pick<Connection, "serverKind">,
  result: Pick<McpToolResult, "change">
): CallChange | undefined => {
  if (connection.serverKind !== "native" || result.change === undefined) {
    return undefined;
  }
  const parsed = changeSchema.safeParse(result.change);
  if (
    !parsed.success ||
    new TextEncoder().encode(JSON.stringify(parsed.data)).byteLength >
      maxChangeBytes
  ) {
    throw new Error("The connector's change isn't one connect can keep");
  }
  return parsed.data;
};

/**
 * Keeping `change`, the change a call made, if it made one: the row to
 * store (`writes`), in one batch with the call's answer and events, and
 * the hash its event carries.
 */
export const keptChange = async (
  env: Env,
  claims: Pick<CapabilityClaims, "jti"> & {
    authority: Pick<CapabilityClaims["authority"], "onBehalfOf">;
  },
  call: Pick<ConnectCall, "connectionId" | "action" | "resource">,
  change: CallChange | undefined
): Promise<{ hash?: string; writes: BatchItem<"sqlite">[] }> => {
  if (change === undefined) {
    return { writes: [] };
  }
  const text = JSON.stringify(change);
  const hash = await sha256Hex(text);
  return {
    hash,
    writes: [
      // Never for a connection whose owner's erasure began: a call still
      // under way as it did keeps nothing of theirs after it.
      drizzle(env.DB)
        .insert(callChanges)
        .select(
          sql`SELECT ${crypto.randomUUID()}, ${claims.jti}, ${call.connectionId},
            ${call.action}, ${call.resource ?? null},
            ${claims.authority.onBehalfOf}, ${text}, ${hash}, ${Date.now()}
            WHERE NOT ${ownerErased(call.connectionId)}`
        ),
    ],
  };
};

/**
 * Forgets the changes older than the audit log keeps an event
 * (`auditRetentionDays`). The clock calls it.
 */
export const pruneCallChanges = async (env: Env): Promise<void> => {
  const keptMs = auditRetentionDays * 24 * 60 * 60 * 1000;
  await drizzle(env.DB)
    .delete(callChanges)
    .where(lt(callChanges.createdAt, new Date(Date.now() - keptMs)));
};
