CREATE TABLE `personal_accounts` (
	`connection_id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `personal_accounts_user_idx` ON `personal_accounts` (`user_id`);