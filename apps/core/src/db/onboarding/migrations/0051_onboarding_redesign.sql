CREATE TABLE `team_co_leads` (
	`team` text NOT NULL,
	`person` text NOT NULL,
	`position` integer NOT NULL,
	PRIMARY KEY(`team`, `person`)
);
--> statement-breakpoint
CREATE TABLE `voice_conversations` (
	`hold` text PRIMARY KEY NOT NULL,
	`who` text NOT NULL,
	`day` text NOT NULL,
	`seconds` real NOT NULL,
	`at` text NOT NULL,
	`conversation` text
);
--> statement-breakpoint
CREATE INDEX `voice_conversations_who` ON `voice_conversations` (`who`);--> statement-breakpoint
ALTER TABLE `interviews` ADD `feedback` text;--> statement-breakpoint
ALTER TABLE `links` ADD `later_at` text;--> statement-breakpoint
ALTER TABLE `teams` ADD `nudged_on` text;