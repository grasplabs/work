import type { CapabilityClaims } from "@grasp-os/shared/capability";
import { connectErrors } from "@grasp-os/shared/connect";
import { proposalHash } from "@grasp-os/shared/teammate-actions";
import type { AutonomousContext } from "@grasp-os/shared/teammates";
import { and, eq, gt, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { autonomousFences } from "./db/schema.ts";

export const admitGeneration = async (
  env: Env,
  {
    generation,
    principal,
    responsibility,
  }: Pick<AutonomousContext, "generation" | "responsibility"> & {
    principal: { id: string };
  }
) => {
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
export const advanceFence = async (env: Env, input: unknown) => {
  const { principal, generation } = z
    .strictObject({
      principal: z.string().regex(/^tm_[a-z0-9-]+$/u),
      generation: z.int().positive(),
    })
    .parse(input);
  await admitGeneration(env, {
    principal: { id: principal },
    generation,
    responsibility: "reply",
  });
};

// The signed grant names a single effect. Neither another run nor an edit
// may borrow its approval. A late activation cannot lower a generation.
export const checkAutonomous = async (
  env: Env,
  claims: CapabilityClaims,
  inputHash: string,
  native: boolean
) => {
  const { authority, origin, action, connectionId, idempotencyKey } = claims;
  const context = authority.autonomous;
  if (authority.mode !== "autonomous") {
    return;
  }
  if (
    !native ||
    !context ||
    idempotencyKey === null ||
    origin.permissionId === null ||
    origin.context.type !== "teammate"
  ) {
    throw connectErrors.create("connect.invalid");
  }
  const { principal, responsibility, generation, trust } = context;
  const digest = await proposalHash({
    principal: principal.id,
    sponsor: principal.sponsor,
    responsibility,
    generation,
    trust,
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
  const newer = await drizzle(env.DB)
    .select()
    .from(autonomousFences)
    .where(
      and(
        eq(autonomousFences.principal, principal.id),
        eq(autonomousFences.responsibility, responsibility),
        gt(autonomousFences.generation, generation)
      )
    )
    .get();
  if (newer) {
    throw connectErrors.create("connect.invalid");
  }
};
