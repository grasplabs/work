-- A client's connector (GRA-2455): its versions in `connector_versions`,
-- numbered, with a status and their code's hash, and no source, which
-- the draft in core keeps. `source` loses NOT NULL and the table gains
-- CHECKs, which SQLite adds only by building it again: its rows are taken
-- out and put back, as 0050 did with `connectors`. A URL-made connector's
-- version keeps its source and gets no number, status or hash: nothing is
-- filled in. `connectors.version` references this table; D1 runs a
-- migration in one transaction with foreign keys on, and checks them,
-- deferred, as it ends: by then every version is back.
PRAGMA defer_foreign_keys = on;--> statement-breakpoint
CREATE TABLE `__old_connector_versions` AS SELECT * FROM `connector_versions`;--> statement-breakpoint
DROP TABLE `connector_versions`;--> statement-breakpoint
CREATE TABLE `connector_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`connector` text NOT NULL,
	`source` text,
	`code` text NOT NULL,
	`manifest` text NOT NULL,
	`provenance` text NOT NULL,
	`number` integer,
	`status` text,
	`code_sha256` text,
	`approved_by` text,
	`approved_at` integer,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT "connector_versions_kind_check" CHECK((`number` IS NULL) = (`status` IS NULL) AND (`number` IS NULL) = (`code_sha256` IS NULL) AND (`number` IS NULL) = (`source` IS NOT NULL)),
	CONSTRAINT "connector_versions_approval_check" CHECK((`approved_by` IS NULL) = (`approved_at` IS NULL) AND CASE `status` WHEN 'approved' THEN `approved_by` IS NOT NULL WHEN 'proposed' THEN `approved_by` IS NULL ELSE 1 END)
);
--> statement-breakpoint
INSERT INTO `connector_versions`("id", "connector", "source", "code", "manifest", "provenance", "created_by", "created_at") SELECT "id", "connector", "source", "code", "manifest", "provenance", "created_by", "created_at" FROM `__old_connector_versions`;--> statement-breakpoint
DROP TABLE `__old_connector_versions`;--> statement-breakpoint
CREATE UNIQUE INDEX `connector_versions_number_idx` ON `connector_versions` (`connector`,`number`);--> statement-breakpoint
-- A version is never changed once written: what an admin approved is the
-- code and manifest the row holds, by the hash connect computed, and its
-- number is the one shown to them. Only its status and who approved it
-- move. Connect has no statement that changes the rest; this keeps one
-- written by mistake from swapping approved code under its approval.
-- (`created_by` stays writable, for whatever erasure later asks of it.)
CREATE TRIGGER `connector_versions_unchanged` BEFORE UPDATE OF `id`, `connector`, `source`, `code`, `manifest`, `provenance`, `number`, `code_sha256` ON `connector_versions`
BEGIN
	SELECT RAISE(ABORT, 'connector versions never change');
END;--> statement-breakpoint
CREATE TABLE `client_connectors` (
	`id` text PRIMARY KEY NOT NULL,
	`live_version` text,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`live_version`) REFERENCES `connector_versions`(`id`) ON UPDATE no action ON DELETE no action
);
