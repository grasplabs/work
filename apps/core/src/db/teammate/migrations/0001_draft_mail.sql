ALTER TABLE `drafts` ADD `mail` text;--> statement-breakpoint
ALTER TABLE `drafts` ADD `mail_due` integer;--> statement-breakpoint
CREATE INDEX `drafts_mail_due_idx` ON `drafts` (`mail_due`);