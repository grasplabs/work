DROP INDEX `chats_person`;--> statement-breakpoint
CREATE INDEX `chats_person` ON `chats` (`person_id`,`last_at`,`id`);