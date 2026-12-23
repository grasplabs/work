CREATE TABLE `personal_ai_settings` (
	`user_id` text PRIMARY KEY NOT NULL,
	`enabled` integer NOT NULL,
	`default_model` text,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);--> statement-breakpoint
-- Drop legacy bare openai-compatible health rows; custom endpoints now track health per endpoint ID (`openai-compatible:<id>`).
DELETE FROM `provider_health` WHERE `provider` = 'openai-compatible' AND `credential` = 'organization';
