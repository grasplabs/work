CREATE TABLE `restore_withdrawals` (
	`entity` text PRIMARY KEY NOT NULL,
	`after` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `memories` ADD `entity_by_evidence` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `memories` ADD `object_by_evidence` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX `memories_entity_row_idx` ON `memories` (`entity`,`row`);--> statement-breakpoint
-- Never overwritten, as 0008 has it, but for one change: an erasure's
-- withdrawal of a link (forget.ts `withdrawLinks`) moves the side of a
-- memory its add linked on evidence (`entity_by_evidence`,
-- `object_by_evidence`), a retired one too, off its entity onto another
-- of the same kind made after it (a greater row), never the store's own
-- nor the other side's; a memory that replaces another
-- (`memory_replacements`) follows the one it replaces there, whatever its
-- own link. A relation's key (`value_key`) then names the entity it
-- relates to now, as the add would have written it (remember.ts
-- `valueKeyFor`). Every memory stored before this kept neither flag, so
-- none of them moves. Nothing else of it is ever written but the moment
-- it is retired, once.
DROP TRIGGER `memories_no_update`;
--> statement-breakpoint
CREATE TRIGGER `memories_no_update` BEFORE UPDATE ON `memories`
WHEN (OLD.`retired_at` IS NOT NULL AND (
		NEW.`retired_at` IS NOT OLD.`retired_at`
		OR NEW.`retired_change` IS NOT OLD.`retired_change`
		OR NEW.`extractor` IS NOT OLD.`extractor`
		OR NEW.`writer_subject` IS NOT OLD.`writer_subject`))
	OR NEW.`id` IS NOT OLD.`id`
	OR (NEW.`entity` IS NOT OLD.`entity` AND (
		NEW.`entity` < OLD.`entity` OR NEW.`entity` IS NEW.`object`
		OR NEW.`entity` IN (SELECT `entity` FROM `own_entity`)
		OR (SELECT `kind` FROM `entities` WHERE `row` = NEW.`entity`)
			IS NOT (SELECT `kind` FROM `entities` WHERE `row` = OLD.`entity`)
		OR NOT (OLD.`entity_by_evidence` OR EXISTS (
			SELECT 1 FROM `memory_replacements` AS `named`
			JOIN `memories` AS `replaced` ON `replaced`.`row` = `named`.`replaced`
			WHERE `named`.`memory` = OLD.`row` AND `replaced`.`entity` = NEW.`entity`))))
	OR (NEW.`object` IS NOT OLD.`object` AND (
		OLD.`object` IS NULL OR NEW.`object` IS NULL OR NEW.`object` < OLD.`object`
		OR NEW.`object` IS NEW.`entity` OR NOT OLD.`object_by_evidence`
		OR NEW.`object` IN (SELECT `entity` FROM `own_entity`)
		OR (SELECT `kind` FROM `entities` WHERE `row` = NEW.`object`)
			IS NOT (SELECT `kind` FROM `entities` WHERE `row` = OLD.`object`)))
	OR NEW.`value_key` IS NOT (
		SELECT CASE
			WHEN NEW.`object` IS OLD.`object` THEN OLD.`value_key`
			WHEN OLD.`value_key` = `old`.`id` THEN `new`.`id`
			WHEN substr(OLD.`value_key`, -length(`old`.`id`) - 1) = ':' || `old`.`id`
				THEN substr(OLD.`value_key`, 1, length(OLD.`value_key`) - length(`old`.`id`)) || `new`.`id`
			ELSE OLD.`value_key`
		END
		FROM (SELECT 1) LEFT JOIN `entities` AS `old` ON `old`.`row` = OLD.`object`
		LEFT JOIN `entities` AS `new` ON `new`.`row` = NEW.`object`)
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
--> statement-breakpoint
-- A relation never relates an entity to itself on evidence (remember.ts
-- `entityRowsOf`): which names each side gave it couldn't be told apart,
-- so neither side's link could be withdrawn alone.
CREATE TRIGGER `memories_no_self_link` BEFORE INSERT ON `memories`
WHEN NEW.`object` = NEW.`entity`
	AND (NEW.`entity_by_evidence` OR NEW.`object_by_evidence`)
BEGIN
	SELECT RAISE(ABORT, 'a relation never relates an entity to itself on evidence');
END;
--> statement-breakpoint
-- A name or identifier moves only with the side of the memory that gave
-- it, off the entity that side left onto the one it is on now; nothing
-- else of it is ever written.
CREATE TRIGGER `entity_names_no_update` BEFORE UPDATE ON `entity_names`
WHEN NEW.`memory` IS NOT OLD.`memory` OR NEW.`type` IS NOT OLD.`type`
	OR NEW.`value` IS NOT OLD.`value` OR NEW.`folded` IS NOT OLD.`folded`
	OR NOT EXISTS (
		SELECT 1 FROM `memories` AS `m` WHERE `m`.`row` = NEW.`memory`
			AND (`m`.`entity` = NEW.`entity` OR `m`.`object` IS NEW.`entity`)
			AND `m`.`entity` IS NOT OLD.`entity` AND `m`.`object` IS NOT OLD.`entity`)
BEGIN
	SELECT RAISE(ABORT, 'a name moves only with the memory that gave it');
END;
