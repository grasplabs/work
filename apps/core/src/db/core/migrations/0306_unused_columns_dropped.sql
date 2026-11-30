-- The contract of core's columns and tables nothing reads or writes
-- (expand, then contract). PENDING is the release that ships the pull
-- request this one is stacked on, which stopped the last explicit read
-- or write: replace it with that release's id once it is published. That
-- release's schema still names these columns, so its inserts and full-row
-- selects list them: this migration must not run while it may serve.
-- contract: drop column agent_held_starts.workflow_resource_version: release PENDING removed the last use
-- contract: drop column app_test_runs.operations: release PENDING removed the last use
-- contract: drop column app_test_runs.store_id: release PENDING removed the last use
-- contract: drop column app_versions.approved: release PENDING removed the last use
-- contract: drop column app_versions.code: release PENDING removed the last use
-- contract: drop column app_versions.message: release PENDING removed the last use
-- contract: drop column app_versions.proposed_by: release PENDING removed the last use
-- contract: drop column app_versions.screens: release PENDING removed the last use
-- contract: drop column blueprints.approved: release PENDING removed the last use
-- contract: drop column brain_records.retired_at: release PENDING removed the last use
-- contract: drop column business_stores.active_operation_manifest_hash: release PENDING removed the last use
-- contract: drop column business_stores.active_schema_hash: release PENDING removed the last use
-- contract: drop column business_stores.active_schema_version: release PENDING removed the last use
-- contract: drop column chat_workflow_offers.version: release PENDING removed the last use
-- contract: drop column notifications.screen: release PENDING removed the last use
-- contract: drop column sdk_release_manifests.last_current_at: release PENDING removed the last use
-- contract: drop column sdk_release_manifests.unreferenced_since: release PENDING removed the last use
-- contract: drop column trigger_resources.current_version: release PENDING removed the last use
-- contract: drop column trigger_schedules.version: release PENDING removed the last use
-- contract: drop column workflow_resource_lifecycles.go_live_requested_at: release PENDING removed the last use
-- contract: drop column workflow_resource_lifecycles.go_live_requested_by: release PENDING removed the last use
-- contract: drop column workflow_resource_lifecycles.go_live_version: release PENDING removed the last use
-- contract: drop column workflow_resource_lifecycles.live_approved_at: release PENDING removed the last use
-- contract: drop column workflow_resource_lifecycles.live_approved_by: release PENDING removed the last use
-- contract: drop column workflow_resource_lifecycles.live_self_approved: release PENDING removed the last use
-- contract: drop column workflow_resource_lifecycles.live_version: release PENDING removed the last use
-- contract: drop column workflow_resource_lifecycles.stage: release PENDING removed the last use
-- contract: drop table stephen_request_needs: release PENDING removed the last use
-- contract: drop table stephen_request_proposals: release PENDING removed the last use
-- contract: drop table stephen_summaries: release PENDING removed the last use
-- contract: drop table stephen_summary_readers: release PENDING removed the last use
DROP TABLE `stephen_request_needs`;--> statement-breakpoint
DROP TABLE `stephen_request_proposals`;--> statement-breakpoint
DROP TABLE `stephen_summaries`;--> statement-breakpoint
DROP TABLE `stephen_summary_readers`;--> statement-breakpoint
ALTER TABLE `agent_held_starts` DROP COLUMN `workflow_resource_version`;--> statement-breakpoint
ALTER TABLE `app_test_runs` DROP COLUMN `operations`;--> statement-breakpoint
ALTER TABLE `app_test_runs` DROP COLUMN `store_id`;--> statement-breakpoint
ALTER TABLE `app_versions` DROP COLUMN `code`;--> statement-breakpoint
ALTER TABLE `app_versions` DROP COLUMN `message`;--> statement-breakpoint
ALTER TABLE `app_versions` DROP COLUMN `approved`;--> statement-breakpoint
ALTER TABLE `app_versions` DROP COLUMN `screens`;--> statement-breakpoint
ALTER TABLE `app_versions` DROP COLUMN `proposed_by`;--> statement-breakpoint
ALTER TABLE `blueprints` DROP COLUMN `approved`;--> statement-breakpoint
ALTER TABLE `brain_records` DROP COLUMN `retired_at`;--> statement-breakpoint
ALTER TABLE `business_stores` DROP COLUMN `active_schema_version`;--> statement-breakpoint
ALTER TABLE `business_stores` DROP COLUMN `active_schema_hash`;--> statement-breakpoint
ALTER TABLE `business_stores` DROP COLUMN `active_operation_manifest_hash`;--> statement-breakpoint
ALTER TABLE `chat_workflow_offers` DROP COLUMN `version`;--> statement-breakpoint
ALTER TABLE `notifications` DROP COLUMN `screen`;--> statement-breakpoint
ALTER TABLE `sdk_release_manifests` DROP COLUMN `last_current_at`;--> statement-breakpoint
ALTER TABLE `sdk_release_manifests` DROP COLUMN `unreferenced_since`;--> statement-breakpoint
ALTER TABLE `trigger_resources` DROP COLUMN `current_version`;--> statement-breakpoint
ALTER TABLE `trigger_schedules` DROP COLUMN `version`;--> statement-breakpoint
ALTER TABLE `workflow_resource_lifecycles` DROP COLUMN `stage`;--> statement-breakpoint
ALTER TABLE `workflow_resource_lifecycles` DROP COLUMN `live_version`;--> statement-breakpoint
ALTER TABLE `workflow_resource_lifecycles` DROP COLUMN `live_approved_by`;--> statement-breakpoint
ALTER TABLE `workflow_resource_lifecycles` DROP COLUMN `live_approved_at`;--> statement-breakpoint
ALTER TABLE `workflow_resource_lifecycles` DROP COLUMN `live_self_approved`;--> statement-breakpoint
ALTER TABLE `workflow_resource_lifecycles` DROP COLUMN `go_live_version`;--> statement-breakpoint
ALTER TABLE `workflow_resource_lifecycles` DROP COLUMN `go_live_requested_by`;--> statement-breakpoint
ALTER TABLE `workflow_resource_lifecycles` DROP COLUMN `go_live_requested_at`;