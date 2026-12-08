import type { OutboxedConnectorEvent } from "@grasp-os/shared/connect";
import { sha256Hex } from "@grasp-os/shared/encoding";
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

import { drainAuditOutboxes } from "../src/audit-drains.ts";
import { completeOwedErasures } from "../src/shared-reads.ts";
import { audienceNow, chooseAudience } from "./brain-audiences.ts";
import { newTeam } from "./brain-next-leaks-harness.ts";
import {
  claimStatement,
  clockAt,
  connectSharedGoogle,
  connectSharedLibraries,
  finds,
  idp,
  later,
  markerOf,
  overlappingRun,
  ownSourcesOnly,
  parkWorkerSources,
  pollMs,
  setUpTime,
  sharePointHolds,
  signInShared,
  syncEvents,
  syncOn,
} from "./brain-sync-world.ts";
import type { Person } from "./brain-sync-world.ts";
import { interleaving } from "./d1-interleaving.ts";
import { mockIdpWith } from "./idp.ts";
import { sharePointListedAt } from "./sharepoint-libraries-fake.ts";
import type {
  LibraryEntry,
  SharePointWorld,
} from "./sharepoint-libraries-fake.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";
import { connectDb, testBinding } from "./test-env.ts";

mockIdpWith(idp);

// What the Brain keeps of the SharePoint document libraries an admin
// picked on a shared Microsoft 365 connection, through core's RPC and
// clock, the real connect and the Microsoft 365 connector itself, with
// Graph and SharePoint's storage mocked at their hosts
// (test/sharepoint-libraries-fake.ts). Who may read what is the point:
// each file is kept for the connection's audience alone, whatever the
// library itself lets each open, never for whoever connected it, another
// connection's audience or anyone once the library deletes it; and under
// the keys a library's files have always had (a connection, a generation
// and a hash of the sync and the file's ID), so moving how libraries are
// read adds nothing again and leaves nothing behind. Libraries a
// deployment synced before connect's declared sync took them over
// (`*_libraries_cut_over.sql`) are as they were after it: nothing added again,
// nothing erased, and only what the library lost meanwhile taken out.

const feed = "libraries";

/** `admin` picks `places` on `connectionId`, confirming the audience held now. */
const pick = async (
  admin: Person,
  connectionId: string,
  places: string[]
): Promise<void> => {
  const held = await admin.api.connections.syncPlaces(connectionId);
  await admin.api.connections.pickSyncPlaces({
    connectionId,
    feed,
    from: held?.picks ?? [],
    places,
    acknowledged: await audienceNow(admin.api, connectionId),
  });
};

/**
 * One run of the sync on `given`, as core's clock runs it a poll after the
 * last, with connect's own sources of `connectionId` due as its minute
 * passes.
 */
const runOnce = async (
  connectionId: string,
  given: Env = env
): Promise<void> => {
  await connectDb()
    .prepare("UPDATE event_sources SET poll_at = 0 WHERE connection_id = ?")
    .bind(connectionId)
    .run();
  later(pollMs);
  await syncOn(given);
};

/** Runs the sync until what the libraries hold now is read. */
const settle = async (connectionId: string): Promise<void> => {
  for (let run = 0; run < 4; run += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one run after another, as the clock runs them
    await runOnce(connectionId);
  }
};

/** Connect's calls the sync makes, as a test may answer them instead. */
interface ConnectCalls {
  takeBrainPages: () => Promise<OutboxedConnectorEvent[]>;
  ackBrainPages: (request: unknown) => Promise<void>;
  readSyncContent: (
    request: Parameters<Env["CONNECT"]["readSyncContent"]>[0]
  ) => Promise<unknown>;
}

/** Core's env with connect's calls `calls` names answered by them, the rest by connect. */
const connectWith = (calls: Partial<ConnectCalls>): Env => {
  const connect = new Proxy(env.CONNECT, {
    get: (target, key) => {
      const call: unknown =
        typeof key === "string" ? Reflect.get(calls, key) : undefined;
      if (call !== undefined) {
        return call;
      }
      const value: unknown = Reflect.get(target, key);
      // An RPC stub's method, called on the stub: never its `bind`, which
      // the stub would take for a method of connect's.
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });
  return { ...env, CONNECT: connect };
};

/**
 * Core's env whose next take of the Brain's pages that holds one of
 * `connectionId`'s runs `meanwhile` before core applies what it took: a
 * page connect read before what `meanwhile` does, landing after it.
 */
const lateAfter = (
  connectionId: string,
  meanwhile: () => Promise<void>
): Env => {
  let ran = false;
  return connectWith({
    takeBrainPages: async () => {
      const taken = await env.CONNECT.takeBrainPages();
      if (!ran && taken.some(({ event }) => event.includes(connectionId))) {
        ran = true;
        // The admin acts now, not at the run's clock.
        vi.useRealTimers();
        await meanwhile();
        vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
      }
      return taken;
    },
  });
};

/** The counts of each page the sync applied of `connectionId`, in order. */
const appliedOf = async (connectionId: string) => {
  const events = await syncEvents(connectionId);
  return events
    .filter(({ action }) => action === "brain.sync.applied")
    .map(({ detail }) => detail);
};

/** What the sync holds of `connectionId`'s files, by file. */
const heldOf = async (connectionId: string) => {
  const { results } = await env.DB.prepare(
    "SELECT feed, item_id AS itemId, place, key, generation, store FROM brain_sync_items WHERE connection_id = ? ORDER BY item_id"
  )
    .bind(connectionId)
    .all();
  return results;
};

/** The key a file of `connectionId`'s libraries has in its `generation`. */
const keyOf = async (
  connectionId: string,
  itemId: string,
  generation: number
): Promise<string> =>
  `${connectionId}/${generation}/${await sha256Hex(JSON.stringify([feed, itemId]))}`;

/** What the sync holds of `connectionId`'s files, with the Brain's version and change of each. */
const versionsOf = async (connectionId: string) => {
  const { results } = await env.DB.prepare(
    "SELECT item_id AS itemId, key, generation, store, version, change, marker FROM brain_sync_items WHERE connection_id = ? ORDER BY item_id"
  )
    .bind(connectionId)
    .all();
  return results;
};

/**
 * Puts the libraries of every connection in the worker back as the native
 * sync kept them before the cut-over (the migration reads them all): each
 * place's row a native source of files, with its delta link, no sequence
 * and no picks of the declared sync's, beside the row of its listing of
 * places, which keeps the version of the picks last hidden. Connect had
 * no source of the declared sync, so none is left.
 */
const asNativeKeptIt = async (): Promise<void> => {
  const { results } = await env.DB.prepare(
    "SELECT name FROM pragma_table_info('brain_sync_sources')"
  ).all();
  const columns = results.map((row) => String(row.name));
  const listingRow: Record<string, string> = {
    place: "':places'",
    cursor: "NULL",
    picks_version: "1",
  };
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO brain_sync_sources (${columns.join(", ")}) SELECT ${columns.map((column) => listingRow[column] ?? column).join(", ")} FROM brain_sync_sources WHERE feed = ? GROUP BY connection_id`
    ).bind(feed),
    env.DB.prepare(
      "UPDATE brain_sync_sources SET kind = 'file', cursor = 'https://graph.microsoft.com/v1.0/drives/' || place || '/root/delta?token=t1', listing_open = 0, due_at = 0, relist_at = 0 WHERE feed = ? AND place <> ':places'"
    ).bind(feed),
    env.DB.prepare("DELETE FROM brain_sync_picks WHERE feed = ?").bind(feed),
    env.DB.prepare("DELETE FROM brain_sync_sequences WHERE feed = ?").bind(
      feed
    ),
  ]);
  // Connect reads for the Brain only what core names: naming none stops
  // its sources and erases their indexes, as at the cut-over, where the
  // declared sync had never read for the Brain.
  await env.CONNECT.syncBrainSources({ connections: [], syncs: [] });
};

/**
 * Runs core's migration that moves the libraries' rows to connect's sync
 * (`*_libraries_cut_over.sql`), as the tests applied it.
 */
const cutOver = async (): Promise<void> => {
  const migrations = z
    .array(z.object({ name: z.string(), queries: z.array(z.string()) }))
    .parse(testBinding("CORE_MIGRATIONS"));
  const moving =
    migrations.find(({ name }) => name.endsWith("_libraries_cut_over.sql"))
      ?.queries ?? [];
  expect(moving.length).toBeGreaterThan(0);
  await env.DB.batch(moving.map((query) => env.DB.prepare(query)));
};

/** A text file of the library `drive` holding `text`, in its `version`. */
const fileIn = (
  drive: string,
  id: string,
  text: string,
  version = 1
): LibraryEntry => ({
  id,
  name: `${id}.txt`,
  eTag: `"{${id}},${version}"`,
  lastModifiedDateTime: "2026-11-10T09:00:00Z",
  size: new TextEncoder().encode(text).byteLength,
  file: { mimeType: "text/plain" },
  parentReference: { driveId: drive },
  lastModifiedBy: { user: { id: "5d33dd65-0000-4000-8000-000000000001" } },
});

/** The root folder of the library `drive`, as its delta names it first. */
const rootOf = (drive: string): LibraryEntry => ({
  id: `${drive}-root`,
  name: "root",
  root: {},
  folder: {},
  parentReference: { driveId: drive },
});

/**
 * A site with two document libraries, and the connected account's own
 * OneDrive on its personal site: each library listed whole from no token,
 * and its changes from `t1` on, where its listing and `token=latest` end.
 */
const worldOf = (
  libraries: Record<string, LibraryEntry[]>,
  contents: Record<string, string>
): SharePointWorld => {
  const ids = Object.keys(libraries);
  return {
    sites: [{ id: "acme.sharepoint.com,1111,2222", displayName: "Sales" }],
    drives: {
      "acme.sharepoint.com,1111,2222": ids.map((id) => ({
        id,
        name: id,
        driveType: "documentLibrary",
      })),
    },
    feeds: Object.fromEntries(
      Object.entries(libraries).map(([drive, files]) => [
        drive,
        {
          "": { entries: [rootOf(drive), ...files], end: "t1" },
          latest: { entries: [], end: "t1" },
          [sharePointListedAt]: { entries: [], end: "t1" },
          t1: { entries: [], end: "t1" },
        },
      ])
    ),
    contents,
  };
};

/**
 * `files` of the library `docs` as a relist reads them: its delta link no
 * longer answers (410), so connect lists the library again from the
 * start over the index it keeps, the listing ending on a page of nothing.
 */
const relisted = (
  docs: string,
  files: LibraryEntry[],
  contents: Record<string, string>
): SharePointWorld => ({
  ...worldOf({ [docs]: files }, contents),
  feeds: {
    [docs]: {
      "": { entries: [rootOf(docs), ...files], next: "rest" },
      rest: { entries: [], end: "t2" },
      latest: { entries: [], end: "t2" },
      [sharePointListedAt]: { entries: [], end: "t2" },
      t2: { entries: [], end: "t2" },
    },
  },
});

/**
 * An admin's shared connection with one library, `docs`, picked, holding
 * a plan and notes, read by `member`'s team: not read yet.
 */
const pickedLibrary = async () => {
  const [admin, member] = await Promise.all([
    signedInApi(idp, "admin"),
    signedInApi(idp, "user"),
  ]);
  const teamId = await newTeam(member.userId);
  const docs = `b!docs-${unique()}`;
  const [plan, notes] = [markerOf(), markerOf()];
  const [planId, notesId] = [`plan-${unique()}`, `notes-${unique()}`];
  const [planText, notesText] = [`The plan: ${plan}`, `The notes: ${notes}`];
  const contents = { [planId]: planText, [notesId]: notesText };
  const files = [
    fileIn(docs, planId, planText),
    fileIn(docs, notesId, notesText),
  ];
  const { connectionId, subject } = await connectSharedLibraries(
    admin,
    worldOf({ [docs]: files }, contents)
  );
  await chooseAudience(admin.api, connectionId, { kind: "team", teamId });
  await pick(admin, connectionId, [docs]);
  return {
    admin,
    member,
    teamId,
    docs,
    plan,
    notes,
    planId,
    notesId,
    contents,
    files,
    connectionId,
    subject,
  };
};

type PickedLibrary = Awaited<ReturnType<typeof pickedLibrary>>;

/** `library`'s notes changed at the source, in its delta from `t1`: what they now hold. */
const notesChanged = async (library: PickedLibrary): Promise<string> => {
  const changed = markerOf();
  const text = `The notes, again: ${changed}`;
  const world = worldOf(
    { [library.docs]: library.files },
    { ...library.contents, [library.notesId]: text }
  );
  const pages = world.feeds[library.docs] ?? {};
  pages.t1 = {
    entries: [fileIn(library.docs, library.notesId, text, 2)],
    end: "t2",
  };
  pages.t2 = { entries: [], end: "t2" };
  await sharePointHolds(library.subject, world);
  return changed;
};

/** Whether `library`'s member finds each of `markers`. */
const foundBy = async (
  library: PickedLibrary,
  markers: Record<string, string>
): Promise<Record<string, boolean>> =>
  Object.fromEntries(
    await Promise.all(
      Object.entries(markers).map(
        async ([name, marker]): Promise<[string, boolean]> => [
          name,
          await finds(library.member.userId, marker),
        ]
      )
    )
  );

describe("a shared connection's picked SharePoint libraries in the Brain", () => {
  beforeAll(parkWorkerSources, setUpTime.timeout);
  beforeEach(ownSourcesOnly);
  afterEach(() => {
    vi.useRealTimers();
  });

  it(
    "keeps each file of a picked library for the connection's audience alone, under the keys its files have always had, and takes out what the library deletes",
    setUpTime,
    async () => {
      const [admin, seller, outsider, lawyer] = await Promise.all([
        signedInApi(idp, "admin"),
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const [sales, legal] = await Promise.all([
        newTeam(seller.userId),
        newTeam(lawyer.userId),
      ]);
      const [plan, notes, contract, changed] = [
        markerOf(),
        markerOf(),
        markerOf(),
        markerOf(),
      ];
      const docs = `b!docs-${unique()}`;
      const contracts = `b!contracts-${unique()}`;
      const [planId, notesId, contractId] = [
        `plan-${unique()}`,
        `notes-${unique()}`,
        `contract-${unique()}`,
      ];
      const contents = {
        [planId]: `The plan: ${plan}`,
        [notesId]: `The notes: ${notes}`,
        [contractId]: `The contract: ${contract}`,
      };
      const libraries = {
        [docs]: [
          fileIn(docs, planId, contents[planId] ?? ""),
          fileIn(docs, notesId, contents[notesId] ?? ""),
        ],
        [contracts]: [
          fileIn(contracts, contractId, contents[contractId] ?? ""),
        ],
      };
      const { connectionId, subject } = await connectSharedLibraries(
        admin,
        worldOf(libraries, contents)
      );
      // Another shared connection, read by another team: its audience
      // reads nothing of this one's.
      const other = await signInShared(admin, `shared-${unique()}`);
      await chooseAudience(admin.api, other.id, {
        kind: "team",
        teamId: legal,
      });
      await chooseAudience(admin.api, connectionId, {
        kind: "team",
        teamId: sales,
      });
      await pick(admin, connectionId, [docs]);
      await settle(connectionId);

      /** Who finds each marker now. */
      const seen = async (markers: Record<string, string>) =>
        Object.fromEntries(
          await Promise.all(
            Object.entries(markers).map(
              async ([name, marker]): Promise<
                [string, Record<string, boolean>]
              > => [
                name,
                {
                  seller: await finds(seller.userId, marker),
                  outsider: await finds(outsider.userId, marker),
                  admin: await finds(admin.userId, marker),
                  lawyer: await finds(lawyer.userId, marker),
                },
              ]
            )
          )
        );
      const listed = {
        held: await heldOf(connectionId),
        seen: await seen({ plan, notes, contract }),
      };

      // The library deletes the plan and changes the notes.
      const notesAgain = `The notes, again: ${changed}`;
      const world = worldOf(libraries, { ...contents, [notesId]: notesAgain });
      const docsFeed = world.feeds[docs] ?? {};
      docsFeed.t1 = {
        entries: [
          fileIn(docs, notesId, notesAgain, 2),
          { id: planId, deleted: { state: "deleted" } },
        ],
        end: "t2",
      };
      docsFeed.t2 = { entries: [], end: "t2" };
      await sharePointHolds(subject, world);
      await settle(connectionId);

      const nobody = {
        seller: false,
        outsider: false,
        admin: false,
        lawyer: false,
      };
      const sellerOnly = { ...nobody, seller: true };
      expect({
        listed,
        changed: {
          held: await heldOf(connectionId),
          seen: await seen({ plan, changed }),
        },
      }).toStrictEqual({
        listed: {
          held: [
            {
              feed,
              itemId: notesId,
              place: docs,
              key: await keyOf(connectionId, notesId, 1),
              generation: 1,
              store: "shared",
            },
            {
              feed,
              itemId: planId,
              place: docs,
              key: await keyOf(connectionId, planId, 1),
              generation: 1,
              store: "shared",
            },
          ],
          seen: { plan: sellerOnly, notes: sellerOnly, contract: nobody },
        },
        changed: {
          held: [
            {
              feed,
              itemId: notesId,
              place: docs,
              key: await keyOf(connectionId, notesId, 1),
              generation: 1,
              store: "shared",
            },
            {
              feed,
              itemId: planId,
              place: docs,
              key: await keyOf(connectionId, planId, 2),
              generation: 2,
              store: null,
            },
          ],
          seen: { plan: nobody, changed: sellerOnly },
        },
      });
    }
  );

  it(
    "keeps a library read by everyone in the company for everyone, and writes nothing of a page naming an owner to the company's store",
    setUpTime,
    async () => {
      const [admin, one, other] = await Promise.all([
        signedInApi(idp, "admin"),
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const [plan, own] = [markerOf(), markerOf()];
      const docs = `b!docs-${unique()}`;
      const [planId, ownId] = [`plan-${unique()}`, `own-${unique()}`];
      const planText = `The plan: ${plan}`;
      const { connectionId } = await connectSharedLibraries(
        admin,
        worldOf(
          { [docs]: [fileIn(docs, planId, planText)] },
          { [planId]: planText, [ownId]: `Mine alone: ${own}` }
        )
      );
      await chooseAudience(admin.api, connectionId, { kind: "everyone" });
      await pick(admin, connectionId, [docs]);
      await settle(connectionId);

      // A page that names a person as its owner, as connect would send of
      // a person's own source, which it never starts for the Brain here.
      const owned: OutboxedConnectorEvent = {
        id: crypto.randomUUID(),
        event: JSON.stringify({
          id: `${unique()}.1`,
          connection: connectionId,
          owner: one.userId,
          resource: docs,
          action: "drives.items.content.download",
          type: "microsoft-365/libraries",
          payload: {
            sequence: 1000,
            part: 1,
            parts: 1,
            records: [
              {
                id: ownId,
                kind: "file",
                version: '"{own},1"',
                changedAt: "2026-11-10T09:00:00Z",
                title: `${ownId}.txt`,
                readers: null,
                changedBy: "5d33dd65-0000-4000-8000-000000000001",
                partOf: null,
              },
            ],
            deleted: [],
            stream: "changes",
            more: false,
          },
        }),
        createdAt: Date.parse("2026-11-10T09:00:00Z"),
        triggered: false,
      };
      const rejected: unknown[] = [];
      await runOnce(
        connectionId,
        connectWith({
          takeBrainPages: async () => [
            owned,
            ...(await env.CONNECT.takeBrainPages()),
          ],
          ackBrainPages: async (request) => {
            rejected.push(
              ...z.object({ rejected: z.array(z.string()) }).parse(request)
                .rejected
            );
            await env.CONNECT.ackBrainPages(request);
          },
        })
      );
      const held = await heldOf(connectionId);

      expect({
        plan: {
          one: await finds(one.userId, plan),
          other: await finds(other.userId, plan),
          admin: await finds(admin.userId, plan),
        },
        own: {
          one: await finds(one.userId, own),
          other: await finds(other.userId, own),
        },
        held: held.map(({ itemId, store }) => ({ itemId, store })),
        rejected,
      }).toStrictEqual({
        plan: { one: true, other: true, admin: true },
        own: { one: false, other: false },
        held: [{ itemId: planId, store: "shared" }],
        rejected: [owned.id],
      });
    }
  );

  it(
    "keeps a library the native sync kept as it was through the cut-over to connect's sync: nothing added again or erased, and what the library lost meanwhile taken out",
    setUpTime,
    async () => {
      const [admin, seller, outsider] = await Promise.all([
        signedInApi(idp, "admin"),
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const sales = await newTeam(seller.userId);
      const [plan, notes, old] = [markerOf(), markerOf(), markerOf()];
      const docs = `b!docs-${unique()}`;
      const [planId, notesId, oldId] = [
        `plan-${unique()}`,
        `notes-${unique()}`,
        `old-${unique()}`,
      ];
      const contents = {
        [planId]: `The plan: ${plan}`,
        [notesId]: `The notes: ${notes}`,
        [oldId]: `The old file: ${old}`,
      };
      const files = [
        fileIn(docs, planId, contents[planId] ?? ""),
        fileIn(docs, notesId, contents[notesId] ?? ""),
      ];
      const { connectionId, subject } = await connectSharedLibraries(
        admin,
        worldOf(
          { [docs]: [...files, fileIn(docs, oldId, contents[oldId] ?? "")] },
          contents
        )
      );
      await chooseAudience(admin.api, connectionId, {
        kind: "team",
        teamId: sales,
      });
      await pick(admin, connectionId, [docs]);
      await settle(connectionId);
      const seen = async () => ({
        seller: {
          plan: await finds(seller.userId, plan),
          notes: await finds(seller.userId, notes),
          old: await finds(seller.userId, old),
        },
        outsider: {
          plan: await finds(outsider.userId, plan),
          notes: await finds(outsider.userId, notes),
          old: await finds(outsider.userId, old),
        },
      });
      const before = {
        held: await versionsOf(connectionId),
        seen: await seen(),
      };
      const told = await syncEvents(connectionId);

      // The deployment before the cut-over, the old file deleted from the
      // library after the native sync last read it. Connect's first
      // listing ends on a page of nothing, which it still tells.
      await asNativeKeptIt();
      const cutWorld = worldOf({ [docs]: files }, contents);
      const docsFeed = cutWorld.feeds[docs] ?? {};
      docsFeed[""] = { entries: [rootOf(docs), ...files], next: "rest" };
      docsFeed.rest = { entries: [], end: "t1" };
      await sharePointHolds(subject, cutWorld);
      await cutOver();
      await settle(connectionId);
      const toldAfter = await syncEvents(connectionId);
      const after = {
        held: await versionsOf(connectionId),
        seen: await seen(),
        events: toldAfter.slice(told.length),
        listingOpen: await env.DB.prepare(
          "SELECT listing_open FROM brain_sync_sources WHERE connection_id = ?"
        )
          .bind(connectionId)
          .first("listing_open"),
      };
      // The daily relist after the cut-over's listing: nothing changed.
      await sharePointHolds(subject, relisted(docs, files, contents));
      await settle(connectionId);
      const toldAtRelist = await syncEvents(connectionId);
      const relist = {
        held: await versionsOf(connectionId),
        seen: await seen(),
        told: toldAtRelist.length - toldAfter.length,
      };

      const kept = before.held.filter(({ itemId }) => itemId !== oldId);
      const gone = before.held.find(({ itemId }) => itemId === oldId);
      expect({
        before: before.seen,
        after,
        relist,
      }).toStrictEqual({
        before: {
          seller: { plan: true, notes: true, old: true },
          outsider: { plan: false, notes: false, old: false },
        },
        after: {
          held: [
            ...kept.slice(0, 1),
            {
              ...gone,
              key: await keyOf(connectionId, oldId, 2),
              generation: 2,
              store: null,
              version: null,
              change: null,
              marker: null,
            },
            ...kept.slice(1),
          ],
          seen: {
            seller: { plan: true, notes: true, old: false },
            outsider: { plan: false, notes: false, old: false },
          },
          events: [
            {
              action: "brain.sync.applied",
              detail: { feed, added: 0, changed: 0, removed: 1, skipped: 0 },
            },
          ],
          // Closed by the listing's end, a part of no records.
          listingOpen: 0,
        },
        relist: { held: after.held, seen: after.seen, told: 0 },
      });
    }
  );

  it(
    "applies a page once when a run dies between reading its content and applying it",
    setUpTime,
    async () => {
      const library = await pickedLibrary();
      const { connectionId, plan, notes } = library;
      const killed = connectWith({
        readSyncContent: async (request) => {
          await env.CONNECT.readSyncContent(request);
          throw new Error("The run died before applying");
        },
        // Dead, it acks nothing.
        ackBrainPages: async () => {
          await Promise.reject(new Error("The run is dead"));
        },
      });
      const killedRun = await outcome(runOnce(connectionId, killed));
      // And its lease stays, until it runs out.
      await env.DB.prepare(
        "UPDATE brain_sync_sources SET lease_id = 'dead', lease_until = ? WHERE connection_id = ?"
      )
        .bind(clockAt() + 30_000, connectionId)
        .run();
      const atDeath = await heldOf(connectionId);
      await settle(connectionId);

      expect({
        killedRun: killedRun === "ok",
        atDeath,
        found: await foundBy(library, { plan, notes }),
        applied: await appliedOf(connectionId),
      }).toStrictEqual({
        killedRun: false,
        atDeath: [],
        found: { plan: true, notes: true },
        applied: [{ feed, added: 2, changed: 0, removed: 0, skipped: 0 }],
      });
    }
  );

  it(
    "applies a page taken again after a run stopped before its ack without changing anything, and reads on once it is acked",
    setUpTime,
    async () => {
      const library = await pickedLibrary();
      const { connectionId, plan, notes } = library;
      const stopped = connectWith({
        ackBrainPages: async () => {
          await Promise.reject(new Error("The run stopped before its ack"));
        },
      });
      const stoppedRuns = [
        await outcome(runOnce(connectionId, stopped)),
        await outcome(runOnce(connectionId, stopped)),
      ];
      const atStop = await versionsOf(connectionId);
      await settle(connectionId);
      const taken = await versionsOf(connectionId);
      const changed = await notesChanged(library);
      await settle(connectionId);

      expect({
        stoppedRuns: stoppedRuns.map((run) => run === "ok"),
        atStop: atStop.length,
        sameAfterTakenAgain: taken,
        found: await foundBy(library, { plan, notes, changed }),
        applied: await appliedOf(connectionId),
      }).toStrictEqual({
        stoppedRuns: [false, false],
        atStop: 2,
        sameAfterTakenAgain: atStop,
        found: { plan: true, notes: false, changed: true },
        applied: [
          { feed, added: 2, changed: 0, removed: 0, skipped: 0 },
          { feed, added: 0, changed: 1, removed: 0, skipped: 0 },
        ],
      });
    }
  );

  it(
    "changes nothing for a page older than one applied, taken again late",
    setUpTime,
    async () => {
      const library = await pickedLibrary();
      const { connectionId, notes } = library;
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
      const changed = await notesChanged(library);
      await settle(connectionId);
      const before = await versionsOf(connectionId);
      // The listing's page again, after the change that followed it.
      await runOnce(
        connectionId,
        connectWith({
          takeBrainPages: async () => [
            ...kept,
            ...(await env.CONNECT.takeBrainPages()),
          ],
        })
      );

      expect({
        kept: kept.length > 0,
        held: await versionsOf(connectionId),
        found: await foundBy(library, { notes, changed }),
        applied: await appliedOf(connectionId),
      }).toStrictEqual({
        kept: true,
        held: before,
        found: { notes: false, changed: true },
        applied: [
          { feed, added: 2, changed: 0, removed: 0, skipped: 0 },
          { feed, added: 0, changed: 1, removed: 0, skipped: 0 },
        ],
      });
    }
  );

  it(
    "applies each page once when another run takes it while one applies it",
    setUpTime,
    async () => {
      const library = await pickedLibrary();
      const { connectionId, plan, notes } = library;
      await runOnce(
        connectionId,
        interleaving(
          { pattern: claimStatement, bound: connectionId },
          overlappingRun
        )
      );
      await settle(connectionId);
      const held = await heldOf(connectionId);

      expect({
        found: await foundBy(library, { plan, notes }),
        held: held.map(({ generation, store }) => ({ generation, store })),
        applied: await appliedOf(connectionId),
      }).toStrictEqual({
        found: { plan: true, notes: true },
        held: [
          { generation: 1, store: "shared" },
          { generation: 1, store: "shared" },
        ],
        applied: [{ feed, added: 2, changed: 0, removed: 0, skipped: 0 }],
      });
    }
  );

  it(
    "erases an un-picked library, and a page read before the un-pick never brings any of it back",
    setUpTime,
    async () => {
      const library = await pickedLibrary();
      const { admin, connectionId, plan, notes } = library;
      await settle(connectionId);
      const before = await foundBy(library, { plan, notes });
      const changed = await notesChanged(library);
      await runOnce(
        connectionId,
        lateAfter(connectionId, async () => {
          await pick(admin, connectionId, []);
        })
      );
      await settle(connectionId);
      const held = await heldOf(connectionId);

      expect({
        before,
        after: await foundBy(library, { plan, notes, changed }),
        held: held.filter(({ store }) => store !== null),
        sources: await env.DB.prepare(
          "SELECT count(*) AS count FROM brain_sync_sources WHERE connection_id = ?"
        )
          .bind(connectionId)
          .first("count"),
      }).toStrictEqual({
        before: { plan: true, notes: true },
        after: { plan: false, notes: false, changed: false },
        held: [],
        sources: 0,
      });
    }
  );

  it(
    "erases what a library synced when an admin erases what the Brain kept, a late page brings none of it back, and the next audience has it read again from nothing",
    setUpTime,
    async () => {
      const library = await pickedLibrary();
      const { admin, connectionId, teamId, plan, notes } = library;
      await settle(connectionId);
      const before = await foundBy(library, { plan, notes });
      const changed = await notesChanged(library);
      await runOnce(
        connectionId,
        lateAfter(connectionId, async () => {
          await admin.api.connections.eraseBrainReads(connectionId);
        })
      );
      await settle(connectionId);
      await completeOwedErasures(env);
      await settle(connectionId);
      await completeOwedErasures(env);
      const erased = await foundBy(library, { plan, notes, changed });
      await chooseAudience(admin.api, connectionId, { kind: "team", teamId });
      await settle(connectionId);

      expect({
        before,
        erased,
        readAgain: await foundBy(library, { plan, notes, changed }),
      }).toStrictEqual({
        before: { plan: true, notes: true },
        erased: { plan: false, notes: false, changed: false },
        readAgain: { plan: true, notes: false, changed: true },
      });
    }
  );

  it(
    "erases what a library synced when its connection is disconnected, and a late page brings none of it back",
    setUpTime,
    async () => {
      const library = await pickedLibrary();
      const { admin, connectionId, plan, notes } = library;
      await settle(connectionId);
      const before = await foundBy(library, { plan, notes });
      const changed = await notesChanged(library);
      await runOnce(
        connectionId,
        lateAfter(connectionId, async () => {
          await admin.api.connections.disconnect(connectionId);
          await drainAuditOutboxes(env);
        })
      );
      await settle(connectionId);

      expect({
        before,
        after: await foundBy(library, { plan, notes, changed }),
        held: await heldOf(connectionId),
        closed: await env.DB.prepare(
          "SELECT erasing, erased FROM brain_sync_disconnects WHERE connection_id = ?"
        )
          .bind(connectionId)
          .first(),
      }).toStrictEqual({
        before: { plan: true, notes: true },
        after: { plan: false, notes: false, changed: false },
        held: [],
        // Both files erased.
        closed: { erasing: 0, erased: 2 },
      });
    }
  );

  it(
    "keeps what a relist of the library finds unchanged, taking out only what connect says the relist didn't see",
    setUpTime,
    async () => {
      const library = await pickedLibrary();
      const { connectionId, docs, files, planId, plan, notes } = library;
      await settle(connectionId);
      const before = await versionsOf(connectionId);
      // The library's delta link no longer answers (410), so connect lists
      // it again from the start over the index it keeps; the notes went
      // meanwhile, and the listing ends on a page of nothing.
      const [planFile] = files;
      await sharePointHolds(
        library.subject,
        relisted(docs, planFile ? [planFile] : [], library.contents)
      );
      await settle(connectionId);
      const after = await versionsOf(connectionId);

      expect({
        plan: after.find(({ itemId }) => itemId === planId),
        found: await foundBy(library, { plan, notes }),
        applied: await appliedOf(connectionId),
      }).toStrictEqual({
        plan: before.find(({ itemId }) => itemId === planId),
        found: { plan: true, notes: false },
        applied: [
          { feed, added: 2, changed: 0, removed: 0, skipped: 0 },
          { feed, added: 0, changed: 0, removed: 1, skipped: 0 },
        ],
      });
    }
  );

  it(
    "reads no declared sync of Brain items core doesn't take, though connect declares it and an admin picked its places",
    setUpTime,
    async () => {
      const admin = await signedInApi(idp, "admin");
      const teamId = await newTeam(admin.userId);
      const connectionId = await connectSharedGoogle(admin);
      await chooseAudience(admin.api, connectionId, { kind: "team", teamId });
      const drive = `drive-${unique()}`;
      // Google's declared sync of shared drives, whose native sync still
      // reads them, picked by hand: no page offers it to pick.
      const declared = "shared-drives-declared";
      await admin.api.connections.pickSyncPlaces({
        connectionId,
        feed: declared,
        from: [],
        places: [drive],
        acknowledged: await audienceNow(admin.api, connectionId),
      });
      const sources = async () => {
        const { results } = await connectDb()
          .prepare(
            "SELECT type, resource FROM event_sources WHERE connection_id = ? AND consumer = 'brain'"
          )
          .bind(connectionId)
          .all();
        return results;
      };
      // Named for the Brain, connect reads it there.
      await env.CONNECT.syncBrainSources({
        connections: [connectionId],
        syncs: [`google-workspace/${declared}`],
      });
      const named = await sources();
      await runOnce(connectionId);
      const { results: kept } = await env.DB.prepare(
        "SELECT place FROM brain_sync_sources WHERE connection_id = ? AND feed = ?"
      )
        .bind(connectionId, declared)
        .all();

      expect({ named, after: await sources(), kept }).toStrictEqual({
        named: [{ type: `google-workspace/${declared}`, resource: drive }],
        after: [],
        kept: [],
      });
    }
  );
});
