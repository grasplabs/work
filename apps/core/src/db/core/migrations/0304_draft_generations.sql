ALTER TABLE `apps` ADD `draft_generation` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `apps` ADD `draft_from_revision` integer;--> statement-breakpoint
ALTER TABLE `apps` ADD `draft_made_live_by` text;--> statement-breakpoint
ALTER TABLE `workflow_resources` ADD `draft_generation` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `workflow_resources` ADD `draft_from_revision` integer;--> statement-breakpoint
ALTER TABLE `workflow_resources` ADD `draft_made_live_by` text;--> statement-breakpoint
ALTER TABLE `workflow_resources` ADD `draft_erased_at` integer;--> statement-breakpoint
ALTER TABLE `workflow_resources` ADD `draft_erase_tried_at` integer;--> statement-breakpoint
-- Whatever changes what a draft is over moves its subject's generation on,
-- whichever release made the change, so its draft's object follows at its
-- next call (src/draft-store.ts, the fence). A new live version also
-- clears who published it and from which draft revision: the batch that
-- published it sets both after this, and a release that doesn't leaves
-- them unknown.
CREATE TRIGGER `apps_draft_generation` AFTER UPDATE OF `current_version`, `archived_at`, `removed_at` ON `apps`
WHEN OLD.`current_version` IS NOT NEW.`current_version`
	OR OLD.`archived_at` IS NOT NEW.`archived_at`
	OR OLD.`removed_at` IS NOT NEW.`removed_at`
BEGIN
	UPDATE `apps` SET
		`draft_generation` = `draft_generation` + 1,
		`draft_from_revision` = CASE WHEN OLD.`current_version` IS NOT NEW.`current_version` THEN NULL ELSE `draft_from_revision` END,
		`draft_made_live_by` = CASE WHEN OLD.`current_version` IS NOT NEW.`current_version` THEN NULL ELSE `draft_made_live_by` END
	WHERE `id` = NEW.`id`;
END;
--> statement-breakpoint
CREATE TRIGGER `workflow_resources_draft_generation` AFTER UPDATE OF `current_version`, `deleted_at` ON `workflow_resources`
WHEN OLD.`current_version` IS NOT NEW.`current_version`
	OR OLD.`deleted_at` IS NOT NEW.`deleted_at`
BEGIN
	UPDATE `workflow_resources` SET
		`draft_generation` = `draft_generation` + 1,
		`draft_from_revision` = CASE WHEN OLD.`current_version` IS NOT NEW.`current_version` THEN NULL ELSE `draft_from_revision` END,
		`draft_made_live_by` = CASE WHEN OLD.`current_version` IS NOT NEW.`current_version` THEN NULL ELSE `draft_made_live_by` END
	WHERE `id` = NEW.`id`;
END;
--> statement-breakpoint
-- A workflow deleted before this release has no draft in an object to
-- erase: none is made just to mark it erased.
UPDATE `workflow_resources` SET `draft_erased_at` = `deleted_at` WHERE `deleted_at` IS NOT NULL;
