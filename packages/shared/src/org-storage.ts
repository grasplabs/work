// What the organization keeps in its own deployment, as its admins see it
// in Settings → Storage (core's org-storage.ts): every byte of its files,
// its Brain, its audit archive and its database, in nine parts, against
// what its plan includes. Only what is the client's own is counted: the
// embedding model's weights (`MODEL_FILES`) are Grasp's, the same for
// every client, and never are. Caches are the one part anyone may clear:
// what Apps and voice make again when they need it.

/** Storage the plan includes, in bytes: 500 GB, as R2 counts a gigabyte (10^9). */
export const storageIncludedBytes = 500_000_000_000;

/** Storage is added past what is included in packs of this many bytes: 100 GB. */
export const storageOverageStepBytes = 100_000_000_000;

/** What each pack of added storage costs a month, in euros. */
export const storageOverageStepEur = 200;

/** What storage past the plan's comes to: the bytes over, the packs that cover them and their monthly price. */
export interface StorageOverage {
  overBytes: number;
  packs: number;
  monthlyEur: number;
}

/** The storage over what the plan includes, in whole packs, and what they cost a month. */
export const storageOverageOf = (totalBytes: number): StorageOverage => {
  const overBytes = Math.max(0, totalBytes - storageIncludedBytes);
  const packs = Math.ceil(overBytes / storageOverageStepBytes);
  return { overBytes, packs, monthlyEur: packs * storageOverageStepEur };
};

/**
 * The parts storage is counted in, in the order they are shown: the
 * Brain's sources (what it read) and its index (what it found them by,
 * and anything else of the Brain's), App files, workflow files (a run's
 * own and the email attachments a run takes), chat attachments, caches,
 * Apps and their releases (and whatever else of core's is kept beside
 * them), the audit archive and the database.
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
  /** Its largest file's size. */
  largestBytes: number;
  /** What clearing caches would delete of it: only ever caches'. */
  reclaimableBytes: number;
}

/** The organization's storage at a scan, against what the plan includes. */
export interface OrgStorageSummary {
  includedBytes: number;
  overageStepBytes: number;
  overageStepEur: number;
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
