DROP INDEX `chats_person`;--> statement-breakpoint
CREATE INDEX `chats_archived` ON `chats` (`person_id`,`archived_at`);--> statement-breakpoint
CREATE INDEX `chats_person` ON `chats` (`person_id`,`last_at`,`id`);