-- The deployment's one organization (auth/membership-sql.ts
-- `organizationId`), seeded here rather than made by whichever write needed
-- it first: Better Auth's organization plugin finds it by its id when it
-- adds a member (auth.ts `ensureMember`). It keeps the placeholder name
-- until an admin names the company; until then its first sign-in domain
-- names it wherever it is shown (`companyNameOf`).
INSERT INTO `organizations` (`id`, `name`, `slug`, `created_at`)
VALUES ('organization', 'Organization', 'organization', CAST(unixepoch('subsec') * 1000 AS INTEGER))
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- The organization always keeps an admin who may act (an admin neither
-- suspended nor removed: membership-sql.ts `mayAct`) once it has one,
-- whatever writes and however writes race: core's own role changes and
-- removals (members.ts), the directory's suspensions
-- (directory-suspensions.ts), and Better Auth's member routes once they
-- are on, which read, then write. D1 runs one write at a time, so a
-- demotion, suspension or removal of the last one is refused as it runs;
-- members.ts answers it as `member.last_admin`. Grasp's staff are
-- never members, so they never count as one. Nothing writes `members`
-- with REPLACE, which deletes without the delete trigger; a migration
-- that rebuilds the table, or drops a column these name, drops or makes
-- them again.
CREATE TRIGGER IF NOT EXISTS `members_keep_an_admin_on_update` BEFORE UPDATE OF `role`, `suspended_at` ON `members`
WHEN OLD.`role` = 'admin' AND OLD.`suspended_at` IS NULL
	AND (NEW.`role` <> 'admin' OR NEW.`suspended_at` IS NOT NULL)
	AND NOT EXISTS (
		SELECT 1 FROM `members` AS `other`
		WHERE `other`.`organization_id` = OLD.`organization_id`
			AND `other`.`id` <> OLD.`id`
			AND `other`.`role` = 'admin'
			AND `other`.`suspended_at` IS NULL
			AND NOT EXISTS (
				SELECT 1 FROM `member_removals` AS `removal`
				WHERE `removal`.`organization_id` = `other`.`organization_id`
					AND `removal`.`user_id` = `other`.`user_id`
			)
	)
BEGIN
	SELECT RAISE(ABORT, 'members: the organization keeps an admin');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `members_keep_an_admin_on_delete` BEFORE DELETE ON `members`
WHEN OLD.`role` = 'admin' AND OLD.`suspended_at` IS NULL
	AND NOT EXISTS (
		SELECT 1 FROM `members` AS `other`
		WHERE `other`.`organization_id` = OLD.`organization_id`
			AND `other`.`id` <> OLD.`id`
			AND `other`.`role` = 'admin'
			AND `other`.`suspended_at` IS NULL
			AND NOT EXISTS (
				SELECT 1 FROM `member_removals` AS `removal`
				WHERE `removal`.`organization_id` = `other`.`organization_id`
					AND `removal`.`user_id` = `other`.`user_id`
			)
	)
BEGIN
	SELECT RAISE(ABORT, 'members: the organization keeps an admin');
END;
--> statement-breakpoint
-- Someone an admin removed is never made a member again, whatever writes
-- it and whenever it read them: Better Auth's `addMember` reads, then
-- writes, so a removal landing in between is refused here, as the insert
-- itself once checked it (members.ts records the removal before it
-- deletes the membership).
CREATE TRIGGER IF NOT EXISTS `members_removed_stay_out` BEFORE INSERT ON `members`
WHEN EXISTS (
	SELECT 1 FROM `member_removals` AS `removal`
	WHERE `removal`.`organization_id` = NEW.`organization_id`
		AND `removal`.`user_id` = NEW.`user_id`
)
BEGIN
	SELECT RAISE(ABORT, 'members: someone removed stays out');
END;
