import type { CapabilityClaims } from "@grasp-os/shared/capability";
import { connectErrors } from "@grasp-os/shared/connect";
import { proposalHash, teammateIdSchema } from "@grasp-os/shared/teammates";
import type { AutonomousContext } from "@grasp-os/shared/teammates";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { autonomousFences } from "./db/schema.ts";

/** Wildcard responsibility sentinel for principal-wide revocation fences. */
const allResponsibilities = "*";

const fenceInputSchema = z.strictObject({
  principal: teammateIdSchema,
  generation: z.int().positive(),
  responsibility: z.string().min(1).max(128).optional(),
});

/**
 * Propagates a revocation / pause / sponsor-change / erasure generation fence
 * from Core into Connect so stale generations across every responsibility of
 * `principal` are refused immediately.
 */
export const fenceAutonomous = async (
  env: Env,
  rawInput: {
    principal: string;
    generation: number;
    responsibility?: string;
  }
): Promise<void> => {
  const parsed = fenceInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw connectErrors.create("connect.invalid");
  }
  const { principal, generation, responsibility } = parsed.data;
  const targetResponsibility = responsibility ?? allResponsibilities;
  const db = drizzle(env.DB);
  await db.batch([
    db
      .insert(autonomousFences)
      .values({
        principal,
        responsibility: targetResponsibility,
        generation,
      })
      .onConflictDoUpdate({
        target: [autonomousFences.principal, autonomousFences.responsibility],
        set: { generation },
        setWhere: sql`${autonomousFences.generation} <= ${generation}`,
      }),
    ...(responsibility === undefined
      ? [
          db
            .update(autonomousFences)
            .set({ generation })
            .where(
              and(
                eq(autonomousFences.principal, principal),
                sql`${autonomousFences.generation} < ${generation}`
              )
            ),
        ]
      : []),
  ]);
};

/**
 * Monotonic generation fence in Connect: once generation `G` is admitted (or
 * fenced via `fenceAutonomous`) for `(principal, responsibility)` or the
 * wildcard `(principal, "*")`, no stale activation with `generation < G` can
 * ever execute through Connect.
 *
 * Atomically enforces BOTH the wildcard fence check AND the responsibility
 * upsert in a SINGLE SQLite statement so a concurrent `fenceAutonomous` can
 * NEVER race between a separate read and write!
 */
export const admitGeneration = async (
  env: Env,
  context: AutonomousContext
): Promise<void> => {
  const { generation, principal, responsibility } = context;
  const result = await env.DB.prepare(
    `INSERT INTO autonomous_fences (principal, responsibility, generation)
     SELECT ?, ?, ?
     WHERE NOT EXISTS (
       SELECT 1 FROM autonomous_fences
       WHERE principal = ? AND responsibility = ? AND generation > ?
     )
     ON CONFLICT(principal, responsibility) DO UPDATE SET
       generation = excluded.generation
     WHERE autonomous_fences.generation <= excluded.generation
       AND NOT EXISTS (
         SELECT 1 FROM autonomous_fences
         WHERE principal = excluded.principal AND responsibility = ? AND generation > excluded.generation
       )
     RETURNING principal, responsibility, generation`
  )
    .bind(
      principal.id,
      responsibility,
      generation,
      principal.id,
      allResponsibilities,
      generation,
      allResponsibilities
    )
    .first<{ principal: string; responsibility: string; generation: number }>();
  if (result === null) {
    throw connectErrors.create("connect.invalid");
  }
};

/**
 * Verifies autonomous Teammate calls before Connect executes them:
 * - Always requires a valid `autonomous` context, `teammate` work context, and
 *   explicit permission grant (`permissionId !== null`) — sponsor ownership
 *   alone grants ZERO implicit access to personal connections.
 * - For side effects:
 *   - Requires native connector + idempotency key + exact `proposalHash` binding.
 *   - Under `asks_first`, REQUIRES an explicit signed human approval decision
 *     (`claims.decision !== undefined`) — a raw `proposalHash` alone NEVER
 *     bypasses `asks_first` hold-by-default!
 * - Enforces the monotonic generation fence (`admitGeneration`) including
 *   principal-wide revocation fences (`fenceAutonomous`).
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
    // Under `asks_first`, Connect never executes an autonomous write without
    // an explicit signed human `approve_proposal` decision on the capability.
    if (
      context.trust === "asks_first" &&
      claims.decision?.kind !== "approve_proposal"
    ) {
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
