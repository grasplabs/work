DROP INDEX `connector_events_retry_idx`;--> statement-breakpoint
ALTER TABLE `connector_events` ADD `triggered_at` integer;--> statement-breakpoint
CREATE INDEX `connector_events_fresh_idx` ON `connector_events` (`retry_at`) WHERE "connector_events"."triggered_at" IS NULL;--> statement-breakpoint
CREATE INDEX `connector_events_put_off_idx` ON `connector_events` (`connection_id`,`retry_at`,`id`) WHERE "connector_events"."triggered_at" IS NOT NULL;