/** Reading imported releases from the deployer's database. */
import type {
  ImportFailure,
  ReleaseManifestView,
  ReleaseSummary,
  ReleaseView,
} from "@grasp-os/shared/deployer/releases";
import { commitsSince } from "@grasp-os/shared/release";
import type { ReleaseManifest } from "@grasp-os/shared/release";
import { compareReleaseIds } from "@grasp-os/shared/release-id";
import { and, desc, eq, lt, or, sql } from "drizzle-orm";
import { z } from "zod";

import type { AdminDatabase } from "../db/act.ts";
import { alerts, releaseImportFailures, releases } from "../db/schema.ts";
import { isRetiredFormat, storedManifest } from "../deploy/release.ts";
import type { ManifestStore } from "../deploy/release.ts";
import { importRefusals, importRefusalWords } from "./import-refusals.ts";

/** How many releases the list shows: the newest. */
export const RELEASE_LIST_LIMIT = 100;

const summaryColumns = {
  id: releases.id,
  commitSha: releases.commitSha,
  notes: releases.notes,
  builtAt: releases.builtAt,
  importedAt: releases.importedAt,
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
 * Every release, newest first: all a channel may be set to, however many
 * newer releases the list shows instead (`RELEASE_LIST_LIMIT`).
 */
export const listEveryRelease = async (
  db: AdminDatabase
): Promise<{ id: string; notes: string }[]> =>
  await db
    .select({ id: summaryColumns.id, notes: summaryColumns.notes })
    .from(releases)
    .orderBy(desc(releases.builtAt), desc(releases.id));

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

/** What `manifest` says, beside the release built before it (`before`). */
const manifestViewOf = (
  manifest: ReleaseManifest,
  before: { id: string; commitSha: string } | null
): ReleaseManifestView => ({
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
});

/**
 * Release `id` as its page shows it, or null when it isn't imported. One
 * whose manifest is of a retired format (`release_format_retired`) is
 * shown without what it says; one changed since its import fails.
 */
export const getRelease = async (
  db: AdminDatabase,
  store: ManifestStore,
  id: string
): Promise<ReleaseView | null> => {
  const [release] = await db
    .select({ ...summaryColumns, manifestSha256: releases.manifestSha256 })
    .from(releases)
    .where(eq(releases.id, id));
  if (release === undefined) {
    return null;
  }
  try {
    const manifest = await storedManifest(store, release);
    return {
      ...release,
      manifest: manifestViewOf(manifest, await releaseBefore(db, release)),
    };
  } catch (error) {
    if (isRetiredFormat(error)) {
      return { ...release, manifest: null };
    }
    throw error;
  }
};

/** What a release's import alert recorded of why it failed. */
const importAlertSchema = z.object({
  kind: z.enum(["import_failed", "import_refused"]),
  code: z.enum(importRefusals).optional(),
  message: z.string(),
});

/**
 * Every release that didn't import, tried again or refused for good, the
 * newest failure first, each with why, as its alert told it: only those
 * whose alert says it fails (not one whose first try is under way, nor one
 * that recovered), and none older than a release that imported since,
 * which made it moot.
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
      refused: releaseImportFailures.refused,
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
  return rows.map(({ event, refused, nextAttemptAt, ...row }) => {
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
    return {
      ...row,
      nextAttemptAt: refused === null ? nextAttemptAt : null,
      why,
    };
  });
};
