-- Business processes are gone: Apps and workflows no longer say which one they
-- serve. Which was set when stays in the audit log.
DROP TABLE `workflow_resource_processes`;--> statement-breakpoint
ALTER TABLE `apps` DROP COLUMN `process`;