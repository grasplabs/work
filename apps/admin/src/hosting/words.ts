/**
 * What staff read of a client's hosting: each refusal and each code an
 * operation stops with, in the
 * admin's own words (it's English only). Codes stay on screen beside
 * them, as staff search the audit log and the code by them.
 */
import type { DeployErrorCode } from "../deploy/errors.ts";
import type { DiscardErrorCode } from "./discard.ts";
import type { InventoryErrorCode } from "./inventory.ts";
import type { OffboardingErrorCode } from "./offboarding.ts";
import type { ProvisionOperationErrorCode } from "./operation.ts";
import type { NotStarted, PlaceRefusal } from "./placement.ts";

/** Why an operation stopped, by the inventory's code. */
export const inventoryWords: Readonly<Record<InventoryErrorCode, string>> = {
  destination_unknown: "There's no such destination.",
  placement_changed:
    "The client is placed elsewhere already: moving it is a migration, not a placement.",
  not_placed: "The client isn't placed yet.",
  bucket_jurisdiction: "The release binds a bucket without naming it.",
  unsupported_durable_object_migration:
    "The release renames or transfers a Durable Object class, which needs a decision first.",
  durable_object_jurisdiction:
    "The release sets its Durable Objects' jurisdiction in a binding: core sets it as it creates each one.",
  resource_conflict:
    "A resource is recorded differently from what the release needs of it.",
  resource_missing:
    "A binding needs a resource the client's inventory doesn't have, or hasn't observed yet.",
  // One code for a database a person deleted and one that isn't the one
  // recorded (src/hosting/operation.ts): the words hold for both.
  foreign_resource:
    "A database or other resource the release needs is missing from the client's account, or isn't the one recorded as its own (made again under its name, or another client's): look in the account before releasing again.",
  unsupported_binding: "The release has a binding the admin doesn't map.",
  resource_unnamed:
    "The release has a resource the client naming scheme doesn't name: add it to the names module first.",
  unknown_placeholder:
    "The release names a placeholder the admin doesn't fill.",
  destination_unsupported:
    "The admin doesn't provision in that destination: it has no Cloudflare account or namespace recorded.",
  unowned_resource:
    "A resource exists under one of the client's names, but no run of this client asked for it: find out whose it is.",
  resource_outside_jurisdiction:
    "Cloudflare reports a resource outside the jurisdiction the inventory records.",
  runner_replaced: "Another attempt took the client over.",
};

/** Why an operation stopped, by its own code. */
const operationWords: Readonly<Record<ProvisionOperationErrorCode, string>> = {
  client_unknown: "There's no such client.",
  destination_other_stage:
    "That destination is in the other stage's clients' namespace: this admin places clients only in its own.",
  stage_unset:
    "This admin's STAGE is neither staging nor production, so it runs no operation: set it in its deploy, then start again.",
  release_not_imported: "That release isn't imported.",
  operation_release_changed:
    "It's live already, or its provisioning changed release as this started: provisioning never changes what a live client runs.",
  unknown_worker: "The release has a Worker other than core and connect.",
  wfp_binding_unqualified:
    "A Worker has a binding Workers for Platforms doesn't document for user Workers.",
  wfp_schedule_unqualified:
    "A Worker has cron triggers, which Workers for Platforms doesn't document for user Workers.",
  upload_unobserved:
    "After its upload, a Worker didn't show the release's Durable Object migration, so the upload may not have taken.",
  probe_unqualified:
    "Grasp can't run its signed health check on an organization in a Workers for Platforms namespace yet, so its address stays unpublished.",
  probe_unanswered:
    "The new release didn't answer the signed health check after it went live. A release older than that check never answers it.",
  probe_identity_mismatch:
    "A health check was answered by another organization, or by a version that doesn't identify itself.",
  probe_version_changed:
    "A health check was answered by a different version than the one before it, which happens briefly after a deploy. This usually passes on a retry.",
  probe_binding_unanswered:
    "One of the databases, buckets or services the release uses didn't answer the signed health check.",
  probe_clock_unarmed:
    "Its scheduled tasks weren't set to run after the signed health check.",
  probe_release_mismatch:
    "The signed health check was answered by a different release than the one just deployed, or reported no release.",
  probe_schema_mismatch:
    "One of its databases isn't on the release's latest version: not every database change was applied.",
  probe_assets_not_ready:
    "Its web pages weren't served yet: Cloudflare still answered with its placeholder for files that aren't deployed.",
  snapshot_unavailable:
    "Cloudflare gave no Time Travel bookmark of a database, so nothing was migrated without a restore point.",
  phase_out_of_order:
    "A step ran before the one it follows finished for this change: resume it, and every step runs in order.",
  probe_starts_open:
    "The release's core doesn't start a company closed for its onboarding, so its address stays unpublished: put it on a release that does.",
  runner_replaced: "Another attempt took the client over.",
  operation_gone: "The operation's record was gone before it was done.",
  client_not_active:
    "The client isn't live: provision it first, then release it.",
  operation_running:
    "Its operation is still running: wait for it to end, or resume it if it stopped.",
  nothing_to_roll_back:
    "There's no release before the one it runs to go back to.",
  rollback_past_migration:
    "The release since added Durable Object migrations, which a script never goes back past: release a fix instead.",
  release_behind_migration:
    "That release lacks a Durable Object migration the client's scripts ran, which they never go back past: pick a later release.",
  rollback_past_chat_storage:
    "The release since changed how chats are stored, and the release before can't read them, so the client stays where it is: release a fix instead.",
  release_behind_chat_storage:
    "That release can't read the chats the client's release stores, which changed how they're stored since: pick a later release.",
  restore_refused:
    "The release failed once it started installing, and going back to the release before was refused, as that one can't open what this one stored: it stays on the release that failed. Release a fix to it.",
  restore_failed:
    "The release failed once it started installing, and putting the release before back failed too: it may serve nothing. Look at both releases' failures in its history now.",
  attempt_lost:
    "A try stopped without recording why: Cloudflare ended the run, most often past its memory or CPU limit. The admin Worker's logs in Cloudflare from then show the outcome.",
};

/**
 * Why it stopped, where nothing in the operation said: what it works
 * with couldn't be read, or its attempt ended without recording why.
 */
const startWords: Readonly<Record<string, string>> = {
  client_domain_unset:
    "This admin has no CLIENT_DOMAIN set, so it deploys no client: set it in its deploy, then resume.",
  run_errored:
    "Its attempt failed without recording why (it may have crashed or run out of retries): resume it, and look at the attempt's run if it fails again.",
  run_terminated: "Its attempt was stopped before it finished: resume it.",
  run_stale:
    "Its attempt made no progress for half an hour, so it was ended and started again.",
  run_gone:
    "Its attempt is gone, or never started: resume it to start a new one.",
};

/** Why a deploy stopped, for the deploy's codes the operation's words don't name. */
const deployWords: Readonly<Partial<Record<DeployErrorCode, string>>> = {
  release_blob_mismatch:
    "A file of the release in R2 is missing, or isn't what its manifest says: build and import the release again.",
  migration_lists_differ:
    "Two of the release's Workers give one database different migrations: release a fix.",
  database_outside_eu:
    "A D1 database the release uses is outside the EU: make it again in the EU, then retry.",
  bucket_outside_eu:
    "An R2 bucket the release uses is outside the EU: make it again in the EU, then retry.",
  d1_migration_failed: "A database migration failed to apply: release a fix.",
  model_files_unbound:
    "The release names model files but binds no bucket for them: release a fix.",
  model_files_unreadable:
    "The organization's models bucket didn't answer as expected. This usually passes on a retry.",
  unknown_migration_tag:
    "The account's Worker has a Durable Object migration this release doesn't know, so it may run a later release: look at the account before deploying again.",
  sign_in_incomplete:
    "The organization's sign-in can't be set up: its settings don't parse, or name an IdP the admin has no app ID for. Fix its sign-in, then retry.",
  binding_name_taken:
    "A setting, shared secret or variable has a name something else in the Worker already has: rename one, then retry.",
  reserved_secret_name:
    "A shared secret has a name kept for a derived secret: rename it, then retry.",
  missing_secret:
    "A Worker's required secret has no value: set it, then retry.",
  sealed_secret_unreadable:
    "A secret set for this organization doesn't open with CLIENT_KEY: set it again, then retry.",
  service_binding_cycle:
    "The release's Workers bind each other in a cycle: release a fix.",
  smoke_check_failed:
    "Core didn't answer its health check as the release just made live. This usually passes on a retry.",
  hostname_taken:
    "The router gives this organization's hostname to another organization: look at the router's map before retrying.",
  generation_behind:
    "The router's map is at a later secrets generation than this deploy. This usually passes on a retry.",
  router_entry_invalid:
    "The router's map has an entry for this hostname that the router can't read: fix or remove it, then retry.",
  assets_upload_timed_out:
    "Its web pages' files took more than 8 minutes to upload to Cloudflare, so the upload was stopped. The next try sends only the files Cloudflare doesn't have yet.",
  startup_cpu_exceeded:
    "Cloudflare refused the new version because it took too long to start. This usually passes on a retry.",
  startup_memory_exceeded:
    "Cloudflare refused the new version because it used too much memory to start. This usually passes on a retry.",
};

/** What an error the deploy didn't expect (`unexpected`) is said as. */
const unexpectedWords =
  "The deploy stopped on an error it didn't expect: the admin Worker's logs in Cloudflare from then say what it was.";

const knownWords: Readonly<Record<string, string>> = {
  ...inventoryWords,
  ...operationWords,
  ...startWords,
  ...deployWords,
};

/** What a secret missing from Secrets Store is recorded as, before its name. */
const storeSecretMissing = /^store_secret_missing: (?<name>\w+)$/u;

/** What a lost attempt is recorded as, before the step it reached (`attemptLostCode`). */
const attemptLost = /^attempt_lost: (?<step>\w+)$/u;

/** A Cloudflare answer's code: `cloudflare_<status>`, then its error codes. */
const cloudflareStatus = /^cloudflare_(?<status>\d{3})/u;

/** What Cloudflare answering a request the deploy needed with `status` means, in plain words. */
const cloudflareWords = (status: number): string => {
  if (status === 429) {
    return "Cloudflare refused a request the deploy needed: too many requests at once.";
  }
  return status >= 500
    ? "Cloudflare failed a request the deploy needed, on its side."
    : "Cloudflare refused a request the deploy needed.";
};

/**
 * Why an operation stopped, by the code it recorded: its own, the
 * inventory's, or a deploy's (a Cloudflare answer, a deploy's refusal).
 */
export const operationErrorWords = (code: string): string => {
  const known = knownWords[code];
  if (known !== undefined) {
    return known;
  }
  const secret = storeSecretMissing.exec(code)?.groups?.name;
  if (secret !== undefined) {
    return `Secrets Store has no ${secret}, so nothing was started: add it (Deploy platform copies the store's secrets from 1Password), then resume.`;
  }
  const step = attemptLost.exec(code)?.groups?.step;
  if (step !== undefined) {
    return `A try stopped in its ${step} step without recording why: Cloudflare ended the run, most often past its memory or CPU limit. The admin Worker's logs in Cloudflare from then show the outcome.`;
  }
  const status = cloudflareStatus.exec(code)?.groups?.status;
  if (status !== undefined) {
    return cloudflareWords(Number(status));
  }
  return code === "unexpected"
    ? unexpectedWords
    : "The deploy stopped with a code the admin has no words for yet: the admin Worker's logs in Cloudflare from then say more.";
};

/**
 * What a provisioning that stopped needs, by the code it stopped with
 * (src/hosting/reconcile.ts):
 * - `retry`: something passing (Cloudflare's lag or a 5xx, a run gone, a
 *   core still starting): the admin resumes it by itself, backing off;
 * - `release`: the release itself can't go there: the admin resumes it
 *   once a newer release is imported, and until then tells staff;
 * - `staff`: a person must look first (a policy or hosting check that
 *   didn't hold, the admin's own setup, a resource someone else has): the
 *   admin tells staff and resumes nothing.
 */
export type FailureCause = "retry" | "release" | "staff";

/** Every fixed code an operation can stop with, and what it needs. */
const failureCauses = {
  // The operation's own.
  client_unknown: "staff",
  release_not_imported: "release",
  operation_release_changed: "release",
  unknown_worker: "release",
  wfp_binding_unqualified: "release",
  destination_other_stage: "staff",
  stage_unset: "staff",
  wfp_schedule_unqualified: "release",
  upload_unobserved: "retry",
  probe_unqualified: "staff",
  probe_unanswered: "retry",
  probe_identity_mismatch: "retry",
  probe_version_changed: "retry",
  probe_binding_unanswered: "retry",
  probe_clock_unarmed: "retry",
  probe_release_mismatch: "retry",
  probe_schema_mismatch: "retry",
  probe_assets_not_ready: "retry",
  snapshot_unavailable: "retry",
  phase_out_of_order: "retry",
  probe_starts_open: "release",
  runner_replaced: "retry",
  operation_gone: "retry",
  client_not_active: "staff",
  operation_running: "retry",
  nothing_to_roll_back: "staff",
  rollback_past_migration: "staff",
  release_behind_migration: "release",
  rollback_past_chat_storage: "staff",
  release_behind_chat_storage: "release",
  restore_refused: "staff",
  restore_failed: "staff",
  attempt_lost: "retry",
  // The inventory's.
  destination_unknown: "staff",
  placement_changed: "staff",
  not_placed: "retry",
  bucket_jurisdiction: "release",
  unsupported_durable_object_migration: "release",
  resource_conflict: "staff",
  resource_missing: "retry",
  foreign_resource: "staff",
  unsupported_binding: "release",
  resource_unnamed: "release",
  durable_object_jurisdiction: "release",
  unknown_placeholder: "release",
  destination_unsupported: "staff",
  unowned_resource: "staff",
  resource_outside_jurisdiction: "staff",
  // A deploy's.
  release_blob_mismatch: "release",
  migration_lists_differ: "release",
  database_outside_eu: "staff",
  bucket_outside_eu: "staff",
  d1_migration_failed: "release",
  model_files_unbound: "release",
  model_files_unreadable: "retry",
  unknown_migration_tag: "staff",
  sign_in_incomplete: "staff",
  binding_name_taken: "staff",
  reserved_secret_name: "staff",
  missing_secret: "staff",
  sealed_secret_unreadable: "staff",
  service_binding_cycle: "release",
  smoke_check_failed: "retry",
  hostname_taken: "staff",
  generation_behind: "retry",
  router_entry_invalid: "staff",
  assets_upload_timed_out: "retry",
  startup_cpu_exceeded: "retry",
  startup_memory_exceeded: "retry",
} as const satisfies Record<
  ProvisionOperationErrorCode | InventoryErrorCode | DeployErrorCode,
  FailureCause
>;

const causesByCode: ReadonlyMap<string, FailureCause> = new Map(
  Object.entries(failureCauses)
);

/**
 * What a provisioning that stopped with `code` needs (`FailureCause`).
 * Beyond the fixed codes: a run that ended or is gone (`run_<status>`)
 * and anything unexpected are retried; Cloudflare's 429 and 5xx answers
 * are retried, its other refusals need a person, as do a secret missing
 * from Secrets Store and an admin with no client domain.
 */
export const failureCause = (code: string): FailureCause => {
  const known = causesByCode.get(
    attemptLost.test(code) ? "attempt_lost" : code
  );
  if (known !== undefined) {
    return known;
  }
  if (code.startsWith("run_") || code === "unexpected") {
    return "retry";
  }
  const status = cloudflareStatus.exec(code)?.groups?.status;
  if (status !== undefined) {
    return status === "429" || status.startsWith("5") ? "retry" : "staff";
  }
  return "staff";
};

/** What staff read when placing and provisioning is refused, by its code. */
export const placeRefusals: Readonly<Record<PlaceRefusal, string>> = {
  ...inventoryWords,
  ...operationWords,
  no_destination:
    "This admin's STAGE names no stage, so it has no destination to place the client in: set it in its deploy.",
  other_run_held:
    "Another kind of run last worked on the client: let it end first.",
  hosted_on_prem:
    "It runs on its own premises: Grasp's cloud sets nothing up for it.",
  no_release:
    "Its channel has no release yet: promote a release to it first, from Platform.",
  already_running:
    "Something is working on the client already: wait for it to end.",
  not_provisioning:
    "The client isn't being provisioned: it's live or offboarded.",
};

/** What staff read when discarding a client is refused, by its code. */
export const discardRefusals: Readonly<Record<DiscardErrorCode, string>> = {
  client_unknown: "There's no such client.",
  not_provisioning:
    "It's live or offboarded: offboard it instead, which keeps its data for 30 days.",
  placed:
    "It's placed in a hosting destination: offboard it instead, then delete its resources.",
  has_resources:
    "Something of it is recorded (its provisioning, a resource or a Worker), so it may exist somewhere: offboard it instead.",
  client_busy:
    "Something is working on it right now: wait for that to end, then try again.",
};

/** What staff read when offboarding or deleting is refused, by its code. */
export const offboardRefusals: Readonly<Record<OffboardingErrorCode, string>> =
  {
    client_unknown: "There's no such client.",
    not_placed:
      "It isn't placed in a hosting destination, which this offboarding is for.",
    client_busy:
      "Something is working on it right now: wait for that to end, then try again.",
    not_offboarded: "It isn't offboarded: offboard it first.",
    retention_running:
      "Its resources are kept for 30 days after it was offboarded: try again once that's over.",
    export_unconfirmed:
      "Confirm that no export of it was made before deleting its resources.",
    resource_not_owned:
      "A resource recorded for it, or what its destination has under that name, isn't its own, so it was left: look at its inventory.",
    destination_unsupported: "Its destination isn't one the admin deletes in.",
    routing_unconfigured:
      "The admin has no client domain set, so it can't take the client's hostname out of the router: set CLIENT_DOMAIN first.",
    hostname_not_ours:
      "Its hostname routes to another client in the router's map, so it was left: find out why before offboarding it.",
  };

/** Why setting it up hasn't started, and the next step, in a sentence. */
export const notStartedWords = (why: NotStarted | null): string => {
  if (why === "on_prem") {
    return "On-premises: Grasp's cloud sets nothing up for it. On-prem setup arrives with GRA-1291.";
  }
  if (why === "no_destination") {
    return "Not started: this admin's STAGE names no stage, so it has nowhere to place it.";
  }
  if (why === "no_release") {
    return "Not started: its channel has no release yet. Promote a release to it first, from Platform.";
  }
  return "Not started: provision it from Hosting.";
};
