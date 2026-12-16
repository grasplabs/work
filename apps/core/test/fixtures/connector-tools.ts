// The tool names an MCP-served connector's server lists, as recorded from
// its vendor's public documentation, for release-skills.test.ts: the list
// itself lives on the vendor's server (connect reads it with `tools/list`
// once someone connects), so nothing in the repo holds it otherwise. A
// recording, not the server: when the vendor renames or drops a tool, the
// test still passes until the list here is recorded again. Record again
// when a shipped skill names a tool that isn't here.

/**
 * A connector's recorded tool names, all starting with `prefix` (lower-case
 * letters, digits and hyphens), and where they come from.
 */
interface RecordedTools {
  prefix: string;
  source: string;
  recorded: string;
  tools: readonly string[];
}

/**
 * By provider, as a skill's `requires.connections` names it. Notion's
 * (connect's vendor-servers.ts, serving https://mcp.notion.com/mcp): every
 * tool name the reference pages of Notion's MCP guide name, those its
 * FAQ's table leaves out included (the meeting-note tools), without the
 * four older names it says only cached lists still call
 * (`notion-list-recent-pages` and its siblings).
 */
export const recordedTools: Readonly<Record<string, RecordedTools>> = {
  notion: {
    prefix: "notion-",
    source:
      "https://developers.notion.com/guides/mcp/tools-faqs and the guide's *-reference pages",
    recorded: "2026-12-15",
    tools: [
      "notion-ai-search",
      "notion-calendar-cancel-events",
      "notion-calendar-create-events",
      "notion-calendar-list-calendar-resources",
      "notion-calendar-list-calendars",
      "notion-calendar-list-contacts",
      "notion-calendar-list-coworkers-events",
      "notion-calendar-list-events",
      "notion-calendar-update-events",
      "notion-connector-search",
      "notion-convert-page-to-skill",
      "notion-convert-to-meetings-database",
      "notion-create-attachment",
      "notion-create-comment",
      "notion-create-database",
      "notion-create-file-upload",
      "notion-create-folder",
      "notion-create-meeting-note",
      "notion-create-pages",
      "notion-create-suggested-edit",
      "notion-create-view",
      "notion-delete-comment",
      "notion-delete-databases",
      "notion-delete-pages",
      "notion-download-attachment",
      "notion-download-skill",
      "notion-duplicate-page",
      "notion-fetch",
      "notion-get-async-task",
      "notion-get-comments",
      "notion-get-enabled-skills",
      "notion-get-file-download-urls",
      "notion-get-groups",
      "notion-get-self",
      "notion-get-session-status",
      "notion-get-suggested-edit",
      "notion-get-teams",
      "notion-get-tool-access",
      "notion-get-users",
      "notion-get-version-changes",
      "notion-link-meeting-note-to-calendar-event",
      "notion-list-page-backlinks",
      "notion-list-pages",
      "notion-list-session-events",
      "notion-memory-search",
      "notion-move-pages",
      "notion-query-data-sources",
      "notion-query-meeting-notes",
      "notion-query-sessions",
      "notion-read-session-event",
      "notion-resolve-suggested-edit",
      "notion-restore-pages",
      "notion-restore-version",
      "notion-search",
      "notion-search-agents",
      "notion-search-sessions",
      "notion-send-message-to-session",
      "notion-set-comment-reaction",
      "notion-set-discussion-resolved",
      "notion-spawn-session",
      "notion-stop-session",
      "notion-update-comment",
      "notion-update-data-source",
      "notion-update-enabled-skills",
      "notion-update-folder",
      "notion-update-page",
      "notion-update-view",
      "notion-upload-skill",
      "notion-view-version",
      "notion-wait-session",
    ],
  },
};
