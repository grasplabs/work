DROP TABLE `erased_versions`;--> statement-breakpoint
DROP TABLE `memory_erasure_replay`;--> statement-breakpoint
DELETE FROM `events` WHERE `system` IS NULL;