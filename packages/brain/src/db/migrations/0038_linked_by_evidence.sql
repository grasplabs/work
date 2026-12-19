CREATE TABLE `link_seeds` (
	`entity` text NOT NULL,
	`memory` integer NOT NULL,
	`readers` text NOT NULL,
	`type` text NOT NULL,
	`folded` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `moved_memories` (
	`memory` integer PRIMARY KEY NOT NULL,
	`restore` text NOT NULL,
	FOREIGN KEY (`memory`) REFERENCES `memories`(`row`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `memories` ADD `entity_by_evidence` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `memories` ADD `object_by_evidence` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX `memories_entity_row_idx` ON `memories` (`entity`,`row`);--> statement-breakpoint
CREATE INDEX `memories_entity_word_idx` ON `memories` (`entity`) WHERE entity_by_evidence = 0;--> statement-breakpoint
CREATE INDEX `memories_object_word_idx` ON `memories` (`object`) WHERE object_by_evidence = 0;--> statement-breakpoint
-- Never overwritten, as 0008 has it, but for two changes. A memory is
-- retired once (`retired_at` and `retired_change`, from null). And a
-- recount of links (links.ts) moves the side of a memory its add linked
-- on evidence (`entity_by_evidence`, `object_by_evidence`), retired or
-- not, off its entity onto another of the same kind made after it (a
-- greater row), never the store's own nor the memory's other side; a
-- memory that replaces another (`memory_replacements`) follows the one it
-- replaces there, a relation of an entity to itself whole, both sides. A
-- relation's key (`value_key`) then names the entity it relates to now,
-- as the add would have written it (remember.ts `valueKeyFor`). Every
-- memory stored before this keeps neither flag (none is backfilled), so
-- none of them ever moves: their links stay, whatever is erased.
DROP TRIGGER `memories_no_update`;
--> statement-breakpoint
CREATE TRIGGER `memories_no_update` BEFORE UPDATE ON `memories`
WHEN NEW.`id` IS NOT OLD.`id`
	OR ((NEW.`retired_at` IS NOT OLD.`retired_at`
			OR NEW.`retired_change` IS NOT OLD.`retired_change`)
		AND NOT (OLD.`retired_at` IS NULL AND NEW.`retired_at` IS NOT NULL))
	OR NEW.`extractor` IS NOT OLD.`extractor`
	OR NEW.`writer_subject` IS NOT OLD.`writer_subject`
	OR (NEW.`entity` IS NOT OLD.`entity` AND (
		NEW.`entity` < OLD.`entity`
		OR (NEW.`entity` IS NEW.`object` AND OLD.`object` IS NOT OLD.`entity`)
		OR NEW.`entity` IN (SELECT `entity` FROM `own_entity`)
		OR (SELECT `kind` FROM `entities` WHERE `row` = NEW.`entity`)
			IS NOT (SELECT `kind` FROM `entities` WHERE `row` = OLD.`entity`)
		OR NOT (OLD.`entity_by_evidence` OR EXISTS (
			SELECT 1 FROM `memory_replacements` AS `named`
			JOIN `memories` AS `replaced` ON `replaced`.`row` = `named`.`replaced`
			WHERE `named`.`memory` = OLD.`row` AND `replaced`.`entity` = NEW.`entity`))))
	OR (NEW.`object` IS NOT OLD.`object` AND (
		OLD.`object` IS NULL OR NEW.`object` IS NULL OR NEW.`object` < OLD.`object`
		OR NEW.`object` IN (SELECT `entity` FROM `own_entity`)
		OR (SELECT `kind` FROM `entities` WHERE `row` = NEW.`object`)
			IS NOT (SELECT `kind` FROM `entities` WHERE `row` = OLD.`object`)
		OR NOT ((OLD.`object_by_evidence` AND NEW.`object` IS NOT NEW.`entity`)
			OR (OLD.`object` IS OLD.`entity` AND NEW.`object` IS NEW.`entity`))))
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
--> statement-breakpoint
-- What may have held a link and holds it no more, kept for the next
-- recount of the entity's links (links.ts `relinkLost`): a name or
-- identifier gone (a memory's delete, an identifier a person's erasure
-- closed), and every name of a memory retired, hidden by an erasure (a
-- person's, a version's or its writer's), or resting on a source taken
-- out of use or given other readers.
CREATE TRIGGER `link_seeds_name_gone` AFTER DELETE ON `entity_names`
BEGIN
	INSERT INTO `link_seeds` (`entity`, `memory`, `readers`, `type`, `folded`)
	SELECT `entities`.`id`, OLD.`memory`, `m`.`readers`, OLD.`type`, OLD.`folded`
	FROM `memories` AS `m` JOIN `entities` ON `entities`.`row` = OLD.`entity`
	WHERE `m`.`row` = OLD.`memory`;
END;
--> statement-breakpoint
CREATE TRIGGER `link_seeds_retired` AFTER UPDATE OF `retired_at` ON `memories`
WHEN OLD.`retired_at` IS NULL AND NEW.`retired_at` IS NOT NULL
BEGIN
	INSERT INTO `link_seeds` (`entity`, `memory`, `readers`, `type`, `folded`)
	SELECT `entities`.`id`, `n`.`memory`, NEW.`readers`, `n`.`type`, `n`.`folded`
	FROM `entity_names` AS `n` INDEXED BY `entity_names_memory_idx`
	JOIN `entities` ON `entities`.`row` = `n`.`entity`
	WHERE `n`.`memory` = NEW.`row`;
END;
--> statement-breakpoint
CREATE TRIGGER `link_seeds_person_hidden` AFTER INSERT ON `person_erasure_memories`
BEGIN
	INSERT INTO `link_seeds` (`entity`, `memory`, `readers`, `type`, `folded`)
	SELECT `entities`.`id`, `n`.`memory`, `m`.`readers`, `n`.`type`, `n`.`folded`
	FROM `memories` AS `m`
	JOIN `entity_names` AS `n` INDEXED BY `entity_names_memory_idx` ON `n`.`memory` = `m`.`row`
	JOIN `entities` ON `entities`.`row` = `n`.`entity`
	WHERE `m`.`row` = NEW.`memory`;
END;
--> statement-breakpoint
-- A writer's erasure hides every memory of its lineage learned before
-- it from the statement that records it (memories.ts `unerasedSql`),
-- long before the last of them is deleted.
CREATE TRIGGER `link_seeds_writer_erased` AFTER INSERT ON `erasures`
WHEN NEW.`kind` = 'writer'
BEGIN
	INSERT INTO `link_seeds` (`entity`, `memory`, `readers`, `type`, `folded`)
	SELECT `entities`.`id`, `n`.`memory`, `m`.`readers`, `n`.`type`, `n`.`folded`
	FROM `memories` AS `m` INDEXED BY `memories_writer_idx`
	JOIN `entity_names` AS `n` INDEXED BY `entity_names_memory_idx` ON `n`.`memory` = `m`.`row`
	JOIN `entities` ON `entities`.`row` = `n`.`entity`
	WHERE `m`.`writer_subject` = NEW.`subject` AND `m`.`learned_at` < NEW.`erased_at`;
END;
--> statement-breakpoint
CREATE TRIGGER `link_seeds_version_erasing` AFTER INSERT ON `erasing_versions`
BEGIN
	INSERT INTO `link_seeds` (`entity`, `memory`, `readers`, `type`, `folded`)
	SELECT `entities`.`id`, `n`.`memory`, `m`.`readers`, `n`.`type`, `n`.`folded`
	FROM `source_versions` AS `v`
	JOIN `memories` AS `m` ON `m`.`source` = `v`.`source` AND `m`.`version` = `v`.`version`
	JOIN `entity_names` AS `n` INDEXED BY `entity_names_memory_idx` ON `n`.`memory` = `m`.`row`
	JOIN `entities` ON `entities`.`row` = `n`.`entity`
	WHERE `v`.`row` = NEW.`version_row`;
END;
--> statement-breakpoint
CREATE TRIGGER `link_seeds_source_removed` AFTER DELETE ON `current_versions`
BEGIN
	INSERT INTO `link_seeds` (`entity`, `memory`, `readers`, `type`, `folded`)
	SELECT `entities`.`id`, `n`.`memory`, `m`.`readers`, `n`.`type`, `n`.`folded`
	FROM `memories` AS `m` INDEXED BY `memories_version_idx`
	JOIN `entity_names` AS `n` INDEXED BY `entity_names_memory_idx` ON `n`.`memory` = `m`.`row`
	JOIN `entities` ON `entities`.`row` = `n`.`entity`
	WHERE `m`.`source` = OLD.`source`;
END;
--> statement-breakpoint
CREATE TRIGGER `link_seeds_readers_changed` AFTER UPDATE OF `version_row` ON `current_versions`
WHEN (SELECT `reader_set` FROM `source_versions` WHERE `row` = NEW.`version_row`)
	IS NOT (SELECT `reader_set` FROM `source_versions` WHERE `row` = OLD.`version_row`)
BEGIN
	INSERT INTO `link_seeds` (`entity`, `memory`, `readers`, `type`, `folded`)
	SELECT `entities`.`id`, `n`.`memory`, `m`.`readers`, `n`.`type`, `n`.`folded`
	FROM `memories` AS `m` INDEXED BY `memories_version_idx`
	JOIN `entity_names` AS `n` INDEXED BY `entity_names_memory_idx` ON `n`.`memory` = `m`.`row`
	JOIN `entities` ON `entities`.`row` = `n`.`entity`
	WHERE `m`.`source` = NEW.`source`;
END;
