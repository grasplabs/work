DROP INDEX `dependency_requests_malware_idx`;--> statement-breakpoint
CREATE INDEX `event_waits_expires` ON `event_waits` (`expires_at`);--> statement-breakpoint
CREATE INDEX `kept_event_takes_taken` ON `kept_event_takes` (`taken_at`);