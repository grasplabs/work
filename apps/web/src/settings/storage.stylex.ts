import * as stylex from "@stylexjs/stylex";

/**
 * Each part of Settings › Storage's ink (styles.css), for the legend's
 * marks; the dot matrix reads the same properties (storage-parts.ts).
 */
export const storageInks = stylex.defineConsts({
  brainSources: "var(--storage-brain-sources)",
  brainIndex: "var(--storage-brain-index)",
  appFiles: "var(--storage-app-files)",
  workflowFiles: "var(--storage-workflow-files)",
  chatFiles: "var(--storage-chat-files)",
  caches: "var(--storage-caches)",
  appsReleases: "var(--storage-apps-releases)",
  auditArchive: "var(--storage-audit-archive)",
  workspaceDb: "var(--storage-workspace-db)",
});
