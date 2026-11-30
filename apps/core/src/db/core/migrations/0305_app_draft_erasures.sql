ALTER TABLE `apps` ADD `draft_erased_at` integer;--> statement-breakpoint
ALTER TABLE `apps` ADD `draft_erase_tried_at` integer;--> statement-breakpoint
-- An App removed before this release had its draft's object discarded at
-- its removal (app-removal.ts), and held no draft of its own yet: none is
-- erased again just to mark it.
UPDATE `apps` SET `draft_erased_at` = `removed_at` WHERE `removed_at` IS NOT NULL;
