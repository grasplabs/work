DROP INDEX `workflow_run_files_workflow_idx`;--> statement-breakpoint
CREATE INDEX `workflow_run_files_newest_idx` ON `workflow_run_files` (`workflow_resource_id`,`state`,`finished_at`,`id`);