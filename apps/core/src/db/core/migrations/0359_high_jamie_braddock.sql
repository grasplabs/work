CREATE TABLE `teammate_domain` (
	`id` integer PRIMARY KEY NOT NULL,
	`suffix` text NOT NULL
);
--> statement-breakpoint
DROP INDEX `teammate_principals_role_unique`;--> statement-breakpoint
ALTER TABLE `teammate_principals` ADD `palette` text DEFAULT 'dusk' NOT NULL;--> statement-breakpoint
ALTER TABLE `teammate_principals` ADD `focus` text DEFAULT 'reply' NOT NULL;--> statement-breakpoint
ALTER TABLE `teammate_principals` ADD `tone` text DEFAULT 'warm' NOT NULL;--> statement-breakpoint
ALTER TABLE `teammate_principals` ADD `trust` text DEFAULT 'asks_first' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `teammate_live_role` ON `teammate_principals` (`role`) WHERE "teammate_principals"."status" <> 'revoked';--> statement-breakpoint
ALTER TABLE `teammate_decisions` ADD `generation` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
INSERT INTO teammate_domain (id, suffix)
SELECT 1, coalesce((SELECT suffix FROM teammate_principals WHERE role='sdr'), cast(1000 + abs(random() % 9000) AS text));
--> statement-breakpoint
-- An unfinished two-step appointment has no mailbox and cannot receive mail.
UPDATE teammate_principals SET status='revoked' WHERE NOT EXISTS (
  SELECT 1 FROM teammate_mailboxes WHERE principal=teammate_principals.id
);
