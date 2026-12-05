-- A client's connector (GRA-2455): its versions in `connector_versions`,
-- numbered, with a status and their code's hash, and no source, which
-- the draft in core keeps. `source` loses NOT NULL and the table gains
-- CHECKs, which SQLite adds only by building it again: its rows are taken
-- out and put back, as 0050 did with `connectors`. A URL-made connector's
-- version keeps its source and gets no number, status or hash: nothing is
-- filled in. `connectors.version` references this table; D1 runs a
-- migration in one transaction with foreign keys on, and checks them,
-- deferred, as it ends: by then every version is back.
--
-- Written by hand from drizzle-kit's output, in two places: its rebuild
-- copies into the new table columns the old one doesn't have, and turns
-- foreign keys off, which D1 ignores inside a migration's transaction, so
-- dropping a table another references needs `defer_foreign_keys` instead.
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
	CONSTRAINT "connector_versions_kind_check" CHECK((number IS NULL) = (status IS NULL) AND (number IS NULL) = (code_sha256 IS NULL) AND (number IS NULL) = (source IS NOT NULL)),
	CONSTRAINT "connector_versions_status_check" CHECK(status IN ('proposed', 'approved', 'withdrawn')),
	CONSTRAINT "connector_versions_approval_check" CHECK((approved_by IS NULL) = (approved_at IS NULL) AND CASE status WHEN 'approved' THEN approved_by IS NOT NULL WHEN 'proposed' THEN approved_by IS NULL ELSE 1 END)
);
--> statement-breakpoint
INSERT INTO `connector_versions`("id", "connector", "source", "code", "manifest", "provenance", "created_by", "created_at") SELECT "id", "connector", "source", "code", "manifest", "provenance", "created_by", "created_at" FROM `__old_connector_versions`;--> statement-breakpoint
DROP TABLE `__old_connector_versions`;--> statement-breakpoint
CREATE UNIQUE INDEX `connector_versions_number_idx` ON `connector_versions` (`connector`,`number`);--> statement-breakpoint
CREATE TABLE `client_connectors` (
	`id` text PRIMARY KEY NOT NULL,
	`live_version` text,
	`revision` integer DEFAULT 0 NOT NULL,
	`decided_version` text,
	FOREIGN KEY (`live_version`) REFERENCES `connector_versions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`decided_version`) REFERENCES `connector_versions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
-- The triggers below are not in `schema.ts`, which drizzle-kit can't
-- express: a migration that rebuilds either table creates them again.
--
-- A version is never changed once written: what an admin approved is the
-- code and manifest the row holds, by the hash connect computed, and its
-- number is the one shown to them. Only its status and who approved it
-- move. Connect has no statement that changes the rest; these keep one
-- written by mistake from swapping approved code under its approval.
-- (`created_by` stays writable, for whatever erasure later asks of it.)
CREATE TRIGGER `connector_versions_unchanged` BEFORE UPDATE OF `id`, `connector`, `source`, `code`, `manifest`, `provenance`, `number`, `code_sha256` ON `connector_versions`
BEGIN
	SELECT RAISE(ABORT, 'connector versions never change');
END;--> statement-breakpoint
-- Nor replaced: `INSERT OR REPLACE` deletes each row it conflicts with
-- without firing a delete trigger, so a second row of an ID, or of a
-- client version's number, is refused before it is written. And a client
-- version is written as proposed, approved by nobody: only an approval
-- makes it approved.
CREATE TRIGGER `connector_versions_not_replaced` BEFORE INSERT ON `connector_versions`
WHEN EXISTS (SELECT 1 FROM `connector_versions` WHERE `id` = NEW.`id`) OR (NEW.`number` IS NOT NULL AND EXISTS (SELECT 1 FROM `connector_versions` WHERE `connector` = NEW.`connector` AND `number` = NEW.`number`))
BEGIN
	SELECT RAISE(ABORT, 'connector versions never change');
END;--> statement-breakpoint
CREATE TRIGGER `connector_versions_proposed_first` BEFORE INSERT ON `connector_versions`
WHEN NEW.`number` IS NOT NULL AND (NEW.`status` IS NOT 'proposed' OR NEW.`approved_by` IS NOT NULL)
BEGIN
	SELECT RAISE(ABORT, 'a client version is written as proposed');
END;--> statement-breakpoint
-- Nor deleted, for a client's version: its number stays taken and its
-- approvals stay on record.
CREATE TRIGGER `connector_versions_kept` BEFORE DELETE ON `connector_versions`
WHEN OLD.`number` IS NOT NULL
BEGIN
	SELECT RAISE(ABORT, 'connector versions never change');
END;--> statement-breakpoint
-- A connector's live version is an approved version of that connector,
-- and stays approved while it is live: approving sets the status before
-- the pointer, withdrawing clears the pointer before the status. The
-- connector is written once, with no pointer at revision 0, keeps its ID,
-- and is never deleted while a version is live. Its pointer, its revision
-- and the version decided last move only together, the revision by one,
-- as an approval or a withdrawal moves them, each with its audit event.
CREATE TRIGGER `client_connectors_written_once` BEFORE INSERT ON `client_connectors`
WHEN NEW.`live_version` IS NOT NULL OR NEW.`revision` IS NOT 0 OR NEW.`decided_version` IS NOT NULL OR EXISTS (SELECT 1 FROM `client_connectors` WHERE `id` = NEW.`id`)
BEGIN
	SELECT RAISE(ABORT, 'a live version is set only by an approval');
END;--> statement-breakpoint
CREATE TRIGGER `client_connectors_id_kept` BEFORE UPDATE OF `id` ON `client_connectors`
BEGIN
	SELECT RAISE(ABORT, 'a live version is set only by an approval');
END;--> statement-breakpoint
CREATE TRIGGER `client_connectors_kept_while_live` BEFORE DELETE ON `client_connectors`
WHEN OLD.`live_version` IS NOT NULL
BEGIN
	SELECT RAISE(ABORT, 'a live version is set only by an approval');
END;--> statement-breakpoint
CREATE TRIGGER `client_connectors_acts` BEFORE UPDATE OF `live_version`, `revision`, `decided_version` ON `client_connectors`
WHEN NEW.`revision` IS NOT OLD.`revision` + 1
	OR NEW.`decided_version` IS NULL
	OR NOT EXISTS (SELECT 1 FROM `connector_versions` WHERE `id` = NEW.`decided_version` AND `connector` = NEW.`id`)
	OR (NEW.`live_version` IS NOT NULL AND NOT EXISTS (SELECT 1 FROM `connector_versions` WHERE `id` = NEW.`live_version` AND `connector` = NEW.`id` AND `status` = 'approved'))
BEGIN
	SELECT RAISE(ABORT, 'a live version is an approved version of its connector');
END;--> statement-breakpoint
CREATE TRIGGER `connector_versions_live_approved` BEFORE UPDATE OF `status` ON `connector_versions`
WHEN NEW.`status` IS NOT 'approved' AND EXISTS (SELECT 1 FROM `client_connectors` WHERE `live_version` = OLD.`id`)
BEGIN
	SELECT RAISE(ABORT, 'a live version is an approved version of its connector');
END;
