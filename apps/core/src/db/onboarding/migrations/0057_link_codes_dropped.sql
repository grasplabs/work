-- Each person's link code made a link's secret, which alone opened their
-- interview on a staging test company. Every interview opens for the
-- signed-in account now, so nothing makes or reads one any more. Clear any
-- synthetic `link:%` accounts left on staging before dropping `link_codes`.
UPDATE `links` SET `user_id` = NULL, `brain_mark` = NULL WHERE `user_id` LIKE 'link:%';--> statement-breakpoint
DROP TABLE `link_codes`;