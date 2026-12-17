import type { OutboxedConnectorEvent } from "@grasp-os/shared/connect";
import type { Identity } from "@grasp-os/shared/rpc";
import { env } from "cloudflare:workers";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import { personOf } from "../src/connections.ts";
import { pickSyncPlaces } from "../src/sync-picks.ts";
import { audienceNow, chooseAudience } from "./brain-audiences.ts";
import { newTeam } from "./brain-next-leaks-harness.ts";
import {
  appliedOf,
  asNativeKeptIt,
  connectWith,
  cutOver,
  feed,
  fileIn,
  foundBy,
  heldOf,
  pick,
  pickedLibrary,
  rootOf,
  runOnce,
  settle,
  versionsOf,
  worldOf,
} from "./brain-sync-libraries-world.ts";
import type { PickedLibrary } from "./brain-sync-libraries-world.ts";
import {
  connectSharedGoogle,
  connectSharedLibraries,
  finds,
  idp,
  later,
  markerOf,
  ownSourcesOnly,
  pollMs,
  setUpTime,
  sharePointHolds,
  syncOn,
} from "./brain-sync-world.ts";
import type { Person } from "./brain-sync-world.ts";
import { mockIdpWith } from "./idp.ts";
import type { LibraryFeedPage } from "./sharepoint-libraries-fake.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";
import { connectDb } from "./test-env.ts";

mockIdpWith(idp);

// Where connect's index of a library and what the Brain keeps of it
// could part (brain-sync.ts, the threat model of the Brain's declared
// syncs): core erasing a place while connect still reads it from an index
// that remembers what it sent; connect reading a place again from nothing
// while core keeps what it had; a save of picks core never learned of; a
// page of a sync core doesn't take, or of a source connect replaced; a
// page too big to read whole; the cut-over. Through core's clock and RPC,
// the real connect and the Microsoft 365 connector, Graph faked at its
// hosts (test/sharepoint-libraries-fake.ts).

/** The IDs of the files of `connectionId` the Brain holds now. */
const storedOf = async (connectionId: string): Promise<string[]> => {
  const held = await heldOf(connectionId);
  return held
    .filter(({ store }) => store !== null)
    .map(({ itemId }) => String(itemId));
};

/**
 * Has connect's database refuse every change to `connectionId`'s sources,
 * as an index out of reach makes a stop fail before it erases anything:
 * the stop is tried and fails, the source stays. Undone by what it returns.
 */
const stopsRefused = async (
  connectionId: string
): Promise<() => Promise<void>> => {
  const trigger = `stops_refused_${unique().replaceAll(/[^a-z0-9]/giu, "_")}`;
  await connectDb()
    .prepare(
      `CREATE TRIGGER ${trigger} BEFORE UPDATE ON event_sources WHEN OLD.connection_id = '${connectionId}' BEGIN SELECT RAISE(ABORT, 'The index is out of reach'); END`
    )
    .run();
  return async () => {
    await connectDb().prepare(`DROP TRIGGER ${trigger}`).run();
  };
};

/** One run of the clock's, without making connect's sources due first. */
const tick = async (): Promise<void> => {
  later(pollMs);
  await syncOn(env);
};

/**
 * `admin` saves `places` as `connectionId`'s picks, and core stops after
 * connect kept them, before it learned of them itself: what the save
 * comes to.
 */
const pickLostByCore = async (
  admin: Person,
  connectionId: string,
  places: string[]
): Promise<unknown> => {
  const held = await admin.api.connections.syncPlaces(connectionId);
  const identity: Identity = {
    userId: admin.userId,
    email: String(admin.person.email),
    name: "Admin",
    role: "admin",
    teams: [],
    staff: false,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
  const lost = connectWith({
    pickSyncPlaces: async (request) => {
      await env.CONNECT.pickSyncPlaces(request);
      throw new Error("Core stopped before it hid what the save un-picked");
    },
  });
  return await outcome(
    pickSyncPlaces(lost, identity, async () => await personOf(env, identity), {
      connectionId,
      feed,
      from: held?.picks ?? [],
      places,
      acknowledged: await audienceNow(admin.api, connectionId),
    })
  );
};

/** `library`'s feed at connect from now on: its pages, by token. */
const feedNow = async (
  library: PickedLibrary,
  pages: Record<string, LibraryFeedPage>
): Promise<void> => {
  const world = worldOf({ [library.docs]: library.files }, library.contents);
  world.feeds[library.docs] = pages;
  await sharePointHolds(library.subject, world);
};

/**
 * `library` read, then as the native sync kept it, cut over: connect
 * reads it from nothing, its feed `pages` from now on.
 */
const cutOverWith = async (
  library: PickedLibrary,
  pages: Record<string, LibraryFeedPage>
): Promise<void> => {
  await settle(library.connectionId);
  await asNativeKeptIt();
  await feedNow(library, pages);
  await cutOver();
};

/** Whether core applied a page of `connectionId`'s since the cut-over. */
const pageApplied = async (connectionId: string): Promise<boolean> =>
  (await env.DB.prepare(
    "SELECT 1 FROM brain_sync_sequences WHERE connection_id = ?"
  )
    .bind(connectionId)
    .first()) !== null;

/** A page of the Brain's as connect would outbox it, of `parts` parts. */
const pageEvent = (
  of: {
    connectionId: string;
    type: string;
    place: string;
    sequence: number;
    source: string;
  },
  part: { part: number; parts: number; owner: string | null },
  records: unknown[]
): OutboxedConnectorEvent => ({
  id: crypto.randomUUID(),
  event: JSON.stringify({
    id: `${unique()}.${part.part}`,
    connection: of.connectionId,
    owner: part.owner,
    resource: of.place,
    action: "drives.items.content.download",
    type: of.type,
    payload: {
      sequence: of.sequence,
      part: part.part,
      parts: part.parts,
      records,
      deleted: [],
      stream: "changes",
      more: false,
      source: of.source,
    },
  }),
  createdAt: Date.parse("2026-11-10T09:00:00Z"),
  triggered: false,
});

/** A file record of a page, `id`, as connect tells it. */
const fileRecord = (id: string) => ({
  id,
  kind: "file",
  version: `"{${id}},1"`,
  changedAt: "2026-11-10T09:00:00Z",
  title: `${id}.txt`,
  readers: null,
  changedBy: "5d33dd65-0000-4000-8000-000000000001",
  partOf: null,
});

/** What core rejected of the pages it took, by its acks through `env`. */
const rejectedBy = () => {
  const rejected: string[] = [];
  return {
    rejected,
    ackBrainPages: async (request: unknown) => {
      rejected.push(
        ...z.object({ rejected: z.array(z.string()) }).parse(request).rejected
      );
      // SAFETY: connect checks the request against its own schema.
      await env.CONNECT.ackBrainPages(request);
    },
  };
};

/**
 * An admin's shared connection with two libraries, `a` and `b`, a file
 * in each, read by `member`'s team, `a` alone picked: not read yet.
 */
const twoLibraries = async () => {
  const [admin, member] = await Promise.all([
    signedInApi(idp, "admin"),
    signedInApi(idp, "user"),
  ]);
  const teamId = await newTeam(member.userId);
  const [a, b] = [`b!a-${unique()}`, `b!b-${unique()}`];
  const [inA, inB] = [markerOf(), markerOf()];
  const [aId, bId] = [`a-${unique()}`, `b-${unique()}`];
  const contents = { [aId]: `In a: ${inA}`, [bId]: `In b: ${inB}` };
  const world = worldOf(
    {
      [a]: [fileIn(a, aId, contents[aId] ?? "")],
      [b]: [fileIn(b, bId, contents[bId] ?? "")],
    },
    contents
  );
  const { connectionId, subject } = await connectSharedLibraries(admin, world);
  await chooseAudience(admin.api, connectionId, { kind: "team", teamId });
  await pick(admin, connectionId, [a]);
  const found = async () => ({
    a: await finds(member.userId, inA),
    b: await finds(member.userId, inB),
  });
  return { admin, connectionId, subject, world, a, b, found };
};

describe("a library's index at connect and what the Brain keeps of it", () => {
  beforeEach(ownSourcesOnly);
  afterEach(() => {
    vi.useRealTimers();
  });

  it(
    "reads a library un-picked and picked again before the clock's next run from nothing, every file of it",
    setUpTime,
    async () => {
      const library = await pickedLibrary();
      const { admin, connectionId, docs, plan, notes } = library;
      await settle(connectionId);
      await pick(admin, connectionId, []);
      await pick(admin, connectionId, [docs]);
      await settle(connectionId);

      await expect(foundBy(library, { plan, notes })).resolves.toStrictEqual({
        plan: true,
        notes: true,
      });
    }
  );

  it(
    "reads a library un-picked, erased and then picked again from nothing, every file of it",
    setUpTime,
    async () => {
      const library = await pickedLibrary();
      const { admin, connectionId, docs, plan, notes } = library;
      await settle(connectionId);
      await pick(admin, connectionId, []);
      await runOnce(connectionId);
      const erased = await storedOf(connectionId);
      await pick(admin, connectionId, [docs]);
      await settle(connectionId);

      expect({
        erased,
        found: await foundBy(library, { plan, notes }),
      }).toStrictEqual({ erased: [], found: { plan: true, notes: true } });
    }
  );

  it(
    "keeps an un-picked library while connect can't stop reading it, erases it once connect has, and reads it from nothing when it is picked again",
    setUpTime,
    async () => {
      const library = await pickedLibrary();
      const { admin, connectionId, docs, plan, notes } = library;
      await settle(connectionId);
      await pick(admin, connectionId, []);
      const restore = await stopsRefused(connectionId);
      await tick();
      const whileHeld = await storedOf(connectionId);
      await restore();
      await pick(admin, connectionId, [docs]);
      await settle(connectionId);

      expect({
        whileHeld: whileHeld.length,
        found: await foundBy(library, { plan, notes }),
      }).toStrictEqual({ whileHeld: 2, found: { plan: true, notes: true } });
    }
  );

  it(
    "takes out what a library deleted while its connection had no audience, once an audience is chosen again",
    setUpTime,
    async () => {
      const library = await pickedLibrary();
      const { admin, connectionId, docs, files, teamId, plan, notes } = library;
      await settle(connectionId);
      await chooseAudience(admin.api, connectionId, { kind: "nobody" });
      await runOnce(connectionId);
      const [planFile] = files;
      await sharePointHolds(
        library.subject,
        worldOf({ [docs]: planFile ? [planFile] : [] }, library.contents)
      );
      await chooseAudience(admin.api, connectionId, { kind: "team", teamId });
      await settle(connectionId);

      await expect(foundBy(library, { plan, notes })).resolves.toStrictEqual({
        plan: true,
        notes: false,
      });
    }
  );

  it(
    "follows the picks connect holds when core stopped before it learned of a save: what the save un-picked erased, what it picked read",
    setUpTime,
    async () => {
      const { admin, connectionId, b, found } = await twoLibraries();
      await settle(connectionId);
      const before = await found();
      const save = await pickLostByCore(admin, connectionId, [b]);
      await settle(connectionId);

      expect({
        before,
        save: save === "ok",
        after: await found(),
      }).toStrictEqual({
        before: { a: true, b: false },
        save: false,
        after: { a: false, b: true },
      });
    }
  );

  it(
    "refuses a page of a sync core doesn't take, before it adds a place for it or reads any of its content",
    setUpTime,
    async () => {
      const admin = await signedInApi(idp, "admin");
      const teamId = await newTeam(admin.userId);
      const connectionId = await connectSharedGoogle(admin);
      await chooseAudience(admin.api, connectionId, { kind: "team", teamId });
      const drive = `drive-${unique()}`;
      await admin.api.connections.pickSyncPlaces({
        connectionId,
        feed: "shared-drives",
        from: [],
        places: [drive],
        acknowledged: await audienceNow(admin.api, connectionId),
      });
      // Left in the outbox by a stop of its source that failed.
      const left = pageEvent(
        {
          connectionId,
          type: "google-workspace/unknown",
          place: drive,
          sequence: 1,
          source: crypto.randomUUID(),
        },
        { part: 1, parts: 1, owner: null },
        [fileRecord(`file-${unique()}`)]
      );
      const { rejected, ackBrainPages } = rejectedBy();
      let contentReads = 0;
      await runOnce(
        connectionId,
        connectWith({
          takeBrainPages: async () => [
            left,
            ...(await env.CONNECT.takeBrainPages()),
          ],
          ackBrainPages,
          readSyncContent: async (request) => {
            contentReads += 1;
            return await env.CONNECT.readSyncContent(request);
          },
        })
      );

      const places = await env.DB.prepare(
        "SELECT place FROM brain_sync_sources WHERE connection_id = ? AND feed = ?"
      )
        .bind(connectionId, "unknown")
        .all();
      expect({ rejected, contentReads, places: places.results }).toStrictEqual({
        rejected: [left.id],
        contentReads: 0,
        places: [],
      });
    }
  );

  it(
    "keeps picks of a sync only for the connections that report it, none of SharePoint's libraries for a Google connection",
    setUpTime,
    async () => {
      const admin = await signedInApi(idp, "admin");
      const teamId = await newTeam(admin.userId);
      const google = await connectSharedGoogle(admin);
      await chooseAudience(admin.api, google, { kind: "team", teamId });
      const { connectionId: libraries } = await pickedLibrary();
      await tick();
      const { results } = await env.DB.prepare(
        "SELECT connection_id AS connectionId FROM brain_sync_picks WHERE feed = ? AND connection_id IN (?, ?) ORDER BY connection_id = ?"
      )
        .bind(feed, google, libraries, libraries)
        .all();
      expect(results).toStrictEqual([{ connectionId: libraries }]);
    }
  );

  it(
    "takes nothing out when a listing that named no record ends, though a change named one since the listing opened",
    setUpTime,
    async () => {
      const library = await pickedLibrary();
      const { connectionId, contents, docs, planId, notesId } = library;
      await settle(connectionId);
      const notesOf = async () => {
        const versions = await versionsOf(connectionId);
        return versions.find(({ itemId }) => itemId === notesId)?.marker;
      };
      const notesBefore = await notesOf();
      // Connect's first listing answers nothing, as an outage can; then
      // a change, read on from where the listing began, names the notes.
      await cutOverWith(library, {
        "": { entries: [rootOf(docs)], end: "t1" },
        latest: { entries: [], end: "t1" },
        t1: {
          entries: [fileIn(docs, notesId, contents[notesId] ?? "", 2)],
          end: "t2",
        },
        t2: { entries: [], end: "t2" },
      });
      // The old reader verification deadline must survive both empty scans.
      const deadline = Date.now() - 3 * 86_400_000;
      await env.DB.prepare(
        "UPDATE brain_sync_sources SET relist_at = ? WHERE connection_id = ? AND place = ?"
      )
        .bind(deadline, connectionId, docs)
        .run();
      await settle(connectionId);
      const changed = (await notesOf()) !== notesBefore;
      // Its delta link no longer answers (410): connect lists it again,
      // and the listing answers nothing again.
      await feedNow(library, {
        "": { entries: [rootOf(docs)], next: "rest" },
        rest: { entries: [], end: "t3" },
        t3: { entries: [], end: "t3" },
        latest: { entries: [], end: "t3" },
      });
      await settle(connectionId);
      const stored = await storedOf(connectionId);

      expect({
        changed,
        deadline: await env.DB.prepare(
          "SELECT relist_at FROM brain_sync_sources WHERE connection_id = ? AND place = ?"
        )
          .bind(connectionId, docs)
          .first("relist_at"),
        stored: stored.toSorted(),
      }).toStrictEqual({
        changed: true,
        deadline,
        stored: [notesId, planId].toSorted(),
      });
    }
  );

  it(
    "takes nothing out when a listing connect started again from the start ends having named no record, though the one it gave up named one",
    setUpTime,
    async () => {
      const library = await pickedLibrary();
      const { connectionId, docs, files, planId, notesId } = library;
      const [planFile] = files;
      // Connect's first listing names the plan on its first page; its
      // next page no longer answers (410).
      await cutOverWith(library, {
        "": {
          entries: [
            rootOf(docs),
            ...(planFile === undefined ? [] : [planFile]),
          ],
          next: "gone",
        },
        latest: { entries: [], end: "t1" },
      });
      let firstPage = false;
      for (let run = 0; run < 4 && !firstPage; run += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one run after another, as the clock runs them
        await runOnce(connectionId);
        // oxlint-disable-next-line no-await-in-loop -- one run after another, as the clock runs them
        firstPage = await pageApplied(connectionId);
      }
      // The listing started again answers nothing, as an outage can.
      await feedNow(library, {
        "": { entries: [rootOf(docs)], end: "t1" },
        t1: { entries: [], end: "t1" },
        latest: { entries: [], end: "t1" },
      });
      await settle(connectionId);
      const stored = await storedOf(connectionId);

      expect({ firstPage, stored: stored.toSorted() }).toStrictEqual({
        firstPage: true,
        stored: [notesId, planId].toSorted(),
      });
    }
  );

  it(
    "refuses a page any part of which names an owner, not only its first",
    setUpTime,
    async () => {
      const library = await pickedLibrary();
      const { connectionId, docs } = library;
      await settle(connectionId);
      const of = {
        connectionId,
        type: "microsoft-365/libraries",
        place: docs,
        sequence: 1_000_000,
        source: crypto.randomUUID(),
      };
      const parts = [
        pageEvent(of, { part: 1, parts: 2, owner: null }, [
          fileRecord(`own-${unique()}`),
        ]),
        pageEvent(of, { part: 2, parts: 2, owner: library.member.userId }, [
          fileRecord(`own-${unique()}`),
        ]),
      ];
      const { rejected, ackBrainPages } = rejectedBy();
      await runOnce(
        connectionId,
        connectWith({
          takeBrainPages: async () => [
            ...parts,
            ...(await env.CONNECT.takeBrainPages()),
          ],
          ackBrainPages,
        })
      );

      expect(rejected.toSorted()).toStrictEqual(
        parts.map(({ id }) => id).toSorted()
      );
    }
  );

  it(
    "refuses a page of the source connect read a library with before it read it again from nothing",
    setUpTime,
    async () => {
      const library = await pickedLibrary();
      const { admin, connectionId, docs, plan, notes } = library;
      const kept: OutboxedConnectorEvent[] = [];
      await runOnce(
        connectionId,
        connectWith({
          takeBrainPages: async () => {
            const taken = await env.CONNECT.takeBrainPages();
            kept.push(
              ...taken.filter(({ event }) => event.includes(connectionId))
            );
            return taken;
          },
        })
      );
      await settle(connectionId);
      // Read again from nothing: un-picked, erased, picked again.
      await pick(admin, connectionId, []);
      await runOnce(connectionId);
      await pick(admin, connectionId, [docs]);
      await settle(connectionId);
      const { rejected, ackBrainPages } = rejectedBy();
      await runOnce(
        connectionId,
        connectWith({
          takeBrainPages: async () => [
            ...kept,
            ...(await env.CONNECT.takeBrainPages()),
          ],
          ackBrainPages,
        })
      );

      expect({
        kept: kept.length > 0,
        rejected: rejected.toSorted(),
        found: await foundBy(library, { plan, notes }),
      }).toStrictEqual({
        kept: true,
        rejected: kept.map(({ id }) => id).toSorted(),
        found: { plan: true, notes: true },
      });
    }
  );

  it(
    "keeps what it applied of a page bigger than one read of its content when the run dies before the rest, and applies the rest once",
    setUpTime,
    async () => {
      const [admin, member] = await Promise.all([
        signedInApi(idp, "admin"),
        signedInApi(idp, "user"),
      ]);
      const teamId = await newTeam(member.userId);
      const docs = `b!big-${unique()}`;
      const ids = Array.from({ length: 60 }, (_, at) => `f${at}-${unique()}`);
      const contents = Object.fromEntries(
        ids.map((id) => [id, `File ${id}: ${markerOf()}`])
      );
      const { connectionId } = await connectSharedLibraries(
        admin,
        worldOf(
          { [docs]: ids.map((id) => fileIn(docs, id, contents[id] ?? "")) },
          contents
        )
      );
      await chooseAudience(admin.api, connectionId, { kind: "team", teamId });
      await pick(admin, connectionId, [docs]);
      let reads = 0;
      let firstRead = 0;
      const dies = connectWith({
        readSyncContent: async (request) => {
          reads += 1;
          if (reads > 1) {
            throw new Error("The run died");
          }
          const answer = await env.CONNECT.readSyncContent(request);
          firstRead = answer.contents.length;
          return answer;
        },
        // Dead, it acks nothing.
        ackBrainPages: async () => {
          await Promise.reject(new Error("The run is dead"));
        },
      });
      const killedRun = await outcome(runOnce(connectionId, dies));
      const storedAtDeath = await storedOf(connectionId);
      const atDeath = storedAtDeath.length;
      await settle(connectionId);
      const storedAfter = await storedOf(connectionId);

      expect({
        killedRun: killedRun === "ok",
        // What the first read answered, less than the page holds.
        firstRead: firstRead > 0 && firstRead < ids.length,
        atDeath: atDeath === firstRead,
        held: storedAfter.length,
        applied: await appliedOf(connectionId),
      }).toStrictEqual({
        killedRun: false,
        firstRead: true,
        atDeath: true,
        held: 60,
        applied: [{ feed, added: 60, changed: 0, removed: 0, skipped: 0 }],
      });
    }
  );

  it(
    "reads every library connect holds as picked through the cut-over, also one the native sync had no row of",
    setUpTime,
    async () => {
      const { connectionId, admin, a, b, found } = await twoLibraries();
      await pick(admin, connectionId, [a, b]);
      await settle(connectionId);
      const before = await found();
      await asNativeKeptIt();
      // The native sync had no row of b: picked just before the deploy,
      // or its row gone with an erase.
      await env.DB.batch([
        env.DB.prepare(
          "DELETE FROM brain_sync_items WHERE connection_id = ? AND place = ?"
        ).bind(connectionId, b),
        env.DB.prepare(
          "DELETE FROM brain_sync_sources WHERE connection_id = ? AND place = ?"
        ).bind(connectionId, b),
      ]);
      await cutOver();
      await settle(connectionId);

      expect({ before, after: await found() }).toStrictEqual({
        before: { a: true, b: true },
        after: { a: true, b: true },
      });
    }
  );

  it(
    "takes out at the cut-over what a library lost, also when connect's first listing names only files whose content can't be read",
    setUpTime,
    async () => {
      const [admin, member] = await Promise.all([
        signedInApi(idp, "admin"),
        signedInApi(idp, "user"),
      ]);
      const teamId = await newTeam(member.userId);
      const docs = `b!docs-${unique()}`;
      const old = markerOf();
      const oldId = `old-${unique()}`;
      const contents = { [oldId]: `The old file: ${old}` };
      const { connectionId, subject } = await connectSharedLibraries(
        admin,
        worldOf(
          { [docs]: [fileIn(docs, oldId, contents[oldId] ?? "")] },
          contents
        )
      );
      await chooseAudience(admin.api, connectionId, { kind: "team", teamId });
      await pick(admin, connectionId, [docs]);
      await settle(connectionId);
      const before = await finds(member.userId, old);
      // The old file deleted after the native sync last read the library,
      // which now holds only a file no content of is read.
      await asNativeKeptIt();
      await sharePointHolds(
        subject,
        worldOf({ [docs]: [fileIn(docs, `scan-${unique()}`, "")] }, {})
      );
      await cutOver();
      await settle(connectionId);

      expect({
        before,
        after: await finds(member.userId, old),
        held: await storedOf(connectionId),
      }).toStrictEqual({ before: true, after: false, held: [] });
    }
  );
});
