-- `agents.instructions` and `brain_records.purged_at` left the schema and its
-- snapshot in migration 0266, which said a later custom drop takes them.
DROP TABLE `agent_places`;--> statement-breakpoint
DROP TABLE `app_statistic_steps`;--> statement-breakpoint
DROP TABLE `app_statistics`;--> statement-breakpoint
DROP TABLE `app_visitor_codes`;--> statement-breakpoint
DROP TABLE `app_visitor_entries`;--> statement-breakpoint
DROP TABLE `app_visitor_grants`;--> statement-breakpoint
DROP TABLE `app_visitor_sessions`;--> statement-breakpoint
DROP TABLE `brain_capture_intents`;--> statement-breakpoint
DROP TABLE `build_leases`;--> statement-breakpoint
DROP TABLE `build_receipts`;--> statement-breakpoint
DROP TABLE `business_store_members`;--> statement-breakpoint
DROP TABLE `dependency_admission_refusals`;--> statement-breakpoint
DROP TABLE `dependency_approvers`;--> statement-breakpoint
DROP TABLE `dependency_build_leases`;--> statement-breakpoint
DROP TABLE `dependency_locks`;--> statement-breakpoint
DROP TABLE `dependency_policy`;--> statement-breakpoint
DROP TABLE `guest_messages`;--> statement-breakpoint
DROP TABLE `guest_chats`;--> statement-breakpoint
DROP TABLE `jwks`;--> statement-breakpoint
DROP TABLE `knowledge_signals`;--> statement-breakpoint
DROP TABLE `knowledge_signal_computations`;--> statement-breakpoint
DROP TABLE `mail_domains`;--> statement-breakpoint
DROP TABLE `package_cleanups`;--> statement-breakpoint
DROP TABLE `preview_fixture_stores`;--> statement-breakpoint
DROP TABLE `resource_templates`;--> statement-breakpoint
DROP TABLE `run_brain_evidence`;--> statement-breakpoint
DROP TABLE `run_evidence_holds`;--> statement-breakpoint
DROP TABLE `run_mail_calls`;--> statement-breakpoint
DROP TABLE `run_mail_stamp_refusals`;--> statement-breakpoint
DROP TABLE `run_mail_stamps`;--> statement-breakpoint
DROP TABLE `sdk_artifact_candidates`;--> statement-breakpoint
DROP TABLE `sdk_artifact_deletions`;--> statement-breakpoint
DROP TABLE `sdk_release_artifacts`;--> statement-breakpoint
DROP TABLE `sdk_release_tombstones`;--> statement-breakpoint
DROP TABLE `sdk_store_owners`;--> statement-breakpoint
DROP TABLE `source_reader_pairs`;--> statement-breakpoint
DROP TABLE `stephen_request_needs`;--> statement-breakpoint
DROP TABLE `stephen_request_proposals`;--> statement-breakpoint
DROP TABLE `stephen_summaries`;--> statement-breakpoint
DROP TABLE `stephen_summary_readers`;--> statement-breakpoint
DROP TABLE `trigger_resource_versions`;--> statement-breakpoint
DROP TABLE `upload_cleanups`;--> statement-breakpoint
DROP TABLE `uploads`;--> statement-breakpoint
DROP TABLE `workflow_emitted_events`;--> statement-breakpoint
DROP TABLE `workflow_model_waits`;--> statement-breakpoint
DROP TABLE `workflow_run_controls`;--> statement-breakpoint
DROP TABLE `workflow_stores`;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_agent_wakes` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` text NOT NULL,
	`cron` text NOT NULL,
	`time_zone` text NOT NULL,
	`person_id` text NOT NULL,
	`opening` text NOT NULL,
	`state` text NOT NULL,
	`next_at` integer,
	`last_at` integer,
	`last_outcome` text,
	`made_by` text NOT NULL,
	`made_at` integer NOT NULL,
	`changed_by` text NOT NULL,
	`changed_at` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_agent_wakes`("id", "agent_id", "cron", "time_zone", "person_id", "opening", "state", "next_at", "last_at", "last_outcome", "made_by", "made_at", "changed_by", "changed_at") SELECT "id", "agent_id", "cron", "time_zone", "person_id", "opening", "state", "next_at", "last_at", "last_outcome", "made_by", "made_at", "changed_by", "changed_at" FROM `agent_wakes`;--> statement-breakpoint
DROP TABLE `agent_wakes`;--> statement-breakpoint
ALTER TABLE `__new_agent_wakes` RENAME TO `agent_wakes`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `agent_wakes_agent_idx` ON `agent_wakes` (`agent_id`);--> statement-breakpoint
CREATE INDEX `agent_wakes_person_idx` ON `agent_wakes` (`person_id`);--> statement-breakpoint
CREATE INDEX `agent_wakes_next_idx` ON `agent_wakes` (`next_at`) WHERE "agent_wakes"."next_at" IS NOT NULL;--> statement-breakpoint
ALTER TABLE `agent_documents` DROP COLUMN `chars`;--> statement-breakpoint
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
ALTER TABLE `brain_team_groups` DROP COLUMN `confirmed_at`;--> statement-breakpoint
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
ALTER TABLE `workflow_resource_lifecycles` DROP COLUMN `go_live_requested_at`;--> statement-breakpoint
ALTER TABLE `agents` DROP COLUMN `instructions`;--> statement-breakpoint
ALTER TABLE `brain_records` DROP COLUMN `purged_at`;