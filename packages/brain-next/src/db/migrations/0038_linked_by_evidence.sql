ALTER TABLE `memories` ADD `entity_by_evidence` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `memories` ADD `object_by_evidence` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX `memories_entity_row_idx` ON `memories` (`entity`,`row`);--> statement-breakpoint
-- Never overwritten, as 0008 has it, but for one change: an erasure's
-- withdrawal of links (forget.ts `withdrawLinks`) moves a memory, a
-- retired one too, off an entity onto one made after it (a greater row),
-- and a relation's key (`value_key`) with what it relates to. Nothing
-- else of it is ever written but the moment it is retired, once.
DROP TRIGGER `memories_no_update`;
--> statement-breakpoint
CREATE TRIGGER `memories_no_update` BEFORE UPDATE ON `memories`
WHEN (OLD.`retired_at` IS NOT NULL AND (
		NEW.`retired_at` IS NOT OLD.`retired_at`
		OR NEW.`retired_change` IS NOT OLD.`retired_change`
		OR NEW.`extractor` IS NOT OLD.`extractor`
		OR NEW.`writer_subject` IS NOT OLD.`writer_subject`))
	OR NEW.`id` IS NOT OLD.`id` OR NEW.`entity` < OLD.`entity`
	OR (NEW.`object` IS NOT OLD.`object` AND (OLD.`object` IS NULL
		OR NEW.`object` IS NULL OR NEW.`object` < OLD.`object`))
	OR (NEW.`value_key` IS NOT OLD.`value_key` AND NEW.`object` IS OLD.`object`)
	OR NEW.`entity_by_evidence` IS NOT OLD.`entity_by_evidence`
	OR NEW.`object_by_evidence` IS NOT OLD.`object_by_evidence`
	OR NEW.`attribute` IS NOT OLD.`attribute`
	OR NEW.`value` IS NOT OLD.`value`
	OR NEW.`one_value` IS NOT OLD.`one_value` OR NEW.`type` IS NOT OLD.`type`
	OR NEW.`statement` IS NOT OLD.`statement` OR NEW.`quote` IS NOT OLD.`quote`
	OR NEW.`source` IS NOT OLD.`source` OR NEW.`version` IS NOT OLD.`version`
	OR NEW.`subject` IS NOT OLD.`subject` OR NEW.`writer` IS NOT OLD.`writer`
	OR NEW.`lineage` IS NOT OLD.`lineage` OR NEW.`lineage_order` IS NOT OLD.`lineage_order`
	OR NEW.`speaker` IS NOT OLD.`speaker` OR NEW.`valid_from` IS NOT OLD.`valid_from`
	OR NEW.`valid_until` IS NOT OLD.`valid_until` OR NEW.`learned_at` IS NOT OLD.`learned_at`
	OR NEW.`readers` IS NOT OLD.`readers`
BEGIN
	SELECT RAISE(ABORT, 'memories are added, never written over');
END;
