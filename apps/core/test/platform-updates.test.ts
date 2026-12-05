import type { AuditEvent } from "@grasp-os/shared/audit";
import { auditEventTypeOf } from "@grasp-os/shared/audit-log";
import type { PlatformChange } from "@grasp-os/shared/platform-change";
import {
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { isolateStarter } from "../src/isolate-start.ts";
import { recordPlatformUpdate } from "../src/platform-updates.ts";
import { allEvents } from "./audit-events.ts";

// Platform updates: each isolate of core, as it starts, records the
// version it runs as `platform.updated` if no isolate has, with the change
// the admin set on it, once per version ever, however many isolates see
// it and however often versions alternate.

/**
 * A new isolate of core, running with `changes`, started by a request (or
 * its clock's alarm): resolves once its start ended. Its starter, to start
 * it again.
 */
const isolateStarts = async (
  changes: Partial<Env>,
  start = isolateStarter()
): Promise<ReturnType<typeof isolateStarter>> => {
  const ctx = createExecutionContext();
  start({ ...env, ...changes }, ctx);
  await waitOnExecutionContext(ctx);
  return start;
};

/** A version's metadata as the binding gives it, with an ID of its own. */
const newVersion = (): WorkerVersionMetadata => ({
  id: crypto.randomUUID(),
  tag: "",
  timestamp: "2031-01-02T03:04:05.000Z",
});

const change: PlatformChange = {
  by: "staff@grasp.test",
  what: "release",
  release: "26.01.123",
  at: "2031-01-02T03:04:00.000Z",
};

/**
 * Core's database, with `first` run just before each batch lands: another
 * clock run's write landing between this run's start and its batch.
 */
const racingDb = (first: (db: D1Database) => unknown): D1Database =>
  new Proxy(env.DB, {
    get: (target, property) => {
      if (property === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          await Promise.resolve(first(target));
          return await target.batch(statements);
        };
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });

/** One structured log line, by its event name. */
const logSchema = z.looseObject({ event: z.string() });

/** The `platform.updated` events recorded for `version`, oldest first. */
const updatesOf = async ({
  id,
}: WorkerVersionMetadata): Promise<AuditEvent[]> => {
  const events = await allEvents();
  return events.filter(
    (event) => event.action === "platform.updated" && event.target?.id === id
  );
};

describe("platform updates", () => {
  it("are recorded once per new version, with the change that made it", async () => {
    const version = newVersion();
    await isolateStarts({
      CF_VERSION_METADATA: version,
      PLATFORM_CHANGE: change,
    });
    await isolateStarts({
      CF_VERSION_METADATA: version,
      PLATFORM_CHANGE: change,
    });

    const updates = await updatesOf(version);
    expect(updates).toHaveLength(1);
    const [update] = updates;
    expect(update?.actor).toStrictEqual({ type: "system" });
    expect(update?.target).toStrictEqual({ type: "version", id: version.id });
    expect(update?.detail).toStrictEqual({
      versionId: version.id,
      versionCreatedAt: version.timestamp,
      by: change.by,
      what: change.what,
      release: change.release,
      changedAt: change.at,
    });
    expect(update && auditEventTypeOf(update)).toBe("platform_update");
  });

  it("take the change from a var set as text, as local dev sets it", async () => {
    const version = newVersion();
    await isolateStarts({
      CF_VERSION_METADATA: version,
      PLATFORM_CHANGE: JSON.stringify(change),
    });

    const [update] = await updatesOf(version);
    expect(update?.detail).toMatchObject({ by: change.by });
  });

  it.each([
    ["missing", undefined],
    ["invalid", { ...change, at: "yesterday" }],
  ])("name an unknown change when the var is %s", async (_case, value) => {
    const version = newVersion();
    await isolateStarts({
      CF_VERSION_METADATA: version,
      PLATFORM_CHANGE: value,
    });

    const [update] = await updatesOf(version);
    expect(update?.detail).toStrictEqual({
      versionId: version.id,
      versionCreatedAt: version.timestamp,
      by: "unknown",
      what: "unknown",
      release: "unknown",
      changedAt: null,
    });
  });

  it("are recorded once per version while two versions alternate, as in a gradual rollout", async () => {
    const earlier = newVersion();
    const later = newVersion();
    await isolateStarts({ CF_VERSION_METADATA: earlier });
    await isolateStarts({ CF_VERSION_METADATA: later });
    await isolateStarts({ CF_VERSION_METADATA: earlier });
    await isolateStarts({ CF_VERSION_METADATA: later });

    await expect(updatesOf(earlier)).resolves.toHaveLength(1);
    await expect(updatesOf(later)).resolves.toHaveLength(1);

    const next = newVersion();
    await isolateStarts({ CF_VERSION_METADATA: next });
    await isolateStarts({ CF_VERSION_METADATA: next });
    await isolateStarts({ CF_VERSION_METADATA: earlier });

    await expect(updatesOf(next)).resolves.toHaveLength(1);
    // A rollback to a version already recorded isn't recorded again here:
    // the admin tells core of it instead (a notice, below).
    await expect(updatesOf(earlier)).resolves.toHaveLength(1);
  });

  it("are recorded once when isolates start with a new version at the same time", async () => {
    const version = newVersion();
    await Promise.all(
      Array.from({ length: 5 }, async () => {
        await isolateStarts({ CF_VERSION_METADATA: version });
      })
    );

    await expect(updatesOf(version)).resolves.toHaveLength(1);
  });

  it("are recorded once when another run records the version just before this one's write lands", async () => {
    const version = newVersion();
    const racing = racingDb(async (db) => {
      await recordPlatformUpdate({
        ...env,
        DB: db,
        CF_VERSION_METADATA: version,
      });
    });
    await recordPlatformUpdate({
      ...env,
      DB: racing,
      CF_VERSION_METADATA: version,
    });

    await expect(updatesOf(version)).resolves.toHaveLength(1);
  });

  it("are recorded at an isolate's next request when its start couldn't record", async () => {
    const version = newVersion();
    const refusing = racingDb(() => {
      throw new Error("D1 unavailable");
    });
    const error = vi.spyOn(console, "error").mockReturnValue();
    try {
      const start = await isolateStarts({
        CF_VERSION_METADATA: version,
        DB: refusing,
      });
      await expect(updatesOf(version)).resolves.toHaveLength(0);

      await isolateStarts({ CF_VERSION_METADATA: version }, start);
    } finally {
      error.mockRestore();
    }

    await expect(updatesOf(version)).resolves.toHaveLength(1);
  });

  it("are not recorded without version metadata, as on plain workerd", async () => {
    const before = await allEvents();
    await isolateStarts({ CF_VERSION_METADATA: undefined });

    const after = await allEvents();
    expect(
      after
        .slice(before.length)
        .filter((event) => event.action === "platform.updated")
    ).toStrictEqual([]);
  });

  // The isolate warns once in its life (`warnedMissingTable`), and other
  // files share it (`isolate: false` in vite.config.ts): only this test
  // may take the table away, or the warning here was spent already.
  it("wait for their table, warning once, and record the running version once it exists", async () => {
    const version = newVersion();
    // As before the migration that adds it ran.
    await env.DB.exec(
      "ALTER TABLE platform_versions RENAME TO platform_versions_away"
    );
    const warn = vi.spyOn(console, "warn").mockReturnValue();
    const error = vi.spyOn(console, "error").mockReturnValue();
    const events = (spy: typeof warn): string[] =>
      spy.mock.calls.flatMap(([fields]: unknown[]) => {
        const parsed = logSchema.safeParse(fields);
        return parsed.success ? [parsed.data.event] : [];
      });
    try {
      await isolateStarts({ CF_VERSION_METADATA: version });
      await isolateStarts({ CF_VERSION_METADATA: version });
      expect({
        warned: events(warn).filter(
          (event) => event === "platform.update.table_missing"
        ),
        failed: events(error).filter(
          (event) => event === "isolate.start_failed"
        ),
      }).toStrictEqual({
        warned: ["platform.update.table_missing"],
        failed: [],
      });
    } finally {
      warn.mockRestore();
      error.mockRestore();
      await env.DB.exec(
        "ALTER TABLE platform_versions_away RENAME TO platform_versions"
      );
    }
    await expect(updatesOf(version)).resolves.toHaveLength(0);

    await isolateStarts({ CF_VERSION_METADATA: version });

    await expect(updatesOf(version)).resolves.toHaveLength(1);
  });
});
