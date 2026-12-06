-- Projects are gone. An App or a workflow is shared with people and
-- teams alone: a share with a project reaches nobody now, so its rows go.
-- What was filed in a project stays as it is, in none.
--
-- Sent with its `d1_migrations` row as one query, by Wrangler and the
-- admin alike. Applied again after a partial run, the deletions find
-- nothing more, and the first `DROP` of a table already gone stops it.
DELETE FROM `app_members` WHERE `member_type` = 'project';--> statement-breakpoint
DELETE FROM `workflow_resource_members` WHERE `member_type` = 'project';--> statement-breakpoint
DROP TABLE `project_items`;--> statement-breakpoint
DROP TABLE `project_members`;--> statement-breakpoint
DROP TABLE `projects`;
