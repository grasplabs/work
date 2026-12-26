/**
 * How an operation that stopped is recorded: a code, and its own words
 * only where they hold none of the client's.
 */
import { log } from "@grasp-os/shared/log";
import { and, eq } from "drizzle-orm";

import { safeText } from "../../alerts/alert.ts";
import { actIfChanged } from "../../db/act.ts";
import type { AdminDatabase } from "../../db/act.ts";
import { clientProvisions } from "../../db/schema.ts";
import { errorCode } from "../../deploy/errors.ts";
import { stillHolds } from "../../runners.ts";
import type { HeldClient } from "../../runners.ts";
import type { Loaded } from "./run.ts";
import {
  operationErrorCode,
  provisionOf,
  ProvisionOperationError,
} from "./state.ts";
import type { ProvisionStep } from "./state.ts";

/**
 * The waits before trying again to record how an operation failed, while
 * the deployer's database is too busy for a moment (`d1_overloaded`): a
 * failure left unrecorded reads as an attempt lost.
 */
const recordRetriesMs = [250, 1000];

/**
 * Whether a stop recorded as `code` keeps its own words (`errorDetail`):
 * only a private binding that didn't answer, named in words built from
 * the release's own signed manifest alone. No other stop's are kept,
 * since they may quote what a client's Worker or a provider answered.
 */
const keepsWords = (code: string): boolean =>
  code === "probe_binding_unanswered";

/** A stop's own words, where it keeps them (`keepsWords`); null for any other. */
export const detailOf = (error: unknown): string | null =>
  error instanceof ProvisionOperationError && keepsWords(error.code)
    ? safeText(error.message)
    : null;

/**
 * The own words (`detailOf`) a step's stop reason carries, as a run reads
 * it back (`code: words`, src/workflow-steps.ts `stopReason`): what a run
 * keeps of why its step failed, whatever the operation records after.
 */
export const detailOfReason = (reason: string): string | null => {
  const at = reason.indexOf(": ");
  return at !== -1 && keepsWords(reason.slice(0, at))
    ? safeText(reason.slice(at + 2))
    : null;
};

/**
 * Records that the operation failed in `step` with `code`, while the
 * runner holds the client: one that lost it records nothing, so the
 * runner that holds it now keeps the record. Tried again while the
 * database is too busy (`recordRetriesMs`); a failure to record it after
 * that is logged, not thrown.
 */
export const recordFailure = async (
  db: AdminDatabase,
  { operation, held }: Pick<Loaded, "operation" | "held">,
  step: ProvisionStep,
  code: string,
  detail: string | null = null
): Promise<void> => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- tried in turn
      await actIfChanged(
        db,
        "system",
        db
          .update(clientProvisions)
          .set({
            status: "failed",
            error: code,
            errorDetail: detail,
            updatedAt: new Date(),
          })
          .where(and(eq(clientProvisions.id, operation.id), stillHolds(held))),
        {
          action: "provision.fail",
          clientId: held.clientId,
          target: operation.releaseId,
          detail: {
            operation: operation.id,
            run: held.runId,
            step,
            error: code,
          },
        }
      );
      return;
    } catch (recordError) {
      const wait = recordRetriesMs[attempt];
      if (wait === undefined || errorCode(recordError) !== "d1_overloaded") {
        log.error("provision.fail_unrecorded", {
          operation: operation.id,
          error: operationErrorCode(recordError),
        });
        return;
      }
      // oxlint-disable-next-line no-await-in-loop -- waits between tries
      await scheduler.wait(wait);
    }
  }
};

/**
 * Records client `held.clientId`'s operation failed with `code` at its
 * first step, audited, when runner `held` stopped before it could run it:
 * what it works with couldn't be read (a secret missing from Secrets
 * Store, no client domain). Only while that attempt of the runner
 * (`held.attempt`, taken first) still holds the client and the operation
 * is running: never over another runner's, nor a retry's that took the
 * client over, nor what a run recorded. Staff then read why on its Setup, rather than an
 * operation left running by a run that's gone.
 */
export const recordUnstarted = async (
  db: AdminDatabase,
  held: HeldClient,
  code: string
): Promise<void> => {
  const operation = await provisionOf(db, held.clientId);
  if (operation?.status !== "running") {
    return;
  }
  log.error("provision.failed", {
    operation: operation.id,
    clientId: held.clientId,
    step: "validated",
    error: code,
  });
  await recordFailure(db, { operation, held }, "validated", code);
};
