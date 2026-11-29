-- The hard cut of the chats kept before each chat's own object held its
-- transcript (chat-session.ts): from this release a chat lives in its
-- own object, and nothing takes an older one over, so every chat this
-- object kept goes, with every row that names it. The tables stay for
-- the release before, which reads them for up to 15 minutes after the
-- deploy, and are dropped in a later release (expand, then contract).
-- A deletion under way (`chat_deletes`) stays, and finishes by itself.
-- contract: delete rows chat_file_parts: release 26.11.969 removed the last use
-- contract: delete rows chat_files: release 26.11.969 removed the last use
-- contract: delete rows chat_search_text: release 26.11.969 removed the last use
-- contract: delete rows chat_messages: release 26.11.969 removed the last use
-- contract: delete rows chat_sources: release 26.11.969 removed the last use
-- contract: delete rows chat_documents: release 26.11.969 removed the last use
-- contract: delete rows chat_run_sources: release 26.11.969 removed the last use
-- contract: delete rows chat_code_runs: release 26.11.969 removed the last use
-- contract: delete rows chat_tool_events: release 26.11.969 removed the last use
-- contract: delete rows chat_build_jobs: release 26.11.969 removed the last use
-- contract: delete rows held_app_calls: release 26.11.969 removed the last use
-- contract: delete rows chat_request_keys: release 26.11.969 removed the last use
-- contract: delete rows brain_capture_intents: release 26.11.969 removed the last use
-- The tables of a chat's own drafts (empty since 0048, as nothing writes
-- them) still name their chats: emptied again before those go.
-- contract: delete rows chat_draft_files: release 26.11.414 removed the last use
-- contract: delete rows chat_draft_version_files: release 26.11.414 removed the last use
-- contract: delete rows chat_draft_contents: release 26.11.414 removed the last use
-- contract: delete rows chat_draft_versions: release 26.11.414 removed the last use
-- contract: delete rows chat_drafts: release 26.11.414 removed the last use
-- contract: delete rows chats: release 26.11.969 removed the last use
CREATE TABLE `chat_search_rows` (
	`rowid` integer PRIMARY KEY NOT NULL,
	`chat_id` text NOT NULL,
	`message_id` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `chat_search_rows_message` ON `chat_search_rows` (`chat_id`,`message_id`);--> statement-breakpoint
ALTER TABLE `chats` ADD `last_message_id` integer;--> statement-breakpoint
ALTER TABLE `chats` ADD `last_answer_id` integer;--> statement-breakpoint
DELETE FROM `chat_file_parts`;--> statement-breakpoint
DELETE FROM `chat_files`;--> statement-breakpoint
DELETE FROM `chat_search_text`;--> statement-breakpoint
DELETE FROM `chat_messages`;--> statement-breakpoint
DELETE FROM `chat_sources`;--> statement-breakpoint
DELETE FROM `chat_documents`;--> statement-breakpoint
DELETE FROM `chat_run_sources`;--> statement-breakpoint
DELETE FROM `chat_code_runs`;--> statement-breakpoint
DELETE FROM `chat_tool_events`;--> statement-breakpoint
DELETE FROM `chat_build_jobs`;--> statement-breakpoint
DELETE FROM `held_app_calls`;--> statement-breakpoint
DELETE FROM `chat_request_keys`;--> statement-breakpoint
DELETE FROM `brain_capture_intents`;--> statement-breakpoint
DELETE FROM `chat_draft_files`;--> statement-breakpoint
DELETE FROM `chat_draft_version_files`;--> statement-breakpoint
DELETE FROM `chat_draft_contents`;--> statement-breakpoint
DELETE FROM `chat_draft_versions`;--> statement-breakpoint
DELETE FROM `chat_drafts`;--> statement-breakpoint
DELETE FROM `chats`;
