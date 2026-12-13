-- Drop the child first, since a finished computation can still have signals.
DROP TABLE `improvement_signals`;--> statement-breakpoint
DROP TABLE `improvement_signal_computations`;--> statement-breakpoint
DROP INDEX `workflow_decisions_decided_idx`;--> statement-breakpoint
ALTER TABLE `workflow_resource_runs` DROP COLUMN `failed_task`;
