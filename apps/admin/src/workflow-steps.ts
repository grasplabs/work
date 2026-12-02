/**
 * How the admin's runs on Workerflow (src/workflow-runs.ts: provisioning,
 * applies and deploys) run their steps: their retry configs,
 * and how a step fails. A failure a retry can fix is retried; any other
 * stops the run at once (`NonRetryableError`, carrying its code). Either
 * way nothing a step returns or throws carries a token or a response body:
 * a run's journal keeps both (threat model R17, CO3).
 */
import "@tanstack/react-start/server-only";
import type { WorkflowDelayFunction } from "@grasp-os/workerflow/contracts";
import { NonRetryableError } from "@grasp-os/workerflow/errors";

import {
  CloudflareApiError,
  isRefused,
  rateLimitBlockMs,
} from "./cloudflare/api.ts";
import { MissingStoreSecretError } from "./deploy/context.ts";
import { errorCode, DeployError } from "./deploy/errors.ts";
import type { DeployErrorCode } from "./deploy/errors.ts";
import { InventoryError, inventoryErrorCodes } from "./hosting/inventory.ts";
import {
  ProvisionOperationError,
  provisionOperationErrorCodes,
} from "./hosting/operation.ts";
import { rateLimitedPrefix } from "./rollout/plan.ts";

/** Quick steps: a few API calls or a row. */
export const quickStep = {
  retries: { limit: 3, delay: "10 seconds", backoff: "exponential" },
  timeout: "2 minutes",
} as const;

/**
 * Deploy failures a retry can fix: a new version still starting, a name
 * race, a flaky query, static files part uploaded, a Worker's startup
 * measured over Cloudflare's limit.
 */
const retryableDeployCodes: ReadonlySet<DeployErrorCode> = new Set([
  "smoke_check_failed",
  "d1_migration_failed",
  "assets_upload_timed_out",
  "startup_cpu_exceeded",
  "startup_memory_exceeded",
]);

/** A failure no retry fixes, as the run stops with it: its code, then what we say of it. */
export const stop = (code: string, detail?: string): NonRetryableError =>
  new NonRetryableError(detail === undefined ? code : `${code}: ${detail}`);

/**
 * `error` as a step fails with it, carrying its code and our own words,
 * never a response body. One a retry can't fix is a `NonRetryableError`:
 * every deploy failure but the few a retry can fix, a secret missing from
 * Secrets Store, and any API refusal but a timeout or a rate limit
 * (`isRefused`). Anything else is retried, as an `Error` saying what it
 * was: a deploy code, `cloudflare_<status>_<codes>`, our own message, or
 * only the name of an error we didn't throw (a parse error can quote what
 * it parsed).
 */
export const asStepError = (error: unknown): Error => {
  if (error instanceof NonRetryableError) {
    return error;
  }
  if (error instanceof DeployError) {
    return retryableDeployCodes.has(error.code)
      ? new Error(`${error.code}: ${error.message}`)
      : stop(error.code, error.message);
  }
  if (error instanceof MissingStoreSecretError) {
    return stop("store_secret_missing", error.message);
  }
  if (isRefused(error)) {
    return stop(errorCode(error));
  }
  if (error instanceof CloudflareApiError) {
    return new Error(errorCode(error));
  }
  if (error instanceof Error && error.name === "Error") {
    return new Error(error.message);
  }
  return new Error(
    `unexpected: ${error instanceof Error ? error.name : typeof error}`
  );
};

/**
 * A failure of the client's operation as a step fails with it: the
 * operation's and the inventory's own codes stop the run at once, for
 * staff to act on; anything else as any step's (`asStepError`), so a smoke
 * check still starting or an API that didn't answer is retried, resuming
 * the operation.
 */
export const asOperationStepError = (error: unknown): Error =>
  error instanceof ProvisionOperationError || error instanceof InventoryError
    ? stop(error.code, error.message)
    : asStepError(error);

/** The codes a run stops with at once: the operation's and the inventory's own (`asOperationStepError`). */
const runStops: ReadonlySet<string> = new Set([
  ...provisionOperationErrorCodes,
  ...inventoryErrorCodes,
]);

/**
 * Whether a try of a step that runs a client's operation (provisioning
 * it, or applying its settings) finds the operation ended already by an
 * earlier try of the same run, `runId`, whose end the engine didn't keep:
 * as when a deploy of the admin resets the run's object right after the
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
