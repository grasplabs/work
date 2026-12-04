-- A removal, and a suspension by the directory, become Better Auth's ban
-- (its admin plugin's `banned`, `ban_reason`, `ban_expires` on `users`,
-- and `impersonated_by` on `sessions`, which Grasp never sets), with when
-- it began and, for a removal, when connect finished disconnecting
-- (auth/grasp-system.ts). `role` is the admin plugin's own, which Grasp
-- reads nowhere.
--
-- Applied twice, it fails loudly at its first statement (SQLite has no
-- ADD COLUMN IF NOT EXISTS): nothing is applied twice. Should an apply
-- ever stop part way, the statements after the last one that landed are
-- applied by hand; up to the last, `member_removals` is still there to
-- copy from.
ALTER TABLE `sessions` ADD `impersonated_by` text;--> statement-breakpoint
ALTER TABLE `users` ADD `role` text;--> statement-breakpoint
ALTER TABLE `users` ADD `banned` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `users` ADD `ban_reason` text;--> statement-breakpoint
ALTER TABLE `users` ADD `ban_expires` integer;--> statement-breakpoint
ALTER TABLE `users` ADD `banned_at` integer;--> statement-breakpoint
ALTER TABLE `users` ADD `disconnected_at` integer;--> statement-breakpoint
CREATE INDEX `users_ban_idx` ON `users` (`ban_reason`,`banned_at`);--> statement-breakpoint
-- Everyone an admin removed is banned for good (`removed`), since they
-- were removed, their disconnect where it completed.
UPDATE `users` SET
	`banned` = 1,
	`ban_reason` = 'removed',
	`banned_at` = (
		SELECT `removal`.`removed_at` FROM `member_removals` AS `removal`
		WHERE `removal`.`user_id` = `users`.`id`
	),
	`disconnected_at` = (
		SELECT `removal`.`disconnected_at` FROM `member_removals` AS `removal`
		WHERE `removal`.`user_id` = `users`.`id`
	)
WHERE `id` IN (SELECT `user_id` FROM `member_removals`);
--> statement-breakpoint
-- Everyone the directory suspended, and nobody removed, is banned by the
-- directory (`directory`), since they were suspended: the directory's
-- read was the one writer of a suspension (`suspended_by = 'directory'`).
UPDATE `users` SET
	`banned` = 1,
	`ban_reason` = 'directory',
	`banned_at` = (
		SELECT `member`.`suspended_at` FROM `members` AS `member`
		WHERE `member`.`user_id` = `users`.`id` AND `member`.`suspended_at` IS NOT NULL
	)
WHERE `banned` = 0
	AND `id` IN (SELECT `user_id` FROM `members` WHERE `suspended_at` IS NOT NULL);
--> statement-breakpoint
-- The organization always keeps an admin who may act (an admin not
-- banned: membership-sql.ts `mayAct`) once it has one, whatever writes
-- and however writes race: core's own role changes and removals
-- (members.ts), the directory's suspensions (directory-suspensions.ts),
-- and Better Auth's member routes once they are on, which read, then
-- write. D1 runs one write at a time, so a demotion, ban or removal of
-- the last one is refused as it runs; members.ts answers it as
-- `member.last_admin`. Grasp's staff are never members, so they never
-- count as one. Nothing writes `members` or `users` with REPLACE, which
-- deletes without the delete trigger; a migration that rebuilds either
-- table, or drops a column these name, drops or makes them again. Each
-- is dropped first, so applying this again makes each once.
DROP TRIGGER IF EXISTS `members_keep_an_admin_on_update`;--> statement-breakpoint
DROP TRIGGER IF EXISTS `members_keep_an_admin_on_delete`;--> statement-breakpoint
DROP TRIGGER IF EXISTS `members_removed_stay_out`;--> statement-breakpoint
DROP TRIGGER IF EXISTS `users_keep_an_admin_on_ban`;--> statement-breakpoint
DROP TRIGGER IF EXISTS `members_banned_stay_out`;--> statement-breakpoint
CREATE TRIGGER `members_keep_an_admin_on_update` BEFORE UPDATE OF `role` ON `members`
WHEN OLD.`role` = 'admin' AND NEW.`role` <> 'admin'
	AND NOT EXISTS (
		SELECT 1 FROM `users` AS `demoted`
		WHERE `demoted`.`id` = OLD.`user_id` AND `demoted`.`banned`
	)
	AND NOT EXISTS (
		SELECT 1 FROM `members` AS `other`
			JOIN `users` AS `other_user` ON `other_user`.`id` = `other`.`user_id`
		WHERE `other`.`organization_id` = OLD.`organization_id`
			AND `other`.`id` <> OLD.`id`
			AND `other`.`role` = 'admin'
			AND NOT `other_user`.`banned`
	)
BEGIN
	SELECT RAISE(ABORT, 'members: the organization keeps an admin');
END;
--> statement-breakpoint
CREATE TRIGGER `members_keep_an_admin_on_delete` BEFORE DELETE ON `members`
WHEN OLD.`role` = 'admin'
	AND NOT EXISTS (
		SELECT 1 FROM `users` AS `deleted`
		WHERE `deleted`.`id` = OLD.`user_id` AND `deleted`.`banned`
	)
	AND NOT EXISTS (
		SELECT 1 FROM `members` AS `other`
			JOIN `users` AS `other_user` ON `other_user`.`id` = `other`.`user_id`
		WHERE `other`.`organization_id` = OLD.`organization_id`
			AND `other`.`id` <> OLD.`id`
			AND `other`.`role` = 'admin'
			AND NOT `other_user`.`banned`
	)
BEGIN
	SELECT RAISE(ABORT, 'members: the organization keeps an admin');
END;
--> statement-breakpoint
CREATE TRIGGER `users_keep_an_admin_on_ban` BEFORE UPDATE OF `banned` ON `users`
WHEN NEW.`banned` AND NOT OLD.`banned`
	AND EXISTS (
		SELECT 1 FROM `members` AS `banned_admin`
		WHERE `banned_admin`.`user_id` = OLD.`id`
			AND `banned_admin`.`role` = 'admin'
			AND NOT EXISTS (
				SELECT 1 FROM `members` AS `other`
					JOIN `users` AS `other_user` ON `other_user`.`id` = `other`.`user_id`
				WHERE `other`.`organization_id` = `banned_admin`.`organization_id`
					AND `other`.`user_id` <> OLD.`id`
					AND `other`.`role` = 'admin'
					AND NOT `other_user`.`banned`
			)
	)
BEGIN
	SELECT RAISE(ABORT, 'members: the organization keeps an admin');
END;
--> statement-breakpoint
-- Someone banned is never made a member again, whatever writes it and
-- whenever it read them: Better Auth's `addMember` reads, then writes, so
-- a ban landing in between is refused here (a removal bans before it
-- deletes the membership).
CREATE TRIGGER `members_banned_stay_out` BEFORE INSERT ON `members`
WHEN EXISTS (
	SELECT 1 FROM `users` AS `banned_user`
	WHERE `banned_user`.`id` = NEW.`user_id` AND `banned_user`.`banned`
)
BEGIN
	SELECT RAISE(ABORT, 'members: someone banned stays out');
END;
--> statement-breakpoint
ALTER TABLE `members` DROP COLUMN `suspended_at`;--> statement-breakpoint
ALTER TABLE `members` DROP COLUMN `suspended_by`;--> statement-breakpoint
-- Last, so everything it held is copied above before it goes.
DROP TABLE `member_removals`;
