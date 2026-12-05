CREATE TABLE `listing_checkpoints` (
	`digest` text PRIMARY KEY NOT NULL
);
--> statement-breakpoint
ALTER TABLE `staged` ADD `checkpoint_digest` text;--> statement-breakpoint
ALTER TABLE `state` ADD `restarted` integer DEFAULT false NOT NULL;