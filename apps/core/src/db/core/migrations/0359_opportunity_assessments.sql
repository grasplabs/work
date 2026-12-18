CREATE TABLE `opportunity_run_assessments` (
	`link_id` text NOT NULL,
	`run_id` text NOT NULL,
	`useful` integer NOT NULL,
	`manual_minutes` integer,
	`actual_minutes` integer,
	`revision` text NOT NULL,
	`assessed_at` integer NOT NULL,
	PRIMARY KEY(`link_id`, `run_id`),
	FOREIGN KEY (`link_id`) REFERENCES `opportunity_workflows`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`run_id`) REFERENCES `workflow_resource_runs`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "opportunity_run_assessments_timed" CHECK((manual_minutes IS NULL) = (actual_minutes IS NULL))
);
--> statement-breakpoint
ALTER TABLE `opportunity_workflows` ADD `improved_version` integer;--> statement-breakpoint
ALTER TABLE `opportunity_workflows` ADD `improved_at` integer;