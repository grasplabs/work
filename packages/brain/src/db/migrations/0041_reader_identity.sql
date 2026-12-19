-- An unfinished export already contains format 4 lines. Its queued
-- work drops the files once it sees the failed state.
DELETE FROM export_parts WHERE export IN (SELECT id FROM exports WHERE state='writing');
--> statement-breakpoint
UPDATE exports SET state='failed',finished_at=CAST(unixepoch('subsec')*1000 AS INTEGER)
WHERE state='writing';
--> statement-breakpoint
DROP TRIGGER `memories_no_update`;
--> statement-breakpoint
DROP TRIGGER `memories_no_self_link`;
--> statement-breakpoint
DROP TRIGGER `entity_names_no_update`;
--> statement-breakpoint
DROP TRIGGER `link_seeds_name_gone`;
--> statement-breakpoint
DROP TRIGGER `link_seeds_retired`;
--> statement-breakpoint
DROP TRIGGER `link_seeds_person_hidden`;
--> statement-breakpoint
DROP TRIGGER `link_seeds_writer_erased`;
--> statement-breakpoint
DROP TRIGGER `link_seeds_version_erasing`;
--> statement-breakpoint
DROP TRIGGER `link_seeds_source_removed`;
--> statement-breakpoint
DROP TRIGGER `link_seeds_readers_changed`;
--> statement-breakpoint
-- Separate previously coalesced mentions. Before 0038 there was no
-- record of which named mentions supplied an explicit id. Preserve the
-- first anchor, the store's own and explicit references without evidence.
CREATE TABLE mention_anchors (
 memory INTEGER NOT NULL, original INTEGER NOT NULL, id TEXT NOT NULL,
 PRIMARY KEY (memory, original)
);
--> statement-breakpoint
-- An unmarked store gives no evidence of a cutover. In particular
-- never split an explicit-only store or a name we cannot match again.
INSERT INTO mention_anchors
SELECT memory, entity,
 lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' ||
 substr(hex(randomblob(2)),2) || '-8' || substr(hex(randomblob(2)),2) || '-' || hex(randomblob(6)))
FROM (
 SELECT DISTINCT n.memory, n.entity FROM entity_names n
 JOIN memories m ON m.row = n.memory
 WHERE NOT EXISTS (SELECT 1 FROM own_entity WHERE entity = n.entity)
 AND NOT EXISTS (SELECT 1 FROM entity_names refs WHERE refs.entity=n.entity
          AND refs.type='ref' AND refs.folded GLOB 'grasp:shared-*')
 AND (n.type <> 'name' OR instr(n.folded,' ') > 0)
 AND (CASE WHEN n.entity = m.entity THEN m.entity_by_evidence ELSE m.object_by_evidence END
 OR (n.memory < (SELECT min(row) FROM memories WHERE entity_by_evidence OR object_by_evidence)
   AND EXISTS (SELECT 1 FROM entity_names earlier WHERE earlier.entity = n.entity AND earlier.memory < n.memory)))
);
--> statement-breakpoint
-- Explicit notes keep the original anchor. Each distinct correction
-- target gets one anchor for its entire lineage, including older values.
WITH corrections AS MATERIALIZED (
 SELECT entity,folded,
 lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' ||
 substr(hex(randomblob(2)),2) || '-8' || substr(hex(randomblob(2)),2) || '-' || hex(randomblob(6)))
 AS id FROM entity_names
 WHERE type='ref' AND folded GLOB 'grasp:shared-memory:*'
 AND NOT EXISTS (SELECT 1 FROM own_entity WHERE entity=entity_names.entity)
 GROUP BY entity,folded
)
INSERT INTO mention_anchors
SELECT n.memory,n.entity,c.id FROM corrections c JOIN entity_names n
 ON n.entity=c.entity AND n.type='ref' AND n.folded=c.folded;
--> statement-breakpoint
INSERT INTO entities (id,kind)
SELECT a.id,e.kind FROM mention_anchors a JOIN entities e ON e.row = a.original
GROUP BY a.id,e.kind ORDER BY min(a.memory),a.original;
--> statement-breakpoint
UPDATE entity_names SET entity = e.row FROM mention_anchors a
JOIN entities e ON e.id = a.id
WHERE entity_names.memory = a.memory AND entity_names.entity = a.original;
--> statement-breakpoint
UPDATE memories SET entity = e.row FROM mention_anchors a JOIN entities e ON e.id = a.id
WHERE memories.row = a.memory AND memories.entity = a.original;
--> statement-breakpoint
UPDATE memories SET object = e.row, value_key = CASE WHEN memories.attribute IS NULL
 THEN substr(memories.value_key,1,65) || e.id ELSE e.id END
FROM mention_anchors a JOIN entities e ON e.id = a.id
WHERE memories.row = a.memory AND memories.object = a.original;
--> statement-breakpoint
DROP TABLE mention_anchors;
--> statement-breakpoint
DROP TABLE `link_seeds`;--> statement-breakpoint
DROP TABLE `moved_memories`;--> statement-breakpoint
DROP INDEX `memories_entity_row_idx`;--> statement-breakpoint
DROP INDEX `memories_entity_word_idx`;--> statement-breakpoint
DROP INDEX `memories_object_word_idx`;--> statement-breakpoint
ALTER TABLE `memories` DROP COLUMN `entity_by_evidence`;--> statement-breakpoint
ALTER TABLE `memories` DROP COLUMN `object_by_evidence`;--> statement-breakpoint
ALTER TABLE `entities` ADD `apart` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `entities` ADD `address` text;--> statement-breakpoint
CREATE UNIQUE INDEX `entities_address_unique` ON `entities` (`address`);
--> statement-breakpoint
-- Core private notes and corrections have independent dependencies
-- even when they name the same shared entity.
UPDATE entities SET apart=1 WHERE row IN (
 SELECT entity FROM entity_names WHERE type='ref' AND folded GLOB 'grasp:shared-*'
);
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
	OR NEW.`speaker` IS NOT OLD.`speaker` OR NEW.`valid_from` IS NOT OLD.`valid_from`
	OR NEW.`valid_until` IS NOT OLD.`valid_until` OR NEW.`learned_at` IS NOT OLD.`learned_at`
	OR NEW.`readers` IS NOT OLD.`readers`
BEGIN
	SELECT RAISE(ABORT, 'memories are added, never written over');
END;
--> statement-breakpoint
CREATE TRIGGER entity_names_no_update BEFORE UPDATE ON entity_names
BEGIN
 SELECT RAISE(ABORT, 'a name moves only with the memory that gave it');
END;
--> statement-breakpoint
DROP INDEX `entity_names_entity_idx`;--> statement-breakpoint
CREATE INDEX `entity_names_entity_idx` ON `entity_names` (`entity`,`type`,`folded`,`memory`);
