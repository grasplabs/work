-- The contract of agent-era columns (expand, then contract): since
-- agents left chats (#2947), nothing reads a wake-up's retry time or chat,
-- or a document's length. PENDING is the release that ships the pull
-- request this one is stacked on: replace it with that release's id once
-- it is published. That release's schema still names these columns, so
-- its inserts list them: this migration must not run while it may serve.
-- contract: drop column agent_wakes.retry_at: release PENDING removed the last use
-- contract: drop column agent_wakes.workspace_id: release PENDING removed the last use
-- contract: drop column agent_wakes.chat_id: release PENDING removed the last use
-- contract: drop column agent_documents.chars: release PENDING removed the last use
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_agent_wakes` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` text NOT NULL,
	`cron` text NOT NULL,
	`time_zone` text NOT NULL,
	`person_id` text NOT NULL,
	`opening` text NOT NULL,
	`state` text NOT NULL,
	`next_at` integer,
	`last_at` integer,
	`last_outcome` text,
	`made_by` text NOT NULL,
	`made_at` integer NOT NULL,
	`changed_by` text NOT NULL,
	`changed_at` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_agent_wakes`("id", "agent_id", "cron", "time_zone", "person_id", "opening", "state", "next_at", "last_at", "last_outcome", "made_by", "made_at", "changed_by", "changed_at") SELECT "id", "agent_id", "cron", "time_zone", "person_id", "opening", "state", "next_at", "last_at", "last_outcome", "made_by", "made_at", "changed_by", "changed_at" FROM `agent_wakes`;--> statement-breakpoint
DROP TABLE `agent_wakes`;--> statement-breakpoint
ALTER TABLE `__new_agent_wakes` RENAME TO `agent_wakes`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `agent_wakes_agent_idx` ON `agent_wakes` (`agent_id`);--> statement-breakpoint
CREATE INDEX `agent_wakes_person_idx` ON `agent_wakes` (`person_id`);--> statement-breakpoint
CREATE INDEX `agent_wakes_next_idx` ON `agent_wakes` (`next_at`) WHERE "agent_wakes"."next_at" IS NOT NULL;--> statement-breakpoint
ALTER TABLE `agent_documents` DROP COLUMN `chars`;