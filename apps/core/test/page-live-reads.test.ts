import type { QuerySnapshotPush } from "@grasp-os/shared/pages";
import { guestRole } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { RpcStub } from "capnweb";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import type { PageFrameRpc } from "../src/app-frame-rpc.ts";
import { openStore } from "../src/data-stores.ts";
import { withFiles } from "./app-definitions.ts";
import { commitApp } from "./apps.ts";
import { makeLive } from "./live-version.ts";
import { apiOf, notesFiles } from "./notes-client-app.ts";
import {
  clientFor,
  mockSessionIdp,
  openedApp,
  pushSchema,
  requestOf,
  titlesOf,
} from "./page-client.ts";
import type { Opened, Push } from "./page-client.ts";
import { enteredFrame, heldFrame } from "./page-frames.ts";
import type { AppFrame } from "./page-frames.ts";
import { holdPageReads } from "./page-revocation.ts";
import { openRpc, signedInWithRole } from "./sign-in.ts";
import { memberRoles, newRecordId } from "./store-schemas.ts";

// The gate a live query's push passes once its read is done, through
// the real object core holds a frame's socket with, the session's
// readings the test's own: a release revoked while a read runs (its telling lost, as core
// must never rely on it) refuses the push, whether or not the session was
// read again meanwhile and another query of the App was let in under the
// newer reading; a look the gate kept for another query never admits a
// read; a write a page's queries all read again has them share their
// looks at the person's access; and a look shared so never lets through
// what a look of a read's or a push's own would refuse: a query let in on
// another's look whose release was revoked while it read, a guest's push
// once their access went after the look that let it through, another
// build's look, or a look begun before the read was asked for.

const idp = mockSessionIdp();

/**
 * Once `look` passes, looked at on the runtime's own clock: `vi.waitFor`
 * would move the clock a test stopped (`clockStopped`) on at each look.
 */
const eventually = async (look: () => void): Promise<void> => {
  for (let looks = 0; ; looks += 1) {
    try {
      look();
      return;
    } catch (error) {
      if (looks === 400) {
        throw error;
      }
    }
    // oxlint-disable-next-line no-await-in-loop -- one look after the other
    await scheduler.wait(50);
  }
};

/**
 * The opened App's frames' connections as core holds them, their
 * session's readings the test's (the builder's, or `who`'s), on core's
 * database or `db`: each follows queries for `frame` (the builder's
 * page's, unless given) or for the frame each follow names, on that
 * frame's connection.
 */
const connectionOf = async (
  opened: Opened,
  {
    db = env.DB,
    who,
    frame = opened.frame,
  }: { db?: D1Database; who?: Identity; frame?: AppFrame } = {}
) => {
  const reading = { who: who ?? (await opened.builder.api.whoami()) };
  const check = async (): Promise<Identity> =>
    await Promise.resolve(reading.who);
  const held = new Map<AppFrame, PageFrameRpc>();
  const heldFor = (as: AppFrame): PageFrameRpc => {
    const kept =
      held.get(as) ??
      heldFrame(as, opened.app, check, reading.who.userId, {
        ...env,
        DB: db,
      });
    held.set(as, kept);
    return kept;
  };
  const followed: { release: () => Promise<void> }[] = [];
  const follow = async (pageSize: number, as = frame) => {
    const pushes: Push[] = [];
    const subscription = await heldFor(as).watchQuery(
      requestOf(apiOf(opened.release).list, { pagination: { pageSize } }),
      // The page's callback as core holds it: a stub.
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
    for (const connection of held.values()) {
      connection.close();
    }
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

/** Whether `statements` are a look at someone's access (call-admission.ts `readCall`). */
const isLook = (statements: readonly D1PreparedStatement[]): boolean =>
  statements.some((statement) =>
    String(Reflect.get(statement, "statement")).includes('"app_webhooks"')
  );

/**
 * Core's database for a connection of its own, on which the look at
 * someone's access to an App after `afterNextLook` (call-admission.ts
 * `readCall`, the batch that reads who hears the App's forms) runs `then`
 * once D1 answered it, before its caller hears the answer.
 */
const lookingDb = () => {
  let next: (() => Promise<unknown>) | undefined;
  const db = new Proxy(env.DB, {
    get: (target, property): unknown => {
      if (property === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          const results = await target.batch(statements);
          const then = next;
          if (then !== undefined && isLook(statements)) {
            next = undefined;
            await then();
          }
          return results;
        };
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });
  return {
    db,
    afterNextLook: (then: () => Promise<unknown>) => {
      next = then;
    },
  };
};

/**
 * A guest the opened App is shared with, as their page holds it: who
 * their session says they are, and their page's frame.
 */
const sharedGuest = async (opened: Opened) => {
  const guest = await signedInWithRole(idp, "user");
  await env.DB.batch([
    env.DB.prepare("UPDATE members SET role = ? WHERE user_id = ?").bind(
      guestRole,
      guest.userId
    ),
    env.DB.prepare("UPDATE users SET name = '' WHERE id = ?").bind(
      guest.userId
    ),
  ]);
  await opened.builder.api.apps.members.add(opened.app, {
    type: "person",
    id: guest.userId,
    role: "user",
  });
  const { core } = await openRpc(guest.session);
  const api = core.authenticate();
  const frame = await enteredFrame(await api.pages.open(opened.app));
  return { who: await api.whoami(), frame };
};

/**
 * The clock stands still from here, so every look kept is still kept
 * however long the test takes: a look the gate must not take is never
 * passed over for being old.
 */
const clockStopped = (): void => {
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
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

/**
 * A note committed straight into the store, as a write core never ran,
 * by the builder or `writer`, whose own notes they read.
 */
const committedNote = async (
  opened: Opened,
  title: string,
  writer = opened.userId
): Promise<void> => {
  const binding = opened.release.store;
  if (binding === null) {
    throw new Error("The Notes App has a store");
  }
  const store = await openStore(env, binding.storeId);
  const claimed = await store.claim({
    scope: {
      principal: writer,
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
    principal: { userId: writer },
    actor: { type: "person", userId: writer },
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
      await clientFor(opened.frame).client.mutation(
        apiOf(opened.release).create,
        {
          title: "Held",
        }
      );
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
    clockStopped();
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
    const connection = await connectionOf(opened, { db: counted.db });
    const sizes = [5, 6, 7, 8, 9];
    const followed = await Promise.all(
      sizes.map(async (size) => await connection.follow(size))
    );
    // The clock stands still, so a look kept for the next query stays kept.
    clockStopped();
    counted.seen.batches = 0;
    await committedNote(opened, "Seen by every query");
    await eventually(() => {
      expect(followed.map((pushes) => titlesOf(pushes.at(-1)))).toStrictEqual(
        sizes.map(() => ["Seen by every query"])
      );
    });
    // Each query's read is let in by a look and its push by another: two a
    // query, were nothing shared. Shared, the reads take one between them.
    expect(counted.seen.batches).toBeLessThanOrEqual(sizes.length + 1);
  });

  it("never admits a read on a look begun before it was asked for, though that look is still under way", async () => {
    const opened = await openedApp();
    const looking = lookingDb();
    const connection = await connectionOf(opened, { db: looking.db });
    const first = await connection.follow(7);
    const reads = await heldPageReads(opened, 7);
    reads.release();
    clockStopped();
    // Another query's look, answered before the revocation, its answer
    // held back until after the first query was asked to read again.
    const answered = Promise.withResolvers<null>();
    const heldBack = Promise.withResolvers<null>();
    onTestFinished(() => {
      heldBack.resolve(null);
    });
    looking.afterNextLook(async () => {
      answered.resolve(null);
      await heldBack.promise;
    });
    const other = connection.follow(9);
    await answered.promise;
    await revokedUntold(opened);
    await committedNote(opened, "After the revocation");
    await eventually(() => {
      expect(titlesOf(first.at(-1))).toBe("page.revoked");
    });
    heldBack.resolve(null);
    const pushedOther = await other;
    expect({
      // Refused on its own look, before it read anything.
      read: reads.count(),
      // Let in on the look held back, its push refused on one after.
      other: titlesOf(pushedOther.at(-1)),
    }).toStrictEqual({ read: 0, other: "page.revoked" });
  });

  it("refuses the push of a query let in on another query's look once the release was revoked while it read", async () => {
    const opened = await openedApp();
    const connection = await connectionOf(opened);
    // As many queries as a connection reads at once, and one more, which
    // waits its turn.
    const sizes = [5, 6, 7, 8];
    const running = await Promise.all(
      sizes.map(async (size) => await connection.follow(size))
    );
    const queued = await connection.follow(9);
    const held = await Promise.all(
      sizes.map(async (size) => await heldPageReads(opened, size))
    );
    const last = await heldPageReads(opened, 9);
    clockStopped();
    await committedNote(opened, "Before the revocation");
    await eventually(() => {
      expect(held.map((reads) => reads.count())).toStrictEqual(
        sizes.map(() => 1)
      );
    });
    expect(last.count()).toBe(0);
    for (const reads of held) {
      reads.release();
    }
    // Let in on a look the others took once their reads were done, as it
    // was asked for before them.
    await eventually(() => {
      expect({
        running: running.map((pushes) => titlesOf(pushes.at(-1))),
        queued: last.count(),
      }).toStrictEqual({
        running: sizes.map(() => ["Before the revocation"]),
        queued: 1,
      });
    });
    await revokedUntold(opened);
    last.release();
    await eventually(() => {
      expect(titlesOf(queued.at(-1))).toBe("page.revoked");
    });
    expect(queued.map(titlesOf)).toStrictEqual([[], "page.revoked"]);
  });

  it("pushes a guest nothing once their access went after the look that let it through, however many queries they follow", async () => {
    const opened = await openedApp();
    const guest = await sharedGuest(opened);
    const looking = lookingDb();
    const connection = await connectionOf(opened, {
      db: looking.db,
      who: guest.who,
      frame: guest.frame,
    });
    const sizes = [5, 6, 7];
    const followed = await Promise.all(
      sizes.map(async (size) => await connection.follow(size))
    );
    const reads = await Promise.all(
      sizes.map(async (size) => await heldPageReads(opened, size))
    );
    clockStopped();
    await committedNote(opened, "After access went", guest.who.userId);
    await eventually(() => {
      expect(reads.map((held) => held.count())).toStrictEqual(
        sizes.map(() => 1)
      );
    });
    // The first look once the reads are done lets a push through; the App
    // is unshared with them right after it, before any push's own look.
    looking.afterNextLook(async () => {
      await env.DB.prepare(
        "DELETE FROM app_members WHERE app_id = ? AND member_id = ?"
      )
        .bind(opened.app, guest.who.userId)
        .run();
    });
    for (const held of reads) {
      held.release();
    }
    await eventually(() => {
      expect(followed.map((pushes) => titlesOf(pushes.at(-1)))).toStrictEqual(
        sizes.map(() => "app.not_found")
      );
    });
    expect(followed.map((pushes) => pushes.map(titlesOf))).toStrictEqual(
      sizes.map(() => [[], "app.not_found"])
    );
  });

  it("refuses only the build whose release was revoked, while another build of the App has a look kept", async () => {
    const opened = await openedApp();
    const builder = await opened.builder.api.whoami();
    // Another version of the same App, one value more, made current.
    const { version } = await commitApp(
      opened.builder.api,
      opened.app,
      withFiles(notesFiles, {
        "version.ts": "export const version = 2;\n",
      })
    );
    await makeLive(env, builder, opened.app, version);
    const newer = await enteredFrame(
      await opened.builder.api.pages.open(opened.app)
    );
    const connection = await connectionOf(opened);
    const older = await connection.follow(7);
    const current = await connection.follow(7, newer);
    clockStopped();
    // The older build's release, no longer the App's current one.
    await revokedUntold(opened);
    await committedNote(opened, "After the older build's revocation");
    await eventually(() => {
      expect({
        older: titlesOf(older.at(-1)),
        current: titlesOf(current.at(-1)),
      }).toStrictEqual({
        older: "page.revoked",
        current: ["After the older build's revocation"],
      });
    });
  });
});
