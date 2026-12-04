-- A receipt is written by its mutation's commit, with its outcome, and by
-- nothing before: a live receipt without an outcome is one an attempt
-- claimed and never committed, which nothing reads now, so it goes. The
-- columns only claims used go with the fence's check (`fence`, `deadline`,
-- `seed`), and `committed_at`, which a commit wrote as `created_at`.
--
-- SQLite drops a column with a check only by making its table again.
-- Durable Objects ignore `PRAGMA foreign_keys = OFF`, so the checks are
-- deferred to the commit instead, and `sdk_mutation_receipts`, which
-- `sdk_change_outbox` refers to, is made again under its own name:
-- dropping it counts the entries that refer to it as violations, and each
-- receipt inserted again settles those of its entries. Renaming a new
-- table to it, as drizzle-kit generates, would settle none.
--
-- No such receipt has outbox entries, which only a commit writes; any
-- there were would go with it.
DELETE FROM `sdk_change_outbox` WHERE `receipt_id` IN (SELECT `receipt_id` FROM `sdk_mutation_receipts` WHERE `outcome` IS NULL AND `expired_at` IS NULL);--> statement-breakpoint
DELETE FROM `sdk_mutation_receipts` WHERE `outcome` IS NULL AND `expired_at` IS NULL;--> statement-breakpoint
PRAGMA defer_foreign_keys = on;--> statement-breakpoint
CREATE TABLE `__old_sdk_mutation_receipts` AS SELECT * FROM `sdk_mutation_receipts`;--> statement-breakpoint
DROP TABLE `sdk_mutation_receipts`;--> statement-breakpoint
CREATE TABLE `sdk_mutation_receipts` (
	`receipt_id` text PRIMARY KEY NOT NULL,
	`scope` text NOT NULL,
	`principal` text NOT NULL,
	`run_id` text,
	`input_hash` text NOT NULL,
	`created_at` integer NOT NULL,
	`retain_until` integer NOT NULL,
	`expired_at` integer,
	`outcome` text,
	`commit` integer,
	CONSTRAINT "sdk_mutation_receipts_committed" CHECK(("sdk_mutation_receipts"."outcome" IS NULL) = ("sdk_mutation_receipts"."commit" IS NULL)),
	CONSTRAINT "sdk_mutation_receipts_tombstone" CHECK(("sdk_mutation_receipts"."expired_at" IS NULL) = ("sdk_mutation_receipts"."outcome" IS NOT NULL))
);
--> statement-breakpoint
INSERT INTO `sdk_mutation_receipts`("receipt_id", "scope", "principal", "run_id", "input_hash", "created_at", "retain_until", "expired_at", "outcome", "commit") SELECT "receipt_id", "scope", "principal", "run_id", "input_hash", "created_at", "retain_until", "expired_at", "outcome", "commit" FROM `__old_sdk_mutation_receipts`;--> statement-breakpoint
DROP TABLE `__old_sdk_mutation_receipts`;--> statement-breakpoint
CREATE INDEX `sdk_mutation_receipts_retain` ON `sdk_mutation_receipts` (`retain_until`) WHERE expired_at IS NULL;--> statement-breakpoint
CREATE INDEX `sdk_mutation_receipts_expired` ON `sdk_mutation_receipts` (`expired_at`) WHERE expired_at IS NOT NULL;
