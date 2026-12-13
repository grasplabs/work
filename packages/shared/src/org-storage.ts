// What the organization keeps in its own deployment, as its admins see it
// in Settings → Storage (core's org-storage.ts): stored items across its
// file bucket, Brain files and index, the audit archive and the main
// workspace database, in nine parts. Chat conversations, the Brain's own
// database, workflow run/draft state and Grasp's shared embedding model
// weights (`MODEL_FILES`) are not counted.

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
  /** Stored objects in this part; the main database counts as one while non-empty. */
  count: number;
}

/** The organization's storage at a scan. */
export interface OrgStorageSummary {
  totalBytes: number;
  /** When it was counted, as an ISO time. */
  scannedAt: string;
  /**
   * Whether a bucket held more than one scan reads: its first items alone
   * are counted, so every number is a minimum.
   */
  truncated: boolean;
  /** Every part, in `storageCategoryIds`' order. */
  categories: StorageCategory[];
}
