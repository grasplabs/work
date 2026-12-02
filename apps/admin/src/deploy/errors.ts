import "@tanstack/react-start/server-only";
import { CloudflareApiError, isRefusalStatus } from "../cloudflare/api.ts";
import type { StartupLimit } from "../cloudflare/api.ts";
import { ClientDomainUnsetError } from "./client-domain.ts";
import { MissingStoreSecretError } from "./context.ts";

/**
 * Why a deploy stopped, as its `client_deploys` row and audit event record
 * it: a fixed code, never a message or a response body (threat model R17).
 */
export const deployErrorCodes = [
  /** The release isn't imported, or its manifest no longer parses. */
  "release_not_imported",
  /** A blob in R2 is missing, or isn't what the imported manifest says. */
  "release_blob_mismatch",
  /** Two Workers give one database different migrations. */
  "migration_lists_differ",
  /** A D1 database the release binds exists outside the EU. */
  "database_outside_eu",
  /** An R2 bucket the release binds is outside the EU. */
  "bucket_outside_eu",
  /** A D1 migration failed to apply. */
  "d1_migration_failed",
  /** The release names model files but binds no one bucket for them. */
  "model_files_unbound",
  /** The client's models bucket answered other than with a file or "not there". */
  "model_files_unreadable",
  /** Another runner took the client over while the deploy ran: a rollback. */
  "runner_replaced",
  /** The account's script ran a Durable Object migration the release doesn't have. */
  "unknown_migration_tag",
  /** A binding in the manifest names a placeholder the admin doesn't fill. */
  "unknown_placeholder",
  /**
   * The client's sign-in can't be made: its record doesn't parse, or it
   * names an IdP the admin has no app id for.
   */
  "sign_in_incomplete",
  /** A setting, shared secret or var takes a name something else has. */
  "binding_name_taken",
  /** A shared secret takes a name reserved for a derived one. */
  "reserved_secret_name",
  /** A Worker's required secret has no value. */
  "missing_secret",
  /**
   * A secret staff set for the client (src/deploy/sealed-secrets.ts)
   * doesn't open under `CLIENT_KEY`: it is set again before the Worker
   * deploys without it.
   */
  "sealed_secret_unreadable",
  /** The release has a Worker the admin doesn't deploy. */
  "unknown_worker",
  /** The release's Workers bind each other as services in a cycle. */
  "service_binding_cycle",
  /** Core didn't answer its health check as the version this deploy made live. */
  "smoke_check_failed",
  /** The router's map gives the client's hostname to another client. */
  "hostname_taken",
  /** The router's map is at a later secrets generation than this deploy. */
  "generation_behind",
  /** The router's map has an entry for the hostname the router can't read. */
  "router_entry_invalid",
  /** A Worker's static files didn't finish uploading in time (src/hosting/operation.ts). */
  "assets_upload_timed_out",
  /**
   * Cloudflare refused a Worker's upload as its startup went over the CPU
   * time limit (`startupRefusal`).
   */
  "startup_cpu_exceeded",
  /**
   * Cloudflare refused a Worker's upload as its startup went over the
   * memory limit (`startupRefusal`).
   */
  "startup_memory_exceeded",
] as const;

export type DeployErrorCode = (typeof deployErrorCodes)[number];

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
