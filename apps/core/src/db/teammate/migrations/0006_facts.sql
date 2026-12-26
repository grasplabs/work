CREATE TABLE `facts` (
	`id` text PRIMARY KEY NOT NULL,
	`contact_hash` text NOT NULL,
	`about_id` text,
	`person_id` text NOT NULL,
	`body` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `facts_contact_hash_created_at_idx` ON `facts` (`contact_hash`,`created_at`);