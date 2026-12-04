ALTER TABLE `event_waits` RENAME COLUMN "source_id" TO "origin";--> statement-breakpoint
ALTER TABLE `kept_events` RENAME COLUMN "source_id" TO "origin";--> statement-breakpoint
-- By hand: every wait and kept event before now is an event source's,
-- named by its origin from now on (workflows/event-waits.ts).
UPDATE `event_waits` SET `origin` = 'source:' || `origin`;--> statement-breakpoint
UPDATE `kept_events` SET `origin` = 'source:' || `origin`;--> statement-breakpoint
DROP INDEX `event_waits_match`;--> statement-breakpoint
CREATE INDEX `event_waits_match` ON `event_waits` (`origin`,`event_type`,`match_hash`);--> statement-breakpoint
DROP INDEX `kept_events_source`;--> statement-breakpoint
ALTER TABLE `kept_events` ADD `action` text;--> statement-breakpoint
CREATE INDEX `kept_events_origin` ON `kept_events` (`origin`,`received_at`);--> statement-breakpoint
ALTER TABLE `workflow_binding_approvals` ADD `event_listen` text;