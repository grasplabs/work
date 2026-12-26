/**
 * Applying a client's settings now, without waiting for its next release: its
 * operation run again for the release it runs (src/hosting/operation.ts),
 * so its core gets its sign-in and settings, and a rotation of its
 * secrets that waits goes live. Staff start it from the client's page.
 *
 * It's a runner like the others (src/runners.ts): it claims the client
 * with the same conditional write, audited (`client.apply_settings`), so
 * it never runs beside a deploy or provisioning, and its
 * workflow (`applyClient`, on Workerflow: src/workflow-runs.ts) runs the
 * operation as that runner and releases the client when it's done,
 * whether it worked or not.
 */
import type { Staff } from "@grasp-os/shared/access-token";
import { coreConfigShape } from "@grasp-os/shared/deployment-config";
import { log } from "@grasp-os/shared/log";
import type { WorkflowDefinition } from "@grasp-os/workerflow/contracts";
import { z } from "zod";

import { adminDatabase } from "../db/act.ts";
import type { AdminDatabase } from "../db/act.ts";
import { deployContext } from "../deploy/context.ts";
import type { DeployContext } from "../deploy/context.ts";
import { errorCode } from "../deploy/errors.ts";
import { importedManifest } from "../deploy/release.ts";
import { InventoryError } from "../hosting/inventory.ts";
import { runClientProvision } from "../hosting/operation.ts";
import { recordUnstarted } from "../hosting/operation/failure.ts";
import { startClientRelease } from "../hosting/operation/start.ts";
import {
  ProvisionOperationError,
  provisionOf,
} from "../hosting/operation/state.ts";
import { oneRelease, targetClient } from "../rollout/targets.ts";
import {
  claimRun,
  currentRun,
  hasEnded,
  releaseRun,
  takeAttempt,
} from "../runners.ts";
import { adminWorkflow, adminWorkflows } from "../workflow-runs.ts";
import {
  asOperationStepError,
  endedEarlier,
  guarded,
  quickStep,
  stop,
  stopReason,
  deployStepConfig,
} from "../workflow-steps.ts";
import { SettingsError } from "./settings.ts";

/**
 * What an apply's run is started with: identifiers only, the client and
 * the staff member who asked for it.
 */
const applyParamsSchema = z.object({
  clientId: z.string(),
  startedBy: z.object({ email: z.string() }),
});
export type ApplyParams = z.infer<typeof applyParamsSchema>;

/** A new apply run's instance id. */
const newApplyId = (): string =>
  `apply-${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;

/** Releases client `clientId` from runner `runId`, logging a failure to. */
const releaseQuietly = async (
  db: AdminDatabase,
  clientId: string,
  runId: string
): Promise<void> => {
  try {
    await releaseRun(db, { clientId, runId });
  } catch (error) {
    log.error("apply.release_failed", { clientId, error: errorCode(error) });
  }
};

/**
 * Starts applying client `clientId`'s settings, as `staff`, and returns
 * its run's id. Refused for a client the admin doesn't have
 * (`unknown_client`), one that isn't active (`not_active`), one whose
 * Workers don't run one release (`nothing_deployed`), one whose release
 * reads another shape of the config than the deployer writes
 * (`release_older_than_config`, `admin_older_than_release`), and while
 * another runner has it (`client_busy`).
 *
 * The release checked here only decides whether to start: the run reads
 * the release it deploys again once it holds the client, so a deploy
 * that lands before the claim is the release it deploys.
 */
export const applySettings = async (
  env: Env,
  staff: Staff,
  clientId: string
): Promise<string> => {
  const db = adminDatabase(env.DB);
  const client = await targetClient(db, clientId);
  if (client === undefined) {
    throw new SettingsError("unknown_client", `No client ${clientId}`);
  }
  if (client.status !== "active") {
    throw new SettingsError("not_active", `${clientId} isn't active`);
  }
  const running = oneRelease(client.workers);
  if (running === null) {
    throw new SettingsError(
      "nothing_deployed",
      `${clientId}'s Workers don't run one release`
    );
  }
  // Refused here, where staff read it, rather than in the run: a release
  // that can't parse the config it would be sent
  // (src/hosting/operation/start.ts refuses it again, as every operation does).
  const manifest = await importedManifest(db, env.RELEASES, running);
  const reads = manifest?.coreConfigShape;
  if (reads !== undefined && reads < coreConfigShape) {
    throw new SettingsError(
      "release_older_than_config",
      `${clientId} runs ${running}, whose core reads an older config`
    );
  }
  if (reads !== undefined && reads > coreConfigShape) {
    throw new SettingsError(
      "admin_older_than_release",
      `${clientId} runs ${running}, whose core reads a newer config`
    );
  }
  const busy = new SettingsError(
    "client_busy",
    `${clientId} has another runner`
  );
  const run = await currentRun(env, clientId);
  if (run !== null && !hasEnded(run.status)) {
    throw busy;
  }
  const runId = await claimRun(
    db,
    staff,
    clientId,
    run?.runId ?? null,
    { action: "client.apply_settings", clientId },
    { kind: "apply", runId: newApplyId() }
  );
  if (runId === undefined) {
    throw busy;
  }
  const params: ApplyParams = {
    clientId,
    startedBy: { email: staff.email },
  };
  try {
    await adminWorkflow<ApplyParams>(env, adminWorkflows.applyClient).create({
      id: runId,
      params,
    });
  } catch (error) {
    // Its run never started: the client is free again, the error stands.
    await releaseQuietly(db, clientId, runId);
    throw error;
  }
  return runId;
};

/**
 * Applies a client's settings: runs its operation again for the release it
 * runs, as the client's runner (`startClientRelease`, `again`), then
 * releases the client, whether it worked or not. The release is read in
 * the run, which holds the client: no other runner changes it after.
 */
export const applyClient = (env: Env): WorkflowDefinition => ({
  run: async (event, step): Promise<void> => {
    const { clientId, startedBy } = applyParamsSchema.parse(event.payload);
    const db = adminDatabase(env.DB);
    try {
      await step.do(
        "start",
        quickStep,
        guarded(async () => {
          const client = await targetClient(db, clientId);
          const releaseId =
            client === undefined ? null : oneRelease(client.workers);
          if (client === undefined || releaseId === null) {
            throw stop(
              "nothing_deployed",
              `${clientId}'s Workers don't run one release`
            );
          }
          // As the client's runner, which claimed it before this run began.
          // A refusal (a release whose core can't parse the config it would
          // be sent, among others) stops the run at once, with its code.
          try {
            await startClientRelease(
              db,
              env.RELEASES,
              startedBy,
              { clientId, runId: event.instanceId },
              {
                releaseId,
                again: true,
                // New secrets go with it when a rotation waits too.
                what: client.rotationPending
                  ? "settings_and_secrets"
                  : "settings",
              }
            );
          } catch (error) {
            throw asOperationStepError(error);
          }
        })
      );
      await step.do(
        "deploy",
        deployStepConfig,
        guarded(async ({ attempt, idempotencyKey }) => {
          // As the client's runner, this attempt of it alone: a try that
          // timed out goes on beside its retry, and once the retry takes
          // the client every check and write of the older one is refused
          // (`takeAttempt`). It stops too if another runner takes it.
          const held = {
            clientId,
            runId: event.instanceId,
            attempt,
            attemptKey: idempotencyKey,
          };
          // An earlier try ended the operation, but its result was lost
          // before the engine kept it (`endedEarlier`).
          if (endedEarlier(await provisionOf(db, clientId), held.runId)) {
            return;
          }
          // Taken before anything else is read: from here only this
          // attempt writes, its failure to read its context included.
          if (!(await takeAttempt(db, held))) {
            throw stop(
              "runner_replaced",
              `${held.runId} no longer holds ${clientId} for attempt ${attempt}`
            );
          }
          let context: DeployContext;
          try {
            context = await deployContext(env);
          } catch (error) {
            // Recorded on the operation, for staff to read on its Setup, as
            // this attempt alone: never over a retry that took it over.
            await recordUnstarted(db, held, errorCode(error));
            throw error;
          }
          try {
            await runClientProvision(context, held);
          } catch (error) {
            if (
              error instanceof ProvisionOperationError ||
              error instanceof InventoryError
            ) {
              throw stop(error.code, error.message);
            }
            throw error;
          }
        })
      );
    } catch (error) {
      await step.do("release after failing", quickStep, async () => {
        log.warn("apply.stopped", { clientId, error: stopReason(error) });
        await releaseQuietly(db, clientId, event.instanceId);
      });
      throw error;
    }
    await step.do("release", quickStep, async () => {
      await releaseRun(db, { clientId, runId: event.instanceId });
    });
  },
});
