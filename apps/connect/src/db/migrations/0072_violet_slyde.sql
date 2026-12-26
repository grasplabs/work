DROP INDEX `call_changes_hash_idx`;--> statement-breakpoint
CREATE INDEX `call_changes_created_idx` ON `call_changes` (`created_at`);