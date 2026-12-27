import type { AuditEvent } from "@grasp-os/shared/audit";
import { auditEventTypeOf } from "@grasp-os/shared/audit-log";
import type { PlatformChange } from "@grasp-os/shared/platform-change";
import { routerSecretHeader } from "@grasp-os/shared/router";
import {
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { recordPlatformUpdate } from "../src/builtins/platform-updates.ts";
import worker from "../src/index.ts";
import { allEvents } from "./audit-events.ts";

// Platform updates: core records each version it runs as
// `platform.updated` the first time an isolate sees it, at a request (or
// its clock's alarm), with the change the admin set on it, once per
// version ever, however many isolates see it and however often versions
// alternate. The tests' requests reach this test runtime's one isolate of
// core through its real entry (`worker.fetch`), each test's with versions
// of its own, which the isolate hasn't seen.

/**
 * A request to core at `path`, running with `changes`: resolves once what
 * it started in the background ended.
 */
const served = async (
  changes: Partial<Env>,
  path = "/health"
): Promise<void> => {
  const ctx = createExecutionContext();
  const response = await worker.fetch(
    new Request(`https://core${path}`, {
      headers: { [routerSecretHeader]: env.ROUTER_SECRET },
    }),
    { ...env, ...changes },
    ctx
  );
  await response.body?.cancel();
  await waitOnExecutionContext(ctx);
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
 * isolate's write landing between this one's start and its batch.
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
  it("are recorded at the first request of a new version, with the change that made it", async () => {
    const version = newVersion();
    await served({ CF_VERSION_METADATA: version, PLATFORM_CHANGE: change });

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

  it("are recorded at a browser's connection, as at any route, and never at one of the frontend's files", async () => {
    const atConnection = newVersion();
    const atFile = newVersion();
    await served(
      { CF_VERSION_METADATA: atConnection, PLATFORM_CHANGE: change },
      "/rpc"
    );
    await served(
      { CF_VERSION_METADATA: atFile, PLATFORM_CHANGE: change },
      "/assets/index-DkT3x9aQ.js"
    );

    const [connection, file] = await Promise.all([
      updatesOf(atConnection),
      updatesOf(atFile),
    ]);
    expect({ connection: connection.length, file: file.length }).toStrictEqual({
      connection: 1,
      file: 0,
    });
  });

  it("are not written again by the isolate's later requests of the version", async () => {
    const version = newVersion();
    await served({ CF_VERSION_METADATA: version });
    let batches = 0;
    const counting = racingDb(() => {
      batches += 1;
    });

    await served({ CF_VERSION_METADATA: version, DB: counting });
    await served({ CF_VERSION_METADATA: version, DB: counting });

    expect({ batches, updates: await updatesOf(version) }).toMatchObject({
      batches: 0,
      updates: [expect.anything()],
    });
  });

  it("are recorded at the isolate's next request when its first couldn't record", async () => {
    const version = newVersion();
    const refusing = racingDb(() => {
      throw new Error("D1 unavailable");
    });
    const error = vi.spyOn(console, "error").mockReturnValue();
    try {
      await served({ CF_VERSION_METADATA: version, DB: refusing });
      await expect(updatesOf(version)).resolves.toHaveLength(0);
    } finally {
      error.mockRestore();
    }

    await served({ CF_VERSION_METADATA: version });

    await expect(updatesOf(version)).resolves.toHaveLength(1);
  });

  it("take the change from a var set as text, as local dev sets it", async () => {
    const version = newVersion();
    await served({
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
    await served({ CF_VERSION_METADATA: version, PLATFORM_CHANGE: value });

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
    await served({ CF_VERSION_METADATA: earlier });
    await served({ CF_VERSION_METADATA: later });
    await served({ CF_VERSION_METADATA: earlier });
    await served({ CF_VERSION_METADATA: later });

    await expect(updatesOf(earlier)).resolves.toHaveLength(1);
    await expect(updatesOf(later)).resolves.toHaveLength(1);
  });

  it("are recorded once when isolates see a new version at the same time", async () => {
    const version = newVersion();
    await Promise.all(
      Array.from({ length: 5 }, async () => {
        await recordPlatformUpdate({ ...env, CF_VERSION_METADATA: version });
      })
    );

    await expect(updatesOf(version)).resolves.toHaveLength(1);
  });

  it("are recorded once when another isolate records the version just before this one's write lands", async () => {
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

  it("are not recorded without version metadata, as on plain workerd", async () => {
    const before = await allEvents();
    await served({ CF_VERSION_METADATA: undefined });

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
  it("wait for their table, warning once, and are recorded by an isolate that sees the version once it exists", async () => {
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
      await served({ CF_VERSION_METADATA: version });
      await recordPlatformUpdate({ ...env, CF_VERSION_METADATA: version });
      expect({
        warned: events(warn).filter(
          (event) => event === "platform.update.table_missing"
        ),
        failed: events(error).filter(
          (event) => event === "platform.update_failed"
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

    // Another isolate, started after the migration.
    await recordPlatformUpdate({ ...env, CF_VERSION_METADATA: version });

    await expect(updatesOf(version)).resolves.toHaveLength(1);
  });
});
