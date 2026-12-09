/**
 * What a failure needs, by the code it's recorded with: the one rule
 * every part of the deployer goes by, so none tells a failure apart
 * differently from another.
 *
 * - `platform`: the platform's own, passing, and never the release's
 *   doing (Cloudflare's rate limit, a run the engine couldn't create, the
 *   deployer's own database busy for a moment).
 * - `elsewhere`: the platform's own too, but what it waits for is outside
 *   the run, so trying again within it buys nothing: another runner that
 *   took the client over and owns the work now, or the deployer's own
 *   update to a release's config shape.
 * - `transient`: something that may pass, though the release may be why
 *   (Cloudflare's lag, a 5xx or a timeout, a run that ended or is gone, a
 *   core not answering yet, an error nothing expected).
 * - `release`: the release can't go there, until its channel moves on.
 * - `person`: a person must look first (a policy or hosting check that
 *   didn't hold, the deployer's own setup, a resource someone else has).
 *
 * `platform` and `transient` pass (`passes`): a step tries them again,
 * backing off, within its retries (src/workflow-steps.ts), an operation's
 * own codes too; the others stop a run at once. The reconciler resumes
 * the passing ones and `elsewhere`, backing off (src/hosting/reconcile.ts).
 * Only the platform's own, `platform` and `elsewhere`, never count toward
 * halting a rollout (`isPlatformsOwn`; src/rollout/plan.ts).
 */
import type {
  DeployErrorCode,
  InventoryErrorCode,
  ProvisionOperationErrorCode,
} from "@grasp-os/shared/deployer/stop-codes";

export type FailureKind =
  | "platform"
  | "elsewhere"
  | "transient"
  | "release"
  | "person";

/** Every fixed code an operation, its inventory or a deploy stops with, and what it needs. */
const fixedKinds = {
  // The operation's own.
  client_unknown: "person",
  release_not_imported: "release",
  operation_release_changed: "release",
  unknown_worker: "release",
  wfp_binding_unqualified: "release",
  destination_other_stage: "person",
  stage_unset: "person",
  wfp_schedule_unqualified: "release",
  upload_unobserved: "transient",
  probe_unqualified: "person",
  // What core's probe finds just after an upload. Momentary then, so
  // tried again: a new version not answering yet, another version or
  // release still answering (an isolate of one before, which the probe
  // also waits out within its window: src/hosting/operation.ts, `probe`),
  // a binding or a clock not ready yet (a Durable Object or connect still
  // starting), its static files still on their way.
  probe_unanswered: "transient",
  probe_version_changed: "transient",
  probe_release_mismatch: "transient",
  probe_binding_unanswered: "transient",
  probe_clock_unarmed: "transient",
  probe_assets_not_ready: "transient",
  // Never healed by waiting, so the probe stops on it at once: another
  // client's config, or a version that doesn't name itself; a database
  // whose migrations didn't land.
  probe_identity_mismatch: "person",
  probe_schema_mismatch: "person",
  snapshot_unavailable: "transient",
  phase_out_of_order: "transient",
  probe_starts_open: "release",
  runner_replaced: "elsewhere",
  operation_gone: "transient",
  client_not_active: "person",
  operation_running: "transient",
  nothing_to_roll_back: "person",
  rollback_past_migration: "person",
  release_behind_migration: "release",
  rollback_past_chat_storage: "person",
  release_behind_chat_storage: "release",
  // Needs a deploy of a current release: a channel's next rollout gives one
  // to an organization that follows it; a pinned one needs a person.
  release_older_than_config: "person",
  // Passes once the deployer is updated to the release's shape, by itself:
  // the platform's own, never the release's doing, and not within a run.
  admin_older_than_release: "elsewhere",
  restore_refused: "person",
  restore_failed: "person",
  attempt_lost: "transient",
  // The inventory's.
  destination_unknown: "person",
  placement_changed: "person",
  not_placed: "transient",
  bucket_jurisdiction: "release",
  unsupported_durable_object_migration: "release",
  resource_conflict: "person",
  resource_missing: "transient",
  foreign_resource: "person",
  unsupported_binding: "release",
  resource_unnamed: "release",
  durable_object_jurisdiction: "release",
  unknown_placeholder: "release",
  destination_unsupported: "person",
  unowned_resource: "person",
  resource_outside_jurisdiction: "person",
  // A deploy's.
  release_blob_mismatch: "release",
  migration_lists_differ: "release",
  database_outside_eu: "person",
  bucket_outside_eu: "person",
  d1_migration_failed: "release",
  model_files_unbound: "release",
  model_files_unreadable: "transient",
  unknown_migration_tag: "person",
  sign_in_incomplete: "person",
  binding_name_taken: "person",
  reserved_secret_name: "person",
  missing_secret: "person",
  sealed_secret_unreadable: "person",
  service_binding_cycle: "release",
  smoke_check_failed: "transient",
  hostname_taken: "person",
  generation_behind: "transient",
  router_entry_invalid: "person",
  assets_upload_timed_out: "transient",
  startup_cpu_exceeded: "transient",
  startup_memory_exceeded: "transient",
} as const satisfies Record<
  ProvisionOperationErrorCode | InventoryErrorCode | DeployErrorCode,
  FailureKind
>;

const kindsByCode: ReadonlyMap<string, FailureKind> = new Map(
  Object.entries(fixedKinds)
);

/** The kinds that are the platform's own: never the release's doing. */
const platformsOwnKinds: ReadonlySet<FailureKind> = new Set([
  "platform",
  "elsewhere",
]);

/** What a failure code by Cloudflare's rate limit starts with (src/deploy/errors.ts). */
export const rateLimitedPrefix = "cloudflare_429";

/**
 * The platform's own codes besides Cloudflare's rate limit
 * (`rateLimitedPrefix`), `platform` and `elsewhere`: a run the engine
 * couldn't create, another runner taking the client over, the deployer's
 * own database busy for a moment (`d1_overloaded`, src/deploy/errors.ts).
 */
export const platformCodes: readonly string[] = [
  ...[...kindsByCode].flatMap(([code, kind]) =>
    platformsOwnKinds.has(kind) ? [code] : []
  ),
  "run_not_created",
  "d1_overloaded",
];

/**
 * What codes of other failures that pass start with: a run that ended or
 * is gone (`run_<status>`), an attempt lost mid-step
 * (`attempt_lost: <step>`).
 */
const transientPrefixes = ["run_", "attempt_lost"] as const;

/** A Cloudflare answer's code (src/deploy/errors.ts): `cloudflare_<status>`, then its error codes. */
const cloudflareStatus = /^cloudflare_(?<status>\d+)/u;

/**
 * Whether Cloudflare refused a call outright, which trying again won't
 * change: a 4xx but a timeout (408) or its rate limit (429). No answer
 * (status 0), a 200 that says it failed and its own failures (5xx) pass.
 */
const isRefusal = (code: string): boolean => {
  const status = Number(cloudflareStatus.exec(code)?.groups?.status);
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
};

/**
 * What a failure recorded as `code` needs (`FailureKind`): the
 * platform's, its fixed code's, Cloudflare's answer (a refusal a
 * person's, any other passing), one that passes (`transientPrefixes`, or
 * an error nothing expected), or else a person's (a secret missing from
 * Secrets Store, a deployer with no client domain).
 */
export const failureKind = (code: string): FailureKind => {
  const fixed = kindsByCode.get(code);
  if (fixed !== undefined) {
    return fixed;
  }
  if (platformCodes.includes(code) || code.startsWith(rateLimitedPrefix)) {
    return "platform";
  }
  if (cloudflareStatus.test(code)) {
    return isRefusal(code) ? "person" : "transient";
  }
  return code === "unexpected" ||
    transientPrefixes.some((prefix) => code.startsWith(prefix))
    ? "transient"
    : "person";
};

/**
 * Whether a failure recorded as `code` only waits for the deployer to be
 * updated (`admin_older_than_release`): never the release's or the
 * organization's doing, so it never counts toward setting one aside.
 */
export const waitsForAdmin = (code: string | null): boolean =>
  code === "admin_older_than_release";

/** Whether a failure recorded as `code` passes: the platform's, or transient. */
export const passes = (code: string): boolean => {
  const kind = failureKind(code);
  return kind === "platform" || kind === "transient";
};

/**
 * Whether a failure recorded as `code` is the platform's own (`platform`
 * or `elsewhere`): never the release's doing, so it never counts toward
 * halting a rollout.
 */
export const isPlatformsOwn = (code: string): boolean =>
  platformsOwnKinds.has(failureKind(code));
