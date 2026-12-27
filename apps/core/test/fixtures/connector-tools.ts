import { nativeToolClasses } from "../../src/connections/native-tool-classes.gen.ts";

// The tool names a connector serves, for release-skills.test.ts. A native
// connector's are its own, as this release generates them. An MCP-served
// one's are those its server lists, as recorded from its vendor's public
// documentation: the list itself lives on the vendor's server (connect
// reads it with `tools/list` once someone connects), so nothing in the repo
// holds it otherwise. A recording, not the server: when the vendor renames
// or drops a tool, the test still passes until the list here is recorded
// again. Record again when a shipped skill names a tool that isn't here. A
// skill for a connector that isn't here has its tools' names unchecked.

/**
 * A connector's tool names, each starting with one of `prefixes` (letters,
 * digits, hyphens and dots), and where they come from: `recorded` is the
 * day a vendor's were, none for a native connector's. One whose names share
 * no start of their own has no prefixes: only the tools a skill declares
 * are then told from words, not those its text names.
 */
interface ServedTools {
  prefixes: readonly string[];
  source: string;
  recorded?: string;
  tools: readonly string[];
}

/**
 * By provider, as a skill's `requires.connections` names it. Google's
 * (packages/connectors/google-workspace) are told by the families of
 * Google's own APIs, those the connector serves nothing of included
 * (Docs, Slides, comments, permissions), so a skill that names one of
 * theirs fails. Notion's (packages/connectors/notion, serving
 * https://mcp.notion.com/mcp): every tool name the reference pages of Notion's MCP guide name, those its
 * FAQ's table leaves out included (the meeting-note tools), without the
 * four older names it says only cached lists still call
 * (`notion-list-recent-pages` and its siblings).
 */
export const servedTools: Readonly<Record<string, ServedTools>> = {
  attio: {
    prefixes: [],
    source: "https://docs.attio.com/mcp/overview",
    recorded: "2026-12-24",
    tools: [
      "add-record-to-list",
      "create-activity-record",
      "create-comment",
      "create-note",
      "create-record",
      "create-task",
      "create-view",
      "delete-comment",
      "delete-task",
      "delete-view",
      "get-call-recording",
      "get-email-content",
      "get-note-body",
      "get-records-by-ids",
      "get-view",
      "list-activities",
      "list-activity-attribute-definitions",
      "list-activity-records",
      "list-attribute-definitions",
      "list-comment-replies",
      "list-comments",
      "list-list-attribute-definitions",
      "list-lists",
      "list-objects",
      "list-records",
      "list-records-in-list",
      "list-tasks",
      "list-views",
      "list-workspace-members",
      "list-workspace-teams",
      "merge-records",
      "query-particle-sql",
      "run-basic-report",
      "search-call-recordings-by-metadata",
      "search-emails-by-metadata",
      "search-meetings",
      "search-notes-by-metadata",
      "search-records",
      "semantic-search-call-recordings",
      "semantic-search-emails",
      "semantic-search-notes",
      "update-activity-record",
      "update-data-model",
      "update-list",
      "update-list-entry-by-id",
      "update-list-entry-by-record-id",
      "update-meeting",
      "update-note",
      "update-record",
      "update-task",
      "update-view",
      "upsert-activity-record",
      "upsert-record",
      "whoami",
    ],
  },
  google: {
    prefixes: [
      "calendar.",
      "comments.",
      "docs.",
      "documents.",
      "drive.",
      "gmail.",
      "permissions.",
      "presentations.",
      "revisions.",
      "sheets.",
      "slides.",
      "spreadsheets.",
      "upload.",
    ],
    source: "apps/core/src/connections/native-tool-classes.gen.ts",
    tools: Object.keys(nativeToolClasses.google ?? {}),
  },
  notion: {
    prefixes: ["notion-"],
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
