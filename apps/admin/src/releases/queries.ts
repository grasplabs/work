/** Reading imported releases from the admin's database. */
import "@tanstack/react-start/server-only";
import { commitsSince, releaseManifestSchema } from "@grasp-os/shared/release";
import type { ReleaseCommit, ReleaseManifest } from "@grasp-os/shared/release";
import { compareReleaseIds } from "@grasp-os/shared/release-id";
import { and, desc, eq, isNull, lt, or, sql } from "drizzle-orm";
import { z } from "zod";

import type { AdminDatabase } from "../db/act.ts";
import { alerts, releaseImportFailures, releases } from "../db/schema.ts";
import { importRefusals, importRefusalWords } from "./import-refusals.ts";

/** How many releases the list shows: the newest. */
export const RELEASE_LIST_LIMIT = 100;

/** A release as the list shows it. */
export interface ReleaseSummary {
  id: string;
  commitSha: string;
  /** Its release note: the merged pull request's title. */
  notes: string;
  builtAt: Date;
  importedAt: Date;
  /**
   * When its bundle files were deleted, before the admin kept every
   * release's; null for every other release. Its record stays for good.
   */
  bundleDeletedAt: Date | null;
}

/** A release with its whole manifest. */
interface StoredRelease extends ReleaseSummary {
  manifestSha256: string;
  manifest: ReleaseManifest;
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

/** A release as its page shows it. */
export interface ReleaseView extends ReleaseSummary {
  manifestSha256: string;
  compatibilityDate: string;
  workers: WorkerView[];
  /** What it holds beyond the release built before it. */
  changes: ReleaseChanges;
}

const summaryColumns = {
  id: releases.id,
  commitSha: releases.commitSha,
  notes: sql<string>`coalesce(json_extract(${releases.manifest}, '$.notes'), '')`,
  builtAt: releases.builtAt,
  importedAt: releases.importedAt,
  bundleDeletedAt: releases.bundleDeletedAt,
};

/**
 * The newest releases, newest first, and the release before the oldest of
 * them, if there is one: the list's last "since" link, and the sign that
 * there are more.
 */
export const listReleases = async (
  db: AdminDatabase
): Promise<{ releases: ReleaseSummary[]; older: ReleaseSummary | null }> => {
  const rows = await db
    .select(summaryColumns)
    .from(releases)
    .orderBy(desc(releases.builtAt), desc(releases.id))
    .limit(RELEASE_LIST_LIMIT + 1);
  return {
    releases: rows.slice(0, RELEASE_LIST_LIMIT),
    older: rows[RELEASE_LIST_LIMIT] ?? null,
  };
};

/**
 * Every release with its bundle, newest first: all a channel may be set
 * to, however many newer releases the list shows instead
 * (`RELEASE_LIST_LIMIT`). No channel's release lost its bundle, so each
 * channel's is here.
 */
export const listDeployableReleases = async (
  db: AdminDatabase
): Promise<{ id: string; notes: string }[]> =>
  await db
    .select({ id: summaryColumns.id, notes: summaryColumns.notes })
    .from(releases)
    .where(isNull(releases.bundleDeletedAt))
    .orderBy(desc(releases.builtAt), desc(releases.id));

/** Release `id` with its manifest, or null when it isn't imported. */
const getStoredRelease = async (
  db: AdminDatabase,
  id: string
): Promise<StoredRelease | null> => {
  const [row] = await db
    .select({
      ...summaryColumns,
      manifestSha256: releases.manifestSha256,
      manifest: releases.manifest,
    })
    .from(releases)
    .where(eq(releases.id, id));
  if (row === undefined) {
    return null;
  }
  return {
    ...row,
    manifest: releaseManifestSchema.parse(JSON.parse(row.manifest)),
  };
};

/** The release imported that was built right before `release`, in the list's order; null for none. */
const releaseBefore = async (
  db: AdminDatabase,
  release: Pick<ReleaseSummary, "id" | "builtAt">
): Promise<{ id: string; commitSha: string } | null> => {
  const [row] = await db
    .select({ id: releases.id, commitSha: releases.commitSha })
    .from(releases)
    .where(
      or(
        lt(releases.builtAt, release.builtAt),
        and(eq(releases.builtAt, release.builtAt), lt(releases.id, release.id))
      )
    )
    .orderBy(desc(releases.builtAt), desc(releases.id))
    .limit(1);
  return row ?? null;
};

/** Release `id` as its page shows it, or null when it isn't imported. */
export const getRelease = async (
  db: AdminDatabase,
  id: string
): Promise<ReleaseView | null> => {
  const stored = await getStoredRelease(db, id);
  if (stored === null) {
    return null;
  }
  const { manifest, ...release } = stored;
  const before = await releaseBefore(db, release);
  return {
    ...release,
    changes:
      before === null
        ? {
            direction: "adds",
            since: null,
            commits: manifest.commits,
            complete: false,
          }
        : {
            direction: "adds",
            since: before.id,
            ...commitsSince(manifest, before.commitSha),
          },
    compatibilityDate: manifest.compatibilityDate,
    workers: Object.entries(manifest.workers).map(([app, worker]) => ({
      app,
      modules: worker.modules.length,
      d1Migrations: worker.d1Databases.reduce(
        (sum, database) => sum + database.migrations.length,
        0
      ),
      durableObjectMigrations: worker.durableObjectMigrations.map(
        (migration) => migration.tag
      ),
    })),
  };
};

/** A release that didn't import, as the pages show it. */
export interface ImportFailure {
  releaseId: string;
  /** When its last try failed. */
  failedAt: Date;
  /** When it's tried again. */
  nextAttemptAt: Date;
  /** Why, in plain words, as its alert said it (src/alerts/message.ts); its last try's failure when unknown. */
  why: string;
}

/** What a release's import alert recorded of why it failed. */
const importAlertSchema = z.object({
  kind: z.literal("import_failed"),
  code: z.enum(importRefusals).optional(),
  message: z.string(),
});

/**
 * Every release that didn't import and is tried again, the newest failure
 * first, each with why, as its alert told it: only those whose alert says
 * it fails (not one whose first try is under way, nor one that recovered),
 * and none older than a release that imported since, which made it moot.
 * Home's banner counts these, and Platform and the releases page list them.
 */
export const importFailures = async (
  db: AdminDatabase
): Promise<ImportFailure[]> => {
  const failing = await db
    .select({
      releaseId: releaseImportFailures.releaseId,
      failedAt: releaseImportFailures.failedAt,
      nextAttemptAt: releaseImportFailures.nextAttemptAt,
      event: alerts.event,
    })
    .from(releaseImportFailures)
    .innerJoin(
      alerts,
      sql`${alerts.key} = 'import:' || ${releaseImportFailures.releaseId} AND ${alerts.failing} = 1`
    )
    .orderBy(desc(releaseImportFailures.failedAt));
  const imported = await db.select({ id: releases.id }).from(releases);
  let newest: string | null = null;
  for (const { id } of imported) {
    if (newest === null || compareReleaseIds(id, newest) > 0) {
      newest = id;
    }
  }
  const rows = failing.filter(
    ({ releaseId }) =>
      newest === null || compareReleaseIds(releaseId, newest) > 0
  );
  return rows.map(({ event, ...row }) => {
    let parsed: z.infer<typeof importAlertSchema> | null = null;
    try {
      const read = importAlertSchema.safeParse(JSON.parse(event ?? "null"));
      parsed = read.success ? read.data : null;
    } catch {
      parsed = null;
    }
    let why = "Its last try failed; the reason wasn't recorded.";
    if (parsed?.code !== undefined) {
      ({ why } = importRefusalWords[parsed.code]);
    } else if (parsed !== null) {
      why = `It failed with this error: ${parsed.message}`;
    }
    return { ...row, why };
  });
};
