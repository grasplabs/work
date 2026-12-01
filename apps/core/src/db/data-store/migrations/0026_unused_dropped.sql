DROP TABLE `sdk_abandoned_targets`;--> statement-breakpoint
DROP TABLE `sdk_schema_backfills`;--> statement-breakpoint
DROP TABLE `sdk_commit_writers`;--> statement-breakpoint
DROP TABLE `sdk_migration_work`;--> statement-breakpoint
DROP TABLE `sdk_preferences`;--> statement-breakpoint
DROP TABLE `sdk_reserved_fields`;--> statement-breakpoint
DROP TABLE `sdk_rules_owed`;--> statement-breakpoint
DROP TABLE `sdk_schema_activations`;--> statement-breakpoint
DROP TABLE `sdk_schemas`;--> statement-breakpoint
ALTER TABLE `sdk_store` DROP COLUMN `cursor_key`;--> statement-breakpoint
ALTER TABLE `sdk_store` DROP COLUMN `preferences_contract`;