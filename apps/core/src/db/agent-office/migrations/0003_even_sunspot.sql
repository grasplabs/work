ALTER TABLE `office_home_sync` ADD `sync_version` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `office_meta` ADD `erasure_pending` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `office_proposals` ADD `task_instruction` text;--> statement-breakpoint
ALTER TABLE `office_proposals` ADD `allowed_connection_actions_json` text;--> statement-breakpoint
ALTER TABLE `office_proposals` ADD `was_autonomous` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `office_proposals` ADD `dismissed_from_status` text;