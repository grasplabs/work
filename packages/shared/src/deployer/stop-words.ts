/**
 * Why a deploy or provisioning operation stopped, and why setting one up
 * hasn't started, in the admin's own words (it's English only): what the
 * alerts say (apps/deployer/src/alerts/message.ts) and the admin's screens
 * show beside the code, as staff search the audit log and the code by it.
 */
import type {
  DeployErrorCode,
  InventoryErrorCode,
  ProvisionOperationErrorCode,
} from "./stop-codes.ts";

/** Why an operation stopped, by the inventory's code. */
export const inventoryWords: Readonly<Record<InventoryErrorCode, string>> = {
  destination_unknown: "There's no such destination.",
  placement_changed:
    "The organization is placed elsewhere already: moving it is a migration, not a placement.",
  not_placed: "The organization isn't placed yet.",
  bucket_jurisdiction: "The release binds a bucket without naming it.",
  unsupported_durable_object_migration:
    "The release renames or transfers a Durable Object class, which needs a decision first.",
  durable_object_jurisdiction:
    "The release sets its Durable Objects' jurisdiction in a binding: core sets it as it creates each one.",
  resource_conflict:
    "A resource is recorded differently from what the release needs of it.",
  resource_missing:
    "A binding needs a resource the organization's inventory doesn't have, or hasn't observed yet.",
  // One code for a database a person deleted and one that isn't the one
  // recorded (apps/deployer/src/hosting/operation.ts): the words hold for both.
  foreign_resource:
    "A database or other resource the release needs is missing from the organization's account, or isn't the one recorded as its own (made again under its name, or another organization's): look in the account before releasing again.",
  unsupported_binding: "The release has a binding the admin doesn't map.",
  resource_unnamed:
    "The release has a resource the naming scheme for organizations doesn't name: add it to the names module first.",
  unknown_placeholder:
    "The release names a placeholder the admin doesn't fill.",
  destination_unsupported:
    "The admin doesn't provision in that destination: it has no Cloudflare account or namespace recorded.",
  unowned_resource:
    "A resource exists under one of the organization's names, but no run of this organization asked for it: find out whose it is.",
  resource_outside_jurisdiction:
    "Cloudflare reports a resource outside the jurisdiction the inventory records.",
  runner_replaced:
    "Something else started working on the organization, so this stopped.",
};

/** Why an operation stopped, by its own code. */
export const operationWords: Readonly<
  Record<ProvisionOperationErrorCode, string>
> = {
  client_unknown: "There's no such organization.",
  destination_other_stage:
    "That destination is in the other stage's namespace for organizations: the deployer places organizations only in its own.",
  stage_unset:
    "The deployer's STAGE is neither staging nor production, so it runs no operation: set it in apps/deployer/wrangler.jsonc, then start again.",
  release_not_imported: "That release isn't imported.",
  operation_release_changed:
    "It's live already, or its provisioning changed release as this started: provisioning never changes what a live organization runs.",
  unknown_worker: "The release has a Worker other than core and connect.",
  wfp_binding_unqualified:
    "A Worker has a binding Workers for Platforms doesn't document for user Workers.",
  wfp_schedule_unqualified:
    "A Worker has cron triggers, which Workers for Platforms doesn't document for user Workers.",
  upload_unobserved: "The new version may not have been installed.",
  probe_unqualified:
    "Grasp can't run its signed health check on an organization in a Workers for Platforms namespace yet, so its address stays unpublished.",
  probe_unanswered: "The new version didn't answer after it was installed.",
  probe_identity_mismatch:
    "The new version answered as another organization, or didn't say which it is.",
  probe_version_changed:
    "The new version was still being switched in. Trying again usually works.",
  probe_binding_unanswered:
    "Part of its storage didn't answer when the new version was checked.",
  probe_clock_unarmed: "Its scheduled tasks didn't start with the new version.",
  probe_release_mismatch: "The new version didn't come up correctly.",
  probe_schema_mismatch: "Not all of its data was updated for the new version.",
  probe_assets_not_ready:
    "Its pages weren't ready yet when the new version was checked.",
  snapshot_unavailable:
    "Its data couldn't be backed up before the update, so nothing was changed.",
  phase_out_of_order:
    "The update's steps ran out of order, so it stopped. Resuming it runs every step in order.",
  probe_starts_open:
    "The release's core doesn't start a company closed for its onboarding, so its address stays unpublished: put it on a release that does.",
  runner_replaced:
    "Something else started working on the organization, so this stopped.",
  operation_gone: "The record of this update was gone before it finished.",
  client_not_active:
    "The organization isn't live: provision it first, then release it.",
  operation_running:
    "Its operation is still running: wait for it to end, or resume it if it stopped.",
  nothing_to_roll_back:
    "There's no release before the one it runs to go back to.",
  rollback_past_migration:
    "The release since added Durable Object migrations, which a script never goes back past: release a fix instead.",
  release_behind_migration:
    "That release lacks a Durable Object migration the organization's scripts ran, which they never go back past: pick a later release.",
  rollback_past_chat_storage:
    "The release since changed how chats are stored, and the release before can't read them, so the organization stays where it is: release a fix instead.",
  release_behind_chat_storage:
    "That release can't read the chats the organization's release stores, which changed how they're stored since: pick a later release.",
  release_older_than_config:
    "This organization runs an older release. Deploy a current release to it now: until then nothing else goes out to it, and a secret's rotation, a leaked secret's too, isn't done there: it still accepts the previous secret.",
  admin_older_than_release:
    "This release needs a newer admin. It goes out once the admin is updated.",
  restore_refused:
    "The release failed once it started installing, and going back to the release before was refused, as that one can't open what this one stored: it stays on the release that failed. Release a fix to it.",
  restore_failed:
    "The release failed once it started installing, and putting the release before back failed too: it may serve nothing. Look at both releases' failures in its history now.",
  attempt_lost:
    "It stopped without saying why, most often because it ran out of time or memory. The admin Worker's logs in Cloudflare from then show what happened.",
};

/**
 * Why it stopped, where nothing in the operation said: what it works
 * with couldn't be read, or its attempt ended without recording why.
 */
const startWords: Readonly<Record<string, string>> = {
  client_domain_unset:
    "The deployer has no CLIENT_DOMAIN set, so it deploys no organization: set it in apps/deployer/wrangler.jsonc, then resume.",
  run_errored:
    "Its attempt failed without recording why (it may have crashed or run out of retries): resume it, and look at the attempt's run if it fails again.",
  run_terminated: "Its attempt was stopped before it finished: resume it.",
  d1_overloaded:
    "Grasp's own database was too busy for a moment, so this try stopped. It's tried again by itself.",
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
  d1_migration_failed:
    "Its data couldn't be updated for the new version: it needs a fixed release.",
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
    "The new version didn't answer when it was checked. Trying again usually works.",
  hostname_taken:
    "Its address belongs to another organization, so nothing was changed there. Look at the router's map before trying again.",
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
  "It stopped on an error Grasp didn't expect. The admin Worker's logs in Cloudflare from then show what it was.";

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
    return "Cloudflare was too busy to take the update. Trying again later usually works.";
  }
  return status >= 500
    ? "Cloudflare failed on its side while updating it."
    : "Cloudflare refused part of the update.";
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
  if (attemptLost.test(code)) {
    return operationWords.attempt_lost;
  }
  const status = cloudflareStatus.exec(code)?.groups?.status;
  if (status !== undefined) {
    return cloudflareWords(Number(status));
  }
  return code === "unexpected"
    ? unexpectedWords
    : "The deploy stopped with a code the admin has no words for yet: the admin Worker's logs in Cloudflare from then say more.";
};

/** Why setting it up hasn't started, and the next step, in a sentence. */
export const notStartedWords = (why: string | null): string => {
  if (why === "on_prem") {
    return "On-premises: Grasp's cloud sets nothing up for it. On-prem setup arrives with GRA-1291.";
  }
  if (why === "no_destination") {
    return "Not started: the deployer's STAGE names no stage, so it has nowhere to place it.";
  }
  if (why === "no_release") {
    return "Not started: its channel has no release yet. Promote a release to it first, from Platform.";
  }
  return "Not started: provision it from Hosting.";
};
