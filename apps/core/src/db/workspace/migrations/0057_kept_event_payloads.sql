CREATE TABLE `kept_event_payloads` (
	`id` text PRIMARY KEY NOT NULL,
	`data` text NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `kept_event_payloads_expires` ON `kept_event_payloads` (`expires_at`);