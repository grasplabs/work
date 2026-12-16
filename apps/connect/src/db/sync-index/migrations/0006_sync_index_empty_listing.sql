ALTER TABLE `staged` ADD `confirm_empty` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `state` ADD `can_confirm_empty` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `state` ADD `last_listing_empty` integer DEFAULT false NOT NULL;