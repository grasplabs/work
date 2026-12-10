CREATE TABLE `home_item_state` (
	`user_id` text NOT NULL,
	`item_id` text NOT NULL,
	`status` text NOT NULL,
	`snooze_until` integer,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `item_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "home_item_state_status_check" CHECK(status IN ('snoozed', 'dismissed'))
);
--> statement-breakpoint
CREATE INDEX `idx_home_item_state_user_status` ON `home_item_state` (`user_id`,`status`,`snooze_until`);