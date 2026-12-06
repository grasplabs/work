ALTER TABLE `erased_addresses` ADD `matched` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `voice_conversations` ADD `ended_at` text;--> statement-breakpoint
CREATE INDEX `events_what` ON `events` (`what`,`seq`);--> statement-breakpoint
CREATE INDEX `mail_outbox_about` ON `mail_outbox` (`about`);