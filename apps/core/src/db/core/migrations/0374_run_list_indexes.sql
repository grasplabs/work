DROP INDEX `run_lineage_attempts_held_idx`;--> statement-breakpoint
CREATE INDEX `run_lineage_attempts_held_idx` ON `run_lineage_attempts` (`root_run_id`,`settled_at`,`admitted_at`);--> statement-breakpoint
DROP INDEX `workflow_resource_runs_workflow_idx`;--> statement-breakpoint
CREATE INDEX `workflow_resource_runs_workflow_idx` ON `workflow_resource_runs` (`workflow_resource_id`,`status`,`ended_at`,`id`);--> statement-breakpoint
CREATE INDEX `run_lineage_children_root_idx` ON `run_lineage_children` (`root_run_id`);