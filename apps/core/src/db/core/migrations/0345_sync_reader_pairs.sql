CREATE TABLE `sync_reader_pairs` (
	`connection_id` text NOT NULL,
	`source` text NOT NULL,
	`principal` text NOT NULL,
	PRIMARY KEY(`source`, `principal`)
);
--> statement-breakpoint
CREATE INDEX `sync_reader_pairs_connection_idx` ON `sync_reader_pairs` (`connection_id`,`principal`);--> statement-breakpoint
CREATE INDEX `sync_reader_pairs_principal_idx` ON `sync_reader_pairs` (`principal`);--> statement-breakpoint
ALTER TABLE `brain_sync_sources` ADD `listed_at` integer;--> statement-breakpoint
ALTER TABLE `brain_sync_sources` ADD `listing_began` integer;--> statement-breakpoint
ALTER TABLE `users` ADD `ban_changed_at` integer;