CREATE TABLE `channel_threads` (
	`user_id` text NOT NULL,
	`platform` text NOT NULL,
	`thread_id` text NOT NULL,
	`chat_id` text NOT NULL,
	`direct` integer NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `platform`, `thread_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `channel_threads_chat_idx` ON `channel_threads` (`user_id`,`chat_id`);