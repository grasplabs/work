ALTER TABLE `records` ADD `part_of` text;--> statement-breakpoint
CREATE INDEX `records_part_of` ON `records` (`part_of`);--> statement-breakpoint
ALTER TABLE `staged_records` ADD `part_of` text;