-- An App's draft keeps the picture its builder's browser takes of its
-- build (app-pictures.ts), moved to the version it is published as. The
-- versions' pictures before it were set by hand through a call nothing in
-- the product made, so none is known to show only made-up records: none
-- is named from here, so none is served, and their objects go with their
-- App. The release before reads no picture then, as for a version without.
ALTER TABLE `apps` ADD `draft_picture` text;--> statement-breakpoint
ALTER TABLE `apps` ADD `draft_picture_revision` integer;--> statement-breakpoint
UPDATE `app_versions` SET `picture` = NULL;
