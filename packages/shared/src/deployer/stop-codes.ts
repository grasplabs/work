/**
 * The codes a deploy, a client's inventory and a provisioning operation
 * stop with, as runs and the audit log record them: what the pipeline
 * records, and what the admin's screens and the alerts put in words
 * (stop-words.ts).
 */

/**
 * Why a deploy stopped, as its `client_deploys` row and audit event record
 * it: a fixed code, never a message or a response body (threat model R17).
 */
export const deployErrorCodes = [
  /** The release isn't imported. */
  "release_not_imported",
  /** A blob in R2 is missing, or isn't what the imported manifest says. */
  "release_blob_mismatch",
  /**
   * The release's manifest is what was imported, but of a format this
   * deployer no longer reads (an older release's): nothing deploys it,
   * rolls back to it, or checks a move against it.
   */
  "release_format_retired",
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
   * A secret staff set for the client
   * (apps/deployer/src/deploy/sealed-secrets.ts) doesn't open under
   * `CLIENT_KEY`: it is set again before the Worker deploys without it.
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
  /** A Worker's static files didn't finish uploading in time (apps/deployer/src/hosting/operation/upload.ts). */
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

/**
 * Why a release's manifest wasn't read where staff act on it (placing or
 * retrying a client, its settings, a channel or a pin): it changed since
 * its import, or is of a retired format. Answered as a refusal, with its
 * words (stop-words.ts `manifestWords`), never as a failed request.
 */
export const manifestRefusalCodes = [
  "release_blob_mismatch",
  "release_format_retired",
] as const satisfies readonly DeployErrorCode[];

export type ManifestRefusal = (typeof manifestRefusalCodes)[number];

/**
 * Why the release a client should run can't be what an operation goes
 * to (apps/deployer/src/hosting/operation/start.ts `targetManifest`): not
 * imported, its manifest refused (`ManifestRefusal`), or its core reading
 * an older or a newer shape of the config than the deployer writes.
 */
export const targetRefusalCodes = [
  "release_not_imported",
  ...manifestRefusalCodes,
  "release_older_than_config",
  "admin_older_than_release",
] as const;

export type TargetRefusal = (typeof targetRefusalCodes)[number];

export const inventoryErrorCodes = [
  /** No destination by that id. */
  "destination_unknown",
  /**
   * The client is placed elsewhere: moving it is a
   * migration onto new resources, never a relabel.
   */
  "placement_changed",
  /** The client has no placement yet. */
  "not_placed",
  /** A release's bucket binding names no bucket. */
  "bucket_jurisdiction",
  /** A Durable Object migration the inventory can't follow without a decision (rename, transfer). */
  "unsupported_durable_object_migration",
  /** A recorded resource differs from what the release needs of that role. */
  "resource_conflict",
  /** A binding names a resource the client's inventory doesn't have (or hasn't observed). */
  "resource_missing",
  /** A resource that belongs to another client, deployment or destination. */
  "foreign_resource",
  /** A binding of a kind rendering doesn't map. */
  "unsupported_binding",
  /** A release resource the client naming scheme doesn't name (@grasp-os/shared/names). */
  "resource_unnamed",
  /** A binding that would take the Workers' Durable Objects out of the EU-restricted namespace. */
  "durable_object_jurisdiction",
  /** A binding names a placeholder rendering doesn't fill. */
  "unknown_placeholder",
  /** The destination has no Cloudflare account and namespace recorded. */
  "destination_unsupported",
  /** A resource exists under a recorded name, but no run of this client asked for it. */
  "unowned_resource",
  /** The provider reports a resource outside the jurisdiction the inventory records. */
  "resource_outside_jurisdiction",
  /** Another runner took the client over: this one changes nothing more. */
  "runner_replaced",
] as const;

export type InventoryErrorCode = (typeof inventoryErrorCodes)[number];

export const provisionOperationErrorCodes = [
  /** The client has no record. */
  "client_unknown",
  /** The operation's release isn't imported. */
  "release_not_imported",
  /** The operation provisions another release: it's fixed for the operation. */
  "operation_release_changed",
  /** The release has a Worker other than core and connect. */
  "unknown_worker",
  /** A binding kind Workers for Platforms doesn't document for user Workers. */
  "wfp_binding_unqualified",
  /** A Workers for Platforms destination in another stage's namespace than the admin's own. */
  "destination_other_stage",
  /**
   * The deployer's STAGE is neither staging nor production: it names no
   * clients' namespace of its own, so it runs no operation, never taking
   * itself for production.
   */
  "stage_unset",
  /** Cron triggers, which Workers for Platforms doesn't document for user Workers. */
  "wfp_schedule_unqualified",
  /** A script isn't at the release's Durable Object migration after its upload. */
  "upload_unobserved",
  /** No qualified way to probe core in this destination (Workers for Platforms, until GRA-430). */
  "probe_unqualified",
  /** Core didn't answer the admin's signed probe, as a core from before it doesn't. */
  "probe_unanswered",
  /** Core answered the probe as another client, or with no version. */
  "probe_identity_mismatch",
  /** Core answered the probe at another version than its health check named, as just after a deploy. */
  "probe_version_changed",
  /** A private binding the release gives core didn't answer the probe. */
  "probe_binding_unanswered",
  /** Core's clock or connect's isn't armed with tasks after the probe. */
  "probe_clock_unarmed",
  /** Core answered the probe as another release than the one deployed, or none. */
  "probe_release_mismatch",
  /** A database core binds isn't at the release's last migration for it: behind it, or ahead. */
  "probe_schema_mismatch",
  /** Core's frontend still answers Cloudflare's stub for static files not deployed yet. */
  "probe_assets_not_ready",
  /** Cloudflare gave no Time Travel bookmark of a database before its migration. */
  "snapshot_unavailable",
  /** A phase ran before the one it follows finished in this change. */
  "phase_out_of_order",
  /**
   * A company that has to start closed for its onboarding is on a release
   * whose core starts open: its address isn't published.
   */
  "probe_starts_open",
  /** Another runner holds the client: this one changes nothing more. */
  "runner_replaced",
  /** The operation's row is gone before it could be recorded done. */
  "operation_gone",
  /** A release or rollback of a client that isn't active: it's provisioned first. */
  "client_not_active",
  /** A release or rollback while the client's operation still runs: it's resumed, or it ends, first. */
  "operation_running",
  /** A rollback of a client with no release before the one it runs. */
  "nothing_to_roll_back",
  /**
   * A rollback past a Durable Object migration: the release since added
   * one, and a script never goes back past a migration it ran.
   */
  "rollback_past_migration",
  /**
   * A release to one that lacks a Durable Object migration a script of the
   * client's ran: an older release, which only a rollback may go to.
   */
  "release_behind_migration",
  /**
   * A rollback past a release that changed a database: nothing confirms
   * the release before reads it, so a fix rolls forward instead
   * (`canMove`).
   */
  "rollback_past_database",
  /**
   * A release to one that lacks a migration of a database the client's
   * release changed: an older one, which nothing confirms reads it.
   */
  "release_behind_database",
  /**
   * A rollback past a release that changed how chats are stored: the
   * release before can't read the chats the client stores since
   * (`canMove`).
   */
  "rollback_past_chat_storage",
  /**
   * A release to one that can't read the chats the client's release
   * stores: an older one, from before a change in how they're stored.
   */
  "release_behind_chat_storage",
  /**
   * A release whose core reads an older shape of the config the admin
   * sends than the admin's (deployment-config.ts `coreConfigShape`): it
   * couldn't parse its `SIGN_IN`, and nobody could sign in. Settings
   * applied again, a retry, a rollback or a pin onto it is refused; a
   * deploy of a current release cures it.
   */
  "release_older_than_config",
  /**
   * A release whose core reads a newer shape of the config than this deployer
   * writes (deployment-config.ts `coreConfigShape`): it couldn't parse
   * what this deployer would send. It goes out once the admin is updated to
   * that shape, by itself.
   */
  "admin_older_than_release",
  /**
   * A release that failed once it started migrating, and whose restore
   * to the release before was refused (`canMove`): past a Durable Object
   * migration, a database it changed, or chats the release before can't
   * read. The client is left as the failed deploy left it
   * (apps/deployer/src/rollout/org-rollout.ts).
   */
  "restore_refused",
  /**
   * A release that failed once it started migrating, and whose restore
   * to the release before failed too, its probe or before: the client may
   * serve nothing (apps/deployer/src/rollout/org-rollout.ts).
   */
  "restore_failed",
  /**
   * An attempt ended at a step without recording how: its isolate was
   * killed (past its memory or CPU limit) or it timed out. Recorded with
   * the step (`attemptLostCode`).
   */
  "attempt_lost",
] as const;

export type ProvisionOperationErrorCode =
  (typeof provisionOperationErrorCodes)[number];

/**
 * Why a deploy stopped where nothing in its operation said: what it works
 * with couldn't be read, its organization isn't active, or its run ended
 * without recording how, or never started.
 */
export const runStopCodes = [
  "client_domain_unset",
  "run_errored",
  "run_terminated",
  "d1_overloaded",
  "run_stale",
  "run_gone",
  "run_ended",
  "run_not_created",
  "not_active",
] as const;

export type RunStopCode = (typeof runStopCodes)[number];
