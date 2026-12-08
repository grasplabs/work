ALTER TABLE `records` ADD `part_of` text;--> statement-breakpoint
CREATE INDEX `records_part_of` ON `records` (`part_of`) WHERE "records"."part_of" IS NOT NULL;--> statement-breakpoint
ALTER TABLE `staged_records` ADD `part_of` text;