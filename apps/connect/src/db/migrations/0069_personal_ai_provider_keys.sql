CREATE TABLE `personal_ai_provider_keys` (
	`user_id` text PRIMARY KEY NOT NULL,
	`revision` text NOT NULL,
	`provider` text NOT NULL,
	`sealed` text NOT NULL,
	`mask` text NOT NULL,
	`base_url` text,
	`max_output_tokens` integer,
	`model` text NOT NULL,
	`enabled` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `ai_provider_keys` ADD `max_output_tokens` integer;