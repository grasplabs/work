-- By hand: release pins keep only admins' legal holds, which never
-- expire (release-retention.ts `placeHold`); nothing places a lease or
-- another pin, so any such row goes before its column does.
DELETE FROM `sdk_release_pins` WHERE `holder_kind` <> 'hold';--> statement-breakpoint
ALTER TABLE `sdk_release_pins` DROP COLUMN `expires_at`;
