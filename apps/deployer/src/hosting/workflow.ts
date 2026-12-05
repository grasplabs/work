/**
 * Provisioning a placed client, as a workflow (src/workflow-runs.ts): each
 * run is one attempt, claimed in D1 first (src/runners.ts), and every attempt
 * runs the client's one operation (src/hosting/operation.ts), which
 * resumes from what earlier attempts did. Staff start it, or start it
 * again after it stopped, with `provisionPlacedClient`: the same call
 * either way, since a retry resumes the operation rather than start
 * another.
 *
 * Parameters and step results are identifiers only: the run's journal
 * keeps them (threat model R17). A run that takes an offboarded client
 * back and doesn't complete stops it again, as its rollback.
 */
import type { WorkflowDefinition } from "@grasp-os/workerflow/contracts";

import { adminDatabase } from "../db/act.ts";
import type { Actor } from "../db/act.ts";
import { deployContext } from "../deploy/context.ts";
import type { DeployContext } from "../deploy/context.ts";
import { errorCode } from "../deploy/errors.ts";
import { takeAttempt } from "../runners.ts";
import {
  asOperationStepError,
  deployStepConfig,
  endedEarlier,
  guarded,
} from "../workflow-steps.ts";
import { provisionPlacedParamsSchema, startAttempt } from "./attempts.ts";
import { stopTakeBack } from "./offboarding.ts";
import {
  ProvisionOperationError,
  provisionOf,
  recordUnstarted,
  runClientProvision,
  startClientProvision,
} from "./operation.ts";

/**
 * An attempt: the client's operation, run as one step. Each try of the
 * step takes the client for itself first (`takeAttempt`): one that timed
 * out goes on beside its retry, and from then on every check and write
 * of it is refused. A try that finds the operation done by this run
 * already succeeds at once: an earlier try finished it, and released the
 * client, but its result was lost before the engine kept it; one that
 * finds it failed for good by this run stops with that again
 * (`endedEarlier`).
 */
export const provisionPlacedClientRun = (env: Env): WorkflowDefinition => ({
  run: async (event, step): Promise<void> => {
    const { clientId, takeBack } = provisionPlacedParamsSchema.parse(
      event.payload
    );
    await step.do(
      "provision",
      deployStepConfig,
      async ({ attempt, idempotencyKey }) => {
        const held = {
          clientId,
          runId: event.instanceId,
          attempt,
          attemptKey: idempotencyKey,
        };
        const db = adminDatabase(env.DB);
        let context: DeployContext;
        try {
          if (endedEarlier(await provisionOf(db, clientId), held.runId)) {
            return;
          }
          // Taken before anything else is read: from here only this
          // attempt writes, its failure to read its context included.
          if (!(await takeAttempt(db, held))) {
            throw new ProvisionOperationError(
              "runner_replaced",
              `${held.runId} no longer holds ${clientId} for attempt ${attempt}`
            );
          }
        } catch (error) {
          throw asOperationStepError(error);
        }
        try {
          context = await deployContext(env);
        } catch (error) {
          // Recorded on the operation, for staff to read on its Setup, as
          // this attempt alone: never over a retry that took it over.
          await recordUnstarted(db, held, errorCode(error));
          throw asOperationStepError(error);
        }
        try {
          await runClientProvision(context, held);
        } catch (error) {
          throw asOperationStepError(error);
        }
      },
      // A take-back that doesn't complete is stopped again, whatever it got
      // to: as stopped as it began (src/hosting/offboarding.ts).
      takeBack === true
        ? {
            rollback: guarded(async ({ attempt, idempotencyKey }) => {
              await stopTakeBack(env, {
                clientId,
                runId: event.instanceId,
                attempt,
                attemptKey: idempotencyKey,
                // The run's next step: the provisioning's attempts act no more.
                step: 1,
              });
            }),
            rollbackConfig: deployStepConfig,
          }
        : undefined
    );
  },
});

/**
 * Starts provisioning placed client `clientId` with release `releaseId`,
 * as `staff`, or resumes its operation: records the operation (or finds
 * it, switched to `releaseId` while nothing of it is live: a live
 * client's is refused, `operation_release_changed`),
 * claims the client for a new attempt in place of its current runner once
 * that has ended, and starts the attempt. Refused (`already_running`)
 * while another runner is still going, and when another claim got there
 * first. Returns the attempt's id.
 */
export const provisionPlacedClient = async (
  env: Env,
  staff: Actor,
  clientId: string,
  releaseId: string
): Promise<string> =>
  await startAttempt(
    env,
    staff,
    clientId,
    { action: "client.provision_placed", target: releaseId },
    async (held) => {
      await startClientProvision(
        adminDatabase(env.DB),
        env.RELEASES,
        staff,
        held,
        releaseId
      );
    }
  );
