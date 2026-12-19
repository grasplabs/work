/**
 * What the deployer answers of the releases it imported
 * (apps/deployer/src/releases/).
 */
import type { ReleaseCommit } from "../release.ts";

/** A release as the list shows it. */
export interface ReleaseSummary {
  id: string;
  commitSha: string;
  /** Its release note: the merged pull request's title. */
  notes: string;
  builtAt: Date;
  importedAt: Date;
}

/** One Worker of a release, as its page shows it: what deploying it changes. */
export interface WorkerView {
  app: string;
  modules: number;
  /** Its D1 databases' migrations, counted. */
  d1Migrations: number;
  /** Its Durable Object migrations' tags, in order. */
  durableObjectMigrations: string[];
}

/**
 * What a release holds beyond another, newest first: the commits on main
 * after `since`'s (`commitsSince`), and whether that's all of them;
 * `since` null for one with none before it. For a move of a channel,
 * `direction` says which way: the commits it `adds` beyond the channel's
 * release `since`; those the channel's release holds beyond `since`, the
 * release it moves to, which it `removes`; or `unknown`, with none.
 */
export interface ReleaseChanges {
  direction: "adds" | "removes" | "unknown";
  since: string | null;
  commits: ReleaseCommit[];
  complete: boolean;
}

/** What a release's manifest says, as its page shows it. */
export interface ReleaseManifestView {
  compatibilityDate: string;
  workers: WorkerView[];
  /** What it holds beyond the release built before it. */
  changes: ReleaseChanges;
}

/** A release as its page shows it. */
export interface ReleaseView extends ReleaseSummary {
  manifestSha256: string;
  /**
   * What its manifest says; null when it is of a format this deployer no
   * longer reads (`release_format_retired`): an older release's, still
   * listed, that nothing deploys or rolls back to.
   */
  manifest: ReleaseManifestView | null;
}

/** A release that didn't import, as the pages show it. */
export interface ImportFailure {
  releaseId: string;
  /** When its last try failed. */
  failedAt: Date;
  /** When it's tried again; null when it's refused for good, never tried again. */
  nextAttemptAt: Date | null;
  /** Why, in plain words, as its alert said it (apps/deployer/src/alerts/message.ts); its last try's failure when unknown. */
  why: string;
}
