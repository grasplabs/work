CREATE TABLE `checkpoints` (
	`stream` text PRIMARY KEY NOT NULL,
	`checkpoint` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `records` (
	`id` text PRIMARY KEY NOT NULL,
	`hash` text NOT NULL,
	`generation` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `records_generation` ON `records` (`generation`);--> statement-breakpoint
CREATE TABLE `staged` (
	`page_id` text PRIMARY KEY NOT NULL,
	`stream` text NOT NULL,
	`checkpoint` text,
	`has_more` integer NOT NULL,
	`restart` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `staged_records` (
	`id` text PRIMARY KEY NOT NULL,
	`hash` text
);
--> statement-breakpoint
CREATE TABLE `state` (
	`id` integer PRIMARY KEY NOT NULL,
	`generation` integer NOT NULL,
	`listing` integer NOT NULL,
	`committed` text
);
--> statement-breakpoint
CREATE TABLE `tombstones` (
	`id` text PRIMARY KEY NOT NULL
);
