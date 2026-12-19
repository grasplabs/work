CREATE TABLE `skill_cards` (
	`version_row` integer PRIMARY KEY NOT NULL,
	`source` text NOT NULL,
	`title` text NOT NULL,
	`summary` text NOT NULL,
	`triggers` text NOT NULL,
	`tools` text NOT NULL,
	`tags` text NOT NULL,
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
CREATE VIRTUAL TABLE `skill_words` USING fts5(
  terms,
  tokenize = 'unicode61 remove_diacritics 2 categories ''L* N* Co M*'''
);
--> statement-breakpoint
INSERT INTO `skill_words` (`skill_words`, `rank`) VALUES ('secure-delete', 1);
--> statement-breakpoint
CREATE TRIGGER `skill_words_delete` AFTER DELETE ON `skill_cards` BEGIN
  DELETE FROM `skill_words` WHERE rowid = OLD.`version_row`;
END;
--> statement-breakpoint
-- Build the new index from current files on the existing work queue.
-- Discovery never opens a file, even while the index is being built.
INSERT INTO work_items (kind, key, payload, priority, added_at, not_before)
SELECT 'embed', v.source, json_object('source', v.source, 'version', v.version),
  3, v.added_at, 0
FROM current_versions c JOIN source_versions v ON v.row = c.version_row
WHERE c.source GLOB 'skill:*';
