CREATE TABLE `capture_consents` (
	`connection_id` text NOT NULL,
	`revision` integer NOT NULL,
	`consent` text NOT NULL,
	`person_id` text NOT NULL,
	PRIMARY KEY(`connection_id`, `revision`)
);
--> statement-breakpoint
CREATE INDEX `capture_consents_person_idx` ON `capture_consents` (`person_id`);--> statement-breakpoint
CREATE TABLE `capture_generations` (
	`source_id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`connection_id` text NOT NULL,
	`generation` integer NOT NULL,
	`forgotten` integer NOT NULL,
	`retired_from` integer,
	`erasing` integer NOT NULL,
	`revision` integer NOT NULL,
	`tried_at` integer
);
--> statement-breakpoint
CREATE INDEX `capture_generations_person_idx` ON `capture_generations` (`person_id`);--> statement-breakpoint
CREATE INDEX `capture_generations_erasing_idx` ON `capture_generations` (`person_id`,`connection_id`) WHERE erasing = 1;--> statement-breakpoint
CREATE INDEX `capture_generations_owed_idx` ON `capture_generations` (`tried_at`,`source_id`) WHERE erasing = 1;