DROP TABLE `app_pointers`;--> statement-breakpoint
DROP TABLE `brain_sync_catch_ups`;--> statement-breakpoint
DROP TABLE `business_store_versions`;--> statement-breakpoint
DROP INDEX `brain_sync_sources_due_idx`;--> statement-breakpoint
ALTER TABLE `brain_sync_sources` DROP COLUMN `cursor`;--> statement-breakpoint
ALTER TABLE `brain_sync_sources` DROP COLUMN `due_at`;--> statement-breakpoint
ALTER TABLE `brain_sync_sources` DROP COLUMN `relist_cursor`;--> statement-breakpoint
ALTER TABLE `brain_sync_sources` DROP COLUMN `relist_since`;--> statement-breakpoint
ALTER TABLE `brain_sync_sources` DROP COLUMN `kind`;--> statement-breakpoint
ALTER TABLE `brain_sync_sources` DROP COLUMN `relist_catch_up`;--> statement-breakpoint
ALTER TABLE `brain_sync_sources` DROP COLUMN `seen_in`;--> statement-breakpoint
ALTER TABLE `brain_sync_sources` DROP COLUMN `picks_version`;--> statement-breakpoint
ALTER TABLE `brain_sync_sources` DROP COLUMN `throttled`;--> statement-breakpoint
ALTER TABLE `app_release_stores` DROP COLUMN `store_version`;--> statement-breakpoint
ALTER TABLE `business_stores` DROP COLUMN `physical_namespace_role`;--> statement-breakpoint
ALTER TABLE `dependency_requests` DROP COLUMN `requested_via`;--> statement-breakpoint
ALTER TABLE `opportunity_run_assessments` DROP COLUMN `assessed_at`;--> statement-breakpoint
-- Hand-written: the snapshots already lack this column (staff_access is a
-- setting since 0316).
ALTER TABLE `onboarding_gate` DROP COLUMN `staff_ended_at`;
