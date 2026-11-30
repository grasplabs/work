-- The contract of the store's old schema contract model, App
-- preferences and commit writers, and two unused store columns. PENDING
-- as in core's 0306: the release the pull request this one is stacked
-- on ships in.
-- contract: drop column sdk_store.cursor_key: release PENDING removed the last use
-- contract: drop column sdk_store.preferences_contract: release PENDING removed the last use
-- contract: drop table sdk_abandoned_targets: release PENDING removed the last use
-- contract: drop table sdk_commit_writers: release PENDING removed the last use
-- contract: drop table sdk_preferences: release PENDING removed the last use
-- contract: drop table sdk_reserved_fields: release PENDING removed the last use
-- contract: drop table sdk_rules_owed: release PENDING removed the last use
-- contract: drop table sdk_schema_backfills: release PENDING removed the last use
-- contract: drop table sdk_schemas: release PENDING removed the last use
DROP TABLE `sdk_abandoned_targets`;--> statement-breakpoint
DROP TABLE `sdk_schema_backfills`;--> statement-breakpoint
DROP TABLE `sdk_commit_writers`;--> statement-breakpoint
DROP TABLE `sdk_preferences`;--> statement-breakpoint
DROP TABLE `sdk_reserved_fields`;--> statement-breakpoint
DROP TABLE `sdk_rules_owed`;--> statement-breakpoint
DROP TABLE `sdk_schemas`;--> statement-breakpoint
ALTER TABLE `sdk_store` DROP COLUMN `cursor_key`;--> statement-breakpoint
ALTER TABLE `sdk_store` DROP COLUMN `preferences_contract`;