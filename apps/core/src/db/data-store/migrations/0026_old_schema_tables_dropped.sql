-- Two tables of the store's schema contract model that nothing has read
-- or written since an App's schema applies at publish in one transaction
-- (#2036, 26.11.285).
-- contract: drop table sdk_migration_work: release 26.11.285 removed the last use
-- contract: drop table sdk_schema_activations: release 26.11.285 removed the last use
DROP TABLE `sdk_migration_work`;--> statement-breakpoint
DROP TABLE `sdk_schema_activations`;