CREATE TABLE `audit_outbox` (
	`id` text PRIMARY KEY NOT NULL,
	`event` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `base` (
	`id` integer PRIMARY KEY NOT NULL,
	`version` integer NOT NULL,
	`definition` text
);
--> statement-breakpoint
CREATE TABLE `base_files` (
	`path` text PRIMARY KEY NOT NULL,
	`content` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `blobs` (
	`sha256` text PRIMARY KEY NOT NULL,
	`content` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `checkpoints` (
	`number` integer PRIMARY KEY NOT NULL,
	`revision` integer NOT NULL,
	`base` integer,
	`definition` text,
	`files` text NOT NULL,
	`person_id` text,
	`workspace_id` text,
	`chat_id` text,
	`turn_id` text,
	`call_id` text,
	`restored_from` integer,
	`created_at` integer NOT NULL,
	`change_key` text,
	`change_hash` text
);
--> statement-breakpoint
CREATE INDEX `checkpoints_change_key` ON `checkpoints` (`change_key`);--> statement-breakpoint
CREATE TABLE `draft` (
	`id` integer PRIMARY KEY NOT NULL,
	`base` integer,
	`revision` integer NOT NULL,
	`head` integer NOT NULL,
	`generation` integer NOT NULL,
	`updated_at` integer,
	`updated_by` text
);
