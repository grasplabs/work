import { nativeToolClasses } from "../../src/native-tool-classes.gen.ts";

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
 * day a vendor's were, none for a native connector's. A server whose tools
 * share no prefix (`list_tables`, `execute_sql`) has none: its tools are
 * told by their whole names, and only in a skill that requires its
 * connection, as another connector may have a tool of the same name
 * (`search_docs`). `unserved` are the vendor's other tools, which the
 * connector's address leaves out: a skill that names one names a tool its
 * connection doesn't serve.
 */
export interface ServedTools {
  prefixes: readonly string[];
  source: string;
  recorded?: string;
  tools: readonly string[];
  unserved?: readonly string[];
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
 * (`notion-list-recent-pages` and its siblings). Supabase's
 * (packages/connectors/supabase, serving https://mcp.supabase.com/mcp in
 * read-only mode with its database, debugging and docs tools alone) were
 * not read from its server, which lists them only after a sign-in: they
 * are taken from its MCP guide and its server's public source on the day
 * `recorded` gives. `tools` are those read-only mode keeps of those
 * groups, `get_logs` among them, which the server lists where it has no
 * `query_logs`; `unserved` the rest the guide names. Replace them with
 * the list the server gives at the first real connection.
 */
export const servedTools: Readonly<Record<string, ServedTools>> = {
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
    source: "apps/core/src/native-tool-classes.gen.ts",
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
  supabase: {
    prefixes: [],
    source:
      "https://supabase.com/docs/guides/getting-started/mcp and https://github.com/supabase-community/supabase-mcp, not the live server",
    recorded: "2026-12-21",
    tools: [
      "execute_sql",
      "get_advisors",
      "get_issues",
      "get_logs",
      "list_extensions",
      "list_migrations",
      "list_tables",
      "query_logs",
      "search_docs",
    ],
    unserved: [
      "apply_migration",
      "confirm_cost",
      "create_branch",
      "create_edge_function_secret",
      "create_notebook",
      "create_project",
      "delete_branch",
      "delete_feedback",
      "delete_notebook",
      "deploy_edge_function",
      "generate_typescript_types",
      "get_cost",
      "get_edge_function",
      "get_notebook",
      "get_organization",
      "get_project",
      "get_project_url",
      "get_publishable_keys",
      "get_storage_config",
      "list_branches",
      "list_edge_functions",
      "list_notebooks",
      "list_organizations",
      "list_projects",
      "list_storage_buckets",
      "merge_branch",
      "pause_project",
      "rebase_branch",
      "reset_branch",
      "restore_project",
      "run_notebook",
      "submit_feedback",
      "update_storage_config",
    ],
  },
};
