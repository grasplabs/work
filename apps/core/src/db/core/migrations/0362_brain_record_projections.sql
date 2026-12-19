ALTER TABLE `brain_records` ADD `projection` text DEFAULT 'add';--> statement-breakpoint
ALTER TABLE `brain_records` ADD `projected_source` text;--> statement-breakpoint
CREATE UNIQUE INDEX `brain_records_source_idx` ON `brain_records` (`projected_source`);--> statement-breakpoint
CREATE INDEX `brain_records_projection_idx` ON `brain_records` (`projection`,`position`) WHERE projection IS NOT NULL;