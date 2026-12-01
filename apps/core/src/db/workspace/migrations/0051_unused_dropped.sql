DROP TABLE `brain_capture_intents`;--> statement-breakpoint
DROP TABLE `chat_build_jobs`;--> statement-breakpoint
DROP TABLE `chat_code_runs`;--> statement-breakpoint
DROP TABLE `chat_documents`;--> statement-breakpoint
DROP TABLE `chat_draft_contents`;--> statement-breakpoint
DROP TABLE `chat_draft_files`;--> statement-breakpoint
DROP TABLE `chat_draft_version_files`;--> statement-breakpoint
DROP TABLE `chat_draft_versions`;--> statement-breakpoint
DROP TABLE `chat_drafts`;--> statement-breakpoint
DROP TABLE `chat_file_parts`;--> statement-breakpoint
DROP TABLE `chat_files`;--> statement-breakpoint
DROP TABLE `chat_run_sources`;--> statement-breakpoint
DROP TABLE `chat_search_text`;--> statement-breakpoint
DROP TABLE `chat_sources`;--> statement-breakpoint
DROP TABLE `chat_tool_events`;--> statement-breakpoint
DROP TABLE `custom_widgets`;--> statement-breakpoint
DROP TABLE `dashboard_widgets`;--> statement-breakpoint
DROP TABLE `dashboards`;--> statement-breakpoint
DROP TABLE `held_app_calls`;--> statement-breakpoint
DROP INDEX `chats_app`;--> statement-breakpoint
ALTER TABLE `chats` DROP COLUMN `agent_id`;--> statement-breakpoint
ALTER TABLE `chats` DROP COLUMN `app_id`;