CREATE TABLE `chat_secrets` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`chat_id` text NOT NULL,
	`call_id` text NOT NULL,
	`target` text NOT NULL,
	`sealed` text NOT NULL,
	`mask` text NOT NULL,
	`status` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `chat_secrets_expiry` ON `chat_secrets` (`expires_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `chat_secrets_call` ON `chat_secrets` (`user_id`,`chat_id`,`call_id`);