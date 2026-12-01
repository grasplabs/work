-- By hand, up to the decisions' indexes: what is left of the runs of
-- Apps' own workflows (gone with GRA-1367) goes, with `workflow_runs`.
-- Their decisions, with each one's recipients and confirmations, and
-- their wakes are deleted first; the recipients' trigger that refuses a
-- delete is dropped for it and made again as migration 0133 made it.
DROP TRIGGER `workflow_decision_recipients_immutable_delete`;--> statement-breakpoint
DELETE FROM `workflow_decision_recipients` WHERE `decision_id` IN (SELECT `id` FROM `workflow_decisions` WHERE `run_id` IS NOT NULL);--> statement-breakpoint
CREATE TRIGGER `workflow_decision_recipients_immutable_delete` BEFORE DELETE ON `workflow_decision_recipients` BEGIN
	SELECT RAISE(ABORT, 'workflow_decision_recipients are immutable');
END;
--> statement-breakpoint
DELETE FROM `workflow_decision_confirmations` WHERE `decision_id` IN (SELECT `id` FROM `workflow_decisions` WHERE `run_id` IS NOT NULL);--> statement-breakpoint
DELETE FROM `workflow_decisions` WHERE `run_id` IS NOT NULL;--> statement-breakpoint
DELETE FROM `workflow_run_wakes` WHERE `run_id` IS NOT NULL;--> statement-breakpoint
-- `workflow_decisions` is made again under its own name, as migration
-- 0093 makes `run_lineages`: D1 ignores `PRAGMA foreign_keys = OFF`, so
-- the checks wait for the commit, and each decision inserted again
-- settles its recipients. Dropping it deletes its confirmations
-- (`ON DELETE cascade`), so they are kept aside and put back.
PRAGMA defer_foreign_keys = on;--> statement-breakpoint
CREATE TABLE `__old_workflow_decision_confirmations` AS SELECT * FROM `workflow_decision_confirmations`;--> statement-breakpoint
CREATE TABLE `__old_workflow_decisions` AS SELECT * FROM `workflow_decisions`;--> statement-breakpoint
DROP TABLE `workflow_decisions`;--> statement-breakpoint
CREATE TABLE `workflow_decisions` (
	`id` text PRIMARY KEY NOT NULL,
	`resource_run_id` text NOT NULL,
	`step` text NOT NULL,
	`deciders` text NOT NULL,
	`starter_excluded` integer DEFAULT false NOT NULL,
	`description` text NOT NULL,
	`status` text NOT NULL,
	`opened_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`decided_by` text,
	`decided_at` integer,
	`payload` text,
	`input` text,
	`response` text,
	FOREIGN KEY (`resource_run_id`) REFERENCES `workflow_resource_runs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `workflow_decisions`("id", "resource_run_id", "step", "deciders", "starter_excluded", "description", "status", "opened_at", "expires_at", "decided_by", "decided_at", "payload", "input", "response") SELECT "id", "resource_run_id", "step", "deciders", "starter_excluded", "description", "status", "opened_at", "expires_at", "decided_by", "decided_at", "payload", "input", "response" FROM `__old_workflow_decisions`;--> statement-breakpoint
DROP TABLE `__old_workflow_decisions`;--> statement-breakpoint
INSERT INTO `workflow_decision_confirmations` SELECT * FROM `__old_workflow_decision_confirmations`;--> statement-breakpoint
DROP TABLE `__old_workflow_decision_confirmations`;--> statement-breakpoint
CREATE UNIQUE INDEX `workflow_decisions_resource_run_step_idx` ON `workflow_decisions` (`resource_run_id`,`step`);--> statement-breakpoint
CREATE INDEX `workflow_decisions_status_opened_idx` ON `workflow_decisions` (`status`,`opened_at`,`id`);--> statement-breakpoint
CREATE INDEX `workflow_decisions_decided_idx` ON `workflow_decisions` (`decided_at`,`id`);--> statement-breakpoint
CREATE TABLE `__new_workflow_run_wakes` (
	`id` text PRIMARY KEY NOT NULL,
	`resource_run_id` text NOT NULL,
	`type` text NOT NULL,
	`created_at` integer NOT NULL,
	`retry_at` integer NOT NULL,
	`retries` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`resource_run_id`) REFERENCES `workflow_resource_runs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_workflow_run_wakes`("id", "resource_run_id", "type", "created_at", "retry_at", "retries") SELECT "id", "resource_run_id", "type", "created_at", "retry_at", "retries" FROM `workflow_run_wakes`;--> statement-breakpoint
DROP TABLE `workflow_run_wakes`;--> statement-breakpoint
ALTER TABLE `__new_workflow_run_wakes` RENAME TO `workflow_run_wakes`;--> statement-breakpoint
CREATE INDEX `workflow_run_wakes_due_idx` ON `workflow_run_wakes` (`retry_at`,`id`);--> statement-breakpoint
-- By hand: a run lineage's root and an attempt's run are of the runs
-- core has, as migration 0110 made these, without `workflow_runs`.
DROP TRIGGER `run_lineages_of_runs`;--> statement-breakpoint
CREATE TRIGGER `run_lineages_of_runs` BEFORE INSERT ON `run_lineages`
WHEN NOT EXISTS (SELECT 1 FROM `workflow_resource_runs` WHERE `id` = NEW.`root_run_id`)
	AND NOT EXISTS (SELECT 1 FROM `workflow_candidate_runs` WHERE `id` = NEW.`root_run_id`)
BEGIN
	SELECT RAISE(ABORT, 'run_lineages are of runs core has');
END;
--> statement-breakpoint
DROP TRIGGER `run_lineage_attempts_of_runs`;--> statement-breakpoint
CREATE TRIGGER `run_lineage_attempts_of_runs` BEFORE INSERT ON `run_lineage_attempts`
WHEN NOT EXISTS (SELECT 1 FROM `workflow_resource_runs` WHERE `id` = NEW.`run_id`)
	AND NOT EXISTS (SELECT 1 FROM `workflow_candidate_runs` WHERE `id` = NEW.`run_id`)
BEGIN
	SELECT RAISE(ABORT, 'run_lineage_attempts are of runs core has');
END;
--> statement-breakpoint
DROP TABLE `workflow_runs`;--> statement-breakpoint
-- By hand: the triggers that name a column dropped below. Those of
-- `sdk_resource_bindings` (migrations 0183, 0184) guard only the kinds
-- `operation` and `storeResource`, which no binding has any more, and go;
-- the others are made again after the drops, as they were but for it.
DROP TRIGGER `sdk_resource_bindings_projection_insert`;--> statement-breakpoint
DROP TRIGGER `sdk_resource_bindings_projection_update`;--> statement-breakpoint
DROP TRIGGER `sdk_resource_bindings_store_resource_insert`;--> statement-breakpoint
DROP TRIGGER `sdk_resource_bindings_store_resource_update`;--> statement-breakpoint
DROP TRIGGER `workflow_resource_runs_pinned`;--> statement-breakpoint
DROP TRIGGER `apps_removed_kept`;--> statement-breakpoint
DROP TRIGGER `workflow_resource_versions_immutable_update`;--> statement-breakpoint
DROP TRIGGER `workflow_start_receipts_immutable_update`;--> statement-breakpoint
DROP INDEX `trigger_resources_webhook_token_unique`;--> statement-breakpoint
ALTER TABLE `trigger_resources` DROP COLUMN `webhook_token`;--> statement-breakpoint
ALTER TABLE `trigger_resources` DROP COLUMN `webhook_secret_generation`;--> statement-breakpoint
ALTER TABLE `trigger_resources` DROP COLUMN `webhook_secret_revoked_at`;--> statement-breakpoint
DROP INDEX `workflow_resource_runs_parent_idx`;--> statement-breakpoint
ALTER TABLE `workflow_resource_runs` DROP COLUMN `parent_run_id`;--> statement-breakpoint
ALTER TABLE `apps` DROP COLUMN `pending_version`;--> statement-breakpoint
ALTER TABLE `apps` DROP COLUMN `status`;--> statement-breakpoint
ALTER TABLE `apps` DROP COLUMN `status_changed_at`;--> statement-breakpoint
ALTER TABLE `apps` DROP COLUMN `status_changed_by`;--> statement-breakpoint
ALTER TABLE `business_stores` DROP COLUMN `policy_generation`;--> statement-breakpoint
ALTER TABLE `dependency_requests` DROP COLUMN `source_revision`;--> statement-breakpoint
ALTER TABLE `dependency_requests` DROP COLUMN `targets`;--> statement-breakpoint
ALTER TABLE `dependency_requests` DROP COLUMN `summary`;--> statement-breakpoint
ALTER TABLE `dependency_requests` DROP COLUMN `direct`;--> statement-breakpoint
ALTER TABLE `dependency_requests` DROP COLUMN `refused`;--> statement-breakpoint
ALTER TABLE `dependency_requests` DROP COLUMN `previous`;--> statement-breakpoint
ALTER TABLE `dependency_requests` DROP COLUMN `policy_generation`;--> statement-breakpoint
ALTER TABLE `dependency_requests` DROP COLUMN `decided_generation`;--> statement-breakpoint
ALTER TABLE `dependency_requests` DROP COLUMN `ended_by`;--> statement-breakpoint
ALTER TABLE `dependency_requests` DROP COLUMN `ended_generation`;--> statement-breakpoint
ALTER TABLE `members` DROP COLUMN `kept_active_at`;--> statement-breakpoint
ALTER TABLE `sdk_resource_bindings` DROP COLUMN `target_path`;--> statement-breakpoint
ALTER TABLE `sdk_resource_bindings` DROP COLUMN `approval_id`;--> statement-breakpoint
ALTER TABLE `workflow_resource_versions` DROP COLUMN `evaluator_hash`;--> statement-breakpoint
ALTER TABLE `workflow_start_receipts` DROP COLUMN `trigger_version`;--> statement-breakpoint
-- By hand: the triggers dropped above, made again without the dropped
-- columns (migrations 0238, 0250 and 0307).
CREATE TRIGGER `workflow_resource_runs_pinned` BEFORE UPDATE ON `workflow_resource_runs`
WHEN OLD.`status` IN ('completed', 'failed', 'cancelled') OR NOT (
	NEW.`id` IS OLD.`id`
	AND NEW.`workflow_resource_id` IS OLD.`workflow_resource_id`
	AND NEW.`version` IS OLD.`version`
	AND NEW.`manifest_hash` IS OLD.`manifest_hash`
	AND NEW.`build_hash` IS OLD.`build_hash`
	AND NEW.`principal_id` IS OLD.`principal_id`
	AND NEW.`created_at` IS OLD.`created_at`
	AND NEW.`root_run_id` IS OLD.`root_run_id`
	AND NEW.`depth` IS OLD.`depth`
	AND NEW.`account_run_id` IS OLD.`account_run_id`
) BEGIN
	SELECT RAISE(ABORT, 'workflow_resource_runs pin what they run, and an ended run stays ended');
END;
--> statement-breakpoint
CREATE TRIGGER `apps_removed_kept` BEFORE UPDATE OF `archived_at`, `archived_by`, `removed_at`, `removed_by`, `owner_id`, `blueprint`, `current_version`, `live_label`, `responsible_id`, `audience_type`, `audience_id` ON `apps`
WHEN OLD.`removed_at` IS NOT NULL
BEGIN
	SELECT RAISE(ABORT, 'apps: a removed App stays as it was removed');
END;
--> statement-breakpoint
CREATE TRIGGER `workflow_resource_versions_immutable_update` BEFORE UPDATE OF `workflow_resource_id`, `version`, `definition_version`, `definition`, `definition_json_hash`, `profile_version`, `contract`, `contract_hash`, `manifest`, `manifest_hash`, `author_id`, `created_at`, `seal_id` ON `workflow_resource_versions`
BEGIN
	SELECT RAISE(ABORT, 'workflow_resource_versions are immutable');
END;
--> statement-breakpoint
CREATE TRIGGER `workflow_start_receipts_immutable_update` BEFORE UPDATE ON `workflow_start_receipts`
WHEN NOT (
	NEW.`id` IS OLD.`id`
	AND NEW.`invoker_type` IS OLD.`invoker_type`
	AND NEW.`invoker_id` IS OLD.`invoker_id`
	AND NEW.`idempotency_key` IS OLD.`idempotency_key`
	AND NEW.`workflow_resource_id` IS OLD.`workflow_resource_id`
	AND NEW.`workflow_resource_version` IS OLD.`workflow_resource_version`
	AND NEW.`manifest_hash` IS OLD.`manifest_hash`
	AND NEW.`origin_app_version` IS OLD.`origin_app_version`
	AND NEW.`principal_id` IS OLD.`principal_id`
	AND NEW.`authority_generation` IS OLD.`authority_generation`
	AND NEW.`input_hash` IS OLD.`input_hash`
	AND NEW.`params_revision` IS OLD.`params_revision`
	AND NEW.`bindings` IS OLD.`bindings`
	AND NEW.`bindings_hash` IS OLD.`bindings_hash`
	AND NEW.`created_at` IS OLD.`created_at`
	AND NEW.`state_withheld` IS OLD.`state_withheld`
	AND OLD.`details_removed_at` IS NULL
	AND NEW.`details_removed_at` IS NOT NULL
	AND NEW.`input` IS NULL
	AND NEW.`params` IS NULL
	AND NEW.`state_hash` IS NULL
) BEGIN
	SELECT RAISE(ABORT, 'workflow_start_receipts are immutable');
END;