PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_home_item_state` (
	`user_id` text NOT NULL,
	`item_id` text NOT NULL,
	`status` text NOT NULL,
	`snooze_until` integer,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `item_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "home_item_state_status_check" CHECK(status IN ('snoozed', 'dismissed', 'sent'))
);
--> statement-breakpoint
INSERT INTO `__new_home_item_state`("user_id", "item_id", "status", "snooze_until", "updated_at") SELECT "user_id", "item_id", "status", "snooze_until", "updated_at" FROM `home_item_state`;--> statement-breakpoint
DROP TABLE `home_item_state`;--> statement-breakpoint
ALTER TABLE `__new_home_item_state` RENAME TO `home_item_state`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `idx_home_item_state_user_status` ON `home_item_state` (`user_id`,`status`,`snooze_until`);