CREATE TABLE `team_co_leads` (
	`team` text NOT NULL,
	`person` text NOT NULL,
	`position` integer NOT NULL,
	PRIMARY KEY(`team`, `person`)
);
--> statement-breakpoint
ALTER TABLE `interviews` ADD `feedback` text;