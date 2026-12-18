CREATE TABLE `office_playbook` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`skill_name` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`text` text NOT NULL,
	`updated_at` integer NOT NULL,
	`updated_by` text
);
--> statement-breakpoint
CREATE INDEX `office_messages_message_id_idx` ON `office_messages` (`message_id`);