CREATE TABLE `brain_listed_places` (
	`connection_id` text NOT NULL,
	`feed` text NOT NULL,
	`place` text NOT NULL,
	`whole` integer NOT NULL,
	PRIMARY KEY(`connection_id`, `feed`, `whole`, `place`),
	FOREIGN KEY (`connection_id`) REFERENCES `connections`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `brain_listings` (
	`connection_id` text NOT NULL,
	`feed` text NOT NULL,
	`cursor` text,
	`due_at` integer NOT NULL,
	`listed_at` integer,
	`version` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`connection_id`, `feed`),
	FOREIGN KEY (`connection_id`) REFERENCES `connections`(`id`) ON UPDATE no action ON DELETE no action
);
