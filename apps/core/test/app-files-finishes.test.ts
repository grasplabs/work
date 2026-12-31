import { fileLimits } from "@grasp-os/shared/app-file-limits";
import { storeIdSchema } from "@grasp-os/shared/ids";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import type { DataStore } from "../src/data-stores/data-store.ts";
import { finishClaimMs, purgeGraceMs } from "../src/data-stores/file-host.ts";
import { StoreHost } from "../src/data-stores/host.ts";
import {
  appsOf,
  answerOf,
  begunFile,
  declaration,
  failingDeletes,
  gatedReads,
  png,
  rawChannel,
  sha256,
  statusOf,
  utf8,
} from "./app-files.ts";
import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";

// An App's files (spec 9.6, 10.7.5, 32.5): an upload's finish, checked
// once however often it is asked, and what the alarm removes after a write
// that never settled; a file held by records a person may and may not
// read; and the audit of each file's publication, deletion and reads.

const { openedApp } = appsOf(mockIdp());

describe("an App's files", { timeout: 120_000 }, () => {
  it("answers a finish waiting behind a check that never reported back before the page gives up", async () => {
    const { release, page, builder } = await openedApp();
    const raw = rawChannel(page);
    const bytes = png(100);
    const sha = await sha256(bytes);
    const file = await begunFile(
      await raw.begin({ ...declaration(), size: bytes.length, sha256: sha })
    );
    await expect(statusOf(raw.put(file, 0, bytes, sha))).resolves.toBe(200);
    // A finish claims the upload for its check, then its request dies.
    const storeId = storeIdSchema.parse(release.store?.storeId);
    await runInDurableObject(
      env.DATA_STORES.getByName(storeId),
      async (instance: DataStore) => {
        await instance.publishable(storeId, builder.userId, "files", file);
      }
    );
    const started = Date.now();
    const answer = await answerOf(await raw.finish(file));
    expect({
      answer,
      inTime: Date.now() - started < fileLimits.chunkSendMs,
    }).toMatchObject({ answer: { state: "published" }, inTime: true });
  });

  it("answers a finish whose check failed with that failure, though ending its claim failed too", async () => {
    const { page } = await openedApp();
    const raw = rawChannel(page);
    const bytes = png(100);
    const sha = await sha256(bytes);
    const file = await begunFile(
      await raw.begin({ ...declaration(), size: bytes.length, sha256: sha })
    );
    await expect(statusOf(raw.put(file, 0, bytes, sha))).resolves.toBe(200);
    const unreadable = new Proxy(env.FILES, {
      get: (target, property) => {
        if (property === "get") {
          return async () => {
            await Promise.resolve();
            throw new Error("R2 is unavailable.");
          };
        }
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== "function") {
          return value;
        }
        const bound: unknown = value.bind(target);
        return bound;
      },
    });
    // Ending the claim fails with a refusal of its own.
    const stores = new Proxy(env.DATA_STORES, {
      get: (target, property) => {
        if (property === "getByName") {
          return (name: string) =>
            new Proxy(target.getByName(name), {
              get: (stub, method) => {
                const value: unknown = Reflect.get(stub, method);
                if (typeof value !== "function") {
                  return value;
                }
                if (method === "abandonFinish") {
                  return async () => {
                    await Promise.resolve();
                    throw Object.assign(new Error("Expired."), {
                      code: "file.upload_expired",
                    });
                  };
                }
                return async (...args: unknown[]) => {
                  const answer: unknown = await Reflect.apply(
                    value,
                    stub,
                    args
                  );
                  return answer;
                };
              },
            });
        }
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== "function") {
          return value;
        }
        const bound: unknown = value.bind(target);
        return bound;
      },
    });
    const failed = await raw.finish(file, {
      ...env,
      FILES: unreadable,
      DATA_STORES: stores,
    });
    expect({
      status: failed.status,
      answer: await failed.json(),
    }).toMatchObject({
      status: 500,
      answer: { code: "internal.unexpected" },
    });
  });

  it("answers a finish that waited for a check that rejected the bytes with the rejection", async () => {
    const { page } = await openedApp();
    const raw = rawChannel(page);
    const bytes = png(100);
    const sha = await sha256(bytes);
    // The whole is declared as other bytes than the chunk sent.
    const file = await begunFile(
      await raw.begin({
        ...declaration(),
        size: bytes.length,
        sha256: await sha256(utf8("other bytes than the chunk sent")),
      })
    );
    await expect(statusOf(raw.put(file, 0, bytes, sha))).resolves.toBe(200);
    const { promise: open, resolve: letThrough } =
      Promise.withResolvers<null>();
    const { seen, reading } = gatedReads(open);
    const gated = { ...env, FILES: reading };
    const first = raw.finish(file, gated);
    await vi.waitFor(() => {
      expect(seen.reads).toBe(1);
    });
    const second = raw.finish(file, gated);
    await scheduler.wait(250);
    letThrough(null);
    const [firstFinished, secondFinished] = await Promise.all([first, second]);
    const answers = await Promise.all([
      answerOf(firstFinished),
      answerOf(secondFinished),
    ]);
    expect(answers).toStrictEqual([
      "file.content_mismatch",
      "file.content_mismatch",
    ]);
  });

  it.each([
    ["removing write objects", false],
    ["purging a deleted file", true],
  ])(
    "hands the store's audit events over though %s keeps failing",
    async (_what, deleted) => {
      const { release } = await openedApp();
      const left: { before?: number; events?: number; failed?: boolean } = {};
      await runInDurableObject(
        env.DATA_STORES.getByName(storeIdSchema.parse(release.store?.storeId)),
        async (_instance, state) => {
          const host = new StoreHost(state, { ...env, FILES: failingDeletes });
          const storeId = storeIdSchema.parse(release.store?.storeId);
          const principal = `person-${crypto.randomUUID()}`;
          const { file } = host.files.begin(storeId, principal, "files", {
            ...declaration(),
            size: 64,
          });
          // A write never recorded, due for removal; and an audit event,
          // of its publication.
          const written = host.files.admitChunk(
            storeId,
            principal,
            "files",
            file,
            0,
            64
          );
          host.files.publish(
            storeId,
            { userId: principal, staff: false },
            "files",
            file,
            true,
            crypto.randomUUID()
          );
          if (deleted) {
            // With bytes left in R2, which its purge has to remove.
            await env.FILES.put(z.string().parse(written), utf8("x"));
            state.storage.sql.exec(
              "UPDATE sdk_files SET state = 'deleted', deleted_at = ? WHERE file_id = ?",
              Date.now(),
              file
            );
          }
          left.before = state.storage.sql
            .exec<{ n: number }>("SELECT count(*) AS n FROM sdk_file_events")
            .one().n;
          try {
            await host.files.sweep(storeId, Date.now() + purgeGraceMs + 1);
            left.failed = false;
          } catch {
            left.failed = true;
          }
          left.events = state.storage.sql
            .exec<{ n: number }>("SELECT count(*) AS n FROM sdk_file_events")
            .one().n;
        }
      );
      expect(left).toStrictEqual({ before: 1, failed: true, events: 0 });
    }
  );

  it("hands every audit event the store kept to core as it was kept, so one core can't take is moved aside and holds no other back, and a hand-over tried again records nothing twice", async () => {
    const { release } = await openedApp();
    const storeId = storeIdSchema.parse(release.store?.storeId);
    const event = (id: string, actor: Record<string, unknown>) =>
      JSON.stringify({
        id,
        at: new Date().toISOString(),
        source: "core",
        actor,
        action: "file.deleted",
        target: { type: "file", id: crypto.randomUUID() },
        provenance: [],
        detail: { store: storeId },
      });
    const [older = "", broken = "", kept = "", named = "", other = ""] =
      Array.from({ length: 5 }, () => crypto.randomUUID());
    // Oldest first: one kept with a staff marking this release refuses, one
    // that isn't JSON, one as this release keeps them, and one whose event
    // names an ID other than its row's.
    const rows = [
      { id: older, event: event(older, { type: "system", staff: "grace" }) },
      { id: broken, event: "{not an event" },
      { id: kept, event: event(kept, { type: "system" }) },
      { id: named, event: event(other, { type: "system" }) },
    ];
    // One already handed over, its answer lost before the store removed it.
    await env.DB.prepare(
      "INSERT INTO audit_outbox (id, event, created_at) VALUES (?, ?, ?)"
    )
      .bind(kept, rows[2]?.event, Date.now())
      .run();
    /** Keeps `waiting` in the store and hands its events over: what's left. */
    const handOver = async (
      waiting: readonly { id: string; event: string; createdAt: number }[]
    ) =>
      await runInDurableObject(
        env.DATA_STORES.getByName(storeId),
        async (_instance, state) => {
          for (const { id, event: text, createdAt } of waiting) {
            state.storage.sql.exec(
              "INSERT INTO sdk_file_events (id, event, created_at) VALUES (?, ?, ?)",
              id,
              text,
              createdAt
            );
          }
          await new StoreHost(state, env).files.flushEvents();
          return state.storage.sql
            .exec<{ n: number }>("SELECT count(*) AS n FROM sdk_file_events")
            .one().n;
        }
      );
    const stored = rows.map((row, at) => ({ ...row, createdAt: at + 1 }));
    const left = await handOver(stored);
    // Drained: the two core can't take moved aside, the rest in the log.
    await allEvents();
    // Then the store holds them again, as a hand-over cut short after its
    // batch landed and before its removals leaves them: all but the broken
    // row, which holds other bytes under its ID, evidence of its own.
    const changed = { id: broken, event: "{still not an event", createdAt: 5 };
    const leftAgain = await handOver(
      stored.map((row) => (row.id === broken ? changed : row))
    );
    const logged = await allEvents();
    const { results: rejected } = await env.DB.prepare(
      "SELECT id, event, reason, created_at AS createdAt FROM audit_outbox_rejected WHERE id IN (?, ?, ?, ?) ORDER BY rowid"
    )
      .bind(older, broken, kept, named)
      .all<{ id: string; event: string; reason: string; createdAt: number }>();
    const gaps = logged.filter(
      ({ action, provenance }) =>
        action === "audit.gap" &&
        provenance.some((id) => id === older || id === broken)
    );
    expect({
      left,
      leftAgain,
      rejected,
      // Each rejected row has its own gap, even if its ID was reused.
      gapped: gaps.flatMap(({ provenance }) => provenance).toSorted(),
      gapReasons: gaps.map(({ detail }) => detail.reason),
      kept: logged.filter(({ id }) => id === kept).length,
      named: logged.filter(({ id }) => id === other).length,
    }).toStrictEqual({
      left: 0,
      leftAgain: 0,
      // Each as the store kept it, when it kept it, once.
      rejected: [
        { id: older, event: rows[0]?.event, reason: "refused", createdAt: 1 },
        { id: broken, event: "{not an event", reason: "refused", createdAt: 2 },
        { id: broken, event: changed.event, reason: "refused", createdAt: 5 },
      ],
      gapped: [older, broken, broken].toSorted(),
      gapReasons: ["refused", "refused", "refused"],
      kept: 1,
      named: 1,
    });
  });

  it("lets the next finish check an upload at once when a check failed before it could say", async () => {
    const { page } = await openedApp();
    const raw = rawChannel(page);
    const bytes = png(100);
    const sha = await sha256(bytes);
    const file = await begunFile(
      await raw.begin({ ...declaration(), size: bytes.length, sha256: sha })
    );
    await expect(statusOf(raw.put(file, 0, bytes, sha))).resolves.toBe(200);
    const unreadable = new Proxy(env.FILES, {
      get: (target, property) => {
        if (property === "get") {
          return async () => {
            await Promise.resolve();
            throw new Error("R2 is unavailable.");
          };
        }
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== "function") {
          return value;
        }
        const bound: unknown = value.bind(target);
        return bound;
      },
    });
    const failed = await statusOf(
      raw.finish(file, { ...env, FILES: unreadable })
    );
    const started = Date.now();
    const again = await answerOf(await raw.finish(file));
    expect({
      failed,
      again,
      // Not held back until the failed check's claim ran out.
      atOnce: Date.now() - started < finishClaimMs / 2,
    }).toMatchObject({
      failed: 500,
      again: { state: "published" },
      atOnce: true,
    });
  });
});
