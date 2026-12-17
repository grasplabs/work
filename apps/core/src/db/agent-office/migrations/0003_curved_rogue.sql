CREATE TABLE `__new_mail_threads` (
	`id` text NOT NULL,
	`contact` text NOT NULL,
	`shared` integer DEFAULT false NOT NULL,
	PRIMARY KEY(`id`, `contact`)
);
--> statement-breakpoint
INSERT INTO `__new_mail_threads`("id", "contact") SELECT "id", "contact" FROM `mail_threads`;--> statement-breakpoint
DROP TABLE `mail_threads`;--> statement-breakpoint
ALTER TABLE `__new_mail_threads` RENAME TO `mail_threads`;
--> statement-breakpoint
-- Preserve introduced participants and delivery history. A colleague's
-- introduction must never leave a sendable draft addressed to that colleague.
UPDATE mail_threads SET shared = 1
WHERE (id, contact) IN (
  SELECT json_extract(content, '$.messageId'), json_extract(content, '$.introduced')
  FROM mail_messages WHERE json_valid(content)
);
--> statement-breakpoint
UPDATE proposals SET status = 'skipped'
WHERE status IN ('held', 'drafting', 'pending', 'approved', 'failed')
  AND id IN (SELECT id FROM inbox WHERE badge = 'verified');
--> statement-breakpoint
UPDATE mail_messages SET content = json_remove(content, '$.introduced')
WHERE json_valid(content) AND id IN (SELECT id FROM inbox WHERE badge = 'verified');
