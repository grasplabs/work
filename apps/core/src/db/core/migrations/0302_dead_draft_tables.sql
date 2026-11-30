-- The contract of the draft-era tables (expand, then contract): no
-- release since the one each marker names reads or writes them. Candidates
-- went with one publish (#2029, 26.11.280), a workflow draft's modules and
-- inspections with the workflow-only modules (#2071, 26.11.326), and the
-- App drafts and workflow drafts with one draft per subject in `drafts`
-- (#2241, 26.11.471).
-- `apps_current_published` keeps only its published branch, as 0223 said
-- it would once the candidates go: no release since 26.11.280 makes a
-- version current from a candidate.
-- contract: drop table app_candidate_reports: release 26.11.280 removed the last use
-- contract: drop table app_candidates: release 26.11.280 removed the last use
-- contract: add trigger apps_current_published: release 26.11.280 removed the last use
-- contract: drop table workflow_resource_draft_inspections: release 26.11.326 removed the last use
-- contract: drop table workflow_resource_draft_modules: release 26.11.326 removed the last use
-- contract: drop table app_draft_contents: release 26.11.471 removed the last use
-- contract: drop table app_draft_files: release 26.11.471 removed the last use
-- contract: drop table app_draft_point_files: release 26.11.471 removed the last use
-- contract: drop table app_draft_points: release 26.11.471 removed the last use
-- contract: drop table app_drafts: release 26.11.471 removed the last use
-- contract: drop table workflow_resource_drafts: release 26.11.471 removed the last use
DROP TRIGGER `apps_current_published`;--> statement-breakpoint
CREATE TRIGGER `apps_current_published` BEFORE UPDATE OF `current_version` ON `apps`
WHEN NEW.`current_version` IS NOT NULL
	AND NEW.`current_version` IS NOT OLD.`current_version`
	AND NOT EXISTS (SELECT 1 FROM `app_versions` AS `published`
		WHERE `published`.`app_id` = NEW.`id` AND `published`.`version` = NEW.`current_version`
			AND `published`.`status` = 'published'
			AND (`published`.`published_manifest_hash` IS NULL
				OR EXISTS (SELECT 1 FROM `sdk_release_manifests` AS `tested`
					WHERE `tested`.`app_id` = `published`.`app_id`
						AND `tested`.`version` = `published`.`version`
						AND `tested`.`manifest_hash` = `published`.`published_manifest_hash`)))
BEGIN
	SELECT RAISE(ABORT, 'apps are made current from a published version');
END;--> statement-breakpoint
DROP TABLE `app_candidate_reports`;--> statement-breakpoint
DROP TABLE `app_candidates`;--> statement-breakpoint
DROP TABLE `app_draft_contents`;--> statement-breakpoint
DROP TABLE `app_draft_files`;--> statement-breakpoint
DROP TABLE `app_draft_point_files`;--> statement-breakpoint
DROP TABLE `app_draft_points`;--> statement-breakpoint
DROP TABLE `app_drafts`;--> statement-breakpoint
DROP TABLE `workflow_resource_draft_inspections`;--> statement-breakpoint
DROP TABLE `workflow_resource_draft_modules`;--> statement-breakpoint
DROP TABLE `workflow_resource_drafts`;
