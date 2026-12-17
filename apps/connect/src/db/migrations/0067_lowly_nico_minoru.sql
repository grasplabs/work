CREATE TABLE `web_search_usage` (
	`request_id` text PRIMARY KEY NOT NULL,
	`day` integer NOT NULL,
	`millidollars` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `web_search_usage_day` ON `web_search_usage` (`day`);