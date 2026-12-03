ALTER TABLE `chats` ADD `unindexed_after` integer;--> statement-breakpoint
CREATE INDEX `chats_unindexed` ON `chats` (`person_id`,`unindexed_after`) WHERE "chats"."unindexed_after" IS NOT NULL;