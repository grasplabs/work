CREATE TABLE `answers` (
	`message_id` integer PRIMARY KEY NOT NULL,
	`thinking_ms` integer,
	`rating` text,
	`rating_reason` text
);
--> statement-breakpoint
DROP TABLE `messages`;