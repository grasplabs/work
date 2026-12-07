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

import { audienceNow, chooseAudience } from "./brain-audiences.ts";
import { newTeam } from "./brain-next-leaks-harness.ts";
import {
  connectSharedLibraries,
  finds,
  idp,
  later,
  markerOf,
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
import { mockIdpWith } from "./idp.ts";
import { sharePointListedAt } from "./sharepoint-libraries-fake.ts";
import type {
  LibraryEntry,
  SharePointWorld,
} from "./sharepoint-libraries-fake.ts";
import { signedInApi, unique } from "./sign-in.ts";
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
// (migration 0330) are as they were after it: nothing added again,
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
 * Runs the sync until what the libraries hold now is read: core's clock a
 * poll on each time, and connect's own sources due as its minute passes.
 */
const settle = async (connectionId: string): Promise<void> => {
  for (let run = 0; run < 4; run += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one run after another, as the clock runs them
    await connectDb()
      .prepare("UPDATE event_sources SET poll_at = 0 WHERE connection_id = ?")
      .bind(connectionId)
      .run();
    later(pollMs);
    // oxlint-disable-next-line no-await-in-loop -- one run after another, as the clock runs them
    await syncOn(env);
  }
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
      "UPDATE brain_sync_sources SET sequence = NULL, kind = 'file', cursor = 'https://graph.microsoft.com/v1.0/drives/' || place || '/root/delta?token=t1', listing_open = 0, due_at = 0, relist_at = 0 WHERE feed = ? AND place <> ':places'"
    ).bind(feed),
    env.DB.prepare("DELETE FROM brain_sync_picks WHERE feed = ?").bind(feed),
  ]);
  // Connect reads for the Brain only what core names: naming none stops
  // its sources and erases their indexes, as at the cut-over, where the
  // declared sync had never read for the Brain.
  await env.CONNECT.syncBrainSources([]);
};

/** Runs the statements of core's migration 0330 that move the libraries' rows. */
const cutOver = async (): Promise<void> => {
  const migrations = z
    .array(z.object({ name: z.string(), queries: z.array(z.string()) }))
    .parse(testBinding("CORE_MIGRATIONS"));
  const moving = (
    migrations.find(({ name }) => name.startsWith("0330_"))?.queries ?? []
  ).filter((query) => query.includes("'libraries'"));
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
      // library after the native sync last read it.
      await asNativeKeptIt();
      await sharePointHolds(subject, worldOf({ [docs]: files }, contents));
      await cutOver();
      await settle(connectionId);

      const kept = before.held.filter(({ itemId }) => itemId !== oldId);
      const gone = before.held.find(({ itemId }) => itemId === oldId);
      const toldSince = await syncEvents(connectionId);
      expect({
        before: before.seen,
        after: {
          held: await versionsOf(connectionId),
          seen: await seen(),
          events: toldSince.slice(told.length),
        },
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
        },
      });
    }
  );
});
