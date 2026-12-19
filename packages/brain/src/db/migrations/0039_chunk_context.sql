ALTER TABLE `chunks` ADD `context` text DEFAULT '' NOT NULL;--> statement-breakpoint
-- Exact candidates must match the passage itself. Word recall searches
-- both columns. Existing rows already hold the folded body words (0006),
-- so keep them searchable throughout a word rebuild, at the same rowids.
DROP TRIGGER `chunks_words_delete`;--> statement-breakpoint
ALTER TABLE `chunk_words` RENAME TO `previous_chunk_words`;--> statement-breakpoint
CREATE VIRTUAL TABLE `chunk_words` USING fts5(
	text,
	context,
	tokenize = 'unicode61 remove_diacritics 2 categories ''L* N* Co M*'''
);
--> statement-breakpoint
INSERT INTO `chunk_words` (`chunk_words`, `rank`) VALUES ('secure-delete', 1);
--> statement-breakpoint
INSERT INTO `chunk_words` (rowid, text, context)
	SELECT rowid, text, '' FROM `previous_chunk_words`;
--> statement-breakpoint
DROP TABLE `previous_chunk_words`;--> statement-breakpoint
CREATE TRIGGER `chunks_words_delete` AFTER DELETE ON `chunks` BEGIN
	DELETE FROM `chunk_words` WHERE rowid = OLD.`row`;
END;
