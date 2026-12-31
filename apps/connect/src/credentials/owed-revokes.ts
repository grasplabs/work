import { eq, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { drizzle } from "drizzle-orm/d1";

import { recordEventIf } from "../audit.ts";
import {
  connectionTokens,
  givenUpRevocations,
  tokenRevocations,
} from "../db/schema.ts";
import type { ProviderConfig } from "./providers.ts";

// Revokes owed at a provider (src/credentials/revocations.ts; GRA-1191,
// GRA-1196): how one is owed, in the same write as what gives the tokens up,
// and how one ends, with the event that says how. Apart from revocations.ts so
// the paths that give tokens up (oauth.ts, tokens.ts, calls/class-rights.ts)
// and the vault's resealing can use them without importing the retrying.

/**
 * The first wait before trying an owed revoke: long enough for a person
 * asked to connect again to finish its consent page first, so a grant
 * shared by the account isn't revoked under a reconnect still on its way
 * (src/credentials/revocations.ts also waits while a sign-in flow is open).
 */
export const firstRevokeRetryMs = 10 * 60 * 1000;

/** Why a revoke is owed. */
export type OwedReason = "disconnected" | "needs_reauth";

/** Whether `provider`'s grants can be revoked at all: an RFC 7009 endpoint. */
export const revocable = (provider: ProviderConfig | undefined): boolean =>
  provider?.kind === "oauth" && provider.revocationEndpoint !== undefined;

/**
 * The statement that owes the revoke of connection `connectionId`'s
 * tokens, as `connection_tokens` holds them now, when `when` holds: a copy
 * of them sealed as they are, for the clock to revoke with once the
 * connection's own row is gone. Goes in the batch that gives them up,
 * before the statement that deletes them.
 */
export const oweRevoke = (
  db: DrizzleD1Database,
  connectionId: string,
  reason: OwedReason,
  when: SQL
) => {
  const now = Date.now();
  return db.insert(tokenRevocations).select(
    sql`SELECT ${crypto.randomUUID()}, ${connectionTokens.connectionId}, ${connectionTokens.sealed}, ${reason}, 0, ${now + firstRevokeRetryMs}, ${now}
      FROM ${connectionTokens}
      WHERE ${connectionTokens.connectionId} = ${connectionId} AND ${when}`
  );
};

/** How an owed revoke ended. */
export type OwedEnd =
  | "connection.revoked"
  | "connection.revoke_superseded"
  | "connection.revoke_abandoned";

/**
 * Why a revoke was given up: its retries ran out, its tokens stopped
 * opening, its connector's sign-in moved (mcp/server-providers.ts
 * `prepareBuiltIn`), whose new server never gets the old token, or is to
 * move, its row off the one its manifest pins, or its connector was removed
 * (connectors/connector-removal.ts), and with it the client to revoke as.
 */
export type GivenUpReason = "expired" | "unreadable" | "moved" | "removed";

/**
 * The statement that keeps the owed revokes `where` picks as given up for
 * `reason`, without what they held to revoke with, for the company's
 * admins to revoke by hand (src/credentials/revocations-by-hand.ts). Goes in
 * the batch that deletes them, before it.
 */
export const giveUpOwed = (
  db: DrizzleD1Database,
  where: SQL,
  reason: GivenUpReason
) =>
  db.insert(givenUpRevocations).select(
    sql`SELECT ${tokenRevocations.id}, ${tokenRevocations.connectionId}, ${tokenRevocations.reason}, ${reason}, ${tokenRevocations.attempts}, ${tokenRevocations.createdAt}, ${Date.now()}
      FROM ${tokenRevocations} WHERE ${where}`
  );

/**
 * The statement that keeps the revoke of connection `connectionId`'s
 * tokens as given up at once, when `when` holds, as they don't open:
 * the grant may still be live, so the company's admins revoke it by hand
 * (src/credentials/revocations-by-hand.ts). Goes in the batch that gives the
 * tokens up, before the statement that deletes them.
 */
export const giveUpUnreadable = (
  db: DrizzleD1Database,
  connectionId: string,
  owedFor: OwedReason,
  when: SQL
) => {
  const now = Date.now();
  return db.insert(givenUpRevocations).select(
    sql`SELECT ${crypto.randomUUID()}, ${connectionTokens.connectionId}, ${owedFor}, ${"unreadable" satisfies GivenUpReason}, 0, ${now}, ${now}
      FROM ${connectionTokens}
      WHERE ${connectionTokens.connectionId} = ${connectionId} AND ${when}`
  );
};

/**
 * Ends the owed revoke `id` of connection `connectionId` as `action`, with
 * `detail`: the row, and the tokens it held, go in one write with the
 * event, once. One given up (`givenUp`, its reason) is kept as such,
 * without them, for the company's admins to revoke by hand
 * (src/credentials/revocations-by-hand.ts).
 */
export const endOwedRevoke = async (
  env: Env,
  owed: { id: string; connectionId: string },
  action: OwedEnd,
  detail: Record<string, string | number>,
  givenUp?: GivenUpReason
): Promise<void> => {
  const db = drizzle(env.DB);
  const still = eq(tokenRevocations.id, owed.id);
  await recordEventIf(
    env,
    {
      actor: { type: "system" },
      action,
      target: { type: "connection", id: owed.connectionId },
      detail,
    },
    { from: tokenRevocations, where: still },
    [
      ...(givenUp === undefined ? [] : [giveUpOwed(db, still, givenUp)]),
      db.delete(tokenRevocations).where(still),
    ]
  );
};
