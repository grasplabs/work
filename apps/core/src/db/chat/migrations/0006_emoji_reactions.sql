-- A rating is an emoji now: a thumb up or down kept as a word is none.
UPDATE `answers` SET `rating` = NULL WHERE `rating` IN ('up', 'down');--> statement-breakpoint
ALTER TABLE `answers` DROP COLUMN `rating_reason`;