CREATE TABLE `approval_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`subject` text NOT NULL,
	`action` text NOT NULL,
	`channel` text NOT NULL,
	`client_id` text,
	`release_id` text,
	`from_release_id` text,
	`to_channel` text,
	`requested_by` text NOT NULL,
	`requested_at` integer NOT NULL,
	FOREIGN KEY (`client_id`) REFERENCES `clients`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`release_id`) REFERENCES `releases`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `approval_requests_subject_idx` ON `approval_requests` (`subject`);--> statement-breakpoint
ALTER TABLE `rollouts` ADD `approved_by` text;--> statement-breakpoint
ALTER TABLE `rollouts` ADD `approved_at` integer;