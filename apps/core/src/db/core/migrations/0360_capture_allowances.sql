CREATE TABLE `capture_allowances` (
	`source_id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`connection_id` text NOT NULL,
	`generation` integer NOT NULL,
	`allowed_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `capture_allowances_person_idx` ON `capture_allowances` (`person_id`);--> statement-breakpoint
CREATE INDEX `capture_allowances_connection_idx` ON `capture_allowances` (`connection_id`);