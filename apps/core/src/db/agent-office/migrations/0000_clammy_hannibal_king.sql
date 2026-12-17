CREATE TABLE `audit_outbox` (
	`id` text PRIMARY KEY NOT NULL,
	`event` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `authority` (
	`principal` text PRIMARY KEY NOT NULL,
	`generation` integer NOT NULL,
	`status` text NOT NULL,
	`sponsor` text NOT NULL,
	`synced` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `inbox` (
	`id` text PRIMARY KEY NOT NULL,
	`badge` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `mail_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`thread` text NOT NULL,
	`content` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `proposals` (
	`id` text PRIMARY KEY NOT NULL,
	`draft` text NOT NULL,
	`digest` text NOT NULL,
	`status` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `receipts` (
	`id` text PRIMARY KEY NOT NULL,
	`status` text NOT NULL,
	`delivery` text
);
--> statement-breakpoint
CREATE TABLE `mail_threads` (
	`id` text PRIMARY KEY NOT NULL,
	`contact` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `wakeups` (
	`id` text PRIMARY KEY NOT NULL,
	`phase` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_at` integer
);
