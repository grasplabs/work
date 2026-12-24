CREATE TABLE `routines` (
	`id` text PRIMARY KEY NOT NULL,
	`teammate_id` text NOT NULL,
	`name` text NOT NULL,
	`task` text NOT NULL,
	`days` text NOT NULL,
	`time` text NOT NULL,
	`time_zone` text NOT NULL,
	`next_at` integer,
	`claim` text,
	`refused` text,
	`chat_id` text
);
