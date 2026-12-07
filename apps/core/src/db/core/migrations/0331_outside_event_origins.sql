ALTER TABLE `event_waits` RENAME COLUMN "source_id" TO "origin";--> statement-breakpoint
-- By hand: every wait and kept event before now is an event source's,
-- named by its origin from now on (workflows/event-waits.ts); a kept
-- event's in the rebuild below, which reads the old `source_id`.
UPDATE `event_waits` SET `origin` = 'source:' || `origin`;--> statement-breakpoint
CREATE TABLE `event_wait_refusals` (
	`event_id` text NOT NULL,
	`run_id` text NOT NULL,
	`step` text NOT NULL,
	`refused_at` integer NOT NULL,
	PRIMARY KEY(`event_id`, `run_id`, `step`)
);
--> statement-breakpoint
CREATE INDEX `event_wait_refusals_refused` ON `event_wait_refusals` (`refused_at`);--> statement-breakpoint
CREATE TABLE `stopped_connections` (
	`connection_id` text PRIMARY KEY NOT NULL,
	`stopped_at` integer NOT NULL
);
--> statement-breakpoint
DROP INDEX `event_waits_match`;--> statement-breakpoint
ALTER TABLE `event_waits` ADD `tried_at` integer;--> statement-breakpoint
CREATE INDEX `event_waits_match` ON `event_waits` (`origin`,`event_type`,`match_hash`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_kept_events` (
	`id` text PRIMARY KEY NOT NULL,
	`origin` text NOT NULL,
	`event_type` text NOT NULL,
	`data` text,
	`received_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`action` text,
	`stamped_run` text,
	`owner_id` text,
	`data_hash` text
);
--> statement-breakpoint
INSERT INTO `__new_kept_events`("id", "origin", "event_type", "data", "received_at", "expires_at", "action", "stamped_run", "owner_id", "data_hash") SELECT "id", 'source:' || "source_id", "event_type", "data", "received_at", "expires_at", NULL, NULL, NULL, NULL FROM `kept_events`;--> statement-breakpoint
DROP TABLE `kept_events`;--> statement-breakpoint
ALTER TABLE `__new_kept_events` RENAME TO `kept_events`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `kept_events_origin` ON `kept_events` (`origin`,`received_at`);--> statement-breakpoint
CREATE INDEX `kept_events_expires` ON `kept_events` (`expires_at`);--> statement-breakpoint
CREATE INDEX `kept_events_owner` ON `kept_events` (`owner_id`);--> statement-breakpoint
ALTER TABLE `kept_event_takes` ADD `handed_at` integer;--> statement-breakpoint
-- By hand: a take made before now was made as its event was handed
-- (main let go of it otherwise), so it is handed: never let go.
UPDATE `kept_event_takes` SET `handed_at` = `taken_at`;--> statement-breakpoint
ALTER TABLE `kept_event_takes` ADD `holder` text;--> statement-breakpoint
ALTER TABLE `kept_event_takes` ADD `held_until` integer;--> statement-breakpoint
ALTER TABLE `kept_event_takes` ADD `sent_at` integer;--> statement-breakpoint
ALTER TABLE `workflow_binding_approvals` ADD `event_listen` text;--> statement-breakpoint
ALTER TABLE `workflow_binding_approvals` ADD `owner_consented_by` text;--> statement-breakpoint
ALTER TABLE `workflow_binding_approvals` ADD `owner_consented_at` integer;