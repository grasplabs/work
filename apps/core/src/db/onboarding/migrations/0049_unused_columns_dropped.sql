-- The contract of the onboarding's columns nothing reads or writes since
-- GRA-1748 and GRA-1889. PENDING as in core's 0306.
-- contract: drop column brain_sent.parent: release PENDING removed the last use
-- contract: drop column documents.check_mark: release PENDING removed the last use
-- contract: drop column links.key_mark: release PENDING removed the last use
ALTER TABLE `brain_sent` DROP COLUMN `parent`;--> statement-breakpoint
ALTER TABLE `documents` DROP COLUMN `check_mark`;--> statement-breakpoint
ALTER TABLE `links` DROP COLUMN `key_mark`;