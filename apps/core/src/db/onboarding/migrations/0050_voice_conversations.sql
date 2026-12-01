CREATE TABLE `voice_conversations` (
	`hold` text PRIMARY KEY NOT NULL,
	`who` text NOT NULL,
	`day` text NOT NULL,
	`seconds` real NOT NULL,
	`at` text NOT NULL,
	`conversation` text
);
--> statement-breakpoint
CREATE INDEX `voice_conversations_who` ON `voice_conversations` (`who`);