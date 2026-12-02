ALTER TABLE `event_sources` ADD `repolls` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `event_sources` ADD `truncated` integer DEFAULT false NOT NULL;