import type { QuerySnapshotPush } from "@grasp-os/shared/pages";
import type { Identity } from "@grasp-os/shared/rpc";
import { RpcStub } from "capnweb";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { openStore } from "../src/data-stores.ts";
import { PagesRpc } from "../src/pages-rpc.ts";
import { apiOf } from "./notes-client-app.ts";
import {
  clientFor,
  eventually,
  mockSessionIdp,
  openedApp,
  pushSchema,
  requestOf,
  titlesOf,
} from "./page-client.ts";
import type { Opened, Push } from "./page-client.ts";
import { holdPageReads } from "./page-revocation.ts";
import { memberRoles, newRecordId } from "./store-schemas.ts";

// The gate a live query's push passes once its read is done, through
// core's real connection object with the session's readings the test's
// own: a release revoked while a read runs (its telling lost, as core
// must never rely on it) refuses the push, whether or not the session was
// read again meanwhile and another query of the App was let in under the
// newer reading; a look the gate kept for another query never admits a
// read; and a write a page's queries all read again has them share their
// looks at the person's access.

mockSessionIdp();

/**
 * The opened App's page connection, its session's readings the test's, on
 * core's database or `db`.
 */
const connectionOf = async (opened: Opened, db: D1Database = env.DB) => {
  const reading = { who: await opened.builder.api.whoami() };
  const check = async (): Promise<Identity> =>
    await Promise.resolve(reading.who);
  const frame = await new PagesRpc(
    { ...env, DB: db },
    check,
    () => check
  ).frame(opened.app, opened.lease);
  const followed: { release: () => Promise<void> }[] = [];
  const follow = async (pageSize: number) => {
    const pushes: Push[] = [];
    const subscription = await frame.watchQuery(
      requestOf(apiOf(opened.release).list, { pagination: { pageSize } }),
      // The page's callback as core holds it: a stub.
      // oxlint-disable-next-line typescript/no-misused-promises, typescript/strict-void-return -- see above
      new RpcStub((push: QuerySnapshotPush) => {
        pushes.push(pushSchema.parse(push));
      })
    );
    followed.push(subscription);
    await eventually(() => {
      expect(pushes.length).toBeGreaterThan(0);
    });
    return pushes;
  };
  // Every query it follows is let go of once the test ends, however.
  onTestFinished(async () => {
    await Promise.all(
      followed.map(async (subscription) => {
        await subscription.release();
      })
    );
  });
  return {
    follow,
    /** The session read again: a new reading of the same person. */
    readAgain: () => {
      reading.who = { ...reading.who };
    },
  };
};

/**
 * Core's database for a connection of its own, counting its batches: a
 * look at someone's access to an App is one (call-admission.ts).
 */
const countedBatches = () => {
  const seen = { batches: 0 };
  const db = new Proxy(env.DB, {
    get: (target, property): unknown => {
      if (property === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          seen.batches += 1;
          return await target.batch(statements);
        };
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });
  return { db, seen };
};

/** `holdPageReads`, undone once the test ends, however. */
const heldPageReads = async (opened: Opened, pageSize: number) => {
  const reads = await holdPageReads(opened, pageSize);
  onTestFinished(() => {
    reads.restore();
  });
  return reads;
};

/** Revokes the opened App's release, its telling lost. */
const revokedUntold = async (opened: Opened): Promise<void> => {
  await env.DB.prepare(
    "UPDATE sdk_release_manifests SET revoked_at = ? WHERE app_id = ? AND version = ?"
  )
    .bind(Date.now(), opened.app, opened.release.manifest.resourceVersion)
    .run();
};

/** A note committed straight into the store, as a write core never ran. */
const committedNote = async (opened: Opened, title: string): Promise<void> => {
  const binding = opened.release.store;
  if (binding === null) {
    throw new Error("The Notes App has a store");
  }
  const store = await openStore(env, binding.storeId);
  const claimed = await store.claim({
    scope: {
      principal: opened.userId,
      resource: opened.app,
      binding: null,
      contractId: "notes.write",
      contractVersion: 1,
      functionKind: "mutation",
    },
    key: [crypto.randomUUID()],
    inputHash: "c".repeat(64),
    runId: null,
    deadline: Date.now() + 60_000,
  });
  if (!("held" in claimed)) {
    throw new Error("A new key found an outcome");
  }
  await store.commit({
    principal: { userId: opened.userId },
    actor: { type: "person", userId: opened.userId },
    roles: memberRoles,
    stagedAt: Date.now(),
    schemaHash: binding.schemaHash,
    receipt: claimed.held,
    writes: [
      {
        op: "insert",
        id: newRecordId(),
        table: "notes",
        fields: { title, body: "" },
      },
    ],
  });
};

describe("a live query's push after its read", { timeout: 120_000 }, () => {
  it.each([
    ["", false],
    [", the session read again and another query let in meanwhile", true],
  ] as const)(
    "is refused once the release was revoked while it read%s",
    async (_how, readAgain) => {
      const opened = await openedApp();
      const connection = await connectionOf(opened);
      const first = await connection.follow(7);
      const reads = await heldPageReads(opened, 7);
      await clientFor(opened).client.mutation(apiOf(opened.release).create, {
        title: "Held",
      });
      await eventually(() => {
        expect(reads.count()).toBe(1);
      });
      if (readAgain) {
        // Another query of the App, let in under the newer reading
        // before the revocation: what the gate keeps for a second.
        connection.readAgain();
        await connection.follow(9);
      }
      await revokedUntold(opened);
      reads.release();
      await eventually(() => {
        expect(titlesOf(first.at(-1))).toBe("page.revoked");
      });
      expect(first.map(titlesOf)).toStrictEqual([[], "page.revoked"]);
    }
  );

  it("is never read on a look the gate kept for another query", async () => {
    const opened = await openedApp();
    const connection = await connectionOf(opened);
    const first = await connection.follow(7);
    const reads = await heldPageReads(opened, 7);
    reads.release();
    // The clock stands still from here, so the look kept for the next
    // query is still kept when the first reads again, however long that
    // takes.
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    // Another query of the App let in: its look is kept for a second.
    await connection.follow(9);
    await revokedUntold(opened);
    await committedNote(opened, "After the revocation");
    await eventually(() => {
      expect(titlesOf(first.at(-1))).toBe("page.revoked");
    });
    // Refused on its own look, before it read anything.
    expect(reads.count()).toBe(0);
  });

  it("lets a page's queries share their looks at access for a write they all read again", async () => {
    const opened = await openedApp();
    const counted = countedBatches();
    const connection = await connectionOf(opened, counted.db);
    const sizes = [5, 6, 7, 8, 9];
    const followed = await Promise.all(
      sizes.map(async (size) => await connection.follow(size))
    );
    counted.seen.batches = 0;
    await committedNote(opened, "Seen by every query");
    await eventually(() => {
      expect(followed.map((pushes) => titlesOf(pushes.at(-1)))).toStrictEqual(
        sizes.map(() => ["Seen by every query"])
      );
    });
    // Each query's read is let in by a look and its push by another: two
    // a query, were nothing shared.
    expect(counted.seen.batches).toBeLessThan(2 * sizes.length);
  });
});
