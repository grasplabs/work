import { brainOf } from "@grasp-os/brain-next/contract";
import { brainSourceErrors } from "@grasp-os/shared/brain-sources";
import type { SourceReader } from "@grasp-os/shared/source-readers";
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

import { drainAuditOutboxes } from "../src/audit-drains.ts";
import {
  addInstructionFile,
  addSource,
  eraseSyncedSource,
  listSourcesAs,
  ownEntityIdAs,
  readInstructionFilesAs,
  readSourceVersionAs,
  recallAs,
  workBrain,
} from "../src/brain-next.ts";
import type { InstructionFile } from "../src/brain-next.ts";
import { inJurisdiction } from "../src/durable-objects.ts";
import { stalledAfterMs } from "../src/synced-pairs.ts";
import {
  budget,
  clockAt,
  connectDrive,
  connectSampleFeed,
  docFile,
  driveHolds,
  feedPage,
  finds,
  goneItem,
  idp,
  later,
  mailItem,
  markerOf,
  ownSourcesOnly,
  parkWorkerSources,
  pollMs,
  readsFailing,
  relistsAt,
  setUpTime,
  sync,
  syncDrives,
  syncOn,
  withDomain,
} from "./brain-sync-world.ts";
import type { Person } from "./brain-sync-world.ts";
import { mockIdpWith } from "./idp.ts";
import { answeringProvider } from "./model-provider.ts";
import { noProducers } from "./no-producers.ts";
import { acmeTenant } from "./sign-in-config.ts";
import { signedInApi, unique } from "./sign-in.ts";
import {
  syncedConnectionOf,
  syncedReaders,
  syncedSourceOf,
} from "./synced-readers.ts";
import { connectDb } from "./test-env.ts";

mockIdpWith(idp);

// What a person's own Drive shares with colleagues, read only while the
// connection it came through still reads it (src/synced-pairs.ts), through
// core's RPC, the real connect and its Google Workspace sync, with Drive
// mocked at its host; the shared world, fakes and clock are in
// test/brain-sync-world.ts; a person's own OneDrive as the native sync
// reads one, through the sample sync connector. These start from the ways
// it can fail: the erase of a disconnected connection's copies never
// running, or only part of it; the owner reconnecting before it ran;
// another owner's copy of the same file going with it; the owner still
// reading their shared copies; a connection that no longer reads keeping
// its readers for good; one waiting for a new sign-in; a healthy feed of the same
// connection standing in for its drive; a page of changes bringing back
// what a stall hid before its readers were read again; connect not
// answering, for what needs it and what doesn't; memories and versions
// read beside the copy; a reader who no longer proves who they are; the
// record of which readers a file names missing, or kept for files since
// unshared or deleted; a listing's age counted from its end, not its
// start; a copy kept before readers were paired, natively and from Google
// Drive; an erased owner's pairs; and a reader past the
// bound of groups. A company connection's places are in
// brain-sync-shared-places.test.ts, an erased reader's pairs in
// source-readers.test.ts, a suspended owner's in
// brain-sync-suspended.test.ts.

/** A Drive holding the files `files` names (ID to text), each shared with the whole domain, owned by `email`. */
const domainDrive = (email: string, files: Record<string, string>) => ({
  start: "10",
  owned: Object.keys(files).map((id) =>
    docFile(id, email, { permissions: withDomain(email) })
  ),
  changes: { "10": { changes: [], newStartPageToken: "10" } },
  contents: files,
});

/** `owner` connects their Drive, which shares `files` with the whole domain, and the sync reads it. */
const sharing = async (owner: Person, files: Record<string, string>) => {
  const connected = await connectDrive(owner);
  await driveHolds(connected.subject, domainDrive(connected.email, files));
  await syncDrives();
  return connected;
};

/** How many of `connectionId`'s files the shared store still holds. */
const keptShared = async (connectionId: string): Promise<number> => {
  const row = await env.DB.prepare(
    "SELECT count(*) AS n FROM brain_sync_items WHERE connection_id = ? AND store = 'shared'"
  )
    .bind(connectionId)
    .first<{ n: number }>();
  return row?.n ?? 0;
};

/**
 * What `personId` is shown of `marker`, as themselves: the recalled
 * items holding it, a title included, and the newest sources listed to
 * them whose first line, its title, holds it.
 */
const shownOf = async (personId: string, marker: string) => {
  const [{ items }, { sources }] = await Promise.all([
    recallAs(env, personId, { personal: true, question: marker, budget }),
    listSourcesAs(env, personId),
  ]);
  return {
    recalled: items.filter(({ text }) => text.includes(marker)).length,
    listed: sources.filter(({ firstLine }) => firstLine.includes(marker))
      .length,
  };
};

/** Sets when each of `connectionId`'s syncs last ended a listing that named everything: `at`. */
const listedAt = async (connectionId: string, at: number) => {
  await env.DB.prepare(
    "UPDATE brain_sync_sources SET listed_at = ? WHERE connection_id = ?"
  )
    .bind(at, connectionId)
    .run();
};

/** Runs `read` with the clock at `at`. */
const readAt = async <T>(at: number, read: () => Promise<T>): Promise<T> => {
  vi.useFakeTimers({ toFake: ["Date"], now: at });
  try {
    return await read();
  } finally {
    vi.useRealTimers();
  }
};

/** Sets connect's status of `connectionId`, as a revoked grant or a new sign-in does. */
const statusOf = async (
  connectionId: string,
  status: "active" | "needs_reauth"
) => {
  await connectDb()
    .prepare("UPDATE connections SET status = ? WHERE id = ?")
    .bind(status, connectionId)
    .run();
};

/** How many pairs of `connectionId`'s files' readers core keeps. */
const pairsOf = async (connectionId: string): Promise<number> =>
  (await env.DB.prepare(
    "SELECT count(*) AS count FROM sync_reader_pairs WHERE connection_id = ?"
  )
    .bind(connectionId)
    .first<number>("count")) ?? 0;

const dayMs = 24 * 60 * 60 * 1000;
const hourMs = 60 * 60 * 1000;

/** Shared with the whole Microsoft tenant at the source. */
const tenant = [{ kind: "tenant", id: acmeTenant }];

/** A file of a person's own OneDrive, as the sample native sync reads it, shared with the tenant. */
const fileOf = (id: string, text: string) =>
  mailItem(id, text, { kind: "file", readers: tenant });

/** A feed with nothing more, read on from `next`. */
const still = (next: string) => feedPage([], next);

/**
 * `owner`'s own OneDrive, as the native sync reads one, listing `files`
 * (ID to text) shared with the tenant, and the sync's first read of it.
 */
const sharingNatively = async (
  owner: Person,
  files: Record<string, string>
) => {
  const feed = await connectSampleFeed(owner, {
    "": feedPage(
      Object.entries(files).map(([id, text]) => fileOf(id, text)),
      "80"
    ),
    "80": still("80"),
  });
  later(pollMs);
  await sync();
  return feed;
};

/** How many readers `connectionId`'s files name, and how many pairs of a file and a reader are kept. */
const pairedReaders = async (connectionId: string) =>
  await env.DB.prepare(
    "SELECT count(DISTINCT principal) AS readers, count(*) AS files FROM sync_reader_pairs WHERE connection_id = ?"
  )
    .bind(connectionId)
    .first<{ readers: number; files: number }>();

/**
 * Keeps `connectionId`'s shared copies as the release before pairs kept
 * them: the Brain holding each for its readers' own groups, no pair of
 * them, no listing that named everything ended, and each item's change
 * key another.
 */
const asBeforePairs = async (connectionId: string) => {
  const { results } = await env.DB.prepare(
    "SELECT source, principal FROM sync_reader_pairs WHERE connection_id = ?"
  )
    .bind(connectionId)
    .all<{ source: string; principal: string }>();
  const store = brainOf(inJurisdiction(env, env.BRAIN_STORE));
  for (const [source, held] of Map.groupBy(results, (row) => row.source)) {
    // oxlint-disable-next-line no-await-in-loop -- a source at a time
    await store.changeReaders({
      source,
      change: `before-${unique()}`,
      access: {
        kind: "readers",
        groups: held.map(({ principal }) => principal),
      },
    });
  }
  await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM sync_reader_pairs WHERE connection_id = ?"
    ).bind(connectionId),
    env.DB.prepare(
      "UPDATE brain_sync_sources SET listed_at = NULL WHERE connection_id = ?"
    ).bind(connectionId),
    env.DB.prepare(
      "UPDATE brain_sync_items SET change = 'before' WHERE connection_id = ?"
    ).bind(connectionId),
  ]);
};

/** Core's environment with connect failing `failing` of its calls, or every one. */
const withConnectFailing = (failing?: readonly string[]): Env => ({
  ...env,
  CONNECT: new Proxy(env.CONNECT, {
    get: (target, property) => {
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") {
        return value;
      }
      if (
        typeof property === "string" &&
        (failing === undefined || failing.includes(property))
      ) {
        return async () =>
          await Promise.reject(new Error("Connect did not answer"));
      }
      return (...args: unknown[]): unknown =>
        Reflect.apply(value, target, args);
    },
  }),
});

/** A file `id` of a person's own OneDrive, as the sample native sync reads it, with `readers`. */
const noteOf = (id: string, readers: unknown[]) =>
  mailItem(id, `Note ${id}`, { kind: "file", readers });

/** Whether `read` answered, or the error it failed with. */
const attempt = async <T>(read: () => Promise<T>) => {
  try {
    await read();
    return "answered";
  } catch (error) {
    return String(error);
  }
};

/** A colleague who proves the tenant by a connection of their own. */
const tenantColleague = async (): Promise<Person> => {
  const colleague = await signedInApi(idp, "user");
  await connectSampleFeed(colleague, { "": still("80"), "80": still("80") });
  return colleague;
};

describe("a person's own Drive, read only while its connection reads it", () => {
  beforeAll(parkWorkerSources, setUpTime.timeout);
  beforeEach(ownSourcesOnly);
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it(
    "hides what it shared from everyone, its owner too, from the moment the disconnect answers, before its erase runs, while it is under way, and after",
    setUpTime,
    async () => {
      const [owner, colleague] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      // The colleague proves their address by their own Drive.
      await connectDrive(colleague);
      const marker = markerOf();
      const { connectionId } = await sharing(owner, {
        [`plan-${marker}`]: `Pricing plan ${marker}`,
      });
      const before = {
        colleague: await shownOf(colleague.userId, marker),
        owner: await finds(owner.userId, marker),
        pairs: await pairsOf(connectionId),
      };

      await owner.api.connections.disconnect(connectionId);
      // Connect's event of it hasn't reached core: nothing is erased.
      const beforeErase = {
        colleague: await shownOf(colleague.userId, marker),
        owner: await finds(owner.userId, marker),
        kept: await keptShared(connectionId),
      };
      // Core takes the event: the connection closed for the sync, its
      // copies' erase owed to the clock, none erased yet.
      await drainAuditOutboxes(env);
      const underWay = {
        colleague: await shownOf(colleague.userId, marker),
        kept: await keptShared(connectionId),
      };
      await syncDrives();

      expect({
        before,
        beforeErase,
        underWay,
        after: {
          colleague: await shownOf(colleague.userId, marker),
          kept: await keptShared(connectionId),
          pairs: await pairsOf(connectionId),
        },
      }).toStrictEqual({
        // Its readers: the owner's account and the domain.
        before: {
          colleague: { recalled: 1, listed: 1 },
          owner: true,
          pairs: 2,
        },
        beforeErase: {
          colleague: { recalled: 0, listed: 0 },
          owner: false,
          kept: 1,
        },
        underWay: { colleague: { recalled: 0, listed: 0 }, kept: 1 },
        after: { colleague: { recalled: 0, listed: 0 }, kept: 0, pairs: 0 },
      });
    }
  );

  it(
    "shows only what the new connection reads once its owner connects again before the erase ran",
    setUpTime,
    async () => {
      const [owner, colleague] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      await connectDrive(colleague);
      const [old, fresh] = [markerOf(), markerOf()];
      const first = await sharing(owner, { [`old-${old}`]: `Offer ${old}` });
      await owner.api.connections.disconnect(first.connectionId);
      // Connected again at once, to a Drive that no longer holds the old
      // file: the old copy is still in the Brain, its erase not run.
      const again = await connectDrive(
        owner,
        domainDrive(first.email, { [`new-${fresh}`]: `Offer ${fresh}` })
      );
      await syncDrives();

      expect({
        anotherConnection: again.connectionId !== first.connectionId,
        oldKept: await keptShared(first.connectionId),
        old: await finds(colleague.userId, old),
        fresh: await finds(colleague.userId, fresh),
      }).toStrictEqual({
        anotherConnection: true,
        oldKept: 1,
        old: false,
        fresh: true,
      });
    }
  );

  it(
    "keeps a file readable through another owner who shares it when one of them disconnects",
    setUpTime,
    async () => {
      const [first, second, colleague] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      await connectDrive(colleague);
      const marker = markerOf();
      const text = `Board minutes ${marker}`;
      const firsts = await sharing(first, { [`minutes-${marker}`]: text });
      await sharing(second, { [`minutes-${marker}`]: text });
      const before = await shownOf(colleague.userId, marker);
      await first.api.connections.disconnect(firsts.connectionId);

      expect({
        before,
        after: await shownOf(colleague.userId, marker),
      }).toStrictEqual({
        before: { recalled: 2, listed: 2 },
        after: { recalled: 1, listed: 1 },
      });
    }
  );

  it(
    "hides what a connection that listed nothing whole for longer than the bound shared, from one past it, not at it, and keeps it hidden through a page of changes",
    setUpTime,
    async () => {
      const [owner, colleague] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      await connectDrive(colleague);
      const [marker, added] = [markerOf(), markerOf()];
      const files = { [`report-${marker}`]: `Quarter report ${marker}` };
      const { connectionId, subject, email } = await sharing(owner, files);
      const reads = async () => ({
        colleague: await finds(colleague.userId, marker),
        owner: await finds(owner.userId, marker),
      });
      const now = Date.now();
      await listedAt(connectionId, now - stalledAfterMs);
      const atBound = await readAt(now, reads);
      const pastBound = await readAt(now + 1, reads);
      // The connection reads again, a page of changes: a file added. What
      // it names says nothing of the readers of the files it doesn't.
      await driveHolds(subject, {
        ...domainDrive(email, files),
        changes: {
          "10": {
            changes: [
              {
                fileId: `added-${added}`,
                time: "2026-11-11T09:00:00.000Z",
                file: docFile(`added-${added}`, email, {
                  permissions: withDomain(email),
                }),
              },
            ],
            newStartPageToken: "11",
          },
          "11": { changes: [], newStartPageToken: "11" },
        },
        contents: { ...files, [`added-${added}`]: `Annex ${added}` },
      });
      await syncDrives();

      expect({
        atBound,
        pastBound,
        afterChanges: {
          ...(await reads()),
          added: await finds(colleague.userId, added),
        },
      }).toStrictEqual({
        atBound: { colleague: true, owner: true },
        pastBound: { colleague: false, owner: false },
        afterChanges: { colleague: false, owner: false, added: false },
      });
    }
  );

  it(
    "counts a listing's age from when it began: one that began 47 hours before it ended reads for an hour more, to the bound and not past it",
    setUpTime,
    async () => {
      const colleague = await tenantColleague();
      const owner = await signedInApi(idp, "user");
      const marker = markerOf();
      const { connectionId } = await connectSampleFeed(owner, {
        "": {
          changes: [fileOf("plan", `Plan ${marker}`)],
          next: "p2",
          more: true,
        },
        p2: still("p2"),
      });
      // Its first listing reads its first page; its second fails until 47
      // hours on, before any relist of it is due.
      later(pollMs);
      const began = clockAt();
      await syncOn(
        readsFailing(env, connectionId, (cursor) => cursor === "p2")
      );
      await relistsAt(connectionId, began + 3 * dayMs);
      later(47 * hourMs);
      await sync();
      const reads = async () => await finds(colleague.userId, marker);

      expect({
        ended: await readAt(clockAt(), reads),
        atBound: await readAt(began + stalledAfterMs, reads),
        pastBound: await readAt(began + stalledAfterMs + 1, reads),
      }).toStrictEqual({ ended: true, atBound: true, pastBound: false });
    }
  );

  it(
    "shows what a stalled connection shared again once a relist read every file's readers, and not when only a page of changes came first",
    setUpTime,
    async () => {
      const colleague = await tenantColleague();
      const owner = await signedInApi(idp, "user");
      const [kept, unshared, added] = [markerOf(), markerOf(), markerOf()];
      const texts = {
        kept: `Price list ${kept}`,
        unshared: `Salaries ${unshared}`,
      };
      const { connectionId, post } = await sharingNatively(owner, texts);
      const before = [
        await finds(colleague.userId, kept),
        await finds(colleague.userId, unshared),
      ];
      // Stalled: no listing ended within the bound. Meanwhile one file was
      // unshared at the source, which no change says.
      await listedAt(connectionId, 0);
      await post({
        "": feedPage(
          [
            fileOf("kept", texts.kept),
            mailItem("unshared", texts.unshared, { kind: "file" }),
            fileOf("added", `Memo ${added}`),
          ],
          "81"
        ),
        "80": feedPage([fileOf("added", `Memo ${added}`)], "81"),
        "81": still("81"),
      });
      // The connection reads again: a page of changes alone.
      later(pollMs);
      await sync();
      const afterChanges = [
        await finds(colleague.userId, kept),
        await finds(colleague.userId, unshared),
        await finds(colleague.userId, added),
      ];
      // A day on: the relist reads every file and its readers again.
      later(dayMs);
      await sync();

      expect({
        before,
        afterChanges,
        relisted: [
          await finds(colleague.userId, kept),
          await finds(colleague.userId, unshared),
          await finds(colleague.userId, added),
          await finds(owner.userId, unshared),
        ],
      }).toStrictEqual({
        before: [true, true],
        afterChanges: [false, false, false],
        relisted: [true, false, true, true],
      });
    }
  );

  it(
    "keeps a reader's pair with a connection only while a file the Brain holds names them: past one file unshared from them while another names them, and not past the last deleted",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const account = { kind: "account", id: `someone-${unique()}` };
      const { connectionId, post } = await connectSampleFeed(owner, {
        "": feedPage(
          [
            noteOf("a", [...tenant, account]),
            noteOf("b", [...tenant, account]),
            noteOf("c", tenant),
          ],
          "80"
        ),
        "80": still("80"),
      });
      later(pollMs);
      await sync();
      const first = await pairedReaders(connectionId);
      // b is unshared from the account: a still names it.
      await post({
        "80": feedPage([noteOf("b", tenant)], "81"),
        "81": still("81"),
      });
      later(pollMs);
      await sync();
      const unsharedFromOne = await pairedReaders(connectionId);
      // a, the last file naming the account, is deleted.
      await post({
        "81": feedPage([goneItem("a")], "82"),
        "82": still("82"),
      });
      later(pollMs);
      await sync();

      expect({
        first,
        unsharedFromOne,
        deleted: await pairedReaders(connectionId),
      }).toStrictEqual({
        first: { readers: 2, files: 5 },
        unsharedFromOne: { readers: 2, files: 4 },
        deleted: { readers: 1, files: 2 },
      });
    }
  );

  it(
    "answers a person's own store and their instruction file while connect fails, and fails a read of the shared store, which needs connect's word",
    setUpTime,
    async () => {
      const person = await signedInApi(idp, "user");
      const file: InstructionFile = {
        scope: "person",
        personId: person.userId,
      };
      await addInstructionFile(env, {
        file,
        change: crypto.randomUUID(),
        text: "Call me by my first name",
        after: 0,
      });
      const failing = withConnectFailing();

      expect({
        instructions: await attempt(
          async () =>
            await readInstructionFilesAs(failing, person.userId, [file])
        ),
        ownEntity: await attempt(
          async () => await ownEntityIdAs(failing, person.userId)
        ),
        recall: await attempt(
          async () =>
            await recallAs(failing, person.userId, {
              personal: true,
              question: "anything",
              budget,
            })
        ),
      }).toStrictEqual({
        instructions: "answered",
        ownEntity: "answered",
        recall: "Error: Connect did not answer",
      });
    }
  );

  it(
    "pairs the readers of a copy kept as the release before pairs kept it at the next relist, and reads it again then",
    setUpTime,
    async () => {
      const colleague = await tenantColleague();
      const owner = await signedInApi(idp, "user");
      const marker = markerOf();
      const { connectionId } = await sharingNatively(owner, {
        plan: `Plan ${marker}`,
      });
      const before = await finds(colleague.userId, marker);
      await asBeforePairs(connectionId);
      const unpaired = await finds(colleague.userId, marker);
      later(dayMs);
      await sync();

      expect({
        before,
        unpaired,
        relisted: await finds(colleague.userId, marker),
        pairs: await pairsOf(connectionId),
      }).toStrictEqual({
        before: true,
        unpaired: false,
        relisted: true,
        pairs: 1,
      });
    }
  );

  it(
    "pairs the readers of a Google Drive copy kept as the release before pairs kept it once connect sends its record again at the same version, and reads it again from the end of the next complete listing",
    setUpTime,
    async () => {
      const [owner, colleague, another] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      await connectDrive(colleague);
      const marker = markerOf();
      const id = `deck-${marker}`;
      const files = { [id]: `Deck ${marker}` };
      const { connectionId, subject, email } = await sharing(owner, files);
      const before = await finds(colleague.userId, marker);
      await asBeforePairs(connectionId);
      const unpaired = await finds(colleague.userId, marker);
      // Connect sends the record again (its relist does, once, for every
      // record indexed before: connect's brain-sources.test.ts). Here a
      // change of its readers alone, at the same version, as core takes
      // that record.
      await driveHolds(subject, {
        ...domainDrive(email, files),
        changes: {
          "10": {
            changes: [
              {
                fileId: id,
                time: "2026-11-11T09:00:00.000Z",
                file: docFile(id, email, {
                  permissions: [
                    ...withDomain(email),
                    {
                      type: "user",
                      role: "reader",
                      emailAddress: String(another.person.email),
                    },
                  ],
                }),
              },
            ],
            newStartPageToken: "11",
          },
          "11": { changes: [], newStartPageToken: "11" },
        },
      });
      await syncDrives();
      const resent = {
        found: await finds(colleague.userId, marker),
        pairs: await pairsOf(connectionId),
      };
      // The end of the next listing that named everything, as connect's
      // relist ends one.
      await listedAt(connectionId, Date.now());

      expect({
        before,
        unpaired,
        resent,
        listed: await finds(colleague.userId, marker),
      }).toStrictEqual({
        before: true,
        unpaired: false,
        // Its readers: the owner's account, the domain and another.
        resent: { found: false, pairs: 3 },
        listed: true,
      });
    }
  );

  it(
    "hides what a connection waiting for a new sign-in shared from the moment connect has it so, and shows it again once it is signed in again",
    setUpTime,
    async () => {
      const [owner, colleague] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      await connectDrive(colleague);
      const marker = markerOf();
      const { connectionId } = await sharing(owner, {
        [`deal-${marker}`]: `Deal ${marker}`,
      });
      const reads = async () => ({
        colleague: await finds(colleague.userId, marker),
        owner: await finds(owner.userId, marker),
      });
      const before = await reads();
      await statusOf(connectionId, "needs_reauth");
      const waiting = await reads();
      await statusOf(connectionId, "active");

      expect({ before, waiting, signedIn: await reads() }).toStrictEqual({
        before: { colleague: true, owner: true },
        waiting: { colleague: false, owner: false },
        signedIn: { colleague: true, owner: true },
      });
    }
  );

  it(
    "fails a read rather than answer without connect's word on whose the connections are",
    setUpTime,
    async () => {
      const [owner, colleague] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      await connectDrive(colleague);
      const marker = markerOf();
      await sharing(owner, { [`memo-${marker}`]: `Memo ${marker}` });
      const failing = withConnectFailing(["connectionOwners"]);
      /** What the colleague's recall answers through `given`: whether it found the file, or its error. */
      const recall = async (given: Env) => {
        try {
          const { items } = await recallAs(given, colleague.userId, {
            personal: true,
            question: marker,
            budget,
          });
          return items.some(({ text }) => text.includes(marker));
        } catch (error) {
          return String(error);
        }
      };
      const read = await recall(failing);

      expect({ read, answered: await recall(env) }).toStrictEqual({
        read: "Error: Connect did not answer",
        answered: true,
      });
    }
  );

  it(
    "hides a connection's files when its drive stalled, however recently another of its syncs listed everything, and not when only that other one stalled",
    setUpTime,
    async () => {
      const [owner, reader] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const marker = markerOf();
      const now = Date.now();
      const connectionId = await syncedConnectionOf(owner.userId, now);
      await addSource(env, {
        source: syncedSourceOf(connectionId),
        change: crypto.randomUUID(),
        text: `Supplier list ${marker}`,
        readers: syncedReaders(connectionId, [
          {
            kind: "account",
            provider: "microsoft",
            tenant: acmeTenant,
            account: String(reader.person.oid),
          },
        ]),
      });
      // Its mail, which places every message in the owner's own store.
      await env.DB.prepare(
        "INSERT INTO brain_sync_sources (connection_id, feed, place, person_id, provider, tenant, account, cursor, listing, listing_open, due_at, last_success_at, listed_at, added, changed, removed, relisting, relist_at, leaves_owed, kind, dropped, relist_catch_up) SELECT connection_id, 'gmail', '', person_id, provider, tenant, account, NULL, 1, 0, due_at, ?1, ?1, 0, 0, 0, 0, relist_at, 0, NULL, 0, 0 FROM brain_sync_sources WHERE connection_id = ?2 AND feed = 'drive'"
      )
        .bind(now, connectionId)
        .run();
      const feedListedAt = async (feed: string, at: number) => {
        await env.DB.prepare(
          "UPDATE brain_sync_sources SET listed_at = ? WHERE connection_id = ? AND feed = ?"
        )
          .bind(at, connectionId, feed)
          .run();
      };
      const reads = async () =>
        await readAt(now, async () => await finds(reader.userId, marker));
      const both = await reads();
      await feedListedAt("drive", now - stalledAfterMs - 1);
      const driveStalled = await reads();
      await feedListedAt("drive", now);
      await feedListedAt("gmail", now - stalledAfterMs - 1);

      expect({ both, driveStalled, mailStalled: await reads() }).toStrictEqual({
        both: true,
        driveStalled: false,
        mailStalled: true,
      });
    }
  );

  it(
    "hides the memories drawn from a shared file and each of its versions with it once its connection is disconnected",
    setUpTime,
    async () => {
      const [owner, colleague] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      await connectDrive(colleague);
      const name = `Acme${markerOf()}`;
      await answeringProvider((requests) => {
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
      const { connectionId } = await sharing(owner, {
        renewal: `Mail from ${name}: we renew the contract next Friday.`,
      });
      await workBrain(env, new Date(Date.now() + pollMs), noProducers);
      const key = await env.DB.prepare(
        "SELECT key FROM brain_sync_items WHERE connection_id = ?"
      )
        .bind(connectionId)
        .first<string>("key");
      const seen = async () => {
        const { memories } = await recallAs(env, colleague.userId, {
          personal: true,
          question: name,
          budget,
        });
        const version = await readSourceVersionAs(env, colleague.userId, {
          source: { producer: "sync", id: key ?? "" },
          version: 1,
        });
        return {
          memory: memories.some((memory) =>
            JSON.stringify(memory).includes(name)
          ),
          version: version?.text.includes(name) ?? false,
        };
      };
      const before = await seen();
      await owner.api.connections.disconnect(connectionId);

      expect({ before, after: await seen() }).toStrictEqual({
        before: { memory: true, version: true },
        after: { memory: false, version: false },
      });
    }
  );

  it(
    "keeps no pair of an erased owner's connections, and gives nobody their shared files",
    setUpTime,
    async () => {
      const [admin, owner, colleague] = await Promise.all([
        signedInApi(idp, "admin"),
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      await connectDrive(colleague);
      const marker = markerOf();
      const { connectionId } = await sharing(owner, {
        [`forecast-${marker}`]: `Forecast ${marker}`,
      });
      const before = {
        found: await finds(colleague.userId, marker),
        pairs: await pairsOf(connectionId),
      };
      await admin.api.members.remove(owner.userId);
      const erased = await admin.api.members.erase(
        owner.userId,
        String(owner.person.name)
      );
      // Before any step of the sync's own.
      const rightAfter = await pairsOf(connectionId);
      await drainAuditOutboxes(env);
      await syncDrives();

      expect({
        before,
        connect: erased.areas.find(({ area }) => area === "connect")?.state,
        rightAfter,
        after: {
          found: await finds(colleague.userId, marker),
          pairs: await pairsOf(connectionId),
        },
      }).toStrictEqual({
        // Its readers: the owner's account and the domain.
        before: { found: true, pairs: 2 },
        connect: "complete",
        rightAfter: 0,
        after: { found: false, pairs: 0 },
      });
    }
  );

  it(
    "hides what an owner shared from the moment an admin removes them",
    setUpTime,
    async () => {
      const [admin, owner, colleague] = await Promise.all([
        signedInApi(idp, "admin"),
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      await connectDrive(colleague);
      const marker = markerOf();
      await sharing(owner, { [`terms-${marker}`]: `Supplier terms ${marker}` });
      const before = await finds(colleague.userId, marker);
      await admin.api.members.remove(owner.userId);

      expect({
        before,
        after: await finds(colleague.userId, marker),
      }).toStrictEqual({ before: true, after: false });
    }
  );

  it(
    "hides what an owner shared while they are a guest, or banned for any reason but the directory's suspension",
    setUpTime,
    async () => {
      const [owner, colleague] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      await connectDrive(colleague);
      const marker = markerOf();
      await sharing(owner, { [`brief-${marker}`]: `Brief ${marker}` });
      const before = await finds(colleague.userId, marker);
      await env.DB.prepare(
        "UPDATE members SET role = 'guest' WHERE user_id = ?"
      )
        .bind(owner.userId)
        .run();
      const asGuest = await finds(colleague.userId, marker);
      await env.DB.prepare("UPDATE members SET role = 'user' WHERE user_id = ?")
        .bind(owner.userId)
        .run();
      // A ban the directory didn't make, as Better Auth's admin plugin
      // can set one.
      await env.DB.prepare(
        "UPDATE users SET banned = 1, ban_reason = 'spam' WHERE id = ?"
      )
        .bind(owner.userId)
        .run();

      expect({
        before,
        asGuest,
        banned: await finds(colleague.userId, marker),
      }).toStrictEqual({ before: true, asGuest: false, banned: false });
    }
  );

  it(
    "takes a file from a reader who no longer proves they are among its readers, and from everyone once the record of its readers is missing",
    setUpTime,
    async () => {
      const [owner, colleague, other] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const theirs = await connectDrive(colleague);
      await connectDrive(other);
      const marker = markerOf();
      const { connectionId } = await sharing(owner, {
        [`budget-${marker}`]: `Budget ${marker}`,
      });
      const before = {
        colleague: await finds(colleague.userId, marker),
        other: await finds(other.userId, marker),
      };
      // The colleague's one proof of their address at the domain goes.
      await colleague.api.connections.disconnect(theirs.connectionId);
      const withoutProof = {
        colleague: await finds(colleague.userId, marker),
        other: await finds(other.userId, marker),
      };
      // The pairs the file is kept for, as no batch that wrote its readers
      // could leave them: nobody holds one.
      await env.DB.prepare(
        "DELETE FROM sync_reader_pairs WHERE connection_id = ?"
      )
        .bind(connectionId)
        .run();

      expect({
        before,
        withoutProof,
        withoutPairs: {
          other: await finds(other.userId, marker),
          owner: await finds(owner.userId, marker),
          kept: await keptShared(connectionId),
        },
      }).toStrictEqual({
        before: { colleague: true, other: true },
        withoutProof: { colleague: false, other: true },
        withoutPairs: { other: false, owner: false, kept: 1 },
      });
    }
  );

  it("keeps no reader of a file whose add an erasure refused, the add after the erase", async () => {
    const owner = await signedInApi(idp, "user");
    const connectionId = await syncedConnectionOf(owner.userId);
    const source = syncedSourceOf(connectionId);
    const readers = syncedReaders(connectionId, [
      {
        kind: "account",
        provider: "microsoft",
        tenant: acmeTenant,
        account: `someone-${unique()}`,
      },
    ]);
    const add = async () => {
      try {
        await addSource(env, {
          source,
          change: crypto.randomUUID(),
          text: `Minutes ${markerOf()}`,
          readers,
        });
        return "added";
      } catch (error) {
        return brainSourceErrors.codeOf(error);
      }
    };
    const added = await add();
    const kept = await pairsOf(connectionId);
    // Erased as sync erases a deleted file, before an add of it lands.
    await eraseSyncedSource(env, { source, readers, reason: "deleted" });
    const erased = await pairsOf(connectionId);

    expect({
      added,
      kept,
      erased,
      refused: await add(),
      after: await pairsOf(connectionId),
    }).toStrictEqual({
      added: "added",
      kept: 1,
      erased: 0,
      refused: "brain.source_erased",
      after: 0,
    });
  });

  it("reads the reader's own connection's files and then the first of others' a reader's room for groups holds, leaves out the rest, and says so", async () => {
    const [owner, reader] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    const word = markerOf();
    const account: SourceReader = {
      kind: "account",
      provider: "microsoft",
      tenant: acmeTenant,
      account: String(reader.person.oid),
    };
    // Ten connections of the owner's, each sharing a file with the
    // reader, in the order of their IDs.
    const files = await Promise.all(
      Array.from({ length: 10 }, async (_, index) => {
        const connectionId = await syncedConnectionOf(
          owner.userId,
          undefined,
          `${String(index).padStart(2, "0")}-${unique()}`
        );
        const marker = markerOf();
        await addSource(env, {
          source: syncedSourceOf(connectionId),
          change: crypto.randomUUID(),
          text: `Price sheet ${word} ${marker}`,
          readers: syncedReaders(connectionId, [account]),
        });
        return marker;
      })
    );
    // The reader's own connection, after all of those by ID, shares a file
    // of theirs with their own account.
    const ownConnection = await syncedConnectionOf(
      reader.userId,
      undefined,
      `zz-${unique()}`
    );
    const own = markerOf();
    await addSource(env, {
      source: syncedSourceOf(ownConnection),
      change: crypto.randomUUID(),
      text: `Price sheet ${word} ${own}`,
      readers: syncedReaders(ownConnection, [account]),
    });
    const read = async () =>
      await Promise.all(
        [...files, own].map(
          async (marker) => await finds(reader.userId, marker)
        )
      );
    const all = await read();
    // The reader in so many teams that a few groups are left for pairs.
    const teams = Array.from({ length: 990 }, () => crypto.randomUUID());
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO teams (id, name, organization_id, created_at) SELECT value, 'Team ' || value, 'organization', ? FROM json_each(?)"
      ).bind(now, JSON.stringify(teams)),
      env.DB.prepare(
        "INSERT INTO team_members (id, team_id, user_id, created_at) SELECT value, value, ?, ? FROM json_each(?)"
      ).bind(reader.userId, now, JSON.stringify(teams)),
    ]);
    const warned = vi.spyOn(console, "warn").mockReturnValue();
    try {
      const crowded = await read();
      expect({
        all,
        first: crowded[0],
        last: crowded.at(-2),
        own: crowded.at(-1),
        said: warned.mock.calls.some(([logged]) =>
          JSON.stringify(logged).includes("brain.reader_pairs_left_out")
        ),
      }).toStrictEqual({
        all: [...files, own].map(() => true),
        first: true,
        last: false,
        own: true,
        said: true,
      });
    } finally {
      await env.DB.prepare(
        "DELETE FROM teams WHERE id IN (SELECT value FROM json_each(?))"
      )
        .bind(JSON.stringify(teams))
        .run();
    }
  });
});
