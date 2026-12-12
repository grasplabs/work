-- By hand: the version tables' columns take one name each, and what a
-- version or an App holds twice is stored once.
-- Renamed, keeping every row. A rename rewrites what names the column,
-- but for the unique index and the two triggers that carry its old name
-- in their own name or message: dropped, and made again under the new.
DROP TRIGGER `workflow_resource_versions_immutable_insert_definition_version`;--> statement-breakpoint
DROP TRIGGER `workflow_resource_versions_immutable_update`;--> statement-breakpoint
DROP INDEX `workflow_resource_versions_definition_version`;--> statement-breakpoint
ALTER TABLE `workflow_resource_versions` RENAME COLUMN `definition_version` TO `contract_version`;--> statement-breakpoint
ALTER TABLE `workflow_resource_versions` RENAME COLUMN `definition_json_hash` TO `definition_hash`;--> statement-breakpoint
CREATE UNIQUE INDEX `workflow_resource_versions_contract_version` ON `workflow_resource_versions` (`workflow_resource_id`,`contract_version`);--> statement-breakpoint
CREATE TRIGGER `workflow_resource_versions_immutable_insert_contract_version` BEFORE INSERT ON `workflow_resource_versions`
WHEN EXISTS (
	SELECT 1 FROM `workflow_resource_versions`
	WHERE `workflow_resource_id` = NEW.`workflow_resource_id` AND `contract_version` = NEW.`contract_version`
) BEGIN
	SELECT RAISE(ABORT, 'UNIQUE constraint failed: workflow_resource_versions.workflow_resource_id, workflow_resource_versions.contract_version (workflow_resource_versions are immutable)');
END;--> statement-breakpoint
CREATE TRIGGER `workflow_resource_versions_immutable_update` BEFORE UPDATE OF `workflow_resource_id`, `version`, `contract_version`, `definition`, `definition_hash`, `profile_version`, `contract`, `contract_hash`, `manifest`, `manifest_hash`, `author_id`, `created_at`, `seal_id` ON `workflow_resource_versions`
BEGIN
	SELECT RAISE(ABORT, 'workflow_resource_versions are immutable');
END;--> statement-breakpoint
ALTER TABLE `business_store_versions` RENAME COLUMN `operation_manifest_hash` TO `function_manifest_hash`;--> statement-breakpoint
ALTER TABLE `app_webhook_deliveries` RENAME COLUMN `operation` TO `function`;--> statement-breakpoint
-- A version is published while the release its publish tested is stored
-- (`published_manifest_hash`), as src/apps.ts `publishedSql` asks; its
-- `status` said it again, and nothing read it. The trigger asks exactly
-- what `publishedSql` asks, so the database's guard is the code's: it
-- names the status no more, nor lets through a status with no hash.
DROP TRIGGER `apps_current_published`;--> statement-breakpoint
ALTER TABLE `app_versions` DROP COLUMN `status`;--> statement-breakpoint
CREATE TRIGGER `apps_current_published` BEFORE UPDATE OF `current_version` ON `apps`
WHEN NEW.`current_version` IS NOT NULL
	AND NEW.`current_version` IS NOT OLD.`current_version`
	AND NOT EXISTS (SELECT 1 FROM `app_versions` AS `published`
		WHERE `published`.`app_id` = NEW.`id` AND `published`.`version` = NEW.`current_version`
			AND EXISTS (SELECT 1 FROM `sdk_release_manifests` AS `tested`
				WHERE `tested`.`app_id` = `published`.`app_id`
					AND `tested`.`version` = `published`.`version`
					AND `tested`.`manifest_hash` = `published`.`published_manifest_hash`))
BEGIN
	SELECT RAISE(ABORT, 'apps are made current from a published version');
END;--> statement-breakpoint
-- The live version's label is read from the version (`app_versions.label`,
-- joined on `current_version`), as a workflow's is: its copy goes, and
-- the trigger that kept a removed App's row as it was no longer names it.
DROP TRIGGER `apps_removed_kept`;--> statement-breakpoint
ALTER TABLE `apps` DROP COLUMN `live_label`;--> statement-breakpoint
CREATE TRIGGER `apps_removed_kept` BEFORE UPDATE OF `archived_at`, `archived_by`, `removed_at`, `removed_by`, `owner_id`, `blueprint`, `current_version`, `responsible_id`, `audience_type`, `audience_id` ON `apps`
WHEN OLD.`removed_at` IS NOT NULL
BEGIN
	SELECT RAISE(ABORT, 'apps: a removed App stays as it was removed');
END;
