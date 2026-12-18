CREATE TABLE `opportunity_workflows` (
	`id` text PRIMARY KEY NOT NULL,
	`routine` text NOT NULL,
	`drawing_source` text NOT NULL,
	`evidence` text NOT NULL,
	`baseline` text NOT NULL,
	`workflow_id` text NOT NULL,
	`version` integer NOT NULL,
	`linked_at` integer NOT NULL,
	FOREIGN KEY (`routine`,`drawing_source`) REFERENCES `opportunity_proposals`(`routine`,`evidence`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workflow_id`,`version`) REFERENCES `workflow_resource_versions`(`workflow_resource_id`,`version`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `opportunity_workflows_proposal_idx` ON `opportunity_workflows` (`routine`,`drawing_source`);