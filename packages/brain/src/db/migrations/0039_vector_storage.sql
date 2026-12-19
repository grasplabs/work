DROP TABLE `vector_files`;--> statement-breakpoint
CREATE INDEX `vector_codes_tail_idx` ON `vector_codes` (`model`,`reader_set`) WHERE block IS NULL;--> statement-breakpoint
CREATE TABLE `vector_tail_work` (
	`model` integer NOT NULL,
	`reader_set` integer NOT NULL,
	PRIMARY KEY(`model`, `reader_set`),
	FOREIGN KEY (`model`) REFERENCES `vector_models`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`reader_set`) REFERENCES `reader_sets`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `vector_tail_work_readers_idx` ON `vector_tail_work` (`reader_set`);--> statement-breakpoint
CREATE UNIQUE INDEX `vector_blocks_partial_idx` ON `vector_blocks` (`model`,`reader_set`) WHERE length(chunks) < 8192;--> statement-breakpoint
-- Only full blocks existed before this migration. Schedule the tails that
-- can already be packed without waiting for a new code in their group.
INSERT INTO vector_tail_work (model, reader_set)
SELECT model, reader_set FROM vector_codes WHERE block IS NULL
GROUP BY model, reader_set HAVING count(*) >= 16;
--> statement-breakpoint
-- Existing slots must stay at the same offsets, including removed slots.
DROP TRIGGER vector_blocks_no_update;
--> statement-breakpoint
CREATE TRIGGER vector_blocks_append_only BEFORE UPDATE ON vector_blocks
WHEN NEW.id <> OLD.id OR NEW.model <> OLD.model OR NEW.reader_set <> OLD.reader_set
  OR length(NEW.chunks) <= length(OLD.chunks) OR length(NEW.chunks) > 8192
  OR length(NEW.chunks) % 8 <> 0
  OR length(NEW.bits) * length(OLD.chunks) <> length(OLD.bits) * length(NEW.chunks)
  OR substr(NEW.chunks, 1, length(OLD.chunks)) <> OLD.chunks
  OR substr(NEW.bits, 1, length(OLD.bits)) <> OLD.bits
BEGIN
  SELECT RAISE(ABORT, 'vector blocks can only grow by appending slots');
END;
