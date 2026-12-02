CREATE TABLE `chat_erasure_keys` (
	`key` text NOT NULL,
	`person_id` text NOT NULL,
	`workspace_id` text NOT NULL,
	`chat_id` text NOT NULL,
	PRIMARY KEY(`key`, `person_id`, `workspace_id`, `chat_id`)
);
--> statement-breakpoint
CREATE INDEX `chat_erasure_keys_person` ON `chat_erasure_keys` (`person_id`);--> statement-breakpoint
CREATE INDEX `chat_erasure_keys_chat` ON `chat_erasure_keys` (`workspace_id`,`chat_id`);--> statement-breakpoint
CREATE TABLE `erasure_notices` (
	`id` text PRIMARY KEY NOT NULL,
	`keys` text NOT NULL,
	`people` text NOT NULL,
	`created_at` integer NOT NULL
);
