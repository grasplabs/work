-- By hand, after drizzle-kit's: the one cut of the stored definition
-- formats (app/1, workflow/1).
--
-- The `grasp` binding and the platform statistics it served are gone:
-- each App's binding of that kind goes, and each platform permission
-- whose only action was reading the statistics (pending requests
-- included), so no reader meets a kind or an action it no longer knows.
DELETE FROM `app_resource_bindings` WHERE `kind` = 'grasp';--> statement-breakpoint
DELETE FROM `permissions` WHERE `object_type` = 'platform'
	AND json_array_length(`actions`) = 1
	AND json_extract(`actions`, '$[0]') = 'statistics';--> statement-breakpoint
-- A version's and a blueprint's definition, and a version's definition
-- hash, are never empty: every writer fills them. The rebuild drops each
-- trigger on the two tables, made again after it as migrations 0170 and
-- 0228 made them, and `apps_current_published`, which reads
-- `app_versions`, is dropped for it and made again as 0345 made it. A
-- row without one can't be read (versions.ts, `readStored`), and none is
-- stored: deleted, so the rebuild takes every row there is.
DELETE FROM `app_versions` WHERE `definition` IS NULL OR `definition_hash` IS NULL;--> statement-breakpoint
DELETE FROM `blueprints` WHERE `definition` IS NULL;--> statement-breakpoint
DROP TRIGGER `apps_current_published`;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_app_versions` (
	`app_id` text NOT NULL,
	`version` integer NOT NULL,
	`parent` integer,
	`tree` text NOT NULL,
	`definition` text NOT NULL,
	`definition_hash` text NOT NULL,
	`files` integer NOT NULL,
	`author_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`pages` integer DEFAULT false NOT NULL,
	`label` text,
	`published_manifest_hash` text,
	`picture` text,
	PRIMARY KEY(`app_id`, `version`),
	FOREIGN KEY (`app_id`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_app_versions`("app_id", "version", "parent", "tree", "definition", "definition_hash", "files", "author_id", "created_at", "pages", "label", "published_manifest_hash", "picture") SELECT "app_id", "version", "parent", "tree", "definition", "definition_hash", "files", "author_id", "created_at", "pages", "label", "published_manifest_hash", "picture" FROM `app_versions`;--> statement-breakpoint
DROP TABLE `app_versions`;--> statement-breakpoint
ALTER TABLE `__new_app_versions` RENAME TO `app_versions`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `app_versions_label` ON `app_versions` (`app_id`,`label`);--> statement-breakpoint
CREATE TABLE `__new_blueprints` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`description` text NOT NULL,
	`tree` text NOT NULL,
	`definition` text NOT NULL,
	`app_id` text,
	`version` integer,
	`permissions` text NOT NULL,
	`workflows` text DEFAULT '[]' NOT NULL,
	`marked_by` text,
	`marked_at` integer NOT NULL,
	FOREIGN KEY (`app_id`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_blueprints`("id", "name", "description", "tree", "definition", "app_id", "version", "permissions", "workflows", "marked_by", "marked_at") SELECT "id", "name", "description", "tree", "definition", "app_id", "version", "permissions", "workflows", "marked_by", "marked_at" FROM `blueprints`;--> statement-breakpoint
DROP TABLE `blueprints`;--> statement-breakpoint
ALTER TABLE `__new_blueprints` RENAME TO `blueprints`;--> statement-breakpoint
CREATE UNIQUE INDEX `blueprints_app_version_idx` ON `blueprints` (`app_id`,`version`);--> statement-breakpoint
CREATE TRIGGER `app_versions_removed_app_insert` BEFORE INSERT ON `app_versions`
WHEN EXISTS (SELECT 1 FROM `apps` WHERE `id` = NEW.`app_id` AND `removed_at` IS NOT NULL)
BEGIN
	SELECT RAISE(ABORT, 'app_versions: takes nothing new for a removed App');
END;--> statement-breakpoint
CREATE TRIGGER `app_versions_definition_immutable` BEFORE UPDATE OF `definition`, `definition_hash` ON `app_versions`
WHEN NEW.`definition` IS NOT OLD.`definition`
	OR NEW.`definition_hash` IS NOT OLD.`definition_hash`
BEGIN
	SELECT RAISE(ABORT, 'A version''s definition never changes');
END;--> statement-breakpoint
CREATE TRIGGER `blueprints_removed_app_insert` BEFORE INSERT ON `blueprints`
WHEN EXISTS (SELECT 1 FROM `apps` WHERE `id` = NEW.`app_id` AND `removed_at` IS NOT NULL)
BEGIN
	SELECT RAISE(ABORT, 'blueprints: takes nothing new for a removed App');
END;--> statement-breakpoint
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
-- A workflow version's format is its definition's `$schema`: the column
-- that said it again goes. The trigger that names it is dropped first
-- and made again without it, as migration 0345 made it.
DROP TRIGGER `workflow_resource_versions_immutable_update`;--> statement-breakpoint
ALTER TABLE `workflow_resource_versions` DROP COLUMN `profile_version`;--> statement-breakpoint
CREATE TRIGGER `workflow_resource_versions_immutable_update` BEFORE UPDATE OF `workflow_resource_id`, `version`, `contract_version`, `definition`, `definition_hash`, `contract`, `contract_hash`, `manifest`, `manifest_hash`, `author_id`, `created_at`, `seal_id` ON `workflow_resource_versions`
BEGIN
	SELECT RAISE(ABORT, 'workflow_resource_versions are immutable');
END;
