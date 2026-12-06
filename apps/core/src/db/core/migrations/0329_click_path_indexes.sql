DROP INDEX `dependency_requests_graph_idx`;--> statement-breakpoint
CREATE INDEX `dependency_requests_graph_idx` ON `dependency_requests` (`graph_hash`,`status`,`subject_type`,`subject_id`);--> statement-breakpoint
CREATE INDEX `brain_uploads_shared_idx` ON `brain_uploads` (`created_at`,`id`) WHERE readers <> 'me';--> statement-breakpoint
CREATE INDEX `permissions_status_idx` ON `permissions` (`status`,`requested_at`,`id`);--> statement-breakpoint
CREATE INDEX `permissions_team_grant_idx` ON `permissions` (`object_type`) WHERE teams IS NOT NULL AND granted_at IS NOT NULL;--> statement-breakpoint
CREATE INDEX `trigger_resources_workflow_idx` ON `trigger_resources` (`workflow_resource_id`);--> statement-breakpoint
CREATE INDEX `workflow_binding_approvals_workflow_idx` ON `workflow_binding_approvals` (`workflow_resource_id`);--> statement-breakpoint
CREATE INDEX `workflow_resources_live_idx` ON `workflow_resources` (`created_at`,`id`) WHERE deleted_at IS NULL AND current_version IS NOT NULL;