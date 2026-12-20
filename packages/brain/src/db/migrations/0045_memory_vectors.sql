-- An unfinished export may already contain format 5 memories without
-- saidAt. Its queued work drops the files when it sees the failed state.
DELETE FROM export_parts WHERE export IN (SELECT id FROM exports WHERE state='writing');
--> statement-breakpoint
UPDATE exports SET state='failed',finished_at=CAST(unixepoch('subsec')*1000 AS INTEGER)
WHERE state='writing';
--> statement-breakpoint
CREATE TABLE `memory_vector_blocks` (
	`id` integer PRIMARY KEY NOT NULL,
	`model` integer NOT NULL,
	`reader_set` integer NOT NULL,
	`memories` blob NOT NULL,
	`bits` blob NOT NULL,
	FOREIGN KEY (`model`) REFERENCES `vector_models`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`reader_set`) REFERENCES `reader_sets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `memory_vector_blocks_group_idx` ON `memory_vector_blocks` (`model`,`reader_set`);--> statement-breakpoint
CREATE TABLE `memory_vector_codes` (
	`memory` integer NOT NULL,
	`model` integer NOT NULL,
	`reader_set` integer NOT NULL,
	`hash` text NOT NULL,
	`bits` blob NOT NULL,
	`fine` blob NOT NULL,
	`inverse_length` real NOT NULL,
	`block` integer,
	PRIMARY KEY(`memory`, `model`),
	FOREIGN KEY (`memory`) REFERENCES `memories`(`row`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`model`) REFERENCES `vector_models`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`reader_set`) REFERENCES `reader_sets`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`block`) REFERENCES `memory_vector_blocks`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `memory_vector_codes_group_idx` ON `memory_vector_codes` (`model`,`reader_set`,`block`);--> statement-breakpoint
CREATE INDEX `memory_vector_codes_block_idx` ON `memory_vector_codes` (`block`);--> statement-breakpoint
CREATE INDEX `memory_vector_codes_reuse_idx` ON `memory_vector_codes` (`model`,`reader_set`,`hash`);--> statement-breakpoint
ALTER TABLE `embedding_state` ADD `memory_cursor` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `memories` ADD `said_at` integer;
--> statement-breakpoint
DROP TRIGGER `memories_no_update`;
--> statement-breakpoint
CREATE TRIGGER `memories_no_update` BEFORE UPDATE ON `memories`
WHEN NEW.`id` IS NOT OLD.`id`
	OR ((NEW.`retired_at` IS NOT OLD.`retired_at`
			OR NEW.`retired_change` IS NOT OLD.`retired_change`)
		AND NOT (OLD.`retired_at` IS NULL AND NEW.`retired_at` IS NOT NULL))
	OR NEW.`extractor` IS NOT OLD.`extractor`
	OR NEW.`writer_subject` IS NOT OLD.`writer_subject`
	OR NEW.`row` IS NOT OLD.`row`
	OR NEW.`entity` IS NOT OLD.`entity` OR NEW.`object` IS NOT OLD.`object`
	OR NEW.`value_key` IS NOT OLD.`value_key`
	OR NEW.`attribute` IS NOT OLD.`attribute`
	OR NEW.`value` IS NOT OLD.`value`
	OR NEW.`one_value` IS NOT OLD.`one_value` OR NEW.`type` IS NOT OLD.`type`
	OR NEW.`statement` IS NOT OLD.`statement` OR NEW.`quote` IS NOT OLD.`quote`
	OR NEW.`source` IS NOT OLD.`source` OR NEW.`version` IS NOT OLD.`version`
	OR NEW.`subject` IS NOT OLD.`subject` OR NEW.`writer` IS NOT OLD.`writer`
	OR NEW.`lineage` IS NOT OLD.`lineage` OR NEW.`lineage_order` IS NOT OLD.`lineage_order`
	OR NEW.`said_at` IS NOT OLD.`said_at`
	OR NEW.`speaker` IS NOT OLD.`speaker` OR NEW.`valid_from` IS NOT OLD.`valid_from`
	OR NEW.`valid_until` IS NOT OLD.`valid_until` OR NEW.`learned_at` IS NOT OLD.`learned_at`
	OR NEW.`readers` IS NOT OLD.`readers`
BEGIN
	SELECT RAISE(ABORT, 'memories are added, never written over');
END;
