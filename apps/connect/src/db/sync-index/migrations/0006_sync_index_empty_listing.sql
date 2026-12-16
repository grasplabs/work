ALTER TABLE `staged` ADD `named_drops` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `staged` ADD `confirm_empty` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `state` ADD `all_verified` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `state` ADD `last_listing_empty` integer DEFAULT false NOT NULL;