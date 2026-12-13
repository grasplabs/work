// What the organization keeps in its own deployment, as its admins see it
// in Settings → Storage (core's org-storage.ts): stored files, Brain files
// and index, the audit archive and the main workspace database, in nine
// parts. Chat conversations, the Brain's own database, workflow run/draft
// state and Grasp's shared embedding model weights (`MODEL_FILES`) are not
// counted. Caches are the one part admins may clear: what Apps and voice
// make again when they need it.

/**
 * The parts storage is counted in, in the order they are shown: the
 * Brain's sources (what it read) and its index (what it found them by,
 * and anything else in its bucket), App files, workflow files (a run's
 * own and the email attachments a run takes), chat attachments, caches,
 * Apps and their releases (and whatever else of core's is kept beside
 * them), the audit archive and the main workspace database.
 */
export const storageCategoryIds = [
  "brain_sources",
  "brain_index",
  "app_files",
  "workflow_files",
  "chat_files",
  "caches",
  "apps_releases",
  "audit_archive",
  "workspace_db",
] as const;
export type StorageCategoryId = (typeof storageCategoryIds)[number];

/** One part of the organization's storage, as counted at a scan. */
export interface StorageCategory {
  id: StorageCategoryId;
  bytes: number;
  /** Its files; the database counts as one, while it holds anything. */
  count: number;
  /** What clearing caches would delete of it: only ever caches'. */
  reclaimableBytes: number;
}

/** The organization's storage at a scan. */
export interface OrgStorageSummary {
  totalBytes: number;
  /** What clearing caches would free now. */
  reclaimableCacheBytes: number;
  /** When it was counted, as an ISO time. */
  scannedAt: string;
  /**
   * Whether a bucket held more than one scan reads: its first files alone
   * are counted, so every number is at least what it says.
   */
  truncated: boolean;
  /** Every part, in `storageCategoryIds`' order. */
  categories: StorageCategory[];
}

/** What clearing caches did, and the storage counted again after it. */
export interface ClearCachesResult {
  freedBytes: number;
  deletedCount: number;
  storage: OrgStorageSummary;
}
