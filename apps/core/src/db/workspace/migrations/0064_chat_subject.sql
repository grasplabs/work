ALTER TABLE `chats` ADD `subject_kind` text;--> statement-breakpoint
ALTER TABLE `chats` ADD `subject_id` text;--> statement-breakpoint
ALTER TABLE `chats` ADD `plan_mode` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX `chats_subject` ON `chats` (`person_id`,`subject_kind`,`subject_id`,`last_at`,`id`) WHERE "chats"."subject_kind" IS NOT NULL;