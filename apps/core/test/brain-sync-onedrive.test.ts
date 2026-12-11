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
import { readSourceVersionAs, recallAs, workBrain } from "../src/brain-next.ts";
import { addsFailing } from "./brain-erasures-failing.ts";
import {
  budget,
  connectOneDrive,
  finds,
  idp,
  later,
  markerOf,
  oneDriveContentReads,
  oneDriveHolds,
  ownSourcesOnly,
  parkWorkerSources,
  setUpTime,
  startClockAgain,
  syncDrives,
  syncDrivesOn,
  syncDrivesStoppingAfterClaim,
  syncEvents,
} from "./brain-sync-world.ts";
import type { Person } from "./brain-sync-world.ts";
import { mockIdpWith } from "./idp.ts";
import { answeringProvider } from "./model-provider.ts";
import { noProducers } from "./no-producers.ts";
import type { OneDriveEntry, OneDriveWorld } from "./onedrive-sync-fake.ts";
import { signedInApi } from "./sign-in.ts";
import { connectDb, testBinding } from "./test-env.ts";

mockIdpWith(idp);

// A person's own OneDrive in the Brain, by the Microsoft 365 connector's
// declared sync of it, through the real connect and connector, with
// Microsoft Graph mocked at its host (test/onedrive-sync-fake.ts). Who may
// read a file comes from its permissions, its owner always among them:
// a file shared with anyone else goes to the company's store for exactly
// those readers, one only its owner may read, or whose readers Graph
// doesn't say whole, to its owner's own store. A file's version is its
// eTag and a digest of its readers, so a change of either is a new one,
// and its content is kept only at the version its page named. The ways
// it can go wrong come first: a file reaching someone it isn't shared
// with; one shared with a colleague kept from them; a file left in a
// store after its readers moved it to the other, or a copy left behind
// in either; old text reaching a reader added with an edit, or new text
// reaching one taken away; a held copy erased, or a file lost until its
// next edit, by a read at another version; an uncertain owner taken for a
// certain one; and the cut-over from the native sync losing, doubling or
// re-reading what it held.

/** The drive's owner alone, as an item's permissions name them. */
const ownerOnly = (owner: string): unknown[] => [
  { id: "o", roles: ["owner"], grantedToV2: { user: { id: owner } } },
];

/** The owner, and each of `readers` granted reading, as an item's permissions name them. */
const sharedWith = (owner: string, ...readers: string[]): unknown[] => [
  ...ownerOnly(owner),
  ...readers.map((id, at) => ({
    id: `r${at}`,
    roles: ["read"],
    grantedToV2: { user: { id } },
  })),
];

/** A file of `owner`'s drive, as its delta entry says it, at eTag `at`. */
const fileOf = (
  id: string,
  owner: string,
  at = 1,
  more: Record<string, unknown> = {}
): OneDriveEntry => ({
  id,
  name: `${id}.txt`,
  eTag: `"{${id}},${String(at)}"`,
  lastModifiedDateTime: "2026-11-10T09:00:00Z",
  file: { mimeType: "text/plain" },
  parentReference: { driveId: `b!${owner}`, id: "root-id" },
  lastModifiedBy: { user: { id: owner } },
  ...more,
});

/**
 * A drive whose listing names `entries`, its changes going on at `"1"`,
 * where nothing changes yet.
 */
const listing = (
  entries: OneDriveEntry[],
  permissions: Record<string, unknown[]>,
  contents: Record<string, string>
): OneDriveWorld => ({
  feed: { "": { entries, end: "1" }, "1": { entries: [], end: "1" } },
  latest: "1",
  permissions,
  contents,
});

/**
 * `world` with its feed's changes from `at` naming `entries`, then going
 * on at the token after, where nothing changes yet.
 */
const changing = (
  world: OneDriveWorld,
  at: number,
  entries: OneDriveEntry[],
  more: Partial<OneDriveWorld> = {}
): OneDriveWorld => ({
  ...world,
  feed: {
    ...world.feed,
    [String(at)]: { entries, end: String(at + 1) },
    [String(at + 1)]: { entries: [], end: String(at + 1) },
  },
  latest: String(at + 1),
  ...more,
});

/** The store each of `connectionId`'s OneDrive files is in, by file. */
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

/** What core keeps of `connectionId`'s OneDrive files, by file. */
const itemsOf = async (connectionId: string) => {
  const { results } = await env.DB.prepare(
    "SELECT item_id AS itemId, place, key, generation, store FROM brain_sync_items WHERE connection_id = ? AND feed = 'drive' ORDER BY item_id"
  )
    .bind(connectionId)
    .all();
  return results;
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

/** Whether `personId` recalls a memory naming `name`, as themselves. */
const remembers = async (personId: string, name: string): Promise<boolean> => {
  const { memories } = await recallAs(env, personId, {
    personal: true,
    question: name,
    budget,
  });
  return memories.some((memory) => JSON.stringify(memory).includes(name));
};

/** A file's text that names `name`, and a date a memory is drawn from. */
const textOf = (name: string): string =>
  `Mail from ${name}: we renew the contract next Friday.`;

/** The Brain's queue's clock across the file: only forward, as core's clock goes. */
const brainClock = { at: Date.now() };

/** A tick of the Brain's queue, as core's clock runs it: what it draws memories from drawn. */
const workTick = async (): Promise<void> => {
  brainClock.at = Math.max(brainClock.at + 60_000, Date.now());
  await workBrain(env, new Date(brainClock.at), noProducers);
};

/** What a model drawing memories answers: one memory of whichever of `names` the text names, none for other text. */
const extracting = async (names: readonly string[]) =>
  await answeringProvider((requests) => {
    const body = JSON.stringify(requests.at(-1)?.body);
    const name = names.find((each) => body.includes(each));
    return {
      text: body.includes("You check statements")
        ? JSON.stringify({ supported: [0] })
        : JSON.stringify(
            name === undefined
              ? { entities: [], memories: [] }
              : {
                  entities: [{ key: "c", kind: "customer", names: [name] }],
                  memories: [
                    {
                      about: "c",
                      attribute: "renewal_date",
                      date: { kind: "weekday", weekday: 5, weeks: 0 },
                      type: "fact",
                      statement: `${name} renews on Friday.`,
                      quote: "we renew the contract next Friday",
                    },
                  ],
                }
          ),
      inputTokens: 50,
      outputTokens: 20,
    };
  });

/** The text of each version of `connectionId`'s OneDrive file `itemId` that `personId` may read, earliest first. */
const versionsReadBy = async (
  personId: string,
  connectionId: string,
  itemId: string
): Promise<string[]> => {
  const row = z
    .object({ key: z.string(), version: z.number().nullable() })
    .parse(
      await env.DB.prepare(
        "SELECT key, version FROM brain_sync_items WHERE connection_id = ? AND feed = 'drive' AND item_id = ?"
      )
        .bind(connectionId, itemId)
        .first()
    );
  const reads = await Promise.all(
    Array.from(
      { length: row.version ?? 0 },
      async (_, at) =>
        await readSourceVersionAs(env, personId, {
          source: { producer: "sync", id: row.key },
          version: at + 1,
        })
    )
  );
  return reads.flatMap((read) => (read === null ? [] : [read.text]));
};

/** Has connect hand the pages it holds of `connectionId` again at once, past its wait after a failed take. */
const handAgain = async (connectionId: string): Promise<void> => {
  await connectDb()
    .prepare("UPDATE connector_events SET retry_at = 0 WHERE connection_id = ?")
    .bind(connectionId)
    .run();
};

/** Readers in the one order a file's readers are listed in: by their JSON. */
const byJson = (one: unknown, other: unknown): number =>
  JSON.stringify(one).localeCompare(JSON.stringify(other));

/**
 * A version as the native sync wrote it, of `file` at its first eTag: the
 * eTag, a space, the SHA-256 in hex of its readers as JSON.
 */
const nativeVersion = async (file: string, readers: unknown) =>
  `"{${file}},1" ${await sha256Hex(JSON.stringify(readers))}`;

/** The marker core keeps of an item at `version` (brain-sync.ts `markerOf`). */
const markerFor = async (version: string): Promise<string> =>
  await sha256Hex(version);

/** Runs core's migration that moves a person's own OneDrive onto connect's sync, as the tests applied it. */
const cutOver = async (): Promise<void> => {
  const migrations = z
    .array(z.object({ name: z.string(), queries: z.array(z.string()) }))
    .parse(testBinding("CORE_MIGRATIONS"));
  const moving =
    migrations.find(({ name }) => name.endsWith("_onedrive_cut_over.sql"))
      ?.queries ?? [];
  expect(moving.length).toBeGreaterThan(0);
  await env.DB.batch(moving.map((query) => env.DB.prepare(query)));
};

/** A person signed in, and their own OneDrive connected empty, proving their account. */
const colleagueOf = async (): Promise<{ person: Person; id: string }> => {
  const person = await signedInApi(idp, "user");
  const { subject } = await connectOneDrive(person);
  return { person, id: subject };
};

describe("a person's own OneDrive in the Brain", () => {
  beforeAll(parkWorkerSources, setUpTime.timeout);
  beforeEach(async () => {
    startClockAgain();
    await ownSourcesOnly();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it(
    "puts a file shared with one colleague where exactly its owner and that colleague find it, and one only its owner may read, or whose permissions Graph refuses, in its owner's own store",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const [colleague, outsider] = await Promise.all([
        colleagueOf(),
        colleagueOf(),
      ]);
      const [shared, mine, refused] = [markerOf(), markerOf(), markerOf()];
      const id = String(owner.person.oid);
      const { connectionId } = await connectOneDrive(owner, {
        ...listing(
          [fileOf("shared", id), fileOf("mine", id), fileOf("refused", id)],
          {
            shared: sharedWith(id, colleague.id),
            mine: ownerOnly(id),
            refused: sharedWith(id, colleague.id),
          },
          {
            shared: `Pricing review ${shared}`,
            mine: `Salary bands ${mine}`,
            refused: `Draft letter ${refused}`,
          }
        ),
        refused: ["refused"],
      });
      await syncDrives();
      await syncDrives();
      const seen = async (personId: string) => ({
        shared: await finds(personId, shared),
        mine: await finds(personId, mine),
        refused: await finds(personId, refused),
      });

      expect({
        stores: await storesOf(connectionId),
        owner: await seen(owner.userId),
        colleague: await seen(colleague.person.userId),
        outsider: await seen(outsider.person.userId),
        events: await syncEvents(connectionId),
      }).toStrictEqual({
        stores: { mine: "own", refused: "own", shared: "shared" },
        owner: { shared: true, mine: true, refused: true },
        colleague: { shared: true, mine: false, refused: false },
        outsider: { shared: false, mine: false, refused: false },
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
    "keeps a file shared with a group from everyone but its owner, though in the shared store, and one shared by a link for anyone or for the organisation in its owner's own store",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const colleague = await colleagueOf();
      const [grouped, anyone, organisation] = [
        markerOf(),
        markerOf(),
        markerOf(),
      ];
      const id = String(owner.person.oid);
      /** The owner, and `granted` reading. */
      const withGrant = (granted: Record<string, unknown>): unknown[] => [
        ...ownerOnly(id),
        { id: "g", roles: ["read"], ...granted },
      ];
      const { connectionId } = await connectOneDrive(
        owner,
        listing(
          [
            fileOf("grouped", id),
            fileOf("anyone", id),
            fileOf("organisation", id),
          ],
          {
            // A group the colleague may be in: core knows no group's members.
            grouped: withGrant({ grantedToV2: { group: { id: "team" } } }),
            anyone: withGrant({ link: { scope: "anonymous" } }),
            organisation: withGrant({ link: { scope: "organization" } }),
          },
          {
            grouped: `Team plan ${grouped}`,
            anyone: `Public flyer ${anyone}`,
            organisation: `Handbook ${organisation}`,
          }
        )
      );
      await syncDrives();
      await syncDrives();
      const seen = async (personId: string) => [
        await finds(personId, grouped),
        await finds(personId, anyone),
        await finds(personId, organisation),
      ];

      expect({
        stores: await storesOf(connectionId),
        owner: await seen(owner.userId),
        colleague: await seen(colleague.person.userId),
      }).toStrictEqual({
        stores: { anyone: "own", grouped: "shared", organisation: "own" },
        owner: [true, true, true],
        colleague: [false, false, false],
      });
    }
  );

  it(
    "takes the files of a folder un-shared from a colleague out of their reach within three reads of the drive, the feed naming the folder alone",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const colleague = await colleagueOf();
      const [plan, notes] = [markerOf(), markerOf()];
      const id = String(owner.person.oid);
      const team = (shared: Record<string, unknown>): OneDriveEntry => ({
        id: "team",
        name: "Team",
        eTag: '"{team},1"',
        folder: { childCount: 2 },
        shared,
        parentReference: { driveId: `b!${id}`, id: "root-id" },
      });
      const inTeam = { parentReference: { driveId: `b!${id}`, id: "team" } };
      const files = [
        fileOf("plan", id, 1, inTeam),
        fileOf("notes", id, 1, inTeam),
      ];
      const world = listing(
        [team({ scope: "users" }), ...files],
        {
          plan: sharedWith(id, colleague.id),
          notes: sharedWith(id, colleague.id),
        },
        { plan: `Plan ${plan}`, notes: `Notes ${notes}` }
      );
      const { connectionId } = await connectOneDrive(owner, world);
      await syncDrives();
      await syncDrives();
      const shared = await storesOf(connectionId);

      // The folder un-shared: the feed names it alone, with an empty
      // sharing facet; its files' permissions name their owner alone.
      await oneDriveHolds(
        id,
        changing(world, 1, [team({})], {
          permissions: { plan: ownerOnly(id), notes: ownerOnly(id) },
        })
      );
      /** A read of the drive, and where its files are after it. */
      const read = async () => {
        await syncDrives();
        return {
          stores: await storesOf(connectionId),
          colleague: await finds(colleague.person.userId, plan),
        };
      };
      const reads = [await read(), await read(), await read()];

      expect({
        shared,
        reads,
        owner: [
          await finds(owner.userId, plan),
          await finds(owner.userId, notes),
        ],
        colleague: await finds(colleague.person.userId, notes),
      }).toStrictEqual({
        shared: { notes: "shared", plan: "shared" },
        // The round naming the folder; the drive read again, every file's
        // readers with it; the round after.
        reads: [
          { stores: { notes: "shared", plan: "shared" }, colleague: true },
          { stores: { notes: "own", plan: "own" }, colleague: false },
          { stores: { notes: "own", plan: "own" }, colleague: false },
        ],
        owner: [true, true],
        colleague: false,
      });
    }
  );

  it(
    "takes nothing out of either store when a listing started again fails, nor when it ends having named nothing",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const colleague = await colleagueOf();
      const [shared, mine] = [markerOf(), markerOf()];
      const id = String(owner.person.oid);
      const world = listing(
        [fileOf("shared", id), fileOf("mine", id)],
        { shared: sharedWith(id, colleague.id), mine: ownerOnly(id) },
        { shared: `Board notes ${shared}`, mine: `Payslip ${mine}` }
      );
      const { connectionId } = await connectOneDrive(owner, world);
      await syncDrives();
      await syncDrives();
      const held = await itemsOf(connectionId);
      const seen = async () => ({
        items: await itemsOf(connectionId),
        owner: [
          await finds(owner.userId, shared),
          await finds(owner.userId, mine),
        ],
        colleague: await finds(colleague.person.userId, shared),
      });

      // Graph no longer knows the changes' token, and its listing from
      // the start fails too.
      await oneDriveHolds(id, { ...world, feed: {}, latest: "5" });
      await syncDrives();
      await syncDrives();
      const failed = await seen();
      // The listing answers nothing, as an outage can.
      await oneDriveHolds(id, {
        ...world,
        feed: { "": { entries: [], end: "5" }, "5": { entries: [], end: "5" } },
        latest: "5",
      });
      await syncDrives();
      await syncDrives();

      const kept = { items: held, owner: [true, true], colleague: true };
      expect({ failed, empty: await seen() }).toStrictEqual({
        failed: kept,
        empty: kept,
      });
    }
  );

  it(
    "adds a file deleted and restored at the same eTag to the shared store again, though the run that claimed it stopped before its text was added",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const colleague = await colleagueOf();
      const id = String(owner.person.oid);
      const plan = markerOf();
      const world = listing(
        [fileOf("plan", id)],
        { plan: sharedWith(id, colleague.id) },
        { plan: `Plan ${plan}` }
      );
      const { connectionId } = await connectOneDrive(owner, world);
      await syncDrives();
      await syncDrives();
      // Deleted, then restored as it was.
      const deleted = changing(world, 1, [{ id: "plan", deleted: {} }]);
      await oneDriveHolds(id, deleted);
      await syncDrives();
      const gone = await storesOf(connectionId);
      await oneDriveHolds(id, changing(deleted, 2, [fileOf("plan", id)]));
      await syncDrivesStoppingAfterClaim(connectionId);
      const claimed = {
        stores: await storesOf(connectionId),
        colleague: await finds(colleague.person.userId, plan),
      };
      await handAgain(connectionId);
      await syncDrives();

      expect({
        gone,
        claimed,
        stores: await storesOf(connectionId),
        owner: await finds(owner.userId, plan),
        colleague: await finds(colleague.person.userId, plan),
      }).toStrictEqual({
        gone: { plan: null },
        claimed: { stores: { plan: "shared" }, colleague: false },
        stores: { plan: "shared" },
        owner: true,
        colleague: true,
      });
    }
  );

  it(
    "moves a shared file to its owner's own store when connect no longer knows their account, and back once it does, at the same version, though the run that claimed each move stopped before its text was added or failed to add it",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const colleague = await colleagueOf();
      const id = String(owner.person.oid);
      const plan = markerOf();
      const world = listing(
        [fileOf("plan", id)],
        { plan: sharedWith(id, colleague.id) },
        { plan: `Plan ${plan}` }
      );
      const { connectionId } = await connectOneDrive(owner, world);
      await syncDrives();
      await syncDrives();
      const account = await connectDb()
        .prepare("SELECT account_id AS account FROM connections WHERE id = ?")
        .bind(connectionId)
        .first<{ account: string | null }>();
      let drive = world;
      /** Connect knowing the account as `known`, and the feed naming the file again from `at`, unchanged. */
      const knownAs = async (known: string | null, at: number) => {
        await connectDb()
          .prepare("UPDATE connections SET account_id = ? WHERE id = ?")
          .bind(known, connectionId)
          .run();
        drive = changing(drive, at, [fileOf("plan", id)]);
        await oneDriveHolds(id, drive);
      };
      const seen = async () => ({
        stores: await storesOf(connectionId),
        owner: await finds(owner.userId, plan),
        colleague: await finds(colleague.person.userId, plan),
      });

      // Connect no longer knows the account: the file goes to its owner's
      // own store, the run stopping once it named it there.
      await knownAs(null, 1);
      await syncDrivesStoppingAfterClaim(connectionId);
      await handAgain(connectionId);
      await syncDrives();
      const unknown = await seen();
      // Known again: back to the shared store, the add failing once.
      await knownAs(account?.account ?? null, 2);
      await syncDrivesOn(addsFailing());
      await handAgain(connectionId);
      await syncDrives();

      expect({ unknown, known: await seen() }).toStrictEqual({
        unknown: { stores: { plan: "own" }, owner: true, colleague: false },
        known: { stores: { plan: "shared" }, owner: true, colleague: true },
      });
    }
  );

  it(
    "puts every file of an owner whose account connect doesn't know in their own store alone, shared or not",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const colleague = await colleagueOf();
      const [shared, mine] = [markerOf(), markerOf()];
      const id = String(owner.person.oid);
      const { connectionId } = await connectOneDrive(
        owner,
        listing(
          [fileOf("shared", id), fileOf("mine", id)],
          { shared: sharedWith(id, colleague.id), mine: ownerOnly(id) },
          { shared: `Board notes ${shared}`, mine: `Payslip ${mine}` }
        )
      );
      // Connect holds no account for the connection: core can't tell the
      // owner among a file's readers.
      await connectDb()
        .prepare("UPDATE connections SET account_id = NULL WHERE id = ?")
        .bind(connectionId)
        .run();
      await syncDrives();
      await syncDrives();

      expect({
        stores: await storesOf(connectionId),
        owner: [
          await finds(owner.userId, shared),
          await finds(owner.userId, mine),
        ],
        colleague: [
          await finds(colleague.person.userId, shared),
          await finds(colleague.person.userId, mine),
        ],
      }).toStrictEqual({
        stores: { mine: "own", shared: "own" },
        owner: [true, true],
        colleague: [false, false],
      });
    }
  );

  it(
    "moves a file to its owner's own store when it is unshared and back when it is shared again, narrows one shared with fewer, takes a deleted one out, and leaves no copy behind in either store",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const [colleague, outsider] = await Promise.all([
        colleagueOf(),
        colleagueOf(),
      ]);
      const id = String(owner.person.oid);
      const markers = {
        narrowed: markerOf(),
        unshared: markerOf(),
        shared: markerOf(),
        deleted: markerOf(),
      };
      const contents = Object.fromEntries(
        Object.entries(markers).map(([file, marker]) => [
          file,
          `Memo ${marker}`,
        ])
      );
      const files = Object.keys(markers).map((file) => fileOf(file, id));
      const world = listing(
        files,
        {
          narrowed: sharedWith(id, colleague.id, outsider.id),
          unshared: sharedWith(id, colleague.id),
          shared: ownerOnly(id),
          deleted: sharedWith(id, colleague.id),
        },
        contents
      );
      const { connectionId } = await connectOneDrive(owner, world);
      await syncDrives();
      await syncDrives();
      const seen = async () => ({
        stores: await storesOf(connectionId),
        colleague: await finds(colleague.person.userId, markers.unshared),
        outsider: await finds(outsider.person.userId, markers.narrowed),
      });
      const before = await seen();

      // Sharing changes move no eTag: the readers alone differ.
      const moving = changing(
        world,
        1,
        [
          fileOf("narrowed", id),
          fileOf("unshared", id),
          fileOf("shared", id),
          { id: "deleted", deleted: { state: "deleted" } },
        ],
        {
          permissions: {
            narrowed: sharedWith(id, colleague.id),
            unshared: ownerOnly(id),
            shared: sharedWith(id, colleague.id),
          },
        }
      );
      await oneDriveHolds(String(owner.person.oid), moving);
      await syncDrives();
      const each = async (personId: string) =>
        Object.fromEntries(
          await Promise.all(
            Object.entries(markers).map(
              async ([file, marker]) =>
                [file, await copiesOf(personId, marker)] as const
            )
          )
        );
      const moved = {
        stores: await storesOf(connectionId),
        owner: await each(owner.userId),
        colleague: await each(colleague.person.userId),
        outsider: await each(outsider.person.userId),
      };

      // Shared again.
      await oneDriveHolds(
        id,
        changing(moving, 2, [fileOf("unshared", id)], {
          permissions: {
            ...moving.permissions,
            unshared: sharedWith(id, colleague.id),
          },
        })
      );
      await syncDrives();

      expect({
        before,
        moved,
        again: {
          stores: await storesOf(connectionId),
          owner: await copiesOf(owner.userId, markers.unshared),
          colleague: await copiesOf(colleague.person.userId, markers.unshared),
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
    "gives a colleague nothing of a file, text or memory, when it is shared with them in the same page as an edit whose content can't be read, and takes a file at once from one that page unshares it from",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const [kept, added] = await Promise.all([colleagueOf(), colleagueOf()]);
      const id = String(owner.person.oid);
      const name = `Acme${markerOf()}`;
      await extracting([name]);
      const markers = { grown: markerOf(), swapped: markerOf() };
      const contents = {
        grown: `${textOf(name)} ${markers.grown}`,
        swapped: `Memo ${markers.swapped}`,
      };
      const world = listing(
        [fileOf("grown", id), fileOf("swapped", id)],
        {
          grown: sharedWith(id, kept.id),
          swapped: sharedWith(id, kept.id),
        },
        contents
      );
      await connectOneDrive(owner, world);
      await syncDrives();
      await syncDrives();
      await workTick();
      const before = await remembers(kept.person.userId, name);

      // Each edited; one shared with one more, the other with someone
      // else instead; Graph failing every download.
      await oneDriveHolds(
        id,
        changing(world, 1, [fileOf("grown", id, 2), fileOf("swapped", id, 2)], {
          permissions: {
            grown: sharedWith(id, kept.id, added.id),
            swapped: sharedWith(id, added.id),
          },
          contentFailing: true,
        })
      );
      await syncDrives();
      await workTick();

      expect({
        before,
        added: {
          grown: await finds(added.person.userId, markers.grown),
          remembers: await remembers(added.person.userId, name),
          swapped: await finds(added.person.userId, markers.swapped),
        },
        kept: {
          grown: await finds(kept.person.userId, markers.grown),
          swapped: await finds(kept.person.userId, markers.swapped),
        },
      }).toStrictEqual({
        before: true,
        added: { grown: false, remembers: false, swapped: false },
        kept: { grown: true, swapped: false },
      });
    }
  );

  it(
    "gives a colleague a file is shared with in the same page as an edit its new text alone: no earlier version, and no memory drawn from one",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const [kept, added] = await Promise.all([colleagueOf(), colleagueOf()]);
      const id = String(owner.person.oid);
      const [before, after] = [`Acme${markerOf()}`, `Acme${markerOf()}`];
      await extracting([before, after]);
      const world = listing(
        [fileOf("plan", id)],
        { plan: sharedWith(id, kept.id) },
        { plan: textOf(before) }
      );
      const { connectionId } = await connectOneDrive(owner, world);
      await syncDrives();
      await syncDrives();
      await workTick();

      // The text that named the first customer taken out, and the file
      // shared with one more, in one page.
      await oneDriveHolds(
        id,
        changing(world, 1, [fileOf("plan", id, 2)], {
          permissions: { plan: sharedWith(id, kept.id, added.id) },
          contents: { plan: textOf(after) },
        })
      );
      await syncDrives();
      await workTick();
      const read = await versionsReadBy(
        added.person.userId,
        connectionId,
        "plan"
      );

      expect({
        versions: {
          before: read.some((text) => text.includes(before)),
          after: read.some((text) => text.includes(after)),
        },
        finds: {
          before: await finds(added.person.userId, before),
          after: await finds(added.person.userId, after),
        },
        remembers: {
          before: await remembers(added.person.userId, before),
          after: await remembers(added.person.userId, after),
        },
      }).toStrictEqual({
        versions: { before: false, after: true },
        finds: { before: false, after: true },
        remembers: { before: false, after: true },
      });
    }
  );

  it(
    "keeps what the Brain holds of a file that moved on since its page was read and stores no text of it for the readers that page named, nor of a new file, then takes each with its own readers from the change that moved it, while the rest of the page is stored",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const colleague = await colleagueOf();
      const id = String(owner.person.oid);
      const [first, unshared, memo, fresh] = [
        `Acme${markerOf()}`,
        `Acme${markerOf()}`,
        `Acme${markerOf()}`,
        `Acme${markerOf()}`,
      ];
      await extracting([first, unshared, memo, fresh]);
      const world = listing(
        [fileOf("plan", id), fileOf("memo", id)],
        {
          plan: sharedWith(id, colleague.id),
          memo: sharedWith(id, colleague.id),
        },
        { plan: textOf(first), memo: textOf(first) }
      );
      const { connectionId } = await connectOneDrive(owner, world);
      await syncDrives();
      await syncDrives();
      await workTick();

      // A page names both files edited, still shared with the colleague,
      // and a new one shared with them; before their content is read,
      // the plan and the new one are edited again.
      const paged = changing(
        world,
        1,
        [fileOf("plan", id, 2), fileOf("memo", id, 2), fileOf("fresh", id, 2)],
        {
          permissions: {
            plan: sharedWith(id, colleague.id),
            memo: sharedWith(id, colleague.id),
            fresh: sharedWith(id, colleague.id),
          },
          contents: {
            plan: textOf(unshared),
            memo: textOf(memo),
            fresh: textOf(fresh),
          },
        }
      );
      const movedOn = {
        ...paged,
        now: [fileOf("plan", id, 3), fileOf("fresh", id, 3)],
      };
      await oneDriveHolds(id, movedOn);
      await syncDrives();
      await workTick();
      const readAhead = await versionsReadBy(
        colleague.person.userId,
        connectionId,
        "plan"
      );
      const ahead = {
        versions: readAhead.some((text) => text.includes(unshared)),
        finds: await finds(colleague.person.userId, unshared),
        remembers: await remembers(colleague.person.userId, unshared),
        memo: await finds(colleague.person.userId, memo),
        fresh: await finds(owner.userId, fresh),
        // What the Brain held of the plan, for the readers the page named.
        held: {
          owner: await finds(owner.userId, first),
          colleague: await finds(colleague.person.userId, first),
          remembers: await remembers(colleague.person.userId, first),
        },
      };

      // The changes that moved them come in the feed's next page, and
      // with them the plan's sharing with the colleague taken away.
      await oneDriveHolds(
        id,
        changing(paged, 2, [fileOf("plan", id, 3), fileOf("fresh", id, 3)], {
          permissions: { ...paged.permissions, plan: ownerOnly(id) },
        })
      );
      await syncDrives();
      await workTick();
      const readAfter = await versionsReadBy(
        colleague.person.userId,
        connectionId,
        "plan"
      );

      expect({
        ahead,
        stores: await storesOf(connectionId),
        owner: await finds(owner.userId, unshared),
        colleague: {
          versions: readAfter.some((text) => text.includes(unshared)),
          finds: await finds(colleague.person.userId, unshared),
          remembers: await remembers(colleague.person.userId, unshared),
          first: await finds(colleague.person.userId, first),
          fresh: await finds(colleague.person.userId, fresh),
        },
      }).toStrictEqual({
        ahead: {
          versions: false,
          finds: false,
          remembers: false,
          memo: true,
          fresh: false,
          held: { owner: true, colleague: true, remembers: true },
        },
        stores: { fresh: "shared", memo: "shared", plan: "own" },
        owner: true,
        colleague: {
          versions: false,
          finds: false,
          remembers: false,
          first: false,
          fresh: true,
        },
      });
    }
  );

  it(
    "erases nothing and loses nothing of a file Graph answers at the eTag before the page's, then at the page's once its bytes came, and takes each, held or new, when the page is read again",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const colleague = await colleagueOf();
      const id = String(owner.person.oid);
      const [first, edited, fresh] = [markerOf(), markerOf(), markerOf()];
      const world = listing(
        [fileOf("plan", id)],
        { plan: sharedWith(id, colleague.id) },
        { plan: `Plan ${first}` }
      );
      const { connectionId } = await connectOneDrive(owner, world);
      await syncDrives();
      await syncDrives();

      // The plan edited and a file added; Graph's item answers the eTag
      // before, then the page's once the bytes came.
      const changed = changing(
        world,
        1,
        [fileOf("plan", id, 2), fileOf("fresh", id, 2)],
        {
          permissions: {
            plan: sharedWith(id, colleague.id),
            fresh: sharedWith(id, colleague.id),
          },
          contents: { plan: `Plan ${edited}`, fresh: `Brief ${fresh}` },
        }
      );
      await oneDriveHolds(id, {
        ...changed,
        answers: {
          plan: [fileOf("plan", id, 1), fileOf("plan", id, 2)],
          fresh: [fileOf("fresh", id, 1), fileOf("fresh", id, 2)],
        },
      });
      await syncDrives();
      const moving = {
        first: await finds(colleague.person.userId, first),
        edited: await finds(colleague.person.userId, edited),
        fresh: await finds(colleague.person.userId, fresh),
      };

      // Connect hands the page again once its wait after a failed take is
      // over, with no edit since.
      await handAgain(connectionId);
      await syncDrives();

      expect({
        moving,
        first: await finds(colleague.person.userId, first),
        edited: await finds(colleague.person.userId, edited),
        fresh: await finds(colleague.person.userId, fresh),
      }).toStrictEqual({
        moving: { first: true, edited: false, fresh: false },
        first: false,
        edited: true,
        fresh: true,
      });
    }
  );

  it(
    "withholds a file Graph answers at an eTag neither its page's nor the one the Brain holds, erasing nothing, and takes it when the next page names it, unchanged as the daily relist would",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const colleague = await colleagueOf();
      const id = String(owner.person.oid);
      const [first, edited, fresh] = [markerOf(), markerOf(), markerOf()];
      const world = listing(
        [fileOf("plan", id)],
        { plan: sharedWith(id, colleague.id) },
        { plan: `Plan ${first}` }
      );
      const { connectionId } = await connectOneDrive(owner, world);
      await syncDrives();
      await syncDrives();
      const held = await itemsOf(connectionId);

      // The plan edited, and edited again before the page naming it is
      // read; a file added, which Graph's item still answers at the eTag
      // before the page's. Behind its own feed, or past it: Graph's eTags
      // have no order to tell.
      const changed = changing(
        world,
        1,
        [fileOf("plan", id, 2), fileOf("fresh", id, 2)],
        {
          permissions: {
            plan: sharedWith(id, colleague.id),
            fresh: sharedWith(id, colleague.id),
          },
          contents: { plan: `Plan ${edited}`, fresh: `Brief ${fresh}` },
        }
      );
      await oneDriveHolds(id, {
        ...changed,
        answers: {
          plan: [fileOf("plan", id, 3), fileOf("plan", id, 3)],
          fresh: [fileOf("fresh", id, 1), fileOf("fresh", id, 1)],
        },
      });
      await syncDrives();
      const lagging = {
        items: await itemsOf(connectionId),
        first: await finds(colleague.person.userId, first),
        edited: await finds(colleague.person.userId, edited),
        fresh: await finds(colleague.person.userId, fresh),
      };

      // Graph caught up: the feed names the plan's second edit, and the
      // new file again, unchanged.
      await oneDriveHolds(
        id,
        changing(
          changed,
          2,
          [fileOf("plan", id, 3), fileOf("fresh", id, 2)],
          {}
        )
      );
      await syncDrives();

      expect({
        lagging,
        first: await finds(colleague.person.userId, first),
        edited: await finds(colleague.person.userId, edited),
        fresh: await finds(colleague.person.userId, fresh),
      }).toStrictEqual({
        lagging: { items: held, first: true, edited: false, fresh: false },
        first: false,
        edited: true,
        fresh: true,
      });
    }
  );

  it(
    "reads a page again where Graph answers a file at the version the Brain holds on both of its reads, and takes the page's text once Graph catches up, with no edit since",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const colleague = await colleagueOf();
      const id = String(owner.person.oid);
      const [first, edited] = [markerOf(), markerOf()];
      const world = listing(
        [fileOf("plan", id)],
        { plan: sharedWith(id, colleague.id) },
        { plan: `Plan ${first}` }
      );
      const { connectionId } = await connectOneDrive(owner, world);
      await syncDrives();
      await syncDrives();

      // The plan edited; Graph's item still answers the eTag the Brain
      // holds, before its bytes and after them.
      await oneDriveHolds(id, {
        ...changing(world, 1, [fileOf("plan", id, 2)], {
          contents: { plan: `Plan ${edited}` },
        }),
        answers: { plan: [fileOf("plan", id, 1), fileOf("plan", id, 1)] },
      });
      await syncDrives();
      const lagging = {
        first: await finds(colleague.person.userId, first),
        edited: await finds(colleague.person.userId, edited),
      };

      // Connect hands the page again once its wait after a failed take is
      // over; Graph answers the page's eTag from then on.
      await handAgain(connectionId);
      await syncDrives();

      expect({
        lagging,
        first: await finds(colleague.person.userId, first),
        edited: await finds(colleague.person.userId, edited),
      }).toStrictEqual({
        lagging: { first: true, edited: false },
        first: false,
        edited: true,
      });
    }
  );

  it(
    "reads a page again where Graph answers a file un-shared from a colleague with the readers the Brain holds, keeping it from the colleague meanwhile, and takes it to its owner's own store once Graph catches up",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const colleague = await colleagueOf();
      const id = String(owner.person.oid);
      const plan = markerOf();
      const world = listing(
        [fileOf("plan", id)],
        { plan: sharedWith(id, colleague.id) },
        { plan: `Plan ${plan}` }
      );
      const { connectionId } = await connectOneDrive(owner, world);
      await syncDrives();
      await syncDrives();
      const shared = await storesOf(connectionId);

      // The plan un-shared, as its page reads its sharing; Graph's
      // permissions still name the colleague when its content is read,
      // and when it is read again, at the eTag the Brain holds: the
      // version the Brain holds.
      await oneDriveHolds(id, {
        ...changing(world, 1, [fileOf("plan", id)], {
          permissions: { plan: ownerOnly(id) },
        }),
        permissionAnswers: {
          plan: [
            ownerOnly(id),
            sharedWith(id, colleague.id),
            sharedWith(id, colleague.id),
          ],
        },
      });
      /** A read of the page while Graph lags, connect handing it again after. */
      const lagged = async () => {
        await syncDrives();
        await workTick();
        const seen = {
          stores: await storesOf(connectionId),
          colleague: await finds(colleague.person.userId, plan),
        };
        await handAgain(connectionId);
        return seen;
      };
      const lagging = [await lagged(), await lagged()];

      // Graph answers the un-share.
      await syncDrives();

      expect({
        shared,
        lagging,
        stores: await storesOf(connectionId),
        owner: await finds(owner.userId, plan),
        colleague: await finds(colleague.person.userId, plan),
      }).toStrictEqual({
        shared: { plan: "shared" },
        lagging: [
          { stores: { plan: null }, colleague: false },
          { stores: { plan: null }, colleague: false },
        ],
        stores: { plan: "own" },
        owner: true,
        colleague: false,
      });
    }
  );

  it(
    "stores none of an edit for a colleague its page shared the file with if it was un-shared from them while its bytes came, its eTag the same, and takes the edit to its owner's own store when the feed names the un-share",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const colleague = await colleagueOf();
      const id = String(owner.person.oid);
      const [first, edited] = [markerOf(), markerOf()];
      const world = listing(
        [fileOf("plan", id)],
        { plan: ownerOnly(id) },
        { plan: `Plan ${first}` }
      );
      const { connectionId } = await connectOneDrive(owner, world);
      await syncDrives();
      await syncDrives();

      // The plan edited and shared with the colleague, as its page reads
      // its sharing; un-shared again before the content read reads it,
      // which changes no eTag.
      const changed = changing(world, 1, [fileOf("plan", id, 2)], {
        contents: { plan: `Plan ${edited}` },
      });
      await oneDriveHolds(id, {
        ...changed,
        permissionAnswers: { plan: [sharedWith(id, colleague.id)] },
      });
      await syncDrives();
      await workTick();
      const read = await versionsReadBy(
        colleague.person.userId,
        connectionId,
        "plan"
      );
      const ahead = {
        versions: read.some((text) => text.includes(edited)),
        edited: await finds(colleague.person.userId, edited),
        held: await finds(owner.userId, first),
      };

      // The feed names the un-share.
      await oneDriveHolds(
        id,
        changing(changed, 2, [fileOf("plan", id, 2)], {})
      );
      await syncDrives();

      expect({
        ahead,
        stores: await storesOf(connectionId),
        owner: await finds(owner.userId, edited),
        colleague: await finds(colleague.person.userId, edited),
      }).toStrictEqual({
        ahead: { versions: false, edited: false, held: true },
        stores: { plan: "own" },
        owner: true,
        colleague: false,
      });
    }
  );

  it(
    "stops holding its source back for a file Graph keeps answering as changed while its bytes come, applies the next page, and takes the file when the feed names it again once Graph holds still",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const colleague = await colleagueOf();
      const id = String(owner.person.oid);
      const [first, edited, other] = [markerOf(), markerOf(), markerOf()];
      const world = listing(
        [fileOf("plan", id), fileOf("other", id)],
        {
          plan: sharedWith(id, colleague.id),
          other: sharedWith(id, colleague.id),
        },
        { plan: `Plan ${first}`, other: `Notes ${other}` }
      );
      const { connectionId } = await connectOneDrive(owner, world);
      await syncDrives();
      await syncDrives();

      // The plan edited, Graph's item moving while each read's bytes come;
      // the next page un-shares the other file.
      const edit = changing(world, 1, [fileOf("plan", id, 2)], {
        contents: { plan: `Plan ${edited}`, other: `Notes ${other}` },
      });
      const unshare = changing(edit, 2, [fileOf("other", id)], {
        permissions: {
          plan: sharedWith(id, colleague.id),
          other: ownerOnly(id),
        },
      });
      const stuck = [fileOf("plan", id, 1), fileOf("plan", id, 2)];
      await oneDriveHolds(id, {
        ...unshare,
        answers: { plan: [...stuck, ...stuck] },
      });
      await syncDrives();
      const held = {
        first: await finds(colleague.person.userId, first),
        other: await finds(colleague.person.userId, other),
      };

      // Past the wait, connect handing the page again: it goes on without
      // the plan, and the next page is read and applied.
      later(31 * 60_000);
      await handAgain(connectionId);
      await syncDrives();
      await syncDrives();
      const goneOn = {
        first: await finds(colleague.person.userId, first),
        edited: await finds(colleague.person.userId, edited),
        other: await finds(colleague.person.userId, other),
      };

      // Graph holds still; the feed names the plan again, unchanged, as
      // the daily relist would.
      await oneDriveHolds(
        id,
        changing(unshare, 3, [fileOf("plan", id, 2)], {})
      );
      await syncDrives();

      expect({
        held,
        goneOn,
        edited: await finds(colleague.person.userId, edited),
      }).toStrictEqual({
        held: { first: true, other: true },
        goneOn: { first: true, edited: false, other: false },
        edited: true,
      });
    }
  );

  it(
    "erases every file a person's own OneDrive brought once they disconnect it, from their own store and the shared one",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const colleague = await colleagueOf();
      const id = String(owner.person.oid);
      const [mine, shared] = [markerOf(), markerOf()];
      const { connectionId } = await connectOneDrive(
        owner,
        listing(
          [fileOf("mine", id), fileOf("shared", id)],
          { mine: ownerOnly(id), shared: sharedWith(id, colleague.id) },
          { mine: `Notes ${mine}`, shared: `Guide ${shared}` }
        )
      );
      await syncDrives();
      await syncDrives();
      const before = [
        await finds(owner.userId, mine),
        await finds(colleague.person.userId, shared),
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
          await finds(colleague.person.userId, shared),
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
    "erases what a person's own OneDrive shared with colleagues once the person is erased, and keeps nothing that names them",
    setUpTime,
    async () => {
      const [admin, owner] = await Promise.all([
        signedInApi(idp, "admin"),
        signedInApi(idp, "user"),
      ]);
      const colleague = await colleagueOf();
      const id = String(owner.person.oid);
      const shared = markerOf();
      const { connectionId } = await connectOneDrive(
        owner,
        listing(
          [fileOf("shared", id)],
          { shared: sharedWith(id, colleague.id) },
          { shared: `Plan ${shared}` }
        )
      );
      await syncDrives();
      await syncDrives();
      const before = await finds(colleague.person.userId, shared);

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
        .bind(owner.userId, id)
        .first<{ count: number }>();

      expect({
        before,
        connect: erased.areas.find(({ area }) => area === "connect")?.state,
        after: await finds(colleague.person.userId, shared),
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
    "moves the native sync's rows of a person's own OneDrive onto connect's under their keys and stores, holds each at the version the native sync read and reads again only one changed since, and its first complete listing takes out what the drive lost meanwhile, leaving other providers' rows as they were",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const colleague = await colleagueOf();
      const id = String(owner.person.oid);
      const markers = { kept: markerOf(), mine: markerOf(), old: markerOf() };
      const contents = Object.fromEntries(
        Object.entries(markers).map(([file, marker]) => [
          file,
          `Memo ${marker}`,
        ])
      );
      const permissions = {
        kept: sharedWith(id, colleague.id),
        mine: ownerOnly(id),
        old: sharedWith(id, colleague.id),
      };
      const { connectionId, subject } = await connectOneDrive(
        owner,
        listing(
          [fileOf("kept", id), fileOf("mine", id), fileOf("old", id)],
          permissions,
          contents
        )
      );
      await syncDrives();
      await syncDrives();
      const kept = await itemsOf(connectionId);

      // Each file at the version the native sync wrote for it (its source
      // deleted with this cut-over).
      const me = { kind: "account", id };
      const them = { kind: "account", id: colleague.id };
      const versions = {
        kept: await nativeVersion("kept", [me, them].toSorted(byJson)),
        mine: await nativeVersion("mine", [me]),
        old: await nativeVersion("old", [me, them].toSorted(byJson)),
      };
      // As the native sync kept them before the cut-over: the account's own
      // place, a kind, a cursor, a relist's catch-up and counters, each
      // file at its native version; no page of connect's applied, and
      // connect holding no source of the declared sync. Beside them a
      // Google row and item at the same feed and place, which stay.
      const nativeMarkers = await Promise.all(
        Object.entries(versions).map(
          async ([file, version]) => [file, await markerFor(version)] as const
        )
      );
      const google = `google-${connectionId}`;
      const { results: columns } = await env.DB.prepare(
        "SELECT name FROM pragma_table_info('brain_sync_sources')"
      ).all();
      const names = columns.map((row) => String(row.name));
      const asGoogle: Record<string, string> = {
        connection_id: "?1",
        provider: "'google'",
      };
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE brain_sync_sources SET place = 'own', kind = 'file', cursor = 'onedrive-cursor-1', provider = 'microsoft', listing_open = 0, due_at = 0, relist_at = 0, added = 3, changed = 0, removed = 0, throttled = 1 WHERE connection_id = ? AND feed = 'drive'"
        ).bind(connectionId),
        ...nativeMarkers.map(([file, marker]) =>
          env.DB.prepare(
            "UPDATE brain_sync_items SET place = 'own', marker = ?1 WHERE connection_id = ?2 AND feed = 'drive' AND item_id = ?3"
          ).bind(marker, connectionId, file)
        ),
        env.DB.prepare(
          "DELETE FROM brain_sync_sequences WHERE connection_id = ? AND feed = 'drive'"
        ).bind(connectionId),
        env.DB.prepare(
          "INSERT INTO brain_sync_catch_ups (connection_id, feed, place, item_id) VALUES (?, 'drive', 'own', 'old')"
        ).bind(connectionId),
        env.DB.prepare(
          `INSERT INTO brain_sync_sources (${names.join(", ")}) SELECT ${names.map((name) => asGoogle[name] ?? name).join(", ")} FROM brain_sync_sources WHERE connection_id = ?2 AND feed = 'drive'`
        ).bind(google, connectionId),
        env.DB.prepare(
          "INSERT INTO brain_sync_items (connection_id, feed, item_id, place, key, generation, store, listing) VALUES (?, 'drive', 'report', 'own', ?, 1, 'own', 1)"
        ).bind(google, `${google}/1/report`),
      ]);
      const googleOf = async () => {
        const [sources, items] = await env.DB.batch([
          env.DB.prepare(
            "SELECT place, kind, cursor, provider, added, throttled FROM brain_sync_sources WHERE connection_id = ?"
          ).bind(google),
          env.DB.prepare(
            "SELECT item_id AS itemId, place, key FROM brain_sync_items WHERE connection_id = ?"
          ).bind(google),
        ]);
        return { sources: sources?.results, items: items?.results };
      };
      const googleBefore = await googleOf();
      await env.CONNECT.syncBrainSources({
        connections: [],
        syncs: [],
        dropped: [],
      });
      // The old file deleted from the drive after the native sync last
      // read it, and the owner's own one edited.
      await oneDriveHolds(
        subject,
        listing(
          [fileOf("kept", id), fileOf("mine", id, 2)],
          permissions,
          contents
        )
      );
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
      const googleAfter = await googleOf();
      // Out of the way of every other test's runs.
      await env.DB.batch([
        env.DB.prepare(
          "DELETE FROM brain_sync_sources WHERE connection_id = ?"
        ).bind(google),
        env.DB.prepare(
          "DELETE FROM brain_sync_items WHERE connection_id = ?"
        ).bind(google),
      ]);
      const readsBefore = await oneDriveContentReads(subject);
      // The old file's next key, under which it is never added again.
      const oldKey = `${connectionId}/2/${await sha256Hex(JSON.stringify(["drive", "old"]))}`;
      await syncDrives();
      await syncDrives();
      const { results: markersAfter } = await env.DB.prepare(
        "SELECT item_id AS itemId, marker FROM brain_sync_items WHERE connection_id = ? AND feed = 'drive' ORDER BY item_id"
      )
        .bind(connectionId)
        .all();
      const seen = async (personId: string) => ({
        kept: await finds(personId, markers.kept),
        mine: await finds(personId, markers.mine),
        old: await finds(personId, markers.old),
      });

      expect({
        moved: moved?.results,
        catchUps: catchUps?.results,
        movedItems,
        google: googleAfter,
        items: await itemsOf(connectionId),
        contentReads: (await oneDriveContentReads(subject)) - readsBefore,
        markers: markersAfter,
        owner: await seen(owner.userId),
        colleague: await seen(colleague.person.userId),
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
        google: googleBefore,
        // The kept files under their keys, in their stores; the old one
        // out of the Brain.
        items: kept.map((row) =>
          row.itemId === "old"
            ? { ...row, key: oldKey, generation: 2, store: null }
            : row
        ),
        // Only the file edited since the native sync read it.
        contentReads: 1,
        markers: [
          { itemId: "kept", marker: await markerFor(versions.kept) },
          {
            itemId: "mine",
            marker: await markerFor(
              `"{mine},2" ${await sha256Hex(JSON.stringify([me]))}`
            ),
          },
          // Out of the Brain, its row keeps the version it last held
          // (brain-sync.ts `leave`), in no store.
          { itemId: "old", marker: await markerFor(versions.old) },
        ],
        owner: { kept: true, mine: true, old: false },
        colleague: { kept: true, mine: false, old: false },
      });
    }
  );
});
