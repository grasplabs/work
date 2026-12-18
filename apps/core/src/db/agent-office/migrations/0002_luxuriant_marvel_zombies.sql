CREATE TABLE `office_erased_proposal_cleanup` (
	`proposal_id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `office_home_sync` (
	`proposal_id` text PRIMARY KEY NOT NULL,
	`action` text NOT NULL,
	`waiting_status` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `office_dispatch_jobs` ADD `transient_failures` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `office_meta` ADD `connect_fence_target` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `office_meta` ADD `connect_fence_acked` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `office_meta` ADD `alarm_backoff_attempts` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `office_meta` ADD `alarm_backoff_until` integer;