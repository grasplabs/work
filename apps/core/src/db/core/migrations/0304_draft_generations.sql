ALTER TABLE `app_versions` ADD `from_revision` integer;--> statement-breakpoint
ALTER TABLE `apps` ADD `draft_generation` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `workflow_resource_versions` ADD `from_revision` integer;--> statement-breakpoint
ALTER TABLE `workflow_resources` ADD `draft_generation` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `workflow_resources` ADD `draft_erased_at` integer;--> statement-breakpoint
-- Whatever changes what a draft is over moves its subject's generation on,
-- whichever release made the change: its draft's object follows at its
-- next call (src/draft-store.ts, the fence).
CREATE TRIGGER `apps_draft_generation` AFTER UPDATE OF `current_version`, `archived_at`, `removed_at` ON `apps`
WHEN OLD.`current_version` IS NOT NEW.`current_version`
	OR OLD.`archived_at` IS NOT NEW.`archived_at`
	OR OLD.`removed_at` IS NOT NEW.`removed_at`
BEGIN
	UPDATE `apps` SET `draft_generation` = `draft_generation` + 1 WHERE `id` = NEW.`id`;
END;
--> statement-breakpoint
CREATE TRIGGER `workflow_resources_draft_generation` AFTER UPDATE OF `current_version`, `deleted_at` ON `workflow_resources`
WHEN OLD.`current_version` IS NOT NEW.`current_version`
	OR OLD.`deleted_at` IS NOT NEW.`deleted_at`
BEGIN
	UPDATE `workflow_resources` SET `draft_generation` = `draft_generation` + 1 WHERE `id` = NEW.`id`;
END;
--> statement-breakpoint
-- A workflow's draft lives in its own object from this release on, which
-- starts empty: a workflow deleted before has nothing there to erase.
UPDATE `workflow_resources` SET `draft_erased_at` = `deleted_at` WHERE `deleted_at` IS NOT NULL;
