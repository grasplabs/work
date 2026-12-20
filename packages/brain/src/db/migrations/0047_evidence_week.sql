-- A part written before this migration lacks the evidence week.
DELETE FROM export_parts WHERE export IN (SELECT id FROM exports WHERE state='writing');
--> statement-breakpoint
UPDATE exports SET state='failed',finished_at=CAST(unixepoch('subsec')*1000 AS INTEGER)
WHERE state='writing';
--> statement-breakpoint
ALTER TABLE `source_versions` ADD `evidence_week` text;
--> statement-breakpoint
-- The evidence can be refreshed without revising the cited text.
DROP TRIGGER `source_versions_no_update`;
--> statement-breakpoint
CREATE TRIGGER `source_versions_no_update` BEFORE UPDATE ON `source_versions`
WHEN NEW.row IS NOT OLD.row OR NEW.source IS NOT OLD.source
  OR NEW.version IS NOT OLD.version OR NEW.file IS NOT OLD.file
  OR NEW.reader_set IS NOT OLD.reader_set OR NEW.added_at IS NOT OLD.added_at
BEGIN
  SELECT RAISE(ABORT, 'source versions are added, never updated');
END;
