import type { BrainSourcesHeld } from "@grasp-os/shared/brain-sync";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { syncErrors } from "@grasp-os/shared/sync";
import { runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { pollTimeoutMs } from "../src/events/declared-events.ts";
import { requestsPerSync } from "../src/events/event-polling.ts";
import { brainListingDayMs } from "../src/sync/brain-listings.ts";
import { syncIndex } from "../src/sync/sync-index.ts";
import {
  auditEvents,
  connectWith,
  someone,
  classesNow,
  trackRunners,
} from "./connect.ts";
import {
  samplePlacesHeader,
  samplePlacesHost,
} from "./fixtures/sample-places-connector.ts";
import { fakeInternet } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";

// The Brain reading a sync of places a personal connection's account
// lists itself (sync/brain-listings.ts, sync/brain-places.ts `brainMayRead`),
// as a mailbox's folders: `brain-folders` of `sample-places` (test/fixtures),
// through connect's public path as core's clock drives it, the app faked
// at the network's edge. The ways it can go wrong come first:
//
// - A sync of listed places read on a shared connection.
// - A place connect didn't list read: a source row at a place another
//   connection's list holds, or another sync's, or one a listing under
//   way found but that no whole listing did.
// - The list replaced by a listing given up part-way, so the folders it
//   didn't reach are stopped and their indexes erased.
// - Pages of two listings mixed into one list: a read held up while
//   another call restarts the listing, whose cursors repeat, landing.
// - A listing of another connector's sync of the same name read.
// - A listing the app holds up keeping core's call past a poll's time.
// - A read at one folder reaching another.
// - The list outliving its connection or its person.
// - Listing anything for a sync core doesn't take, so a release that
//   declares one reads no folders until core takes it.

// Registered first: the internet hands sign-in's own requests on to them.
fakeProviders();

const folders = "sample-places/brain-folders";

/**
 * A page of an account's folders, from a cursor, answered once it is
 * `held` no longer, saying it was asked for; or a failure; or the cursor
 * gone, which the app no longer knows. Flags, each side looking: a
 * promise one request context resolves wakes its waiter in that context,
 * which in workerd ends with that request's.
 */
type FolderPage =
  | {
      folders: string[];
      next: string | null;
      held?: { asked: boolean; released: boolean };
    }
  | "fail"
  | "gone";

/**
 * The folders each key's account lists, from each cursor (`""` the
 * first): a page, or pages answered in turn, one a request; none, unless a
 * test says.
 */
let folderPages: Record<string, Record<string, FolderPage | FolderPage[]>> = {};

/** The account a key signs in to: each connection another. */
let accounts = 0;

/** Whose the account a key signs in to is, by their address. */
let signingIn = "";

const { sent } = fakeInternet(async (request, url) => {
  if (url.hostname !== samplePlacesHost) {
    return new Response("Taken");
  }
  if (url.pathname === "/v1/me") {
    accounts += 1;
    return Response.json({ id: `account-${accounts}`, email: signingIn });
  }
  const key = request.headers.get(samplePlacesHeader) ?? "";
  if (url.pathname === "/v1/folders") {
    const answers = folderPages[key]?.[url.searchParams.get("from") ?? ""];
    const page = (Array.isArray(answers) ? answers.shift() : answers) ?? {
      folders: [],
      next: null,
    };
    if (page === "fail") {
      return Response.json({ error: "Unavailable" }, { status: 500 });
    }
    if (page === "gone") {
      return Response.json({ error: "Gone" }, { status: 410 });
    }
    if (page.held !== undefined) {
      page.held.asked = true;
    }
    while (page.held?.released === false) {
      // oxlint-disable-next-line no-await-in-loop -- until the test lets it go
      await scheduler.wait(5);
    }
    return Response.json({ folders: page.folders, next: page.next });
  }
  const text = /^\/v1\/folders\/[^/]+\/texts\/(?<id>[^/]+)$/u.exec(url.pathname)
    ?.groups?.id;
  if (text !== undefined) {
    return Response.json({ text: `Text of ${text}` });
  }
  const folder = /^\/v1\/folders\/(?<folder>[^/]+)\/items$/u.exec(url.pathname)
    ?.groups?.folder;
  if (folder !== undefined) {
    return Response.json({
      items: [{ id: `${folder}-m1`, title: `Mail in ${folder}` }],
    });
  }
  return Response.json({ items: [] });
});

const audit = auditEvents();

/** A connection to the sample app, `scope`, made by `person` with `key`. */
const connected = async (
  scope: "personal" | "shared",
  key: string,
  person = someone("admin")
): Promise<string> => {
  signingIn = person.email;
  const { connectionId } = await exports.default.connectWithKey({
    classes: classesNow.classes,
    person,
    provider: "sample-places",
    scope,
    key,
  });
  return connectionIdSchema.parse(connectionId);
};

/** Core naming `connections` and the `syncs` it takes: the folders, unless said. */
const syncBrain = async (
  connections: readonly string[],
  syncs: readonly string[] = [folders]
): Promise<BrainSourcesHeld> =>
  await exports.default.syncBrainSources({
    connections: [...connections],
    syncs: [...syncs],
    dropped: [],
  });

/** Each source of the Brain's on `connection`, as `<type>:<resource>`. */
const sourcesOn = async (connection: string): Promise<string[]> => {
  const { results } = await env.DB.prepare(
    "SELECT type, resource FROM event_sources WHERE connection_id = ? AND consumer = 'brain' ORDER BY type, resource"
  )
    .bind(connection)
    .all<{ type: string; resource: string }>();
  return results.map(({ type, resource }) => `${type}:${resource}`);
};

/** The rows connect keeps of `connection`'s listings, both tables. */
const listingRows = async (connection: string): Promise<number> => {
  const [listings, places] = await env.DB.batch<{ count: number }>([
    env.DB.prepare(
      "SELECT count(*) AS count FROM brain_listings WHERE connection_id = ?"
    ).bind(connection),
    env.DB.prepare(
      "SELECT count(*) AS count FROM brain_listed_places WHERE connection_id = ?"
    ).bind(connection),
  ]);
  return (listings?.results[0]?.count ?? 0) + (places?.results[0]?.count ?? 0);
};

const pageEventSchema = z.looseObject({
  payload: z.looseObject({
    records: z.array(z.looseObject({ id: z.string() })),
  }),
});

/** The IDs of the records of the Brain's pages core takes now, acked. */
const taken = async (): Promise<string[]> => {
  const pages = await exports.default.takeBrainPages();
  await exports.default.ackBrainPages({
    done: pages.map(({ id }) => id),
    failed: [],
    triggered: [],
    expired: [],
    rejected: [],
  });
  return pages
    .flatMap(({ event }) =>
      pageEventSchema
        .parse(JSON.parse(event))
        .payload.records.map(({ id }) => id)
    )
    .toSorted();
};

/** The paths of the requests to the app's folders, but those of its folders' texts. */
const folderReads = (since = 0): string[] =>
  sent
    .slice(since)
    .filter(({ path }) => path.startsWith("/v1/folders"))
    .map(({ path }) => path);

/** What connect answers core's read of the records `ids` at `place` on `connection`, or its code. */
const contentAt = async (
  connection: string,
  place: string,
  ids: readonly string[]
): Promise<unknown> => {
  try {
    return await exports.default.readSyncContent({
      connectionId: connection,
      type: folders,
      place,
      ids: [...ids],
    });
  } catch (error) {
    return syncErrors.codeOf(error) ?? String(error);
  }
};

/** Whether the index of the Brain's folder `place` on `connection` holds any record. */
const indexHolds = async (
  connection: string,
  place: string
): Promise<boolean> =>
  await runInDurableObject(
    syncIndex(env, { connectionId: connection, feed: folders, place }),
    (_instance, state) =>
      state.storage.sql.exec("SELECT 1 FROM records LIMIT 1").toArray().length >
      0
  );

/** A source of the Brain's at `place` on `connection`, as no listing started it. */
const planted = async (connection: string, place: string): Promise<void> => {
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO event_sources (id, connection_id, type, resource, poll_at, created_at, updated_at, consumer) VALUES (?, ?, ?, ?, ?, ?, ?, 'brain')"
  )
    .bind(crypto.randomUUID(), connection, folders, place, now, now, now)
    .run();
};

/** The clock moved on by `ms`. */
const later = (ms: number): void => {
  vi.setSystemTime(Date.now() + ms);
};

describe("the Brain's places a personal connection's account lists", () => {
  afterEach(() => {
    folderPages = {};
    vi.useRealTimers();
  });

  it("charges listings across ranges to one request budget and one listing window", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const accountsToList = [
      await connected("personal", "first"),
      await connected("personal", "second"),
      await connected("personal", "last"),
    ];
    const [first, second, last] = z
      .tuple([connectionIdSchema, connectionIdSchema, connectionIdSchema])
      .parse(accountsToList.toSorted());
    const page = async (id: string, progress?: BrainSourcesHeld["next"]) =>
      await exports.default.syncBrainSources({
        connections: [id],
        range: {
          after: progress?.after ?? null,
          through: id === last ? null : id,
          progress,
        },
        syncs: [folders],
        dropped: [],
      });
    const one = await page(first);
    const two = await page(second, one.next);
    expect(two.next?.left).toBe(requestsPerSync - 4);
    later(pollTimeoutMs);
    const three = await page(last, two.next);
    expect(three.listed).toStrictEqual([]);
    expect(folderReads()).toHaveLength(2);
    const resumed = await syncBrain([first, second, last]);
    expect(resumed.listed).toHaveLength(3);
    expect(folderReads()).toHaveLength(3);
  });

  it("reads each folder the account lists as a source of its own, tells core the list and its version, and lists again only a day later", async () => {
    folderPages = {
      "list-key": { "": { folders: ["inbox", "archive"], next: null } },
    };
    const personal = await connected("personal", "list-key");
    const before = sent.length;
    const first = await syncBrain([personal]);
    const read = await taken();
    const reads = folderReads(before).toSorted();
    later(brainListingDayMs - 60_000);
    const sameDay = await syncBrain([personal]);
    expect({
      listed: first.listed,
      sources: await sourcesOn(personal),
      read,
      reads,
      sameDay: sameDay.listed,
      listings: folderReads(before).filter((path) => !path.includes("/items")),
    }).toStrictEqual({
      listed: [
        {
          connectionId: personal,
          feed: "brain-folders",
          version: 1,
          places: ["archive", "inbox"],
        },
      ],
      sources: [`${folders}:archive`, `${folders}:inbox`],
      read: ["archive-m1", "inbox-m1"],
      reads: [
        "/v1/folders",
        "/v1/folders/archive/items",
        "/v1/folders/inbox/items",
      ],
      sameDay: first.listed,
      listings: ["/v1/folders"],
    });
  });

  it("stops a folder a day's listing no longer finds, erasing its index, and reads nothing of it from then on", async () => {
    folderPages = {
      "gone-key": { "": { folders: ["inbox", "archive"], next: null } },
    };
    const personal = await connected("personal", "gone-key");
    await syncBrain([personal]);
    await taken();
    const held = await indexHolds(personal, "archive");
    folderPages = { "gone-key": { "": { folders: ["inbox"], next: null } } };
    later(brainListingDayMs);
    const { listed } = await syncBrain([personal]);
    const recorded = await audit.events();
    const stopped = recorded.filter(
      ({ action, target, detail }) =>
        action === "connection.events.stopped" &&
        target?.id === personal &&
        detail?.type === folders
    );
    expect({
      held,
      listed,
      sources: await sourcesOn(personal),
      left: await indexHolds(personal, "archive"),
      stopped: stopped.length,
      content: await contentAt(personal, "archive", ["archive-m1"]),
    }).toStrictEqual({
      held: true,
      listed: [
        {
          connectionId: personal,
          feed: "brain-folders",
          version: 2,
          places: ["inbox"],
        },
      ],
      sources: [`${folders}:inbox`],
      left: false,
      stopped: 1,
      content: "sync.not_found",
    });
  });

  it("replaces the list only once a listing reaches its end: one under way or given up part-way stops no folder it didn't reach", async () => {
    folderPages = {
      "paged-key": { "": { folders: ["inbox", "archive"], next: null } },
    };
    const personal = await connected("personal", "paged-key");
    await syncBrain([personal]);
    folderPages = {
      "paged-key": { "": { folders: ["inbox"], next: "2" }, "2": "fail" },
    };
    later(brainListingDayMs);
    const underWay = await syncBrain([personal]);
    const underWaySources = await sourcesOn(personal);
    later(60_000);
    const failed = await syncBrain([personal]);
    const failedSources = await sourcesOn(personal);
    folderPages = {
      "paged-key": {
        "": { folders: ["inbox"], next: "2" },
        "2": { folders: ["sent"], next: null },
      },
    };
    const before = sent.length;
    later(60 * 60_000);
    const ended = await syncBrain([personal]);
    const whole = (places: string[], version: number) => [
      { connectionId: personal, feed: "brain-folders", version, places },
    ];
    expect({
      underWay: underWay.listed,
      underWaySources,
      failed: failed.listed,
      failedSources,
      resumed: folderReads(before).filter((path) => !path.includes("/items")),
      ended: ended.listed,
      endedSources: await sourcesOn(personal),
    }).toStrictEqual({
      underWay: whole(["archive", "inbox"], 1),
      underWaySources: [`${folders}:archive`, `${folders}:inbox`],
      failed: whole(["archive", "inbox"], 1),
      failedSources: [`${folders}:archive`, `${folders}:inbox`],
      // It goes on from where it was, never from the start.
      resumed: ["/v1/folders?from=2"],
      ended: whole(["inbox", "sent"], 2),
      endedSources: [`${folders}:inbox`, `${folders}:sent`],
    });
  });

  it("skips a queued listing another sync finished while the first account was being listed", async () => {
    const first = await connected("personal", "first-key");
    const second = await connected("personal", "second-key");
    // Both will be due, the never-listed account first. Finishing the
    // second listing changes its generation but leaves its cursor null.
    await syncBrain([second]);
    later(brainListingDayMs);
    const held = { asked: false, released: false };
    folderPages = {
      "first-key": { "": { folders: [], next: null, held } },
    };
    const { via, loads } = trackRunners();
    const before = sent.length;
    const stalled = via.syncBrainSources({
      connections: [first, second],
      range: { after: null, through: first > second ? first : second },
      syncs: [folders],
      dropped: [],
    });
    try {
      while (!held.asked) {
        // oxlint-disable-next-line no-await-in-loop -- until the first listing reaches the app
        await scheduler.wait(5);
      }
      await syncBrain([second]);
    } finally {
      held.released = true;
    }
    const { listed, next } = await stalled;
    expect({
      versions: Object.fromEntries(
        listed.map(({ connectionId, version }) => [connectionId, version])
      ),
      requests: folderReads(before),
      loads: loads(),
      left: next?.left,
    }).toStrictEqual({
      versions: { [first]: 1, [second]: 2 },
      requests: ["/v1/folders", "/v1/folders"],
      loads: { kept: 0, fresh: 1 },
      left: requestsPerSync - 4,
    });
  });

  it("lands no read held up while another call restarted its listing, though the cursor it read from is the listing's again", async () => {
    folderPages = {
      "race-key": { "": { folders: ["inbox", "archive"], next: null } },
    };
    const personal = await connected("personal", "race-key");
    await syncBrain([personal]);
    const held = { asked: false, released: false };
    folderPages = {
      "race-key": {
        "": [
          { folders: ["old-first"], next: "2" },
          { folders: ["new-first"], next: "2" },
        ],
        "2": [
          {
            folders: ["old-second"],
            next: null,
            held,
          },
          "gone",
          { folders: ["new-second"], next: null },
        ],
      },
    };
    later(brainListingDayMs);
    // The old listing's first page; then its second, held up at the app.
    await syncBrain([personal]);
    const stalled = syncBrain([personal]);
    let restarted: BrainSourcesHeld;
    try {
      while (!held.asked) {
        // oxlint-disable-next-line no-await-in-loop -- until the app is asked
        await scheduler.wait(5);
      }
      // Its second again, from a call beside it: the app no longer knows
      // the cursor, so the listing starts again, back at the same cursor.
      await syncBrain([personal]);
      restarted = await syncBrain([personal]);
    } finally {
      held.released = true;
    }
    const landed = await stalled;
    const ended = await syncBrain([personal]);
    const whole = (places: string[], version: number) => [
      { connectionId: personal, feed: "brain-folders", version, places },
    ];
    expect({
      restarted: restarted.listed,
      landed: landed.listed,
      ended: ended.listed,
      sources: await sourcesOn(personal),
    }).toStrictEqual({
      restarted: whole(["archive", "inbox"], 1),
      landed: whole(["archive", "inbox"], 1),
      ended: whole(["new-first", "new-second"], 2),
      sources: [`${folders}:new-first`, `${folders}:new-second`],
    });
  });

  it("gives up a listing the app holds past a poll's time, starting no folder of it, and lists again only an hour later", async () => {
    const held = { asked: false, released: false };
    folderPages = {
      "slow-key": { "": { folders: ["inbox"], next: null, held } },
    };
    const personal = await connected("personal", "slow-key");
    // The call's deadline is a timer: faked here, in the test's own
    // context, where the sync below runs.
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(now);
    const syncing = connectWith({}).syncBrainSources({
      connections: [personal],
      syncs: [folders],
      dropped: [],
    });
    try {
      while (!held.asked) {
        // oxlint-disable-next-line no-await-in-loop -- until the app is asked
        await scheduler.wait(5);
      }
      vi.advanceTimersByTime(pollTimeoutMs);
    } finally {
      held.released = true;
    }
    const { listed } = await syncing;
    const listing = await env.DB.prepare(
      "SELECT due_at AS dueAt, generation FROM brain_listings WHERE connection_id = ?"
    )
      .bind(personal)
      .first();
    expect({
      listed,
      sources: await sourcesOn(personal),
      listing,
    }).toStrictEqual({
      listed: [],
      sources: [],
      // A failed listing waits an hour (sync/brain-listings.ts
      // `listingRetryMs`).
      listing: { dueAt: now + pollTimeoutMs + 60 * 60_000, generation: 1 },
    });
  });

  it("reads no listing of another connector's sync of the same name, though one is due on a connection core names", async () => {
    folderPages = {
      "own-key": { "": { folders: ["inbox"], next: null } },
      "twin-key": { "": { folders: ["theirs"], next: null } },
    };
    const own = await connected("personal", "own-key");
    const twin = await connected("personal", "twin-key");
    // The twin's connection, as another connector's that declares a
    // `brain-folders` too, with a listing of it due since long ago.
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE connections SET server = 'sample-key', provider = 'sample-key' WHERE id = ?"
      ).bind(twin),
      env.DB.prepare(
        "INSERT INTO brain_listings (connection_id, feed, cursor, due_at, listed_at, version, generation) VALUES (?, 'brain-folders', NULL, 0, NULL, 0, 0)"
      ).bind(twin),
    ]);
    const before = sent.length;
    const { listed } = await syncBrain([own, twin]);
    const twinListing = await env.DB.prepare(
      "SELECT due_at AS dueAt, generation FROM brain_listings WHERE connection_id = ?"
    )
      .bind(twin)
      .first();
    expect({
      listed,
      twinListing,
      listings: folderReads(before).filter((path) => !path.includes("/items")),
    }).toStrictEqual({
      listed: [
        {
          connectionId: own,
          feed: "brain-folders",
          version: 1,
          places: ["inbox"],
        },
      ],
      twinListing: { dueAt: 0, generation: 0 },
      listings: ["/v1/folders"],
    });
  });

  it("never lists, nor reads, a sync of listed places on a shared connection, though rows for one are planted", async () => {
    folderPages = {
      "shared-key": { "": { folders: ["inbox"], next: null } },
    };
    const shared = await connected("shared", "shared-key");
    const before = sent.length;
    const { listed } = await syncBrain([shared]);
    const rows = await listingRows(shared);
    await env.DB.prepare(
      "INSERT INTO brain_listed_places (connection_id, feed, place, whole) VALUES (?, 'brain-folders', 'inbox', 1)"
    )
      .bind(shared)
      .run();
    await planted(shared, "inbox");
    const content = await contentAt(shared, "inbox", ["inbox-m1"]);
    await syncBrain([shared]);
    expect({
      listed,
      rows,
      content,
      sources: await sourcesOn(shared),
      reads: folderReads(before),
    }).toStrictEqual({
      listed: [],
      rows: 0,
      content: "sync.not_found",
      sources: [],
      reads: [],
    });
  });

  it("reads each connection's folders apart, and no place its own whole listing didn't find: another's, another sync's, or one a listing under way found", async () => {
    folderPages = {
      "own-key": { "": { folders: ["inbox"], next: null } },
      "other-key": { "": { folders: ["theirs"], next: null } },
    };
    const own = await connected("personal", "own-key");
    const other = await connected("personal", "other-key");
    const { listed } = await syncBrain([own, other]);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO brain_listed_places (connection_id, feed, place, whole) VALUES (?, 'folders', 'hidden', 1), (?, 'brain-folders', 'pending', 0)"
      ).bind(own, own),
    ]);
    for (const place of ["theirs", "hidden", "pending"]) {
      // oxlint-disable-next-line no-await-in-loop -- one row at a time
      await planted(own, place);
    }
    const contents = await Promise.all(
      ["inbox", "theirs", "hidden", "pending"].map(
        async (place) => await contentAt(own, place, [`${place}-m1`])
      )
    );
    const before = sent.length;
    await syncBrain([own, other]);
    expect({
      listed: listed.toSorted((x, y) =>
        x.connectionId.localeCompare(y.connectionId)
      ),
      contents,
      own: await sourcesOn(own),
      other: await sourcesOn(other),
      reads: folderReads(before),
    }).toStrictEqual({
      listed: [
        {
          connectionId: own,
          feed: "brain-folders",
          version: 1,
          places: ["inbox"],
        },
        {
          connectionId: other,
          feed: "brain-folders",
          version: 1,
          places: ["theirs"],
        },
      ].toSorted((x, y) => x.connectionId.localeCompare(y.connectionId)),
      contents: [
        {
          contents: [
            {
              id: "inbox-m1",
              content: { type: "text", text: "Text of inbox-m1" },
            },
          ],
          notHeld: [],
        },
        "sync.not_found",
        "sync.not_found",
        "sync.not_found",
      ],
      own: [`${folders}:inbox`],
      other: [`${folders}:theirs`],
      reads: [],
    });
  });

  it("reads a folder only at that folder: its read asks for another folder's items, which never leave connect", async () => {
    folderPages = { "probe-key": { "": { folders: ["probe"], next: null } } };
    const personal = await connected("personal", "probe-key");
    const before = sent.length;
    await syncBrain([personal]);
    expect({
      read: await taken(),
      reads: folderReads(before),
    }).toStrictEqual({
      read: ["probe-m1"],
      reads: ["/v1/folders", "/v1/folders/probe/items"],
    });
  });

  it("lists nothing for a sync core doesn't take", async () => {
    folderPages = { "untaken-key": { "": { folders: ["inbox"], next: null } } };
    const personal = await connected("personal", "untaken-key");
    const before = sent.length;
    const { listed } = await syncBrain(
      [personal],
      ["sample-places/brain-notes"]
    );
    const sources = await sourcesOn(personal);
    expect({
      listed,
      rows: await listingRows(personal),
      sources: sources.filter((source) => source.startsWith(folders)),
      reads: folderReads(before),
    }).toStrictEqual({ listed: [], rows: 0, sources: [], reads: [] });
  });

  it("deletes a connection's list as it is disconnected, and a person's as they are erased", async () => {
    folderPages = {
      "leaving-key": { "": { folders: ["inbox"], next: null } },
      "erased-key": { "": { folders: ["inbox"], next: null } },
    };
    const person = someone("admin");
    const leaving = await connected("personal", "leaving-key", person);
    const erased = someone("admin");
    const theirs = await connected("personal", "erased-key", erased);
    await syncBrain([leaving, theirs]);
    const held = [await listingRows(leaving), await listingRows(theirs)];
    await exports.default.disconnect({ person, connectionId: leaving });
    await exports.default.erasePersonal({ ownerUserId: erased.userId });
    expect({
      held,
      left: [await listingRows(leaving), await listingRows(theirs)],
    }).toStrictEqual({ held: [2, 2], left: [0, 0] });
  });
});
