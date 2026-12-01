-- Restricted mode is retired (GRA-1940), and with it the held-call wakes
-- that alone set `workflow_run_wakes.resend_until`.
-- The triggers that keep a run's pins, a receipt and an emitted event as
-- they were written name the column: dropped first, and made again
-- without it, refusing nothing they didn't refuse before.
DROP TRIGGER `workflow_resource_runs_pinned`;
--> statement-breakpoint
DROP TRIGGER `workflow_start_receipts_immutable_update`;
--> statement-breakpoint
DROP TRIGGER `workflow_emitted_events_immutable_update`;
--> statement-breakpoint
DROP INDEX `workflow_run_wakes_resend_idx`;--> statement-breakpoint
ALTER TABLE `workflow_run_wakes` DROP COLUMN `resend_until`;--> statement-breakpoint
ALTER TABLE `workflow_emitted_events` DROP COLUMN `restricted`;--> statement-breakpoint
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
--> statement-breakpoint
CREATE TRIGGER `workflow_emitted_events_immutable_update` BEFORE UPDATE ON `workflow_emitted_events`
WHEN NOT (
	NEW.`id` IS OLD.`id`
	AND NEW.`run_id` IS OLD.`run_id`
	AND NEW.`workflow_resource_id` IS OLD.`workflow_resource_id`
	AND NEW.`version` IS OLD.`version`
	AND NEW.`task_id` IS OLD.`task_id`
	AND NEW.`binding` IS OLD.`binding`
	AND NEW.`contract_id` IS OLD.`contract_id`
	AND NEW.`source` IS OLD.`source`
	AND NEW.`type` IS OLD.`type`
	AND NEW.`dataschema` IS OLD.`dataschema`
	AND NEW.`created_at` IS OLD.`created_at`
	AND (NEW.`delivered_at` IS OLD.`delivered_at` OR OLD.`delivered_at` IS NULL)
	AND (NEW.`undeliverable` IS OLD.`undeliverable` OR OLD.`delivered_at` IS NULL)
	AND (
		(NEW.`subject` IS OLD.`subject` AND NEW.`data` IS OLD.`data`
			AND NEW.`details_removed_at` IS OLD.`details_removed_at`)
		OR (OLD.`details_removed_at` IS NULL AND NEW.`details_removed_at` IS NOT NULL
			AND NEW.`subject` IS NULL AND NEW.`data` IS NULL)
	)
) BEGIN
	SELECT RAISE(ABORT, 'workflow_emitted_events are immutable');
END;
