-- The contract of a chat's own previews (expand, then contract): no
-- release since the one each marker names reads or writes them (#2032,
-- 26.11.282; #2182, 26.11.414).
-- A chat's own drafts have had no write since 26.11.414 (#2182) but the
-- delete that went with their chat, which this release drops. Emptied
-- here, so a chat goes without it while the tables stay for the release
-- before, which still deletes from them; dropped in a later release.
-- contract: drop table preview_release_artifacts: release 26.11.282 removed the last use
-- contract: drop table preview_releases: release 26.11.282 removed the last use
-- contract: drop table preview_stores: release 26.11.414 removed the last use
-- contract: delete rows chat_draft_files: release 26.11.414 removed the last use
-- contract: delete rows chat_draft_version_files: release 26.11.414 removed the last use
-- contract: delete rows chat_draft_contents: release 26.11.414 removed the last use
-- contract: delete rows chat_draft_versions: release 26.11.414 removed the last use
-- contract: delete rows chat_drafts: release 26.11.414 removed the last use
DROP TABLE `preview_release_artifacts`;--> statement-breakpoint
DROP TABLE `preview_releases`;--> statement-breakpoint
DROP TABLE `preview_stores`;--> statement-breakpoint
DELETE FROM `chat_draft_files`;--> statement-breakpoint
DELETE FROM `chat_draft_version_files`;--> statement-breakpoint
DELETE FROM `chat_draft_contents`;--> statement-breakpoint
DELETE FROM `chat_draft_versions`;--> statement-breakpoint
DELETE FROM `chat_drafts`;
