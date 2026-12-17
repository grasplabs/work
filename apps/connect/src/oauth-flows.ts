import { sha256Hex, toBase64Url } from "@grasp-os/shared/encoding";
import { and, eq, isNull, ne } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { oauthFlows } from "./db/schema.ts";

// A sign-in under way (`oauth_flows`), as every sign-in of connect's uses
// it: a connection's (oauth.ts) and a person's own AI account's
// (ai-sign-ins.ts). Started with a random state, of which only the hash is
// kept, and a sealed PKCE verifier; taken once, whatever happens next.

/** A flow's row. */
export type FlowRow = typeof oauthFlows.$inferSelect;

/**
 * What the flows and events of a person's own ChatGPT account are of: no
 * connection's provider, whose names take no colon (shared's
 * `appProviderSchema`).
 */
export const aiFlowProvider = "ai:chatgpt";

/**
 * Which of the two kinds a flow is. Every read or take of one by its state
 * names its own kind, and the other's is to it as if it weren't there.
 */
export const aiFlow: SQL = eq(oauthFlows.provider, aiFlowProvider);
export const connectionFlow: SQL = ne(oauthFlows.provider, aiFlowProvider);

/** The PKCE challenge of `verifier` (S256, RFC 7636 §4.2). */
export const pkceChallenge = async (verifier: string): Promise<string> =>
  toBase64Url(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))
    )
  );

/** What a flow's verifier is sealed for. */
export const flowContext = (stateHash: string): string => `flow:${stateHash}`;

/**
 * `write`, refused as `refusal` (an attempt that is no longer valid) when
 * it failed because the person it is for is being erased, or what it was
 * read with changed under it (`column` NULL then).
 */
export const refusingErased = async <T>(
  write: Promise<T>,
  column: string,
  refusal: () => Error
): Promise<T> => {
  try {
    return await write;
  } catch (error) {
    // The driver's error, or the one it wraps (drizzle names the query).
    const cause: unknown = error instanceof Error ? error.cause : undefined;
    const failed = [error, cause].some(
      (each) =>
        each instanceof Error &&
        each.message.includes("NOT NULL") &&
        each.message.includes(column)
    );
    if (failed) {
      throw refusal();
    }
    throw error;
  }
};

/**
 * How long a taken flow holds its row at most: its code exchanged, its
 * account checked and read, what it got kept. Should its finish never end
 * (the Worker stopped), an owed revoke waits no longer for it.
 */
const finishingForMs = 5 * 60 * 1000;

/**
 * Takes the flow of `kind` that `state` names: marked finishing before
 * anything is checked, so it is spent whatever happens next, even when it
 * isn't this person's. Its row is kept
 * until `doneWith`, so an owed revoke of the grant it may come back with
 * waits for it (revocations.ts): the tokens a consent just handed back are
 * never revoked before they are kept.
 */
export const takeFlow = async (
  env: Env,
  state: string,
  kind: SQL
): Promise<FlowRow | undefined> => {
  const stateHash = await sha256Hex(state);
  const [flow] = await drizzle(env.DB)
    .update(oauthFlows)
    .set({ finishingUntil: new Date(Date.now() + finishingForMs) })
    .where(
      and(
        eq(oauthFlows.stateHash, stateHash),
        kind,
        isNull(oauthFlows.finishingUntil)
      )
    )
    .returning();
  return flow;
};

/** Deletes `flow`, taken, once its finish is done, however it went. */
export const doneWith = async (env: Env, flow: FlowRow): Promise<void> => {
  await drizzle(env.DB)
    .delete(oauthFlows)
    .where(eq(oauthFlows.stateHash, flow.stateHash));
};
