DROP INDEX `idempotent_calls_created_idx`;--> statement-breakpoint
CREATE INDEX `idempotent_calls_kept_output_idx` ON `idempotent_calls` (`created_at`) WHERE "idempotent_calls"."output" IS NOT NULL;