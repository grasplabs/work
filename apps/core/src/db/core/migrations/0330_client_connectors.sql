CREATE TABLE `client_connectors` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`deleted_at` integer,
	`deleted_by` text,
	`draft_generation` integer DEFAULT 0 NOT NULL,
	`draft_erased_at` integer,
	`draft_erase_tried_at` integer
);
--> statement-breakpoint
-- A connector's deletion moves its generation on, whichever release made
-- it, so its draft's object follows at its next call (src/draft-store.ts,
-- the fence), as a workflow's does (0304).
CREATE TRIGGER `client_connectors_draft_generation` AFTER UPDATE OF `deleted_at` ON `client_connectors`
WHEN OLD.`deleted_at` IS NOT NEW.`deleted_at`
BEGIN
	UPDATE `client_connectors` SET `draft_generation` = `draft_generation` + 1
	WHERE `id` = NEW.`id`;
END;
