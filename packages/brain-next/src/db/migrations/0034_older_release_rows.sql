DROP TABLE `erased_versions`;--> statement-breakpoint
DROP TABLE `memory_erasure_replay`;--> statement-breakpoint
DROP INDEX `memories_subject_idx`;--> statement-breakpoint
DROP INDEX `memory_extractions_subject_idx`;--> statement-breakpoint
DELETE FROM `events` WHERE `system` IS NULL;