CREATE TABLE `home_brief_cards` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`day_key` text NOT NULL,
	`kind` text NOT NULL,
	`connection_id` text,
	`source_id` text NOT NULL,
	`source_name` text NOT NULL,
	`source_logo` text,
	`source_account` text,
	`source_url` text,
	`title` text NOT NULL,
	`summary` text NOT NULL,
	`payload_json` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`snooze_until` integer,
	`feedback` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "home_brief_cards_kind_check" CHECK(kind IN ('notice')),
	CONSTRAINT "home_brief_cards_status_check" CHECK(status IN ('open', 'snoozed', 'dismissed')),
	CONSTRAINT "home_brief_cards_feedback_check" CHECK(feedback IS NULL OR feedback IN ('up', 'down'))
);
--> statement-breakpoint
CREATE INDEX `idx_home_brief_cards_user_day` ON `home_brief_cards` (`user_id`,`day_key`,`status`);--> statement-breakpoint
CREATE TABLE `home_brief_runs` (
	`user_id` text PRIMARY KEY NOT NULL,
	`day_key` text NOT NULL,
	`status` text NOT NULL,
	`summary_text` text,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`last_refresh_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "home_brief_runs_status_check" CHECK(status IN ('running', 'ready', 'failed'))
);
--> statement-breakpoint
CREATE TABLE `home_preferences` (
	`user_id` text PRIMARY KEY NOT NULL,
	`enabled_connection_ids` text NOT NULL,
	`focus_rules` text NOT NULL,
	`mute_rules` text NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
