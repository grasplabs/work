CREATE TABLE `memory_vector_blocks` (
	`id` integer PRIMARY KEY NOT NULL,
	`model` integer NOT NULL,
	`reader_set` integer NOT NULL,
	`memories` blob NOT NULL,
	`bits` blob NOT NULL,
	FOREIGN KEY (`model`) REFERENCES `vector_models`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`reader_set`) REFERENCES `reader_sets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `memory_vector_blocks_group_idx` ON `memory_vector_blocks` (`model`,`reader_set`);--> statement-breakpoint
CREATE TABLE `memory_vector_codes` (
	`memory` integer NOT NULL,
	`model` integer NOT NULL,
	`reader_set` integer NOT NULL,
	`hash` text NOT NULL,
	`bits` blob NOT NULL,
	`fine` blob NOT NULL,
	`inverse_length` real NOT NULL,
	`block` integer,
	PRIMARY KEY(`memory`, `model`),
	FOREIGN KEY (`memory`) REFERENCES `memories`(`row`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`model`) REFERENCES `vector_models`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`reader_set`) REFERENCES `reader_sets`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`block`) REFERENCES `memory_vector_blocks`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `memory_vector_codes_group_idx` ON `memory_vector_codes` (`model`,`reader_set`,`block`);--> statement-breakpoint
CREATE INDEX `memory_vector_codes_block_idx` ON `memory_vector_codes` (`block`);--> statement-breakpoint
CREATE INDEX `memory_vector_codes_reuse_idx` ON `memory_vector_codes` (`model`,`reader_set`,`hash`);--> statement-breakpoint
ALTER TABLE `embedding_state` ADD `memory_cursor` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `memories` ADD `said_at` integer;