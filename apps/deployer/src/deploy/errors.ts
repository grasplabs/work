import { ClientDomainUnsetError } from "@grasp-os/shared/deployer/client-domain";
import { failureCode } from "@grasp-os/shared/deployer/failure-code";
import type { DeployErrorCode } from "@grasp-os/shared/deployer/stop-codes";

import { CloudflareApiError, isRefusalStatus } from "../cloudflare/api.ts";
import type { StartupLimit } from "../cloudflare/api.ts";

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

/**
 * A failure as the deployer records it: a code, never a message. A step's own
 * failure has its `DeployError` code; no client domain is
 * `client_domain_unset`; the API's is `cloudflare_<status>` and its error
 * codes; anything else as any failure (`@grasp-os/shared/deployer/failure-code`).
 */
export const errorCode = (error: unknown): string => {
  if (error instanceof DeployError) {
    return error.code;
  }
  if (error instanceof ClientDomainUnsetError) {
    return "client_domain_unset";
  }
  if (error instanceof CloudflareApiError) {
    return ["cloudflare", error.status, ...error.codes].join("_");
  }
  return failureCode(error);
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
