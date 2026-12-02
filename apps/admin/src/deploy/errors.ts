import "@tanstack/react-start/server-only";
import type { DeployErrorCode } from "@grasp-os/shared/deployer/stop-codes";

import { CloudflareApiError, isRefusalStatus } from "../cloudflare/api.ts";
import type { StartupLimit } from "../cloudflare/api.ts";
import { ClientDomainUnsetError } from "./client-domain.ts";
import { MissingStoreSecretError } from "./context.ts";

/** A deploy step that stopped, with the code the deploy records. */
export class DeployError extends Error {
  readonly code: DeployErrorCode;

  constructor(code: DeployErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "DeployError";
    this.code = code;
  }
}

/** The code of a refusal over each startup limit. */
const startupCodes = {
  cpu: "startup_cpu_exceeded",
  memory: "startup_memory_exceeded",
} as const satisfies Record<StartupLimit, DeployErrorCode>;

/**
 * `error`, Cloudflare refusing a Worker's upload as its startup went over
 * a limit, as the deploy fails with it: that limit's code, which a retry
 * may get past, as Cloudflare's measure of one Worker's startup varies
 * from upload to upload (staging's core: 315 to 467 ms, its limit 1 s,
 * and refused about one upload in 25, December 2026). Undefined for any
 * other error, a Worker whose code throws as it loads among them.
 */
export const startupRefusal = (error: unknown): DeployError | undefined =>
  error instanceof CloudflareApiError && error.startupLimit !== undefined
    ? new DeployError(
        startupCodes[error.startupLimit],
        `Cloudflare refused the Worker as its startup went over the ${error.startupLimit} limit`,
        { cause: error }
      )
    : undefined;

/** What a secret missing from Secrets Store is recorded as, before its name. */
export const storeSecretMissing = "store_secret_missing";

/**
 * What D1 says when a database took on more than it can for a moment, as
 * its error's message starts, or a query's error wrapping it does
 * (`D1_ERROR: `), reached as the cause of Drizzle's.
 */
const d1Overloaded = /^(?:D1_ERROR: )?D1 DB is overloaded\b/u;

/** Whether `error`, or one it was caused by, is the admin's D1 database overloaded. */
const isD1Overloaded = (error: unknown): boolean => {
  for (let at = error; at instanceof Error; at = at.cause) {
    if (d1Overloaded.test(at.message)) {
      return true;
    }
  }
  return false;
};

/**
 * A failure as the admin records it: a code, never a message. A step's own
 * failure has its `DeployError` code; a secret missing from Secrets Store
 * is `store_secret_missing: <its name>`, no client domain
 * `client_domain_unset`; the API's is `cloudflare_<status>`
 * and its error codes; the admin's own database busy for a moment is
 * `d1_overloaded`; anything else is `unexpected`.
 */
export const errorCode = (error: unknown): string => {
  if (error instanceof DeployError) {
    return error.code;
  }
  if (error instanceof MissingStoreSecretError) {
    return `${storeSecretMissing}: ${error.secret}`;
  }
  if (error instanceof ClientDomainUnsetError) {
    return "client_domain_unset";
  }
  if (error instanceof CloudflareApiError) {
    return ["cloudflare", error.status, ...error.codes].join("_");
  }
  return isD1Overloaded(error) ? "d1_overloaded" : "unexpected";
};

/** A Cloudflare failure as `errorCode` records it: its status, then its codes. */
const cloudflareCode = /^cloudflare_(?<status>\d{3})_\d/u;
const startupCodeSet: ReadonlySet<string> = new Set(
  Object.values(startupCodes)
);

/**
 * Whether a failure recorded as `code` (`errorCode`) is Cloudflare
 * refusing a call outright, so it ran nothing of it: a refusal with codes
 * of its own (`isRefusedOutright`, as its recorded status and codes say),
 * or a Worker over a startup limit (`startupRefusal`).
 */
export const ranNothing = (code: string): boolean => {
  const status = cloudflareCode.exec(code)?.groups?.status;
  return (
    (status !== undefined && isRefusalStatus(Number(status))) ||
    startupCodeSet.has(code)
  );
};
