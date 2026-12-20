ALTER TABLE `memories` ADD `chunk_position` integer;--> statement-breakpoint
ALTER TABLE `memories` ADD `quote_start` integer;--> statement-breakpoint
ALTER TABLE `memories` ADD `quote_end` integer CONSTRAINT `memories_span` CHECK (
    (chunk_position IS NULL AND quote_start IS NULL AND quote_end IS NULL)
    OR (chunk_position IS NOT NULL AND chunk_position >= 0
      AND quote_start IS NOT NULL AND quote_start >= 0
      AND quote_end IS NOT NULL AND quote_end > quote_start)
);
--> statement-breakpoint
ALTER TABLE `memory_ins` ADD `chunk_position` integer;--> statement-breakpoint
ALTER TABLE `memory_ins` ADD `quote_start` integer;--> statement-breakpoint
ALTER TABLE `memory_ins` ADD `quote_end` integer CONSTRAINT `memory_ins_span` CHECK (
    (chunk_position IS NULL AND quote_start IS NULL AND quote_end IS NULL)
    OR (chunk_position IS NOT NULL AND chunk_position >= 0
      AND quote_start IS NOT NULL AND quote_start >= 0
      AND quote_end IS NOT NULL AND quote_end > quote_start)
);
--> statement-breakpoint
-- Recheck earlier verdicts and out pairs with sign-sensitive quote rules.
UPDATE current_versions SET judged_row = NULL WHERE judged_row IS NOT NULL;
--> statement-breakpoint
DELETE FROM memory_judging_places;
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
	OR NEW.`chunk_position` IS NOT OLD.`chunk_position`
	OR NEW.`quote_start` IS NOT OLD.`quote_start` OR NEW.`quote_end` IS NOT OLD.`quote_end`
	OR NEW.`said_at` IS NOT OLD.`said_at`
	OR NEW.`speaker` IS NOT OLD.`speaker` OR NEW.`valid_from` IS NOT OLD.`valid_from`
	OR NEW.`valid_until` IS NOT OLD.`valid_until` OR NEW.`learned_at` IS NOT OLD.`learned_at`
	OR NEW.`readers` IS NOT OLD.`readers`
BEGIN
	SELECT RAISE(ABORT, 'memories are added, never written over');
END;
