/**
 * Starting a placed client's provisioning attempt (src/hosting/workflow.ts
 * runs it): claimed first, then the operation started under the claim,
 * then the attempt's run. What provisioning, a retry and taking an
 * offboarded client back (src/hosting/offboarding.ts) all start.
 */
import { z } from "zod";

import { adminDatabase } from "../db/act.ts";
import type { Actor } from "../db/act.ts";
import { ProvisionError } from "../provision/errors.ts";
import { claimRun, currentRun, hasEnded, releaseRun } from "../runners.ts";
import type { HeldClient } from "../runners.ts";
import { adminWorkflow, adminWorkflows } from "../workflow-runs.ts";

/**
 * What an attempt is started with: its client, and whether it takes the
 * client back from offboarded (src/hosting/offboarding.ts), which its
 * rollback stops again should it not complete.
 */
export const provisionPlacedParamsSchema = z.object({
  clientId: z.string(),
  takeBack: z.literal(true).optional(),
});
type ProvisionPlacedParams = z.infer<typeof provisionPlacedParamsSchema>;

/** The attempts' runs. */
const provisionAttempts = (
  env: Pick<Env, "ADMIN_RUNS" | "DURABLE_OBJECT_JURISDICTION">
) =>
  adminWorkflow<ProvisionPlacedParams>(
    env,
    adminWorkflows.provisionPlacedClient
  );

/** A new attempt's instance id: the client's, and a random part of its own. */
const newAttemptId = (clientId: string): string =>
  `${clientId}-p${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;

/**
 * Claims client `clientId` for a new attempt in place of its current
 * runner once that has ended, recording `event`, then, holding it, starts
 * the operation (`start`, every write of which is conditional on the
 * claim) and the attempt that runs it. The claim comes first: a start
 * that doesn't win it changes nothing, so it never rewrites the operation
 * another attempt runs. A start refused once claimed gives the claim
 * back. Refused (`already_running`) while another runner is still going,
 * and when another claim got there first. Returns the attempt's id. With
 * `takeBack`, the attempt takes an offboarded client back.
 */
export const startAttempt = async (
  env: Env,
  staff: Actor,
  clientId: string,
  event: { action: string; target: string },
  start: (held: HeldClient) => Promise<void>,
  { takeBack = false }: { takeBack?: boolean } = {}
): Promise<string> => {
  const db = adminDatabase(env.DB);
  const running = new ProvisionError(
    "already_running",
    `Client ${clientId} is being worked on already`
  );
  const run = await currentRun(env, clientId);
  if (run !== null && !hasEnded(run.status)) {
    throw running;
  }
  const runId = await claimRun(
    db,
    staff,
    clientId,
    run?.runId ?? null,
    {
      ...event,
      clientId,
      ...(run === null ? {} : { detail: { replaces: run.runId } }),
    },
    { kind: "provision_placed", runId: newAttemptId(clientId) }
  );
  if (runId === undefined) {
    throw running;
  }
  try {
    await start({ clientId, runId });
    await provisionAttempts(env).create({
      id: runId,
      params: takeBack ? { clientId, takeBack: true } : { clientId },
    });
  } catch (error) {
    // Nothing runs for it: the client is free for the next start.
    await releaseRun(db, clientId, runId);
    throw error;
  }
  return runId;
};
