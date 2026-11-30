CREATE TABLE `chats` (
	`workspace_id` text NOT NULL,
	`chat_id` text NOT NULL,
	`last` integer NOT NULL,
	PRIMARY KEY(`workspace_id`, `chat_id`)
);
--> statement-breakpoint
ALTER TABLE `checkpoints` ADD `discard` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `checkpoints` ADD `published` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `checkpoints` ADD `kept` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `checkpoints` ADD `set_aside` text;
--> statement-breakpoint
-- The checkpoints the store kept itself, the only ones with no change
-- key, are each the fence moving the draft onto a version gone live: the
-- draft as a publish left it.
UPDATE `checkpoints` SET `published` = 1 WHERE `change_key` IS NULL;--> statement-breakpoint
-- The chats that worked on the draft so far, from its checkpoints.
INSERT INTO `chats` (`workspace_id`, `chat_id`, `last`)
SELECT `workspace_id`, `chat_id`, max(`number`) FROM `checkpoints`
WHERE `workspace_id` IS NOT NULL AND `chat_id` IS NOT NULL
GROUP BY `workspace_id`, `chat_id`;
