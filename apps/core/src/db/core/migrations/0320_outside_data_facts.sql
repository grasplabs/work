ALTER TABLE `apps` ADD `guest_shared_at` integer;--> statement-breakpoint
ALTER TABLE `workflow_resource_runs` ADD `outside_data_at` integer;--> statement-breakpoint
-- Keeps the new fact `apps.guest_shared_at` (set by each share with a guest
-- from now on, app-members.ts `addMember`) true for rows already written:
-- an App already shared with a guest held what they wrote from that share
-- on, so it is set at the earliest such share. Not a fallback in code:
-- nothing reads guests' shares in its place.
UPDATE `apps` SET `guest_shared_at` = (
	SELECT min(`shared`.`added_at`) FROM `app_members` AS `shared`
	WHERE `shared`.`app_id` = `apps`.`id` AND `shared`.`member_type` = 'person'
		AND EXISTS (SELECT 1 FROM `members` AS `guest`
			WHERE `guest`.`user_id` = `shared`.`member_id` AND `guest`.`role` = 'guest')
)
WHERE `guest_shared_at` IS NULL AND EXISTS (
	SELECT 1 FROM `app_members` AS `shared`
	WHERE `shared`.`app_id` = `apps`.`id` AND `shared`.`member_type` = 'person'
		AND EXISTS (SELECT 1 FROM `members` AS `guest`
			WHERE `guest`.`user_id` = `shared`.`member_id` AND `guest`.`role` = 'guest')
);