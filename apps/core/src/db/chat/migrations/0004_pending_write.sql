CREATE TABLE `pending_write` (
	`slot` integer PRIMARY KEY NOT NULL,
	`id` text NOT NULL,
	`turn_id` text NOT NULL,
	`step` text NOT NULL,
	`run_id` text NOT NULL,
	CONSTRAINT "pending_write_one" CHECK("pending_write"."slot" = 1)
);
--> statement-breakpoint
ALTER TABLE `code_runs` ADD `held_write` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX `code_runs_held` ON `code_runs` (`turn_id`) WHERE held_write = 1;