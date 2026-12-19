CREATE TABLE `skill_cards` (
	`version_row` integer PRIMARY KEY NOT NULL,
	`source` text NOT NULL,
	`added_at` integer NOT NULL,
	`title` text,
	`summary` text,
	`triggers` text,
	`tools` text,
	`tags` text,
	`requirements` text,
	`home` text,
	`model` text,
	`vector` blob,
	`inverse_length` real,
	FOREIGN KEY (`version_row`) REFERENCES `source_versions`(`row`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source`) REFERENCES `current_versions`(`source`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `skill_cards_source_unique` ON `skill_cards` (`source`);--> statement-breakpoint
CREATE INDEX `skill_cards_page_idx` ON `skill_cards` (`added_at`,`source`);--> statement-breakpoint
CREATE INDEX `skill_cards_title_idx` ON `skill_cards` (`title`);--> statement-breakpoint
ALTER TABLE `word_index` ADD `skill_cursor` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE VIRTUAL TABLE `skill_words` USING fts5(
  terms,
  tokenize = 'unicode61 remove_diacritics 2 categories ''L* N* Co M*'''
);
--> statement-breakpoint
INSERT INTO `skill_words` (`skill_words`, `rank`) VALUES ('secure-delete', 1);
--> statement-breakpoint
CREATE TRIGGER `skill_words_delete` AFTER DELETE ON `skill_cards` BEGIN
  DELETE FROM `skill_words` WHERE rowid = OLD.`version_row`;
  -- FTS5 can keep an empty segment after its last secure deletion.
  INSERT INTO `skill_words` (`skill_words`)
  SELECT 'rebuild' WHERE NOT EXISTS (SELECT 1 FROM `skill_words`);
END;
--> statement-breakpoint
-- Skills are whole R2 files. Leave a place for each current file so its
-- first reader can finish the index even while embedding is paused.
INSERT INTO skill_cards (version_row, source, added_at)
SELECT v.row, c.source, v.added_at
FROM current_versions c JOIN source_versions v ON v.row = c.version_row
WHERE c.source GLOB 'skill:*';
--> statement-breakpoint
INSERT OR IGNORE INTO work_items (kind, key, payload, priority, added_at, not_before)
SELECT 'embed', v.source, json_object('source', v.source, 'version', v.version),
  3, v.added_at, 0
FROM current_versions c JOIN source_versions v ON v.row = c.version_row
WHERE c.source GLOB 'skill:*';
