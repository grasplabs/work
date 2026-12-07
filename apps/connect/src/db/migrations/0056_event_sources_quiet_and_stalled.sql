-- `poll_at` loses NOT NULL, which SQLite drops only by building the
-- table again: its rows are taken out and put back, each keeping its
-- `poll_at`, and `quiet` takes its default, 0. Written by hand from
-- drizzle-kit's output in one place: its copy reads `quiet` from the old
-- table, which doesn't have it.
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_event_sources` (
	`id` text PRIMARY KEY NOT NULL,
	`connection_id` text NOT NULL,
	`type` text NOT NULL,
	`resource` text NOT NULL,
	`cursor` text,
	`poll_at` integer,
	`failures` integer DEFAULT 0 NOT NULL,
	`quiet` integer DEFAULT 0 NOT NULL,
	`read_at` integer,
	`lost_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`dropping_since` integer,
	`failing_told_at` integer
);
--> statement-breakpoint
INSERT INTO `__new_event_sources`("id", "connection_id", "type", "resource", "cursor", "poll_at", "failures", "read_at", "lost_at", "created_at", "updated_at", "dropping_since", "failing_told_at") SELECT "id", "connection_id", "type", "resource", "cursor", "poll_at", "failures", "read_at", "lost_at", "created_at", "updated_at", "dropping_since", "failing_told_at" FROM `event_sources`;--> statement-breakpoint
DROP TABLE `event_sources`;--> statement-breakpoint
ALTER TABLE `__new_event_sources` RENAME TO `event_sources`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `event_sources_key_idx` ON `event_sources` (`connection_id`,`type`,`resource`);--> statement-breakpoint
CREATE INDEX `event_sources_poll_idx` ON `event_sources` (`poll_at`);