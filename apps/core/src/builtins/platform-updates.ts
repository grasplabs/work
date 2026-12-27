import type { AuditDetailValue } from "@grasp-os/shared/audit";
import { deploymentConfig } from "@grasp-os/shared/config";
import { errorFields, log } from "@grasp-os/shared/log";
import { platformChangeSchema } from "@grasp-os/shared/platform-change";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import { outboxedIfChanged } from "../audit/outbox.ts";
import { platformVersions } from "../db/core/schema.ts";

// Platform updates in the client's Activity: every version the admin
// deploys carries a `PLATFORM_CHANGE` var (@grasp-os/shared/platform-change)
// saying who changed what. A version runs only in isolates that start
// with it, so an isolate, the first time it sees a version
// (`recordPlatformUpdateOnce`: at a request past the frontend's files,
// isolate-start.ts, or its clock's alarm, clock/clock.ts), inserts it (the
// `CF_VERSION_METADATA` binding) into `platform_versions`, one row per version
// ever recorded, and stores `platform.updated` in the same batch only if that
// insert added the row. So each version is recorded at most once, however many
// isolates see it at the same time, and however often isolates of two versions
// alternate during a gradual rollout. Every change the admin makes is a new
// version, a rollback included (it promotes the release before), so nothing
// else records one. The event waits in core's outbox for the next drain.
//
// A version made outside the admin (a `wrangler deploy`, which keeps the
// vars) carries the previous version's `PLATFORM_CHANGE`; the event names
// the version's own ID and creation time, so a reader can tell. Without
// the var, or with one that doesn't parse, the change is `unknown`.
// Where there is no version metadata (plain workerd, on-prem), nothing is
// recorded. Nor is anything while `platform_versions` doesn't exist yet
// (a version deployed before its migration ran): that is logged once per
// isolate as a warning, and the first isolate to see the version after
// the migration records it.

/** What recording platform updates needs. */
export type PlatformUpdateEnv = Pick<Env, "DB" | "PLATFORM_CHANGE"> &
  Partial<Pick<Env, "CF_VERSION_METADATA">>;

/** Who, what and which release, when `PLATFORM_CHANGE` doesn't say. */
const unknown = "unknown";

/** Whether this isolate has warned that `platform_versions` is missing. */
let warnedMissingTable = false;

/** Whether `error`, or what it wraps, says `platform_versions` is missing. */
const isMissingTable = (error: unknown): boolean =>
  error instanceof Error &&
  (error.message.includes("no such table: platform_versions") ||
    isMissingTable(error.cause));

/** The insert of the running version, if new, and its event. */
const record = async (
  db: DrizzleD1Database,
  version: WorkerVersionMetadata,
  detail: Record<string, AuditDetailValue>
): Promise<void> => {
  await db.batch([
    db
      .insert(platformVersions)
      .values({ versionId: version.id, recordedAt: new Date() })
      .onConflictDoNothing(),
    // `changes()` is the insert's: core's database has no FTS index, whose
    // flush would set it (see `outboxedIfChanged`).
    outboxedIfChanged(db, {
      actor: { type: "system" },
      action: "platform.updated",
      target: { type: "version", id: version.id },
      detail,
    }),
  ]);
};

/**
 * Records the running version as `platform.updated` if it has never been
 * recorded (`recordPlatformUpdateOnce`).
 */
export const recordPlatformUpdate = async (
  env: PlatformUpdateEnv
): Promise<void> => {
  const version = env.CF_VERSION_METADATA;
  if (version === undefined || version.id === "") {
    return;
  }
  const change = deploymentConfig(
    platformChangeSchema,
    "PLATFORM_CHANGE",
    env.PLATFORM_CHANGE
  );
  const detail: Record<string, AuditDetailValue> = {
    versionId: version.id,
    versionCreatedAt: version.timestamp === "" ? null : version.timestamp,
    by: change?.by ?? unknown,
    what: change?.what ?? unknown,
    release: change?.release ?? unknown,
    changedAt: change?.at ?? null,
  };
  const db = drizzle(env.DB);
  try {
    await record(db, version, detail);
  } catch (error) {
    if (!isMissingTable(error)) {
      throw error;
    }
    if (!warnedMissingTable) {
      warnedMissingTable = true;
      log.warn("platform.update.table_missing", errorFields(error));
    }
  }
};

/** The version this isolate recorded, or is recording; none yet. */
let seen: string | undefined;

/**
 * Records the version this isolate runs (`recordPlatformUpdate`), in the
 * background, the first time the isolate sees it: a request, or its
 * clock's alarm, whichever comes first. A record that fails is logged and
 * tried again at the next. No version metadata (plain workerd) records
 * nothing.
 */
export const recordPlatformUpdateOnce = (
  env: PlatformUpdateEnv,
  ctx: Pick<ExecutionContext, "waitUntil">
): void => {
  const version = env.CF_VERSION_METADATA?.id;
  if (version === undefined || version === "" || version === seen) {
    return;
  }
  seen = version;
  const run = async (): Promise<void> => {
    try {
      await recordPlatformUpdate(env);
    } catch (error) {
      if (seen === version) {
        seen = undefined;
      }
      log.error("platform.update_failed", errorFields(error));
    }
  };
  ctx.waitUntil(run());
};
