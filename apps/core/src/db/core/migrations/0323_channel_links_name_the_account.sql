-- A chat link names whose account it is, by the name and address the
-- platform has for it (channels/accounts.ts), so whoever opens one that
-- was forwarded sees it isn't theirs. Links kept until now name nobody,
-- and a link stops working 15 minutes after it was sent: they go, and
-- whoever was sent one writes to Grasp in the chat app for a new one.
DELETE FROM `channel_links`;--> statement-breakpoint
DROP TABLE `channel_links`;--> statement-breakpoint
CREATE TABLE `channel_links` (
	`secret_hash` text PRIMARY KEY NOT NULL,
	`platform` text NOT NULL,
	`platform_user_id` text NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`used_at` integer,
	`used_by` text,
	`replaced_at` integer
);
--> statement-breakpoint
CREATE INDEX `channel_links_platform_user_idx` ON `channel_links` (`platform`,`platform_user_id`);--> statement-breakpoint
CREATE INDEX `channel_links_expires_at_idx` ON `channel_links` (`expires_at`);
