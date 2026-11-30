-- The App a chat was bound to: read and written by nothing. PENDING as
-- in core's 0306.
-- contract: drop column chats.app_id: release PENDING removed the last use
DROP INDEX `chats_app`;--> statement-breakpoint
ALTER TABLE `chats` DROP COLUMN `app_id`;