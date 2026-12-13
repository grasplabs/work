ALTER TABLE `current_versions` ADD `about_kind` text;--> statement-breakpoint
ALTER TABLE `current_versions` ADD `about_at` integer;--> statement-breakpoint
ALTER TABLE `current_versions` ADD `about` text;--> statement-breakpoint
CREATE INDEX `current_versions_about_idx` ON `current_versions` (`about_kind`,`about_at`) WHERE about_kind IS NOT NULL;