CREATE TABLE `home_brief_threads` (
	`thread_key` text PRIMARY KEY NOT NULL,
	`fingerprint` text NOT NULL,
	`verdict` text NOT NULL,
	`entry_json` text,
	`updated_at` integer NOT NULL,
	CONSTRAINT "home_brief_threads_verdict_entry" CHECK(("home_brief_threads"."verdict" = 'reply' AND "home_brief_threads"."entry_json" IS NOT NULL) OR ("home_brief_threads"."verdict" = 'ignore' AND "home_brief_threads"."entry_json" IS NULL))
);
--> statement-breakpoint
CREATE INDEX `home_brief_threads_updated_at` ON `home_brief_threads` (`updated_at`);--> statement-breakpoint
ALTER TABLE `home_briefs` ADD `auto_refreshed_at` integer;