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
-- An organization whose people joined has an admin who may act before the
-- rule below starts to hold it to one: refused loudly otherwise, so the
-- deploy stops and someone is made an admin by hand first.
CREATE TABLE `organization_admin_check` (
	`has_an_admin` integer NOT NULL CONSTRAINT `organization_has_members_but_no_admin` CHECK (`has_an_admin` = 1)
);
--> statement-breakpoint
INSERT INTO `organization_admin_check` (`has_an_admin`)
SELECT NOT EXISTS (
	SELECT 1 FROM `members` WHERE `organization_id` = 'organization'
) OR EXISTS (
	SELECT 1 FROM `members`
	WHERE `organization_id` = 'organization' AND `role` = 'admin' AND `suspended_at` IS NULL
);
--> statement-breakpoint
DROP TABLE `organization_admin_check`;
--> statement-breakpoint
-- The organization always keeps an admin who may act (an admin who isn't
-- suspended), whatever writes and however writes race: core's own role
-- changes and removals (members.ts), the directory's suspensions
-- (directory-suspensions.ts), and Better Auth's member routes once they
-- are on, which read, then write. D1 runs one write at a time, so a
-- demotion, suspension or removal of the last one is refused as it runs;
-- `auditedBatch` answers it as `member.last_admin`. Grasp's staff are
-- never members, so they never count as one.
CREATE TRIGGER `members_keep_an_admin_on_update` BEFORE UPDATE OF `role`, `suspended_at` ON `members`
WHEN OLD.`role` = 'admin' AND OLD.`suspended_at` IS NULL
	AND (NEW.`role` <> 'admin' OR NEW.`suspended_at` IS NOT NULL)
	AND NOT EXISTS (
		SELECT 1 FROM `members` AS `other`
		WHERE `other`.`organization_id` = OLD.`organization_id`
			AND `other`.`id` <> OLD.`id`
			AND `other`.`role` = 'admin'
			AND `other`.`suspended_at` IS NULL
	)
BEGIN
	SELECT RAISE(ABORT, 'members: the organization keeps an admin');
END;
--> statement-breakpoint
CREATE TRIGGER `members_keep_an_admin_on_delete` BEFORE DELETE ON `members`
WHEN OLD.`role` = 'admin' AND OLD.`suspended_at` IS NULL
	AND NOT EXISTS (
		SELECT 1 FROM `members` AS `other`
		WHERE `other`.`organization_id` = OLD.`organization_id`
			AND `other`.`id` <> OLD.`id`
			AND `other`.`role` = 'admin'
			AND `other`.`suspended_at` IS NULL
	)
BEGIN
	SELECT RAISE(ABORT, 'members: the organization keeps an admin');
END;
