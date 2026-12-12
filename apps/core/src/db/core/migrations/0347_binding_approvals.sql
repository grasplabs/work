-- By hand, after drizzle-kit's: one table for what an admin approves of
-- the bindings Apps and workflows declare, and one for the store each App
-- release binds.
--
-- `binding_approvals` takes every row of `app_resource_bindings` and of
-- `workflow_binding_approvals`, active and revoked (the audit log names
-- revoked ones), those that named an HTTP connection too, as they are.
-- An App's declaration is its declaration's hash, a workflow's its
-- catalog contract's fingerprint: each row's declaration of its version
-- (`sdk_resource_bindings.schema_hash`). An App's `fingerprint` stays the
-- contract its target served as approved; a workflow's has none. Every
-- connector target names the contract it serves (`contract`): an App's
-- is the contract it declared, its row's `contract_id`. A workflow's
-- event listening and its connection owner's consent come along; an
-- App's approval has neither.
CREATE TABLE `binding_approvals` (
	`id` text PRIMARY KEY NOT NULL,
	`subject_type` text NOT NULL,
	`subject_id` text NOT NULL,
	`alias` text NOT NULL,
	`kind` text NOT NULL,
	`contract_id` text NOT NULL,
	`declaration_hash` text NOT NULL,
	`fingerprint` text,
	`target` text NOT NULL,
	`reviewed_version` integer NOT NULL,
	`status` text NOT NULL,
	`approved_by` text NOT NULL,
	`approved_at` integer NOT NULL,
	`revoked_by` text,
	`revoked_at` integer,
	`event_listen` text,
	`owner_consented_by` text,
	`owner_consented_at` integer
);
--> statement-breakpoint
INSERT INTO `binding_approvals` (`id`, `subject_type`, `subject_id`, `alias`, `kind`, `contract_id`, `declaration_hash`, `fingerprint`, `target`, `reviewed_version`, `status`, `approved_by`, `approved_at`, `revoked_by`, `revoked_at`)
	SELECT `id`, 'app', `app_id`, `alias`, `kind`, `contract_id`, `declaration_hash`, `fingerprint`,
		CASE WHEN `kind` = 'connector' AND json_valid(`target`) AND json_type(`target`) = 'object' THEN json_set(`target`, '$.contract', `contract_id`) ELSE `target` END,
		`reviewed_version`, `status`, `approved_by`, `approved_at`, `revoked_by`, `revoked_at`
	FROM `app_resource_bindings`;--> statement-breakpoint
INSERT INTO `binding_approvals` (`id`, `subject_type`, `subject_id`, `alias`, `kind`, `contract_id`, `declaration_hash`, `target`, `reviewed_version`, `status`, `approved_by`, `approved_at`, `revoked_by`, `revoked_at`, `event_listen`, `owner_consented_by`, `owner_consented_at`)
	SELECT `id`, 'workflow', `workflow_resource_id`, `alias`, `kind`, `contract_id`, `fingerprint`, `target`,
		`reviewed_version`, `status`, `approved_by`, `approved_at`, `revoked_by`, `revoked_at`,
		`event_listen`, `owner_consented_by`, `owner_consented_at`
	FROM `workflow_binding_approvals`;--> statement-breakpoint
DROP TABLE `app_resource_bindings`;--> statement-breakpoint
DROP TABLE `workflow_binding_approvals`;--> statement-breakpoint
CREATE UNIQUE INDEX `binding_approvals_declaration_idx` ON `binding_approvals` (`subject_type`,`subject_id`,`alias`,`kind`,`contract_id`,`declaration_hash`) WHERE "binding_approvals"."status" = 'active';--> statement-breakpoint
CREATE INDEX `binding_approvals_subject_idx` ON `binding_approvals` (`subject_type`,`subject_id`);--> statement-breakpoint
-- Each App release's store moves to a table of its own, every row of it;
-- `sdk_resource_bindings` keeps the bindings versions declare, and no
-- longer the store's definition, which only a store row had.
CREATE TABLE `app_release_stores` (
	`app_id` text NOT NULL,
	`version` integer NOT NULL,
	`store_id` text NOT NULL,
	`store_version` integer,
	`schema_hash` text NOT NULL,
	`manifest_hash` text NOT NULL,
	PRIMARY KEY(`app_id`, `version`)
);
--> statement-breakpoint
INSERT INTO `app_release_stores` (`app_id`, `version`, `store_id`, `store_version`, `schema_hash`, `manifest_hash`)
	SELECT `resource_id`, `resource_version`, `target_id`, `target_version`, `schema_hash`, `manifest_hash`
	FROM `sdk_resource_bindings` WHERE `kind` = 'store';--> statement-breakpoint
DELETE FROM `sdk_resource_bindings` WHERE `kind` = 'store';--> statement-breakpoint
CREATE INDEX `app_release_stores_store_idx` ON `app_release_stores` (`store_id`);--> statement-breakpoint
DROP INDEX `sdk_resource_bindings_target`;--> statement-breakpoint
ALTER TABLE `sdk_resource_bindings` DROP COLUMN `target_version`;--> statement-breakpoint
-- The live Apps, whose bindings may wait on an admin, read a page at a
-- time (binding-requests.ts), as `workflow_resources_live_idx` reads the
-- live workflows.
CREATE INDEX `apps_live_idx` ON `apps` (`created_at`,`id`) WHERE removed_at IS NULL AND current_version IS NOT NULL;--> statement-breakpoint
-- Keep GRA-1120's removed-App database guard on both new tables (migration
-- 0170's triggers on `app_resource_bindings` dropped with that table, and
-- `app_release_stores` split out of `sdk_resource_bindings`).
CREATE TRIGGER `binding_approvals_removed_app_insert` BEFORE INSERT ON `binding_approvals`
WHEN NEW.`subject_type` = 'app' AND EXISTS (SELECT 1 FROM `apps` WHERE `id` = NEW.`subject_id` AND `removed_at` IS NOT NULL)
BEGIN
	SELECT RAISE(ABORT, 'binding_approvals: takes nothing new for a removed App');
END;--> statement-breakpoint
CREATE TRIGGER `binding_approvals_removed_app_update` BEFORE UPDATE ON `binding_approvals`
WHEN NEW.`status` = 'active' AND OLD.`status` <> 'active' AND NEW.`subject_type` = 'app' AND EXISTS (SELECT 1 FROM `apps` WHERE `id` = NEW.`subject_id` AND `removed_at` IS NOT NULL)
BEGIN
	SELECT RAISE(ABORT, 'binding_approvals: takes nothing new for a removed App');
END;--> statement-breakpoint
CREATE TRIGGER `app_release_stores_removed_app_insert` BEFORE INSERT ON `app_release_stores`
WHEN EXISTS (SELECT 1 FROM `apps` WHERE `id` = NEW.`app_id` AND `removed_at` IS NOT NULL)
BEGIN
	SELECT RAISE(ABORT, 'app_release_stores: takes nothing new for a removed App');
END;
