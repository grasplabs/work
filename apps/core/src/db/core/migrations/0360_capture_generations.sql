CREATE TABLE `capture_generations` (
	`source_id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`connection_id` text NOT NULL,
	`generation` integer NOT NULL,
	`forgotten` integer NOT NULL,
	`allowed_at` integer
);
--> statement-breakpoint
CREATE INDEX `capture_generations_person_idx` ON `capture_generations` (`person_id`);