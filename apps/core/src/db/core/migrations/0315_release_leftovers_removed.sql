-- By hand, up to the rebuild of `chat_audiences`: the rows of kinds
-- nothing serves any more, which every read skipped, go. Permissions of a
-- store or on an object of a kind removed (a store's, from before each
-- App's store was its own); catalog contracts of a kind removed
-- (`operation`, `template`, `knowledge`), the trigger that refuses their
-- delete dropped for it and made again as migration 0080 made it;
-- resource bindings of kind `template`; and the AI waits of App runs.
DELETE FROM `permissions` WHERE `subject_type` NOT IN ('app', 'agent', 'workflow', 'trigger') OR `object_type` NOT IN ('connection', 'workflow', 'app', 'platform');--> statement-breakpoint
DROP TRIGGER `workflow_catalog_contracts_immutable_delete`;--> statement-breakpoint
DELETE FROM `workflow_catalog_contracts` WHERE `kind` NOT IN ('connector', 'model', 'decision', 'event', 'brain', 'files');--> statement-breakpoint
CREATE TRIGGER `workflow_catalog_contracts_immutable_delete` BEFORE DELETE ON `workflow_catalog_contracts` BEGIN
	SELECT RAISE(ABORT, 'workflow_catalog_contracts are immutable');
END;
--> statement-breakpoint
DELETE FROM `sdk_resource_bindings` WHERE `kind` = 'template';--> statement-breakpoint
DELETE FROM `workflow_ai_waits` WHERE `run_kind` <> 'resource';--> statement-breakpoint
-- `chat_audiences` is keyed by the chat's ref, as every other key of a
-- chat is since migration 0301.
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_chat_audiences` (
	`workspace_id` text NOT NULL,
	`chat_id` text NOT NULL,
	`members` text NOT NULL,
	`outsiders` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`workspace_id`, `chat_id`)
);
--> statement-breakpoint
INSERT INTO `__new_chat_audiences`("workspace_id", "chat_id", "members", "outsiders", "updated_at") SELECT "workspace_id", "chat_id", "members", "outsiders", "updated_at" FROM `chat_audiences`;--> statement-breakpoint
DROP TABLE `chat_audiences`;--> statement-breakpoint
ALTER TABLE `__new_chat_audiences` RENAME TO `chat_audiences`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
DROP INDEX `workflow_binding_approvals_active_idx`;--> statement-breakpoint
ALTER TABLE `workflow_ai_waits` DROP COLUMN `run_kind`;