-- Restricted mode is retired (GRA-1940). PENDING stands for the release
-- that ships #2968, which removed the last explicit use; fill it in once
-- that release is published.
-- contract: drop column workflow_resource_runs.restricted: release PENDING removed the last use
-- contract: drop column workflow_start_receipts.restricted: release PENDING removed the last use
-- contract: add trigger workflow_resource_runs_pinned: release PENDING removed the last use
-- contract: add trigger workflow_start_receipts_immutable_update: release PENDING removed the last use
-- The triggers that keep a run's pins and a receipt as they were written
-- name the column: dropped first, and made again without it, refusing
-- nothing they didn't refuse before.
DROP TRIGGER `workflow_resource_runs_pinned`;
--> statement-breakpoint
DROP TRIGGER `workflow_start_receipts_immutable_update`;
--> statement-breakpoint
ALTER TABLE `workflow_resource_runs` DROP COLUMN `restricted`;--> statement-breakpoint
ALTER TABLE `workflow_start_receipts` DROP COLUMN `restricted`;--> statement-breakpoint
CREATE TRIGGER `workflow_resource_runs_pinned` BEFORE UPDATE ON `workflow_resource_runs`
WHEN OLD.`status` IN ('completed', 'failed', 'cancelled') OR NOT (
	NEW.`id` IS OLD.`id`
	AND NEW.`workflow_resource_id` IS OLD.`workflow_resource_id`
	AND NEW.`version` IS OLD.`version`
	AND NEW.`manifest_hash` IS OLD.`manifest_hash`
	AND NEW.`build_hash` IS OLD.`build_hash`
	AND NEW.`principal_id` IS OLD.`principal_id`
	AND NEW.`created_at` IS OLD.`created_at`
	AND NEW.`parent_run_id` IS OLD.`parent_run_id`
	AND NEW.`root_run_id` IS OLD.`root_run_id`
	AND NEW.`depth` IS OLD.`depth`
	AND NEW.`account_run_id` IS OLD.`account_run_id`
) BEGIN
	SELECT RAISE(ABORT, 'workflow_resource_runs pin what they run, and an ended run stays ended');
END;
--> statement-breakpoint
CREATE TRIGGER `workflow_start_receipts_immutable_update` BEFORE UPDATE ON `workflow_start_receipts`
WHEN NOT (
	NEW.`id` IS OLD.`id`
	AND NEW.`invoker_type` IS OLD.`invoker_type`
	AND NEW.`invoker_id` IS OLD.`invoker_id`
	AND NEW.`idempotency_key` IS OLD.`idempotency_key`
	AND NEW.`workflow_resource_id` IS OLD.`workflow_resource_id`
	AND NEW.`workflow_resource_version` IS OLD.`workflow_resource_version`
	AND NEW.`manifest_hash` IS OLD.`manifest_hash`
	AND NEW.`origin_app_version` IS OLD.`origin_app_version`
	AND NEW.`trigger_version` IS OLD.`trigger_version`
	AND NEW.`principal_id` IS OLD.`principal_id`
	AND NEW.`authority_generation` IS OLD.`authority_generation`
	AND NEW.`input_hash` IS OLD.`input_hash`
	AND NEW.`params_revision` IS OLD.`params_revision`
	AND NEW.`bindings` IS OLD.`bindings`
	AND NEW.`bindings_hash` IS OLD.`bindings_hash`
	AND NEW.`created_at` IS OLD.`created_at`
	AND NEW.`state_withheld` IS OLD.`state_withheld`
	AND OLD.`details_removed_at` IS NULL
	AND NEW.`details_removed_at` IS NOT NULL
	AND NEW.`input` IS NULL
	AND NEW.`params` IS NULL
	AND NEW.`state_hash` IS NULL
) BEGIN
	SELECT RAISE(ABORT, 'workflow_start_receipts are immutable');
END;
