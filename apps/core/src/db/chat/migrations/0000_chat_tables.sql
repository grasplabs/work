CREATE TABLE `audit_outbox` (
	`id` text PRIMARY KEY NOT NULL,
	`event` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `code_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`tool_call_id` text NOT NULL,
	`turn_id` text,
	`source_hash` text NOT NULL,
	`source_chars` integer NOT NULL,
	`agent` text NOT NULL,
	`compatibility_date` text NOT NULL,
	`runtime` text NOT NULL,
	`cpu_limit` text NOT NULL,
	`status` text NOT NULL,
	`started_at` integer NOT NULL,
	`ended_at` integer,
	`outside_text` text
);
--> statement-breakpoint
CREATE INDEX `code_runs_started` ON `code_runs` (`started_at`);--> statement-breakpoint
CREATE INDEX `code_runs_running` ON `code_runs` (`status`) WHERE status = 'running';--> statement-breakpoint
CREATE TABLE `files` (
	`id` text PRIMARY KEY NOT NULL,
	`message_id` integer,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`bytes` integer NOT NULL,
	`stored_bytes` integer NOT NULL,
	`sha256` text NOT NULL,
	`state` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `files_created` ON `files` (`created_at`,`id`);--> statement-breakpoint
CREATE TABLE `held_app_calls` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` text NOT NULL,
	`person_id` text NOT NULL,
	`app_id` text NOT NULL,
	`function` text NOT NULL,
	`kind` text NOT NULL,
	`request` text,
	`request_hash` text NOT NULL,
	`held_at` integer NOT NULL,
	`status` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `held_app_calls_status` ON `held_app_calls` (`status`,`held_at`);--> statement-breakpoint
CREATE TABLE `messages` (
	`id` integer PRIMARY KEY NOT NULL,
	`role` text NOT NULL,
	`message` text NOT NULL,
	`created_at` integer NOT NULL,
	`thinking_ms` integer,
	`built` text,
	`agent_id` text,
	`rating` text,
	`rating_reason` text,
	`request_key` text
);
--> statement-breakpoint
CREATE INDEX `messages_role` ON `messages` (`role`,`id`);--> statement-breakpoint
CREATE TABLE `run_sources` (
	`run_id` text NOT NULL,
	`source_id` text NOT NULL,
	`withheld_at` integer,
	PRIMARY KEY(`run_id`, `source_id`)
);
--> statement-breakpoint
CREATE TABLE `sources` (
	`source_id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `tool_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`call_id` text NOT NULL,
	`event` text NOT NULL,
	`created_at` integer NOT NULL
);
