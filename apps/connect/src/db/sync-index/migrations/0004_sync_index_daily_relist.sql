CREATE TABLE `relist_gone` (
	`id` text PRIMARY KEY NOT NULL
);
--> statement-breakpoint
ALTER TABLE `records` ADD `changed_in` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `staged` ADD `whole` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `staged` ADD `read_at` integer;--> statement-breakpoint
ALTER TABLE `state` ADD `listed_at` integer;--> statement-breakpoint
ALTER TABLE `state` ADD `listing_began` integer;--> statement-breakpoint
ALTER TABLE `state` ADD `relist_since` integer;--> statement-breakpoint
ALTER TABLE `state` ADD `relist_turn` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `state` ADD `relist_failures` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `state` ADD `relist_cut` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `state` ADD `relist_after` integer;