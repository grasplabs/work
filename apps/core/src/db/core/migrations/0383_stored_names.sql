-- By hand: the tables take the names the code gives what they hold. A rename
-- keeps every row, and takes each trigger and reference that names the table
-- along. Only the names of indexes and triggers stay behind: those are made again.
ALTER TABLE `business_stores` RENAME TO `data_stores`;--> statement-breakpoint
ALTER TABLE `sdk_artifacts` RENAME TO `sealed_artifacts`;--> statement-breakpoint
ALTER TABLE `sdk_artifact_refs` RENAME TO `sealed_artifact_refs`;--> statement-breakpoint
ALTER TABLE `sdk_release_manifests` RENAME TO `release_manifests`;--> statement-breakpoint
ALTER TABLE `sdk_release_pins` RENAME TO `release_pins`;--> statement-breakpoint
ALTER TABLE `sdk_resource_bindings` RENAME TO `resource_bindings`;--> statement-breakpoint
DROP INDEX `sdk_artifact_refs_sha256`;--> statement-breakpoint
CREATE INDEX `sealed_artifact_refs_sha256` ON `sealed_artifact_refs` (`sha256`);--> statement-breakpoint
DROP INDEX `sdk_release_manifests_seal`;--> statement-breakpoint
CREATE INDEX `release_manifests_seal` ON `release_manifests` (`seal_id`);--> statement-breakpoint
DROP TRIGGER `sdk_release_manifests_removed_app_insert`;--> statement-breakpoint
CREATE TRIGGER `release_manifests_removed_app_insert` BEFORE INSERT ON `release_manifests`
WHEN EXISTS (SELECT 1 FROM `apps` WHERE `id` = NEW.`app_id` AND `removed_at` IS NOT NULL)
BEGIN
	SELECT RAISE(ABORT, 'release_manifests: takes nothing new for a removed App');
END;
--> statement-breakpoint
DROP TRIGGER `sdk_resource_bindings_removed_app_insert`;--> statement-breakpoint
CREATE TRIGGER `resource_bindings_removed_app_insert` BEFORE INSERT ON `resource_bindings`
WHEN EXISTS (SELECT 1 FROM `apps` WHERE `id` = NEW.`resource_id` AND `removed_at` IS NOT NULL)
BEGIN
	SELECT RAISE(ABORT, 'resource_bindings: takes nothing new for a removed App');
END;
