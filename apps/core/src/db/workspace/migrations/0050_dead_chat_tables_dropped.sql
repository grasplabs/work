-- The contract of the Workspace object's tables that nothing reads or
-- writes (expand, then contract). The dashboard's went with it (#2588,
-- 26.11.712); a chat's own drafts lost their last delete with #2910
-- (26.11.944), after 0048 emptied them; and a chat's rows here, which 0049
-- emptied, have had no reader or writer since each chat's own object
-- holds them (#2907, 26.11.969). `chat_messages` stays: the local seed
-- still writes into it (scripts/seed/chats.ts).
-- contract: drop table custom_widgets: release 26.11.712 removed the last use
-- contract: drop table dashboard_widgets: release 26.11.712 removed the last use
-- contract: drop table dashboards: release 26.11.712 removed the last use
-- contract: drop table chat_draft_contents: release 26.11.944 removed the last use
-- contract: drop table chat_draft_files: release 26.11.944 removed the last use
-- contract: drop table chat_draft_version_files: release 26.11.944 removed the last use
-- contract: drop table chat_draft_versions: release 26.11.944 removed the last use
-- contract: drop table chat_drafts: release 26.11.944 removed the last use
-- contract: drop table brain_capture_intents: release 26.11.969 removed the last use
-- contract: drop table chat_build_jobs: release 26.11.969 removed the last use
-- contract: drop table chat_code_runs: release 26.11.969 removed the last use
-- contract: drop table chat_documents: release 26.11.969 removed the last use
-- contract: drop table chat_file_parts: release 26.11.969 removed the last use
-- contract: drop table chat_files: release 26.11.969 removed the last use
-- contract: drop table chat_run_sources: release 26.11.969 removed the last use
-- contract: drop table chat_search_text: release 26.11.969 removed the last use
-- contract: drop table chat_sources: release 26.11.969 removed the last use
-- contract: drop table chat_tool_events: release 26.11.969 removed the last use
-- contract: drop table held_app_calls: release 26.11.969 removed the last use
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
DROP TABLE `held_app_calls`;