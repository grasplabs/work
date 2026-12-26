CREATE TABLE `forgotten_captures` (
	`source_id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`connection_id` text NOT NULL,
	`erasing` integer NOT NULL,
	`tried_at` integer
);
--> statement-breakpoint
CREATE INDEX `forgotten_captures_person_idx` ON `forgotten_captures` (`person_id`);--> statement-breakpoint
CREATE INDEX `forgotten_captures_erasing_idx` ON `forgotten_captures` (`person_id`,`connection_id`) WHERE erasing = 1;--> statement-breakpoint
CREATE INDEX `forgotten_captures_owed_idx` ON `forgotten_captures` (`tried_at`,`source_id`) WHERE erasing = 1;--> statement-breakpoint
-- Hand-written: each item's latest forget is kept, under the key it erases.
INSERT INTO `forgotten_captures` (`source_id`, `person_id`, `connection_id`, `erasing`, `tried_at`)
SELECT CASE `generation` WHEN 0 THEN `source_id` ELSE `source_id` || '/' || `generation` END, `person_id`, `connection_id`, `erasing`, `tried_at`
FROM `capture_generations` WHERE `forgotten` = 1;--> statement-breakpoint
DROP TABLE `capture_consents`;--> statement-breakpoint
DROP TABLE `capture_generations`;