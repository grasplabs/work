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
import { recallAs } from "../src/brain-next.ts";
import {
  budget,
  connectDrive,
  docFile,
  driveContentReads,
  driveHolds,
  finds,
  idp,
  markerOf,
  ownSourcesOnly,
  parkWorkerSources,
  setUpTime,
  syncDrives,
  syncEvents,
} from "./brain-sync-world.ts";
import { mockIdpWith } from "./idp.ts";
import { signedInApi } from "./sign-in.ts";
import { connectDb, testBinding } from "./test-env.ts";

mockIdpWith(idp);

// A person's own Google Drive in the Brain, by the Google Workspace
// connector's declared sync of it, through the real connect, with Drive
// mocked at its host (test/drive-sync-fake.ts). Who may read a file comes
// from Drive's own permissions, its owner always among them: a file
// shared with anyone else goes to the company's store for exactly those
// readers, one only its owner may read, or whose readers Drive doesn't
// say, to its owner's own store. The ways it can go wrong come first: a
// file reaching someone it isn't shared with; one shared with a colleague
// kept from them; a file left in a store after its readers moved it to
// the other, or a copy left behind in either; and an uncertain owner
// taken for a certain one.

/** A permission naming `address` a reader of the file. */
const readerPermission = (address: string) => ({
  type: "user",
  role: "reader",
  emailAddress: address,
});

/** The owner's own permission on their file. */
const ownerPermission = (address: string) => ({
  type: "user",
  role: "owner",
  emailAddress: address,
});

/** The store each of `connectionId`'s Drive files is in, by file. */
const storesOf = async (connectionId: string) => {
  const { results } = await env.DB.prepare(
    "SELECT item_id AS itemId, store FROM brain_sync_items WHERE connection_id = ? AND feed = 'drive' ORDER BY item_id"
  )
    .bind(connectionId)
    .all();
  return Object.fromEntries(
    z
      .array(z.object({ itemId: z.string(), store: z.string().nullable() }))
      .parse(results)
      .map(({ itemId, store }) => [itemId, store])
  );
};

/** How many items `personId` recalls holding `marker`, as themselves: one, or none, unless a copy was left behind. */
const copiesOf = async (personId: string, marker: string): Promise<number> => {
  const { items } = await recallAs(env, personId, {
    personal: true,
    question: marker,
    budget,
  });
  return items.filter(
    ({ found, text }) => found !== "meaning" && text.includes(marker)
  ).length;
};

/** A change of the feed: `file` as it is now. */
const changed = (file: Record<string, unknown> & { id: string }) => ({
  fileId: file.id,
  time: "2026-11-11T09:00:00.000Z",
  file,
});

/** What core keeps of `connectionId`'s Drive files, by file. */
const itemsOf = async (connectionId: string) => {
  const { results } = await env.DB.prepare(
    "SELECT item_id AS itemId, place, key, generation, store FROM brain_sync_items WHERE connection_id = ? AND feed = 'drive' ORDER BY item_id"
  )
    .bind(connectionId)
    .all();
  return results;
};

/** Runs core's migration that moves a person's own Google Drive onto connect's sync, as the tests applied it. */
const cutOver = async (): Promise<void> => {
  const migrations = z
    .array(z.object({ name: z.string(), queries: z.array(z.string()) }))
    .parse(testBinding("CORE_MIGRATIONS"));
  const moving =
    migrations.find(({ name }) => name.endsWith("_google_drive_cut_over.sql"))
      ?.queries ?? [];
  expect(moving.length).toBeGreaterThan(0);
  await env.DB.batch(moving.map((query) => env.DB.prepare(query)));
};

describe("a person's own Google Drive in the Brain", () => {
  beforeAll(parkWorkerSources, setUpTime.timeout);
  beforeEach(ownSourcesOnly);
  afterEach(() => {
    vi.useRealTimers();
  });

  it(
    "puts a file shared with one colleague where exactly its owner and that colleague find it, and one only its owner may read, or whose readers Drive doesn't say, in its owner's own store",
    setUpTime,
    async () => {
      const [owner, colleague, outsider] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      // The colleague and the outsider each prove their address by their
      // own Google connection.
      const theirs = await connectDrive(colleague);
      await connectDrive(outsider);
      const [shared, mine, unknown] = [markerOf(), markerOf(), markerOf()];
      const { connectionId, subject, email } = await connectDrive(owner);
      await driveHolds(subject, {
        start: "10",
        owned: [
          docFile("shared", email, {
            permissions: [
              ownerPermission(email),
              readerPermission(theirs.email),
            ],
          }),
          docFile("mine", email),
          // Drive names no permissions: who may read it is unknown.
          docFile("unknown", email, { permissions: undefined }),
        ],
        changes: { "10": { changes: [], newStartPageToken: "10" } },
        contents: {
          shared: `Pricing review ${shared}`,
          mine: `Salary bands ${mine}`,
          unknown: `Draft letter ${unknown}`,
        },
      });
      await syncDrives();
      await syncDrives();
      const seen = async (personId: string) => ({
        shared: await finds(personId, shared),
        mine: await finds(personId, mine),
        unknown: await finds(personId, unknown),
      });

      expect({
        stores: await storesOf(connectionId),
        owner: await seen(owner.userId),
        colleague: await seen(colleague.userId),
        outsider: await seen(outsider.userId),
        events: await syncEvents(connectionId),
      }).toStrictEqual({
        stores: { mine: "own", shared: "shared", unknown: "own" },
        owner: { shared: true, mine: true, unknown: true },
        colleague: { shared: true, mine: false, unknown: false },
        outsider: { shared: false, mine: false, unknown: false },
        events: [
          {
            action: "brain.sync.applied",
            detail: {
              feed: "drive",
              added: 3,
              changed: 0,
              removed: 0,
              skipped: 0,
            },
          },
        ],
      });
    }
  );

  it(
    "moves a file to its owner's own store when it is unshared and back when it is shared again, narrows one shared with fewer, takes a deleted one out, and leaves no copy behind in either store",
    setUpTime,
    async () => {
      const [owner, colleague, outsider] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const theirs = await connectDrive(colleague);
      const others = await connectDrive(outsider);
      const { connectionId, subject, email } = await connectDrive(owner);
      const markers = {
        narrowed: markerOf(),
        unshared: markerOf(),
        shared: markerOf(),
        deleted: markerOf(),
      };
      const sharedWith = (...addresses: string[]) => ({
        permissions: [
          ownerPermission(email),
          ...addresses.map((address) => readerPermission(address)),
        ],
      });
      const files = {
        narrowed: docFile(
          "narrowed",
          email,
          sharedWith(theirs.email, others.email)
        ),
        unshared: docFile("unshared", email, sharedWith(theirs.email)),
        shared: docFile("shared", email),
        deleted: docFile("deleted", email, sharedWith(theirs.email)),
      };
      const contents = Object.fromEntries(
        Object.entries(markers).map(([id, marker]) => [id, `Memo ${marker}`])
      );
      await driveHolds(subject, {
        start: "20",
        owned: Object.values(files),
        changes: { "20": { changes: [], newStartPageToken: "20" } },
        contents,
      });
      await syncDrives();
      await syncDrives();
      const seen = async () => ({
        stores: await storesOf(connectionId),
        colleague: await finds(colleague.userId, markers.unshared),
        outsider: await finds(outsider.userId, markers.narrowed),
      });
      const before = await seen();

      // Sharing changes move no version: the readers alone differ.
      await driveHolds(subject, {
        start: "20",
        owned: [],
        changes: {
          "20": {
            changes: [
              changed({ ...files.narrowed, ...sharedWith(theirs.email) }),
              changed({ ...files.unshared, ...sharedWith() }),
              changed({ ...files.shared, ...sharedWith(theirs.email) }),
              {
                fileId: "deleted",
                time: "2026-11-11T09:00:00.000Z",
                removed: true,
              },
            ],
            newStartPageToken: "21",
          },
          "21": { changes: [], newStartPageToken: "21" },
        },
        contents,
      });
      await syncDrives();
      const each = async (personId: string) =>
        Object.fromEntries(
          await Promise.all(
            Object.entries(markers).map(
              async ([id, marker]) =>
                [id, await copiesOf(personId, marker)] as const
            )
          )
        );
      const moved = {
        stores: await storesOf(connectionId),
        owner: await each(owner.userId),
        colleague: await each(colleague.userId),
        outsider: await each(outsider.userId),
      };

      // Shared again.
      await driveHolds(subject, {
        start: "21",
        owned: [],
        changes: {
          "21": {
            changes: [
              changed({ ...files.unshared, ...sharedWith(theirs.email) }),
            ],
            newStartPageToken: "22",
          },
          "22": { changes: [], newStartPageToken: "22" },
        },
        contents,
      });
      await syncDrives();

      expect({
        before,
        moved,
        again: {
          stores: await storesOf(connectionId),
          owner: await copiesOf(owner.userId, markers.unshared),
          colleague: await copiesOf(colleague.userId, markers.unshared),
        },
      }).toStrictEqual({
        before: {
          stores: {
            deleted: "shared",
            narrowed: "shared",
            shared: "own",
            unshared: "shared",
          },
          colleague: true,
          outsider: true,
        },
        moved: {
          stores: {
            deleted: null,
            narrowed: "shared",
            shared: "shared",
            unshared: "own",
          },
          owner: { narrowed: 1, unshared: 1, shared: 1, deleted: 0 },
          colleague: { narrowed: 1, unshared: 0, shared: 1, deleted: 0 },
          outsider: { narrowed: 0, unshared: 0, shared: 0, deleted: 0 },
        },
        again: {
          stores: {
            deleted: null,
            narrowed: "shared",
            shared: "shared",
            unshared: "shared",
          },
          owner: 1,
          colleague: 1,
        },
      });
    }
  );

  it(
    "puts every file of an owner whose address Google hasn't confirmed to connect in their own store alone, shared or not",
    setUpTime,
    async () => {
      const [owner, colleague] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const theirs = await connectDrive(colleague);
      const [shared, mine] = [markerOf(), markerOf()];
      const { connectionId, subject, email } = await connectDrive(owner);
      // No renewal confirmed the account's address (connect's
      // `verified_email`): core can't tell the owner among a file's readers.
      await connectDb()
        .prepare(
          "UPDATE connections SET verified_email = NULL, verified_email_at = NULL WHERE id = ?"
        )
        .bind(connectionId)
        .run();
      await driveHolds(subject, {
        start: "30",
        owned: [
          docFile("shared", email, {
            permissions: [
              ownerPermission(email),
              readerPermission(theirs.email),
            ],
          }),
          docFile("mine", email),
        ],
        changes: { "30": { changes: [], newStartPageToken: "30" } },
        contents: { shared: `Board notes ${shared}`, mine: `Payslip ${mine}` },
      });
      await syncDrives();
      await syncDrives();

      expect({
        stores: await storesOf(connectionId),
        owner: [
          await finds(owner.userId, shared),
          await finds(owner.userId, mine),
        ],
        colleague: [
          await finds(colleague.userId, shared),
          await finds(colleague.userId, mine),
        ],
      }).toStrictEqual({
        stores: { mine: "own", shared: "own" },
        owner: [true, true],
        colleague: [false, false],
      });
    }
  );

  it(
    "erases every file a person's own Drive brought once they disconnect it, from their own store and the shared one",
    setUpTime,
    async () => {
      const [owner, colleague] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const theirs = await connectDrive(colleague);
      const [mine, shared] = [markerOf(), markerOf()];
      const { connectionId, subject, email } = await connectDrive(owner);
      await driveHolds(subject, {
        start: "40",
        owned: [
          docFile("mine", email),
          docFile("shared", email, {
            permissions: [
              ownerPermission(email),
              readerPermission(theirs.email),
            ],
          }),
        ],
        changes: { "40": { changes: [], newStartPageToken: "40" } },
        contents: { mine: `Notes ${mine}`, shared: `Guide ${shared}` },
      });
      await syncDrives();
      await syncDrives();
      const before = [
        await finds(owner.userId, mine),
        await finds(colleague.userId, shared),
      ];

      await owner.api.connections.disconnect(connectionId);
      // connect's record of the disconnect drained: its own store's copies
      // erased at once.
      await drainAuditOutboxes(env);
      const atDrain = await finds(owner.userId, mine);
      await syncDrives();

      expect({
        before,
        atDrain,
        after: [
          await finds(owner.userId, mine),
          await finds(owner.userId, shared),
          await finds(colleague.userId, shared),
        ],
        held: await storesOf(connectionId),
      }).toStrictEqual({
        before: [true, true],
        atDrain: false,
        after: [false, false, false],
        held: {},
      });
    }
  );

  it(
    "erases what a person's own Drive shared with colleagues once the person is erased, and keeps nothing that names them",
    setUpTime,
    async () => {
      const [admin, owner, colleague] = await Promise.all([
        signedInApi(idp, "admin"),
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const theirs = await connectDrive(colleague);
      const shared = markerOf();
      const { connectionId, subject, email } = await connectDrive(owner);
      await driveHolds(subject, {
        start: "50",
        owned: [
          docFile("shared", email, {
            permissions: [
              ownerPermission(email),
              readerPermission(theirs.email),
            ],
          }),
        ],
        changes: { "50": { changes: [], newStartPageToken: "50" } },
        contents: { shared: `Plan ${shared}` },
      });
      await syncDrives();
      await syncDrives();
      const before = await finds(colleague.userId, shared);

      await admin.api.members.remove(owner.userId);
      const erased = await admin.api.members.erase(
        owner.userId,
        String(owner.person.name)
      );
      // The disconnect their erasure made drained, and the runs after it.
      await drainAuditOutboxes(env);
      await syncDrives();
      await syncDrives();
      const naming = await env.DB.prepare(
        `SELECT
          (SELECT count(*) FROM brain_sync_sources WHERE person_id = ?1 OR lower(account) = lower(?2))
          + (SELECT count(*) FROM brain_sync_items WHERE instr(lower(coalesce(change, '') || item_id || key || coalesce(part_of, '')), lower(?2)) > 0)
          AS count`
      )
        .bind(owner.userId, email)
        .first<{ count: number }>();

      expect({
        before,
        connect: erased.areas.find(({ area }) => area === "connect")?.state,
        after: await finds(colleague.userId, shared),
        held: await storesOf(connectionId),
        naming: naming?.count,
      }).toStrictEqual({
        before: true,
        connect: "complete",
        after: false,
        held: {},
        naming: 0,
      });
    }
  );

  it(
    "moves the native sync's rows of a person's own Drive onto connect's under their keys and stores, reads each file once more, and its first complete listing takes out what the Drive lost meanwhile, leaving OneDrive's native rows as they were",
    setUpTime,
    async () => {
      const [owner, colleague] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const theirs = await connectDrive(colleague);
      const markers = { kept: markerOf(), mine: markerOf(), old: markerOf() };
      const { connectionId, subject, email } = await connectDrive(owner);
      const shared = {
        permissions: [ownerPermission(email), readerPermission(theirs.email)],
      };
      const files = {
        kept: docFile("kept", email, shared),
        mine: docFile("mine", email),
        old: docFile("old", email, shared),
      };
      const contents = Object.fromEntries(
        Object.entries(markers).map(([id, marker]) => [id, `Memo ${marker}`])
      );
      await driveHolds(subject, {
        start: "60",
        owned: Object.values(files),
        changes: { "60": { changes: [], newStartPageToken: "60" } },
        contents,
      });
      await syncDrives();
      await syncDrives();
      const kept = await itemsOf(connectionId);

      // As the native sync kept them before the cut-over: the account's own
      // place, a kind, a cursor, a relist's catch-up and counters, each
      // file at Drive's own version; no page of connect's applied, and
      // connect holding no source of the declared sync. Beside them a
      // OneDrive's native row and item, at the same feed and place.
      const oneDrive = `onedrive-${connectionId}`;
      const { results: columns } = await env.DB.prepare(
        "SELECT name FROM pragma_table_info('brain_sync_sources')"
      ).all();
      const names = columns.map((row) => String(row.name));
      const asOneDrive: Record<string, string> = {
        connection_id: "?1",
        provider: "'microsoft'",
      };
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE brain_sync_sources SET place = 'own', kind = 'file', cursor = 'drive-cursor-1', provider = 'google', listing_open = 0, due_at = 0, relist_at = 0, added = 3, changed = 0, removed = 0, throttled = 1 WHERE connection_id = ? AND feed = 'drive'"
        ).bind(connectionId),
        env.DB.prepare(
          "UPDATE brain_sync_items SET place = 'own', marker = ? WHERE connection_id = ? AND feed = 'drive'"
        ).bind(await sha256Hex("1"), connectionId),
        env.DB.prepare(
          "DELETE FROM brain_sync_sequences WHERE connection_id = ? AND feed = 'drive'"
        ).bind(connectionId),
        env.DB.prepare(
          "INSERT INTO brain_sync_catch_ups (connection_id, feed, place, item_id) VALUES (?, 'drive', 'own', 'old')"
        ).bind(connectionId),
        env.DB.prepare(
          `INSERT INTO brain_sync_sources (${names.join(", ")}) SELECT ${names.map((name) => asOneDrive[name] ?? name).join(", ")} FROM brain_sync_sources WHERE connection_id = ?2 AND feed = 'drive'`
        ).bind(oneDrive, connectionId),
        env.DB.prepare(
          "INSERT INTO brain_sync_items (connection_id, feed, item_id, place, key, generation, store, listing) VALUES (?, 'drive', 'report', 'own', ?, 1, 'own', 1)"
        ).bind(oneDrive, `${oneDrive}/1/report`),
      ]);
      const oneDriveOf = async () => {
        const [sources, items] = await env.DB.batch([
          env.DB.prepare(
            "SELECT place, kind, cursor, provider, added, throttled FROM brain_sync_sources WHERE connection_id = ?"
          ).bind(oneDrive),
          env.DB.prepare(
            "SELECT item_id AS itemId, place, key FROM brain_sync_items WHERE connection_id = ?"
          ).bind(oneDrive),
        ]);
        return { sources: sources?.results, items: items?.results };
      };
      const oneDriveBefore = await oneDriveOf();
      await env.CONNECT.syncBrainSources({
        connections: [],
        syncs: [],
        dropped: [],
      });
      // The old file deleted from the Drive after the native sync last
      // read it.
      await driveHolds(subject, {
        start: "61",
        owned: [files.kept, files.mine],
        changes: { "61": { changes: [], newStartPageToken: "61" } },
        contents,
      });
      await cutOver();
      const [moved, catchUps] = await env.DB.batch([
        env.DB.prepare(
          "SELECT place, kind, cursor, due_at AS dueAt, relist_at AS relistAt, added, changed, removed, throttled, listing_open AS listingOpen FROM brain_sync_sources WHERE connection_id = ? AND feed = 'drive'"
        ).bind(connectionId),
        env.DB.prepare(
          "SELECT count(*) AS count FROM brain_sync_catch_ups WHERE connection_id = ?"
        ).bind(connectionId),
      ]);
      const movedItems = await itemsOf(connectionId);
      const oneDriveAfter = await oneDriveOf();
      // Out of the way of every other test's runs.
      await env.DB.batch([
        env.DB.prepare(
          "DELETE FROM brain_sync_sources WHERE connection_id = ?"
        ).bind(oneDrive),
        env.DB.prepare(
          "DELETE FROM brain_sync_items WHERE connection_id = ?"
        ).bind(oneDrive),
      ]);
      const readsBefore = await driveContentReads(subject);
      // The old file's next key, under which it is never added again.
      const oldKey = `${connectionId}/2/${await sha256Hex(JSON.stringify(["drive", "old"]))}`;
      await syncDrives();
      await syncDrives();
      const seen = async (personId: string) => ({
        kept: await finds(personId, markers.kept),
        mine: await finds(personId, markers.mine),
        old: await finds(personId, markers.old),
      });

      expect({
        moved: moved?.results,
        catchUps: catchUps?.results,
        movedItems,
        oneDrive: oneDriveAfter,
        items: await itemsOf(connectionId),
        contentReads: (await driveContentReads(subject)) - readsBefore,
        owner: await seen(owner.userId),
        colleague: await seen(colleague.userId),
      }).toStrictEqual({
        moved: [
          {
            place: "",
            kind: null,
            cursor: null,
            dueAt: 8_640_000_000_000_000,
            relistAt: 8_640_000_000_000_000,
            added: 0,
            changed: 0,
            removed: 0,
            throttled: 0,
            listingOpen: 0,
          },
        ],
        catchUps: [{ count: 0 }],
        movedItems: kept,
        oneDrive: oneDriveBefore,
        // The kept files under their keys, in their stores; the old one
        // out of the Brain.
        items: kept.map((row) =>
          row.itemId === "old"
            ? {
                ...row,
                key: oldKey,
                generation: 2,
                store: null,
              }
            : row
        ),
        contentReads: 2,
        owner: { kept: true, mine: true, old: false },
        colleague: { kept: true, mine: false, old: false },
      });
    }
  );
});
