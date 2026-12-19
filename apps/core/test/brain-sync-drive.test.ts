import { sha256Hex } from "@grasp-os/shared/encoding";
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

import { drainAuditOutboxes } from "../src/audit-drains.ts";
import { readSourceVersionAs, recallAs, workBrain } from "../src/brain.ts";
import {
  budget,
  connectDrive,
  docFile,
  driveContentReads,
  driveHolds,
  finds,
  idp,
  markerOf,
  clockAt,
  later,
  ownSourcesOnly,
  queuedSpeaker,
  setUpTime,
  syncAt,
  syncDrives,
  syncEvents,
} from "./brain-sync-world.ts";
import { mockIdpWith } from "./idp.ts";
import { answeringProvider } from "./model-provider.ts";
import { noProducers } from "./no-producers.ts";
import { googlePerson, signedIn, signedInApi, whoami } from "./sign-in.ts";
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

/** A file's text that names `name`, and a date a memory is drawn from. */
const textOf = (name: string): string =>
  `Mail from ${name}: we renew the contract next Friday.`;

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

/** Whether `personId` recalls a memory naming `name`, as themselves. */
const remembers = async (personId: string, name: string): Promise<boolean> => {
  const { memories } = await recallAs(env, personId, {
    personal: true,
    question: name,
    budget,
  });
  return memories.some((memory) => JSON.stringify(memory).includes(name));
};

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

/** The text of each version of `connectionId`'s Drive file `itemId` that `personId` may read, earliest first. */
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

/** Sets what connect holds as the address Google last confirmed for `connectionId`'s account. */
const confirmedAs = async (
  connectionId: string,
  address: string | null
): Promise<void> => {
  await connectDb()
    .prepare(
      "UPDATE connections SET verified_email = ?1, verified_email_at = CASE WHEN ?1 IS NULL THEN NULL ELSE ?2 END WHERE id = ?3"
    )
    .bind(address, Date.now(), connectionId)
    .run();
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

const googleEditor = async () => {
  const claims = googlePerson();
  const { userId } = await whoami(await signedIn(idp, "google", claims));
  return { userId, address: String(claims.email) };
};

describe("a person's own Google Drive in the Brain", () => {
  beforeEach(ownSourcesOnly);
  afterEach(() => {
    vi.useRealTimers();
  });

  it(
    "uses only an active editor with a current Google sign-in in this Workspace",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const { connectionId, subject, email } = await connectDrive(owner);
      const [active, stale, suspended, moved, external, ambiguous, second] =
        await Promise.all([
          googleEditor(),
          googleEditor(),
          googleEditor(),
          googleEditor(),
          googleEditor(),
          googleEditor(),
          googleEditor(),
        ]);
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE accounts SET verified_email = ? WHERE user_id = ?"
        ).bind(ambiguous.address, second.userId),
        env.DB.prepare(
          "UPDATE accounts SET verified_email = 'editor@external.test' WHERE user_id = ?"
        ).bind(external.userId),
        env.DB.prepare(
          "UPDATE accounts SET verified_email_at = 0 WHERE user_id = ?"
        ).bind(stale.userId),
        env.DB.prepare("UPDATE users SET banned = 1 WHERE id = ?").bind(
          suspended.userId
        ),
        env.DB.prepare(
          "UPDATE accounts SET verified_tenant = 'elsewhere.test' WHERE user_id = ?"
        ).bind(moved.userId),
      ]);
      const editors = {
        active,
        stale,
        suspended,
        moved,
        external: { address: "editor@external.test" },
        ambiguous,
      };
      await driveHolds(subject, {
        start: "10",
        owned: Object.entries(editors).map(([id, person]) =>
          docFile(id, email, {
            lastModifyingUser: { emailAddress: person.address },
          })
        ),
        changes: { "10": { changes: [], newStartPageToken: "10" } },
        contents: Object.fromEntries(
          Object.keys(editors).map((id) => [id, markerOf()])
        ),
      });
      await syncDrives();
      await syncDrives();
      const speakers = await Promise.all(
        Object.keys(editors).map(
          async (id) =>
            await queuedSpeaker(
              `${connectionId}/1/${await sha256Hex(JSON.stringify(["drive", id]))}`,
              owner.userId
            )
        )
      );
      expect(speakers).toStrictEqual([
        { kind: "internal", person: active.userId },
        { kind: "outside" },
        { kind: "outside" },
        { kind: "outside" },
        { kind: "outside" },
        { kind: "outside" },
      ]);
    }
  );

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
    "draws what a file says for a colleague it is shared with at the same version as for its first readers, and draws nothing again when it is shared with fewer",
    setUpTime,
    async () => {
      const [owner, first, second] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const firsts = await connectDrive(first);
      const seconds = await connectDrive(second);
      const { subject, email } = await connectDrive(owner);
      const name = `Acme${markerOf()}`;
      const text = `Mail from ${name}: we renew the contract next Friday.`;
      const provider = await answeringProvider((requests) => {
        const body = JSON.stringify(requests.at(-1)?.body);
        return {
          text: body.includes("You check statements")
            ? JSON.stringify({ supported: [0] })
            : JSON.stringify({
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
              }),
          inputTokens: 50,
          outputTokens: 20,
        };
      });
      /** How many of the model's requests drew from the file. */
      const drawsOfFile = () =>
        provider.requests.filter(({ body }) =>
          JSON.stringify(body).includes("we renew the contract next Friday")
        ).length;
      const sharedWith = (...addresses: string[]) => ({
        permissions: [
          ownerPermission(email),
          ...addresses.map((address) => readerPermission(address)),
        ],
      });
      const file = docFile("renewal", email, sharedWith(firsts.email));
      await driveHolds(subject, {
        start: "70",
        owned: [file],
        changes: { "70": { changes: [], newStartPageToken: "70" } },
        contents: { renewal: text },
      });
      await syncDrives();
      await syncDrives();
      await workTick();
      const drawn = {
        first: await remembers(first.userId, name),
        second: await remembers(second.userId, name),
      };

      // Shared with one more at the same version: the readers alone differ.
      await driveHolds(subject, {
        start: "70",
        owned: [],
        changes: {
          "70": {
            changes: [
              changed({ ...file, ...sharedWith(firsts.email, seconds.email) }),
            ],
            newStartPageToken: "71",
          },
          "71": { changes: [], newStartPageToken: "71" },
        },
        contents: { renewal: text },
      });
      await syncDrives();
      await workTick();
      const widened = {
        first: await remembers(first.userId, name),
        second: await remembers(second.userId, name),
        text: await finds(second.userId, name),
      };
      const drawsWidened = drawsOfFile();

      // Then with fewer: the first colleague loses it, nothing is drawn.
      await driveHolds(subject, {
        start: "71",
        owned: [],
        changes: {
          "71": {
            changes: [changed({ ...file, ...sharedWith(seconds.email) })],
            newStartPageToken: "72",
          },
          "72": { changes: [], newStartPageToken: "72" },
        },
        contents: { renewal: text },
      });
      await syncDrives();
      await workTick();

      expect({
        drawn,
        widened,
        narrowed: {
          first: await remembers(first.userId, name),
          second: await remembers(second.userId, name),
          draws: drawsOfFile() - drawsWidened,
        },
      }).toStrictEqual({
        drawn: { first: true, second: false },
        widened: { first: true, second: true, text: true },
        narrowed: { first: false, second: true, draws: 0 },
      });
    }
  );

  it(
    "gives a colleague nothing of a file, text or memory, when it is shared with them in the same page as an edit whose content can't be read, and takes a file at once from one that page unshares it from",
    setUpTime,
    async () => {
      const [owner, kept, added] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const keeps = await connectDrive(kept);
      const adds = await connectDrive(added);
      const { subject, email } = await connectDrive(owner);
      const name = `Acme${markerOf()}`;
      await extracting([name]);
      const markers = { grown: markerOf(), swapped: markerOf() };
      const sharedWith = (...addresses: string[]) => ({
        permissions: [
          ownerPermission(email),
          ...addresses.map((address) => readerPermission(address)),
        ],
      });
      const files = {
        grown: docFile("grown", email, sharedWith(keeps.email)),
        swapped: docFile("swapped", email, sharedWith(keeps.email)),
      };
      const contents = {
        grown: `Mail from ${name}: we renew the contract next Friday. ${markers.grown}`,
        swapped: `Memo ${markers.swapped}`,
      };
      await driveHolds(subject, {
        start: "100",
        owned: Object.values(files),
        changes: { "100": { changes: [], newStartPageToken: "100" } },
        contents,
      });
      await syncDrives();
      await syncDrives();
      await workTick();
      const before = await remembers(kept.userId, name);

      // Each edited; one shared with one more, the other with someone
      // else instead; Drive failing every read of a file's content.
      const edited = { version: "2", modifiedTime: "2026-11-11T09:00:00.000Z" };
      await driveHolds(subject, {
        start: "100",
        owned: [],
        changes: {
          "100": {
            changes: [
              changed({
                ...files.grown,
                ...edited,
                ...sharedWith(keeps.email, adds.email),
              }),
              changed({
                ...files.swapped,
                ...edited,
                ...sharedWith(adds.email),
              }),
            ],
            newStartPageToken: "101",
          },
          "101": { changes: [], newStartPageToken: "101" },
        },
        contents,
        contentFailing: true,
      });
      await syncDrives();
      await workTick();

      expect({
        before,
        added: {
          grown: await finds(added.userId, markers.grown),
          remembers: await remembers(added.userId, name),
          swapped: await finds(added.userId, markers.swapped),
        },
        kept: {
          grown: await finds(kept.userId, markers.grown),
          swapped: await finds(kept.userId, markers.swapped),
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
      const [owner, kept, added] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const keeps = await connectDrive(kept);
      const adds = await connectDrive(added);
      const { connectionId, subject, email } = await connectDrive(owner);
      const [before, after] = [`Acme${markerOf()}`, `Acme${markerOf()}`];
      await extracting([before, after]);
      const sharedWith = (...addresses: string[]) => ({
        permissions: [
          ownerPermission(email),
          ...addresses.map((address) => readerPermission(address)),
        ],
      });
      const file = docFile("plan", email, sharedWith(keeps.email));
      await driveHolds(subject, {
        start: "110",
        owned: [file],
        changes: { "110": { changes: [], newStartPageToken: "110" } },
        contents: {
          plan: `Mail from ${before}: we renew the contract next Friday.`,
        },
      });
      await syncDrives();
      await syncDrives();
      await workTick();

      // The text that named the first customer taken out, and the file
      // shared with one more, in one page.
      await driveHolds(subject, {
        start: "110",
        owned: [],
        changes: {
          "110": {
            changes: [
              changed({
                ...file,
                version: "2",
                modifiedTime: "2026-11-11T09:00:00.000Z",
                ...sharedWith(keeps.email, adds.email),
              }),
            ],
            newStartPageToken: "111",
          },
          "111": { changes: [], newStartPageToken: "111" },
        },
        contents: {
          plan: `Mail from ${after}: we renew the contract next Friday.`,
        },
      });
      await syncDrives();
      await workTick();
      const read = await versionsReadBy(added.userId, connectionId, "plan");

      expect({
        versions: {
          before: read.some((text) => text.includes(before)),
          after: read.some((text) => text.includes(after)),
        },
        finds: {
          before: await finds(added.userId, before),
          after: await finds(added.userId, after),
        },
        remembers: {
          before: await remembers(added.userId, before),
          after: await remembers(added.userId, after),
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
      const [owner, colleague] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const theirs = await connectDrive(colleague);
      const { connectionId, subject, email } = await connectDrive(owner);
      const [first, unshared, memo, fresh] = [
        `Acme${markerOf()}`,
        `Acme${markerOf()}`,
        `Acme${markerOf()}`,
        `Acme${markerOf()}`,
      ];
      await extracting([first, unshared, memo, fresh]);
      const shared = {
        permissions: [ownerPermission(email), readerPermission(theirs.email)],
      };
      const files = {
        plan: docFile("plan", email, shared),
        memo: docFile("memo", email, shared),
      };
      await driveHolds(subject, {
        start: "120",
        owned: Object.values(files),
        changes: { "120": { changes: [], newStartPageToken: "120" } },
        contents: { plan: textOf(first), memo: textOf(first) },
      });
      await syncDrives();
      await syncDrives();
      await workTick();

      // A page names both files edited, still shared with the colleague,
      // and a new one shared with them; before their content is read,
      // Google has the plan edited again and its sharing with the
      // colleague taken away, and the new one edited again.
      const plan = { modifiedTime: "2026-11-11T09:00:00.000Z" };
      const moved = docFile("plan", email, {
        ...plan,
        version: "3",
        modifiedTime: "2026-11-11T10:00:00.000Z",
      });
      const added = docFile("fresh", email, { ...shared, version: "2" });
      const addedLater = { ...added, version: "3" };
      const contents = {
        plan: textOf(unshared),
        memo: textOf(memo),
        fresh: textOf(fresh),
      };
      await driveHolds(subject, {
        start: "120",
        owned: [],
        changes: {
          "120": {
            changes: [
              changed({ ...files.plan, ...plan, version: "2" }),
              changed({ ...files.memo, ...plan, version: "2" }),
              changed(added),
            ],
            newStartPageToken: "121",
          },
          "121": { changes: [], newStartPageToken: "121" },
        },
        contents,
        now: [moved, addedLater],
      });
      await syncDrives();
      await workTick();
      const readAhead = await versionsReadBy(
        colleague.userId,
        connectionId,
        "plan"
      );
      const ahead = {
        versions: readAhead.some((text) => text.includes(unshared)),
        finds: await finds(colleague.userId, unshared),
        remembers: await remembers(colleague.userId, unshared),
        memo: await finds(colleague.userId, memo),
        fresh: await finds(owner.userId, fresh),
        // What the Brain held of the plan, for the readers the page named.
        held: {
          owner: await finds(owner.userId, first),
          colleague: await finds(colleague.userId, first),
          remembers: await remembers(colleague.userId, first),
        },
      };

      // The changes that moved them come in the feed's next page.
      await driveHolds(subject, {
        start: "121",
        owned: [],
        changes: {
          "121": {
            changes: [changed(moved), changed(addedLater)],
            newStartPageToken: "122",
          },
          "122": { changes: [], newStartPageToken: "122" },
        },
        contents,
      });
      await syncDrives();
      await workTick();
      const readAfter = await versionsReadBy(
        colleague.userId,
        connectionId,
        "plan"
      );

      expect({
        ahead,
        stores: await storesOf(connectionId),
        owner: await finds(owner.userId, unshared),
        colleague: {
          versions: readAfter.some((text) => text.includes(unshared)),
          finds: await finds(colleague.userId, unshared),
          remembers: await remembers(colleague.userId, unshared),
          first: await finds(colleague.userId, first),
          fresh: await finds(colleague.userId, fresh),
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
    "reads again a page whose content Drive answers at a version before the one the page names, and takes each file, held or new, once Drive catches up, with no edit since",
    setUpTime,
    async () => {
      const [owner, colleague] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const theirs = await connectDrive(colleague);
      const { connectionId, subject, email } = await connectDrive(owner);
      const [first, edited, fresh] = [markerOf(), markerOf(), markerOf()];
      const shared = {
        permissions: [ownerPermission(email), readerPermission(theirs.email)],
      };
      const file = docFile("plan", email, shared);
      await driveHolds(subject, {
        start: "140",
        owned: [file],
        changes: { "140": { changes: [], newStartPageToken: "140" } },
        contents: { plan: `Plan ${first}` },
      });
      await syncDrives();
      await syncDrives();

      // The plan edited and a file added; Drive's answer for each file
      // still gives the version before.
      const plan = { ...file, version: "2" };
      const added = docFile("fresh", email, { ...shared, version: "2" });
      const changes = {
        "140": {
          changes: [changed(plan), changed(added)],
          newStartPageToken: "141",
        },
        "141": { changes: [], newStartPageToken: "141" },
      };
      const contents = { plan: `Plan ${edited}`, fresh: `Brief ${fresh}` };
      await driveHolds(subject, {
        start: "140",
        owned: [],
        changes,
        contents,
        now: [file, { ...added, version: "1" }],
      });
      await syncDrives();
      const lagging = {
        first: await finds(colleague.userId, first),
        edited: await finds(colleague.userId, edited),
        fresh: await finds(colleague.userId, fresh),
      };

      // Drive caught up, and connect hands the page again once its wait
      // after a failed take is over.
      await driveHolds(subject, { start: "140", owned: [], changes, contents });
      await connectDb()
        .prepare(
          "UPDATE connector_events SET retry_at = 0 WHERE connection_id = ?"
        )
        .bind(connectionId)
        .run();
      await syncDrives();

      expect({
        lagging,
        first: await finds(colleague.userId, first),
        edited: await finds(colleague.userId, edited),
        fresh: await finds(colleague.userId, fresh),
      }).toStrictEqual({
        lagging: { first: true, edited: false, fresh: false },
        first: false,
        edited: true,
        fresh: true,
      });
    }
  );

  it(
    "erases nothing and loses nothing of a file Drive answers at the version before the page's, then at the page's once its bytes came, and takes each, held or new, when the page is read again",
    setUpTime,
    async () => {
      const [owner, colleague] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const theirs = await connectDrive(colleague);
      const { connectionId, subject, email } = await connectDrive(owner);
      const [first, edited, fresh] = [markerOf(), markerOf(), markerOf()];
      const shared = {
        permissions: [ownerPermission(email), readerPermission(theirs.email)],
      };
      const file = docFile("plan", email, shared);
      await driveHolds(subject, {
        start: "145",
        owned: [file],
        changes: { "145": { changes: [], newStartPageToken: "145" } },
        contents: { plan: `Plan ${first}` },
      });
      await syncDrives();
      await syncDrives();

      // The plan edited and a file added. Drive's answer before each
      // file's bytes still gives the version before; the one after them,
      // the page's.
      const plan = { ...file, version: "2" };
      const added = docFile("fresh", email, { ...shared, version: "2" });
      const changes = {
        "145": {
          changes: [changed(plan), changed(added)],
          newStartPageToken: "146",
        },
        "146": { changes: [], newStartPageToken: "146" },
      };
      const contents = { plan: `Plan ${edited}`, fresh: `Brief ${fresh}` };
      await driveHolds(subject, {
        start: "145",
        owned: [],
        changes,
        contents,
        answers: {
          plan: [file, plan],
          fresh: [{ ...added, version: "1" }, added],
        },
      });
      await syncDrives();
      const caught = {
        first: await finds(colleague.userId, first),
        edited: await finds(colleague.userId, edited),
        fresh: await finds(colleague.userId, fresh),
      };

      // Connect hands the page again once its wait after a failed take is
      // over; Drive answers the page's version from then on.
      await connectDb()
        .prepare(
          "UPDATE connector_events SET retry_at = 0 WHERE connection_id = ?"
        )
        .bind(connectionId)
        .run();
      await syncDrives();

      expect({
        caught,
        first: await finds(colleague.userId, first),
        edited: await finds(colleague.userId, edited),
        fresh: await finds(colleague.userId, fresh),
      }).toStrictEqual({
        caught: { first: true, edited: false, fresh: false },
        first: false,
        edited: true,
        fresh: true,
      });
    }
  );

  it(
    "stops holding its source back for a file Drive keeps answering at a version before its page's, applies the next page, and takes the file when the feed names it again once Drive answers its version",
    setUpTime,
    async () => {
      const [owner, colleague] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const theirs = await connectDrive(colleague);
      const { connectionId, subject, email } = await connectDrive(owner);
      const [first, edited, other] = [markerOf(), markerOf(), markerOf()];
      const shared = {
        permissions: [ownerPermission(email), readerPermission(theirs.email)],
      };
      const files = {
        plan: docFile("plan", email, shared),
        other: docFile("other", email, shared),
      };
      await driveHolds(subject, {
        start: "170",
        owned: Object.values(files),
        changes: { "170": { changes: [], newStartPageToken: "170" } },
        contents: { plan: `Plan ${first}`, other: `Notes ${other}` },
      });
      await syncDrives();
      await syncDrives();

      // The plan edited, Drive's answers for it stuck at the version
      // before; the next page un-shares the other file.
      const plan = { ...files.plan, version: "2" };
      const changes = {
        "170": { changes: [changed(plan)], newStartPageToken: "171" },
        "171": {
          changes: [
            changed({
              ...files.other,
              version: "2",
              permissions: [ownerPermission(email)],
            }),
          ],
          newStartPageToken: "172",
        },
        "172": { changes: [], newStartPageToken: "172" },
      };
      const contents = { plan: `Plan ${edited}`, other: `Notes ${other}` };
      await driveHolds(subject, {
        start: "170",
        owned: [],
        changes,
        contents,
        now: [files.plan],
      });
      await syncDrives();
      const held = {
        first: await finds(colleague.userId, first),
        other: await finds(colleague.userId, other),
      };

      // Past the wait, connect handing the page again: it goes on without
      // the plan, and the next page is read and applied.
      const handAgain = async () => {
        await connectDb()
          .prepare(
            "UPDATE connector_events SET retry_at = 0 WHERE connection_id = ?"
          )
          .bind(connectionId)
          .run();
      };
      later(31 * 60_000);
      await handAgain();
      await syncDrives();
      await syncDrives();
      const goneOn = {
        first: await finds(colleague.userId, first),
        edited: await finds(colleague.userId, edited),
        other: await finds(colleague.userId, other),
      };

      // Drive answers the plan's version; the feed names it again,
      // unchanged, as the daily relist would.
      await driveHolds(subject, {
        start: "170",
        owned: [],
        changes: {
          ...changes,
          "172": { changes: [changed(plan)], newStartPageToken: "173" },
          "173": { changes: [], newStartPageToken: "173" },
        },
        contents,
      });
      await syncDrives();

      expect({
        held,
        goneOn,
        edited: await finds(colleague.userId, edited),
      }).toStrictEqual({
        held: { first: true, other: true },
        goneOn: { first: true, edited: false, other: false },
        edited: true,
      });
    }
  );

  it(
    "goes on without more files than one call names, Drive answering each at a version before its page's past the wait, and takes them all once the feed names them again",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const { connectionId, subject, email } = await connectDrive(owner);
      // One more than a call of connect's names.
      const files = Array.from({ length: 51 }, (_, at) =>
        docFile(`file-${String(at).padStart(2, "0")}`, email, {
          version: "2",
        })
      );
      const contents = Object.fromEntries(
        files.map(({ id }) => [id, `Memo ${id}`])
      );
      await driveHolds(subject, {
        start: "180",
        owned: [],
        changes: { "180": { changes: [], newStartPageToken: "180" } },
        contents,
      });
      await syncDrives();
      await syncDrives();
      const changes = {
        "180": {
          changes: files.map((file) => changed(file)),
          newStartPageToken: "181",
        },
        "181": { changes: [], newStartPageToken: "181" },
      };
      await driveHolds(subject, {
        start: "180",
        owned: [],
        changes,
        contents,
        now: files.map((file) => ({ ...file, version: "1" })),
      });
      await syncDrives();

      // Past the wait, connect handing the page again.
      later(31 * 60_000);
      await connectDb()
        .prepare(
          "UPDATE connector_events SET retry_at = 0 WHERE connection_id = ?"
        )
        .bind(connectionId)
        .run();
      await syncDrives();
      const givenUp = Object.keys(await storesOf(connectionId)).length;

      // Drive answers their version; the feed names them again.
      await driveHolds(subject, {
        start: "180",
        owned: [],
        changes: {
          ...changes,
          "181": {
            changes: files.map((file) => changed(file)),
            newStartPageToken: "182",
          },
          "182": { changes: [], newStartPageToken: "182" },
        },
        contents,
      });
      await syncDrives();
      await syncDrives();

      expect({
        givenUp,
        stores: Object.values(await storesOf(connectionId)),
      }).toStrictEqual({
        givenUp: 0,
        stores: files.map(() => "own"),
      });
    }
  );

  it(
    "erases nothing of a file edited while each of its pages is read, and takes its text once it holds still",
    setUpTime,
    async () => {
      const [owner, colleague] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const theirs = await connectDrive(colleague);
      const { connectionId, subject, email } = await connectDrive(owner);
      const [first, settled] = [markerOf(), markerOf()];
      const file = docFile("plan", email, {
        permissions: [ownerPermission(email), readerPermission(theirs.email)],
      });
      await driveHolds(subject, {
        start: "150",
        owned: [file],
        changes: { "150": { changes: [], newStartPageToken: "150" } },
        contents: { plan: `Plan ${first}` },
      });
      await syncDrives();
      await syncDrives();
      const held = await itemsOf(connectionId);

      // Each page names the version after the last; by its content read,
      // Drive is one further, until the editing stops.
      const steps: unknown[] = [];
      for (const at of [2, 3, 4]) {
        const version = String(at);
        // oxlint-disable-next-line no-await-in-loop -- one page at a time
        await driveHolds(subject, {
          start: String(150 + at),
          owned: [],
          changes: {
            [String(150 + at - 2)]: {
              changes: [changed({ ...file, version })],
              newStartPageToken: String(150 + at - 1),
            },
            [String(150 + at - 1)]: {
              changes: [],
              newStartPageToken: String(150 + at - 1),
            },
          },
          contents: { plan: `Plan ${settled}` },
          now: at < 4 ? [{ ...file, version: String(at + 1) }] : [],
        });
        // oxlint-disable-next-line no-await-in-loop -- one page at a time
        await syncDrives();
        steps.push({
          // oxlint-disable-next-line no-await-in-loop -- one page at a time
          items: await itemsOf(connectionId),
          // oxlint-disable-next-line no-await-in-loop -- one page at a time
          first: await finds(colleague.userId, first),
          // oxlint-disable-next-line no-await-in-loop -- one page at a time
          settled: await finds(colleague.userId, settled),
        });
      }

      expect(steps).toStrictEqual([
        { items: held, first: true, settled: false },
        { items: held, first: true, settled: false },
        { items: held, first: false, settled: true },
      ]);
    }
  );

  it(
    "takes a file from a colleague its sharing is taken from, though the run that took the change first was behind the Brain's clock",
    setUpTime,
    async () => {
      const [owner, kept, dropped] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const keeps = await connectDrive(kept);
      const drops = await connectDrive(dropped);
      const { connectionId, subject, email } = await connectDrive(owner);
      const shared = markerOf();
      const sharedWith = (...addresses: string[]) => ({
        permissions: [
          ownerPermission(email),
          ...addresses.map((address) => readerPermission(address)),
        ],
      });
      const file = docFile("plan", email, sharedWith(keeps.email, drops.email));
      const contents = { plan: `Plan ${shared}` };
      await driveHolds(subject, {
        start: "135",
        owned: [file],
        changes: { "135": { changes: [], newStartPageToken: "135" } },
        contents,
      });
      await syncDrives();
      await syncDrives();
      const listedAt = clockAt();

      // Shared with one fewer at the version the Brain holds, the change
      // taken by a run whose clock reads before the one that added it.
      await driveHolds(subject, {
        start: "135",
        owned: [],
        changes: {
          "135": {
            changes: [changed({ ...file, ...sharedWith(keeps.email) })],
            newStartPageToken: "136",
          },
          "136": { changes: [], newStartPageToken: "136" },
        },
        contents,
      });
      await connectDb()
        .prepare("UPDATE event_sources SET poll_at = 0 WHERE connection_id = ?")
        .bind(connectionId)
        .run();
      await syncAt(listedAt - 3_600_000);
      // Connect hands the page again once the wait after a failed take is
      // over.
      await connectDb()
        .prepare(
          "UPDATE connector_events SET retry_at = 0 WHERE connection_id = ?"
        )
        .bind(connectionId)
        .run();
      await syncDrives();

      expect({
        kept: await finds(kept.userId, shared),
        dropped: await finds(dropped.userId, shared),
      }).toStrictEqual({ kept: true, dropped: false });
    }
  );

  it(
    "reads an edit again, rather than take it as held, when the Brain kept a version read later than the run that brought it",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const { connectionId, subject, email } = await connectDrive(owner);
      const [first, edited] = [markerOf(), markerOf()];
      const file = docFile("plan", email);
      await driveHolds(subject, {
        start: "130",
        owned: [file],
        changes: { "130": { changes: [], newStartPageToken: "130" } },
        contents: { plan: `Plan ${first}` },
      });
      await syncDrives();
      await syncDrives();
      const listedAt = clockAt();

      // The edit taken by a run whose clock reads before the one that
      // added the file: the Brain keeps the version read later.
      await driveHolds(subject, {
        start: "130",
        owned: [],
        changes: {
          "130": {
            changes: [changed({ ...file, version: "2" })],
            newStartPageToken: "131",
          },
          "131": { changes: [], newStartPageToken: "131" },
        },
        contents: { plan: `Plan ${edited}` },
      });
      await connectDb()
        .prepare("UPDATE event_sources SET poll_at = 0 WHERE connection_id = ?")
        .bind(connectionId)
        .run();
      await syncAt(listedAt - 3_600_000);
      const behind = await finds(owner.userId, edited);
      // Connect hands the page again once the wait after a failed take is
      // over.
      await connectDb()
        .prepare(
          "UPDATE connector_events SET retry_at = 0 WHERE connection_id = ?"
        )
        .bind(connectionId)
        .run();
      await syncDrives();

      expect({
        behind,
        first: await finds(owner.userId, first),
        edited: await finds(owner.userId, edited),
      }).toStrictEqual({ behind: false, first: false, edited: true });
    }
  );

  it(
    "takes a file from a colleague when it is unshared or shared with fewer at a new version, though its content can't be read",
    setUpTime,
    async () => {
      const [owner, colleague, other] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const theirs = await connectDrive(colleague);
      const others = await connectDrive(other);
      const { subject, email } = await connectDrive(owner);
      const markers = { unshared: markerOf(), narrowed: markerOf() };
      const sharedWith = (...addresses: string[]) => ({
        permissions: [
          ownerPermission(email),
          ...addresses.map((address) => readerPermission(address)),
        ],
      });
      const files = {
        unshared: docFile("unshared", email, sharedWith(theirs.email)),
        narrowed: docFile(
          "narrowed",
          email,
          sharedWith(theirs.email, others.email)
        ),
      };
      const contents = {
        unshared: `Memo ${markers.unshared}`,
        narrowed: `Memo ${markers.narrowed}`,
      };
      await driveHolds(subject, {
        start: "80",
        owned: Object.values(files),
        changes: { "80": { changes: [], newStartPageToken: "80" } },
        contents,
      });
      await syncDrives();
      await syncDrives();
      const before = {
        unshared: await finds(colleague.userId, markers.unshared),
        narrowed: await finds(colleague.userId, markers.narrowed),
      };

      // Each edited and shared with fewer, and Drive failing every read
      // of a file's content.
      const edited = { version: "2", modifiedTime: "2026-11-11T09:00:00.000Z" };
      await driveHolds(subject, {
        start: "80",
        owned: [],
        changes: {
          "80": {
            changes: [
              changed({ ...files.unshared, ...edited, ...sharedWith() }),
              changed({
                ...files.narrowed,
                ...edited,
                ...sharedWith(others.email),
              }),
            ],
            newStartPageToken: "81",
          },
          "81": { changes: [], newStartPageToken: "81" },
        },
        contents,
        contentFailing: true,
      });
      await syncDrives();

      expect({
        before,
        after: {
          unshared: await finds(colleague.userId, markers.unshared),
          narrowed: await finds(colleague.userId, markers.narrowed),
          other: await finds(other.userId, markers.narrowed),
        },
      }).toStrictEqual({
        before: { unshared: true, narrowed: true },
        after: { unshared: false, narrowed: false, other: true },
      });
    }
  );

  it(
    "moves a file to where its readers put it once Google confirms the owner's address and the feed names it again, and back to its owner's own store once a renewal confirms the address they were renamed to",
    setUpTime,
    async () => {
      const [owner, colleague] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const theirs = await connectDrive(colleague);
      const [shared, mine] = [markerOf(), markerOf()];
      const { connectionId, subject, email } = await connectDrive(owner);
      // No renewal confirmed the account's address yet.
      await confirmedAs(connectionId, null);
      const files = {
        shared: docFile("shared", email, {
          permissions: [ownerPermission(email), readerPermission(theirs.email)],
        }),
        mine: docFile("mine", email),
      };
      const contents = {
        shared: `Board notes ${shared}`,
        mine: `Memo ${mine}`,
      };
      await driveHolds(subject, {
        start: "90",
        owned: Object.values(files),
        changes: { "90": { changes: [], newStartPageToken: "90" } },
        contents,
      });
      await syncDrives();
      await syncDrives();
      const unconfirmed = await storesOf(connectionId);

      // A renewal confirms the address; the feed names both files again,
      // nothing of either changed (as the daily relist names every one).
      await confirmedAs(connectionId, email);
      const readsBefore = await driveContentReads(subject);
      await driveHolds(subject, {
        start: "90",
        owned: [],
        changes: {
          "90": {
            changes: [changed(files.shared), changed(files.mine)],
            newStartPageToken: "91",
          },
          "91": { changes: [], newStartPageToken: "91" },
        },
        contents,
      });
      await syncDrives();
      const confirmed = {
        stores: await storesOf(connectionId),
        colleague: await finds(colleague.userId, shared),
        contentReads: (await driveContentReads(subject)) - readsBefore,
      };

      // Renamed at Google: Drive names the owner by the address the
      // account has now, while connect holds the one a renewal confirmed
      // before the rename (`former`), so for a while their own file reads
      // as shared with someone else. The feed names it again, unchanged.
      const former = `former-${email}`;
      const again = async (from: number) => {
        await driveHolds(subject, {
          start: String(from),
          owned: [],
          changes: {
            [String(from)]: {
              changes: [changed(files.mine)],
              newStartPageToken: String(from + 1),
            },
            [String(from + 1)]: {
              changes: [],
              newStartPageToken: String(from + 1),
            },
          },
          contents,
        });
        await syncDrives();
      };
      await confirmedAs(connectionId, former);
      await again(91);
      const { mine: inGap } = await storesOf(connectionId);
      // The next renewal confirms the address Drive names.
      await confirmedAs(connectionId, email);
      await again(92);
      const { mine: renewed } = await storesOf(connectionId);

      expect({
        unconfirmed,
        confirmed,
        inGap,
        renewed,
        owner: await copiesOf(owner.userId, mine),
      }).toStrictEqual({
        unconfirmed: { mine: "own", shared: "own" },
        // Only the file that crossed to the other store read again.
        confirmed: {
          stores: { mine: "own", shared: "shared" },
          colleague: true,
          contentReads: 1,
        },
        inGap: "shared",
        renewed: "own",
        owner: 1,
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
    "moves the native sync's rows of a person's own Drive onto connect's under their keys and stores, holds each at the version the native sync read and reads again only one changed since, and its first complete listing takes out what the Drive lost meanwhile, leaving OneDrive's native rows as they were",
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
      // read it, and the owner's own one edited.
      await driveHolds(subject, {
        start: "61",
        owned: [files.kept, { ...files.mine, version: "2" }],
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
        oneDrive: oneDriveAfter,
        items: await itemsOf(connectionId),
        contentReads: (await driveContentReads(subject)) - readsBefore,
        markers: markersAfter,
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
        // Only the file edited since the native sync read it.
        contentReads: 1,
        markers: [
          { itemId: "kept", marker: await sha256Hex("1") },
          { itemId: "mine", marker: await sha256Hex("2") },
          { itemId: "old", marker: null },
        ],
        owner: { kept: true, mine: true, old: false },
        colleague: { kept: true, mine: false, old: false },
      });
    }
  );
});
