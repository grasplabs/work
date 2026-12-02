-- A release's manifest is read from the releases bucket, where CI wrote it
-- and where every imported release's still is, held to its recorded
-- SHA-256 (src/deploy/release.ts): `releases.manifest` goes, and with it
-- the ~340 KB a row carried, which every sort or count of releases read
-- through (the admin's database overloaded on it). Its release note stays
-- as a column of its own. Nothing of the manifests is copied: the small
-- columns are copied aside (one read of the old table), the old table is
-- dropped, made again under its own name, filled from the copy, and
-- indexed. D1 ignores `PRAGMA foreign_keys = OFF`, so the keys are checked
-- at the commit instead, as 0028 does: rows that refer to `releases`
-- count as orphaned once it's dropped, and only rows put back into a table
-- named `releases` count them as found again, which a table renamed into
-- place doesn't. One file, one transaction: stopped anywhere, it leaves
-- `releases` as it was.
PRAGMA defer_foreign_keys = on;--> statement-breakpoint
CREATE TABLE `releases_before_0064` AS SELECT `id`, `commit_sha`, coalesce(json_extract(`manifest`, '$.notes'), '') AS `notes`, `manifest_sha256`, `built_at`, `imported_at`, `bundle_deleted_at` FROM `releases`;--> statement-breakpoint
DROP TABLE `releases`;--> statement-breakpoint
CREATE TABLE `releases` (
	`id` text PRIMARY KEY NOT NULL,
	`commit_sha` text NOT NULL,
	`notes` text NOT NULL,
	`manifest_sha256` text NOT NULL,
	`built_at` integer NOT NULL,
	`imported_at` integer NOT NULL,
	`bundle_deleted_at` integer
);
--> statement-breakpoint
INSERT INTO `releases`("id", "commit_sha", "notes", "manifest_sha256", "built_at", "imported_at", "bundle_deleted_at") SELECT "id", "commit_sha", "notes", "manifest_sha256", "built_at", "imported_at", "bundle_deleted_at" FROM `releases_before_0064`;--> statement-breakpoint
DROP TABLE `releases_before_0064`;--> statement-breakpoint
CREATE INDEX `releases_built_at_idx` ON `releases` (`built_at`,`id`);--> statement-breakpoint
CREATE INDEX `releases_imported_at_idx` ON `releases` (`imported_at`);
