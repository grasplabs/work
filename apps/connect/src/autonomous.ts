import type { CapabilityClaims } from "@grasp-os/shared/capability";
import { connectErrors } from "@grasp-os/shared/connect";
import { proposalHash } from "@grasp-os/shared/teammates";
import type { AutonomousContext } from "@grasp-os/shared/teammates";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { autonomousFences } from "./db/schema.ts";

/**
 * Monotonic generation fence in Connect: once generation `G` is admitted for
 * `(principal, responsibility)`, no stale activation with `generation < G` can
 * ever execute through Connect.
 */
export const admitGeneration = async (
  env: Env,
  context: AutonomousContext
): Promise<void> => {
  const { generation, principal, responsibility } = context;
  const [admitted] = await drizzle(env.DB)
    .insert(autonomousFences)
    .values({ generation, principal: principal.id, responsibility })
    .onConflictDoUpdate({
      target: [autonomousFences.principal, autonomousFences.responsibility],
      set: { generation },
      setWhere: sql`${autonomousFences.generation} <= ${generation}`,
    })
    .returning();
  if (!admitted) {
    throw connectErrors.create("connect.invalid");
  }
};

/**
 * Verifies autonomous Teammate calls before Connect executes them:
 * - Always requires a valid `autonomous` context, `teammate` work context, and
 *   explicit permission grant (`permissionId !== null`) — sponsor ownership
 *   alone grants ZERO implicit access to personal connections.
 * - For side effects, verifies exact `proposalHash` binding over principal,
 *   sponsor, responsibility, generation, trust, runId, permissionId,
 *   connectionId, action, idempotencyKey, and inputHash.
 * - Enforces the monotonic generation fence (`admitGeneration`).
 */
export const checkAutonomous = async (
  env: Env,
  claims: CapabilityClaims,
  inputHash: string,
  sideEffect: boolean,
  native: boolean
): Promise<void> => {
  const { authority, origin, action, connectionId, idempotencyKey } = claims;
  if (authority.mode !== "autonomous") {
    return;
  }
  const context = authority.autonomous;
  if (
    context === undefined ||
    origin.permissionId === null ||
    origin.context.type !== "teammate"
  ) {
    throw connectErrors.create("connect.invalid");
  }
  if (sideEffect) {
    if (!native || idempotencyKey === null) {
      throw connectErrors.create("connect.invalid");
    }
    const digest = await proposalHash({
      principal: context.principal.id,
      sponsor: context.principal.sponsor,
      responsibility: context.responsibility,
      generation: context.generation,
      trust: context.trust,
      runId: origin.context.runId,
      permissionId: origin.permissionId,
      connectionId,
      action,
      idempotencyKey,
      inputHash,
    });
    if (digest !== context.proposalHash) {
      throw connectErrors.create("connect.invalid");
    }
  }
  await admitGeneration(env, context);
};
