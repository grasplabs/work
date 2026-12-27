DROP INDEX `memory_vector_blocks_group_idx`;--> statement-breakpoint
CREATE INDEX `memory_vector_blocks_group_idx` ON `memory_vector_blocks` (`reader_set`,`model`);--> statement-breakpoint
DROP INDEX `memory_vector_codes_group_idx`;--> statement-breakpoint
CREATE INDEX `memory_vector_codes_group_idx` ON `memory_vector_codes` (`reader_set`,`model`,`block`);--> statement-breakpoint
DROP INDEX `vector_blocks_group_idx`;--> statement-breakpoint
CREATE INDEX `vector_blocks_group_idx` ON `vector_blocks` (`reader_set`,`model`);--> statement-breakpoint
DROP INDEX `vector_codes_group_idx`;--> statement-breakpoint
CREATE INDEX `vector_codes_group_idx` ON `vector_codes` (`reader_set`,`model`,`block`);