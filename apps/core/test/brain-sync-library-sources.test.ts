import type { OutboxedConnectorEvent } from "@grasp-os/shared/connect";
import { env } from "cloudflare:workers";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import { audienceNow, chooseAudience } from "./brain-audiences.ts";
import { newTeam } from "./brain-next-leaks-harness.ts";
import {
  appliedOf,
  connectWith,
  feed,
  fileIn,
  foundBy,
  heldOf,
  pick,
  pickedLibrary,
  runOnce,
  settle,
  worldOf,
} from "./brain-sync-libraries-world.ts";
import {
  connectSharedGoogle,
  connectSharedLibraries,
  idp,
  later,
  markerOf,
  ownSourcesOnly,
  parkWorkerSources,
  pollMs,
  setUpTime,
  syncOn,
} from "./brain-sync-world.ts";
import { mockIdpWith } from "./idp.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";
import { connectDb } from "./test-env.ts";

mockIdpWith(idp);

// Where connect's index of a library and what the Brain keeps of it
// could part (brain-sync.ts, the threat model of the Brain's declared
// syncs): core erasing a place while connect still reads it from an index
// that remembers what it sent, at a re-pick or a stop that failed; a page
// of a sync core doesn't take; a page too big to read whole. Through core's clock and RPC,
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

/** A page of the Brain's as connect would outbox it, of `parts` parts. */
const pageEvent = (
  of: {
    connectionId: string;
    type: string;
    place: string;
    sequence: number;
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

describe("a library's index at connect and what the Brain keeps of it", () => {
  beforeAll(parkWorkerSources, setUpTime.timeout);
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
        feed: "shared-drives-declared",
        from: [],
        places: [drive],
        acknowledged: await audienceNow(admin.api, connectionId),
      });
      // Left in the outbox by a stop of its source that failed.
      const left = pageEvent(
        {
          connectionId,
          type: "google-workspace/shared-drives-declared",
          place: drive,
          sequence: 1,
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
        .bind(connectionId, "shared-drives-declared")
        .all();
      expect({ rejected, contentReads, places: places.results }).toStrictEqual({
        rejected: [left.id],
        contentReads: 0,
        places: [],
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
});
