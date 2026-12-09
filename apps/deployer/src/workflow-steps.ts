/**
 * How the deployer's runs on Workerflow (src/workflow-runs.ts: provisioning,
 * applies and deploys) run their steps: their retry configs,
 * and how a step fails. A failure a retry can fix is retried; any other
 * stops the run at once (`NonRetryableError`, carrying its code). Either
 * way nothing a step returns or throws carries a token or a response body:
 * a run's journal keeps both (threat model R17, CO3).
 */
import { storeSecretMissing } from "@grasp-os/shared/deployer/failure-code";
import { MissingStoreSecretError } from "@grasp-os/shared/deployer/secrets-store";
import {
  inventoryErrorCodes,
  provisionOperationErrorCodes,
} from "@grasp-os/shared/deployer/stop-codes";
import type { WorkflowDelayFunction } from "@grasp-os/workerflow/contracts";
import { NonRetryableError } from "@grasp-os/workerflow/errors";

import { rateLimitBlockMs } from "./cloudflare/api.ts";
import { errorCode, DeployError } from "./deploy/errors.ts";
import { passes, rateLimitedPrefix } from "./failure-kind.ts";
import { InventoryError } from "./hosting/inventory.ts";
import { ProvisionOperationError } from "./hosting/operation.ts";

/** Quick steps: a few API calls or a row. */
export const quickStep = {
  retries: { limit: 3, delay: "10 seconds", backoff: "exponential" },
  timeout: "2 minutes",
} as const;

/** A failure no retry fixes, as the run stops with it: its code, then what we say of it. */
export const stop = (code: string, detail?: string): NonRetryableError =>
  new NonRetryableError(detail === undefined ? code : `${code}: ${detail}`);

/**
 * `error` as a step fails with it, carrying its code and our own words,
 * never a response body: retried when what it was passes
 * (`passes`, src/failure-kind.ts), and otherwise a
 * `NonRetryableError` that stops the run at once. Its code is a deploy's,
 * `cloudflare_<status>_<codes>`, a secret missing from Secrets Store, the
 * admin's own database busy (`d1_overloaded`), or, for an error with no
 * code, our own message, retried as it is, or only the name of an error
 * we didn't throw (a parse error can quote what it parsed), retried too.
 */
export const asStepError = (error: unknown): Error => {
  if (error instanceof NonRetryableError) {
    return error;
  }
  const code = errorCode(error);
  if (code === "unexpected") {
    return new Error(
      error instanceof Error && error.name === "Error"
        ? error.message
        : `unexpected: ${error instanceof Error ? error.name : typeof error}`
    );
  }
  const said =
    error instanceof DeployError || error instanceof MissingStoreSecretError
      ? error.message
      : undefined;
  if (passes(code)) {
    return new Error(said === undefined ? code : `${code}: ${said}`);
  }
  return stop(
    error instanceof MissingStoreSecretError ? storeSecretMissing : code,
    said
  );
};

/**
 * A failure of the client's operation as a step fails with it, by the one
 * rule (`passes`, src/failure-kind.ts): the operation's and the
 * inventory's own codes too, with their own words. One that may pass (a
 * core still starting, a binding not answering yet) is retried, resuming
 * the operation; any other stops the run at once, for staff to act on.
 */
export const asOperationStepError = (error: unknown): Error => {
  if (
    !(error instanceof ProvisionOperationError) &&
    !(error instanceof InventoryError)
  ) {
    return asStepError(error);
  }
  return passes(error.code)
    ? new Error(`${error.code}: ${error.message}`)
    : stop(error.code, error.message);
};

/** The codes a run stops with at once: the operation's and the inventory's own that don't pass (`asOperationStepError`). */
const runStops: ReadonlySet<string> = new Set(
  [...provisionOperationErrorCodes, ...inventoryErrorCodes].filter(
    (code) => !passes(code)
  )
);

/**
 * Whether a try of a step that runs a client's operation (provisioning
 * it, or applying its settings) finds the operation ended already by an
 * earlier try of the same run, `runId`, whose end the engine didn't keep:
 * as when a deploy of the deployer resets the run's object right after the
 * step ended, and the engine runs the step again. Done: true, and the try
 * succeeds at once. Failed with a code that stops a run at once
 * (`runStops`): it throws that again, running nothing. Otherwise false,
 * and the try goes on.
 */
export const endedEarlier = (
  operation:
    | { status: string; runId: string | null; error: string | null }
    | undefined,
  runId: string
): boolean => {
  if (operation?.runId !== runId) {
    return false;
  }
  if (
    operation.status === "failed" &&
    operation.error !== null &&
    runStops.has(operation.error)
  ) {
    throw stop(operation.error);
  }
  return operation.status === "done";
};

/** `task` as a step runs it, its failures as `asStepError` makes them. */
export const guarded =
  <T, Args extends unknown[]>(task: (...args: Args) => Promise<T>) =>
  async (...args: Args): Promise<T> => {
    try {
      return await task(...args);
    } catch (error) {
      throw asStepError(error);
    }
  };

/**
 * The error's class a step failure's message comes back to the run with
 * (`NonRetryableError: <code>: ...`), left off what's recorded.
 */
const errorNamePrefix = /^\w*Error: /u;

/** What a run records of the failure that stopped it: its code and our words. */
export const stopReason = (error: unknown): string =>
  error instanceof Error
    ? error.message.replace(errorNamePrefix, "")
    : "unexpected";

/** Whether a step failed for a 429: its code, as `asStepError` leaves it. */
const isRateLimitedStep = (error: Error): boolean =>
  stopReason(error).startsWith(rateLimitedPrefix);

/**
 * The wait before a step's retry: past a 429's block, Cloudflare's five
 * minutes, so the retry isn't refused again and doesn't extend the block
 * on the stage's one deployer token; otherwise `baseMs`, doubling with
 * each failure. With a constant backoff, this is the wait.
 */
export const retryDelay =
  (baseMs: number): WorkflowDelayFunction =>
  ({ ctx, error }) =>
    isRateLimitedStep(error)
      ? rateLimitBlockMs
      : baseMs * 2 ** ctx.failedAttempts;

/**
 * The step that runs a client's operation for applying its settings
 * (src/clients/apply.ts) or provisioning it (src/hosting/workflow.ts):
 * uploads, migrations and a smoke check of up to about 2 minutes. A retry
 * resumes the same operation, so it's retried less often, and later:
 * 1 minute, then 2, or past a 429's block (`retryDelay`). Its timeout is
 * the longest a Workerflow attempt runs (its 14-minute handler budget).
 * An attempt that runs out goes on beside its retry, so each attempt
 * takes the client for itself first (src/runners.ts, `takeAttempt`), and
 * one that timed out acts no more.
 */
export const deployStepConfig = {
  retries: { limit: 2, delay: retryDelay(60_000), backoff: "constant" },
  timeout: "14 minutes",
} as const;
