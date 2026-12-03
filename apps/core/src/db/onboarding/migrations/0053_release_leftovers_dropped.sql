-- By hand, before the generated drop: the readings kept from when
-- documents still asked the admin a question lose their `ask`.
UPDATE `documents` SET `reading` = json_remove(`reading`, '$.ask') WHERE json_type(`reading`, '$.ask') IS NOT NULL;--> statement-breakpoint
DROP TABLE `interview_settings`;--> statement-breakpoint
ALTER TABLE `documents` DROP COLUMN `answer`;