import { onedriveContent } from "@grasp-os/connector-microsoft-365/onedrive-items";
import {
  eventsPollMethod,
  syncModeMetaKey,
  syncPollResultSchemaOf,
} from "@grasp-os/runtime/connector";
import type { Api } from "@grasp-os/runtime/connector";
import { syncErrors } from "@grasp-os/shared/sync";
import { env, exports } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { nativeConnector } from "../src/bundled-connectors.ts";
import { eventServer } from "../src/connectors.ts";
import { connections, eventSources } from "../src/db/schema.ts";
import { McpError } from "../src/mcp.ts";
import { recordHash, syncIndex } from "../src/sync-index.ts";
import { pauseWaitedOut } from "./connect.ts";
import { fakeProviders } from "./oauth-provider.ts";
import {
  colleague,
  connected,
  deltaPath,
  drive,
  driveId,
  drivePath,
  file,
  graphHost,
  listedAt,
  oneDriveGraph,
  ownerId,
  ownerOnly,
  sales,
  start,
  storageHost,
} from "./onedrive-graph.ts";
import type { Entry } from "./onedrive-graph.ts";
import { callTool, outputOf, parsedRequests, toolError } from "./tool-calls.ts";

// Microsoft 365's OneDrive as the Brain's items on the declared sync
// (onedrive-items.ts), read through connect against a drive mocked at
// Graph's host (onedrive-graph.ts): through a poll in a fresh isolate of
// the connector and the egress, with each file's content read by ID as
// core reads it, and the read action it is carried by
// (`me.drive.items.content.download`) through connect's call path. The
// ways it can go wrong come first: a version that moves with neither a
// change of the file nor of its sharing, or one other than the native
// sync this replaced wrote for the same file (the cut-over then reads
// every file again, or holds one changed since); content answered at a
// version it wasn't read at, or with no word that the file changed while
// it was read; a reader named whom the file isn't
// shared with (a permission removed, one inherited from a folder the file
// left, a link for anyone or the organisation, a list Graph pages or
// refuses), or one left out (the owner); a change of sharing alone, or an
// un-share, never reaching core; a page that runs out of requests passing
// a file on without its readers, or one that waits on its reads one after
// another past connect's poll limit; a page failing differently by which
// read Graph answered first; a file shared from another drive, or its
// shortcut, taken as the person's own; a removal missed; a page past what a page holds, or an
// entry skipped or passed twice where a page splits Graph's; a lost token
// taken for a failure, or a failure for a lost token; a page cut short
// taken as the listing's end; the token sent to the file's storage, or a
// download followed anywhere else.
//
// Graph answers only a token that holds a right its reference pages list
// for the call, so a sync that needs more than `Files.Read`, the right of
// the class its read action is in, fails here, not in a client's tenant.

const providers = fakeProviders();
const { internet, sentToGraph } = oneDriveGraph(providers);

const declaredType = "microsoft-365/drive";
const tool = "me.drive.items.content.download";

type Mode = "listing" | "changes";

/**
 * What the declared sync on `connectionId` answers a poll in `mode` from
 * `checkpoint`, unchecked: through a fresh isolate and the egress, as
 * connect polls a sync without a place.
 */
const poll = async (
  connectionId: string,
  mode: Mode,
  checkpoint: string | null
) => {
  const [connection] = await drizzle(env.DB)
    .select()
    .from(connections)
    .where(eq(connections.id, connectionId));
  const connector = nativeConnector("microsoft-365");
  const declared = connector?.manifest.events?.drive;
  const action =
    declared === undefined
      ? undefined
      : connector?.manifest.actions[declared.action];
  if (
    connection === undefined ||
    connector === undefined ||
    declared === undefined ||
    action === undefined
  ) {
    throw new Error(`No ${declaredType} to poll on ${connectionId}`);
  }
  const server = await eventServer(
    env,
    connection,
    connector,
    { action, declared },
    null,
    2 * 1024 * 1024,
    10_000
  );
  return await server.send(eventsPollMethod, {
    name: "drive",
    arguments: {},
    cursor: checkpoint,
    _meta: { [syncModeMetaKey]: mode },
  });
};

/** A Brain item as a page carries it, read as far as the tests compare it by. */
const keptRecordSchema = z.looseObject({
  id: z.string(),
  version: z.string(),
  readers: z.array(z.unknown()).nullable(),
});
type KeptRecord = z.infer<typeof keptRecordSchema>;

/** One page of the declared sync, as connect takes it. */
const page = async (
  connectionId: string,
  mode: Mode,
  checkpoint: string | null
) => {
  const read = syncPollResultSchemaOf({ mode, cursor: checkpoint }).parse(
    await poll(connectionId, mode, checkpoint)
  );
  return {
    ...read,
    records: read.records.map((record) => keptRecordSchema.parse(record)),
  };
};

/** What a refusal's data says: its code. */
const refusalDataSchema = z.looseObject({ code: z.string() });

/** The code a poll of the declared sync was refused with. */
const refusalOf = async (
  connectionId: string,
  mode: Mode,
  checkpoint: string | null
): Promise<string> => {
  try {
    await poll(connectionId, mode, checkpoint);
  } catch (error) {
    if (error instanceof McpError) {
      return refusalDataSchema.parse(error.refusal?.data).code;
    }
    throw error;
  }
  return "answered";
};

/** The drive's items as a reader of the declared sync keeps them, and where it goes on. */
interface Kept {
  items: Map<string, KeptRecord>;
  mode: Mode;
  checkpoint: string | null;
}

const fresh = (): Kept => ({
  items: new Map(),
  mode: "listing",
  checkpoint: null,
});

/**
 * Reads the declared sync from where `kept` is until nothing more is due
 * at once, keeping what the pages say as their reader does: a listing's
 * end drops what it didn't list, changes apply their records and
 * deletions. A listing goes on into changes. Returns the pages read.
 */
const readOn = async (connectionId: string, kept: Kept) => {
  const pages: Awaited<ReturnType<typeof page>>[] = [];
  let listed = new Map<string, KeptRecord>();
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- one page after another
    const read = await page(connectionId, kept.mode, kept.checkpoint);
    pages.push(read);
    kept.checkpoint = read.cursor;
    if (kept.mode === "listing") {
      for (const record of read.records) {
        listed.set(record.id, record);
      }
      if (read.hasMore) {
        continue;
      }
      kept.items = listed;
      listed = new Map();
      kept.mode = "changes";
      return pages;
    }
    for (const record of read.records) {
      kept.items.set(record.id, record);
    }
    for (const id of read.deleted ?? []) {
      kept.items.delete(id);
    }
    if (!read.hasMore) {
      return pages;
    }
  }
};

/**
 * Stages a page of `stream` in the declared sync's source's index, the
 * source listened for as core's listener makes it (no place: ""), as
 * connect stages a page it read, each record by its hash, and commits it:
 * the IDs it tells core of as changed, an unchanged record never again.
 */
const indexed = async (
  connectionId: string,
  stream: Mode,
  read: {
    records: readonly { id: string; hash: string }[];
    checkpoint: string;
  }
): Promise<string[]> => {
  const now = new Date();
  await drizzle(env.DB)
    .insert(eventSources)
    .values({
      id: crypto.randomUUID(),
      connectionId,
      type: declaredType,
      resource: "",
      consumer: "brain",
      pollAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
  const source = await drizzle(env.DB)
    .select({ id: eventSources.id })
    .from(eventSources)
    .where(
      and(
        eq(eventSources.connectionId, connectionId),
        eq(eventSources.type, declaredType),
        eq(eventSources.resource, "")
      )
    )
    .get();
  if (source === undefined) {
    throw new Error("No source listened for");
  }
  const index = syncIndex(env, { connectionId, feed: declaredType, place: "" });
  const at = await index.checkpoint(stream);
  const staged = await index.stage({
    source: source.id,
    stream,
    from: at.checkpoint,
    after: at.after,
    records: [...read.records],
    deleted: [],
    checkpoint: read.checkpoint,
    hasMore: false,
    leaseEnds: Date.now(),
    readAt: Date.now(),
    whole: true,
  });
  if (staged.outcome !== "staged") {
    throw new Error(`Not staged: ${staged.outcome}`);
  }
  await index.commit(staged.pageId);
  return staged.changed;
};

/** The records of a page, each by the hash connect stages it by. */
const hashed = async (records: readonly Record<string, unknown>[]) =>
  await Promise.all(
    records.map(async (record) => ({
      id: String(record.id),
      hash: await recordHash(z.json().parse(record)),
    }))
  );

/**
 * Has the declared sync's index hold `ids`, as a page of them core took
 * would: only what the index holds has its content read.
 */
const held = async (
  connectionId: string,
  ids: readonly string[]
): Promise<void> => {
  await indexed(connectionId, "listing", {
    records: await Promise.all(
      ids.map(async (each) => ({ id: each, hash: await recordHash({ each }) }))
    ),
    checkpoint: "held",
  });
};

/** Each record's version and readers, by its ID. */
const versionsAndReaders = (records: readonly KeptRecord[] = []) =>
  Object.fromEntries(
    records.map(({ id, version, readers }) => [id, { version, readers }])
  );

/** The content of `ids` the declared sync reads for core, by ID, the index holding them. */
const contentOf = async (connectionId: string, ids: readonly string[]) => {
  await held(connectionId, ids);
  const read = await exports.default.readSyncContent({
    connectionId,
    type: declaredType,
    place: "",
    ids: [...ids],
  });
  return read.contents;
};

/** The SHA-256 of `text`, in hex. */
const sha256Of = async (text: string): Promise<string> =>
  [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
    ),
  ]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

/**
 * A file's version as the native sync this replaced wrote it, which core's
 * migration keeps its markers by: its eTag, a space, and the SHA-256 in
 * hex of its readers as JSON.
 */
const versionOf = async (eTag: string, readers: unknown): Promise<string> =>
  `${eTag} ${await sha256Of(JSON.stringify(readers))}`;

/** A file's eTag, as `file` gives it: `"{<id>},<n>"`. */
const eTagOf = (id: string, at = 1): string => `"{${id}},${at}"`;

/** Each item's or record's field `field`, by its ID. */
const byId = (
  records: readonly Record<string, unknown>[],
  field: string
): Record<string, unknown> =>
  Object.fromEntries(
    records.map((record): [string, unknown] => [
      String(record.id),
      record[field],
    ])
  );

/** Whether a request to Graph read its delta feed. */
const isFeed = ({ path }: { path: string }): boolean =>
  path.startsWith(`${deltaPath}?`);

/** The preferences a request to Graph stated, as JSON. */
const preferenceOf = ({
  headers,
}: {
  headers: Record<string, string>;
}): string =>
  JSON.stringify({
    prefer: headers.prefer,
    deltaexcludeparent: headers.deltaexcludeparent,
  });

/** Graph's 410 for a delta token it no longer knows. */
const resync = (): Response =>
  Response.json({ error: { code: "resyncRequired" } }, { status: 410 });

/**
 * A feed page Graph cut short: an entry and `link` alone, for every read
 * of the feed but the latest token's.
 */
const cut = (link: Record<string, string>) => (url: URL) =>
  url.pathname === deltaPath && url.searchParams.get("token") !== "latest"
    ? Response.json({ value: [file("other")], ...link })
    : undefined;

/** The token each feed request sent: `null` for none. */
const deltaTokens = (): (string | null)[] =>
  sentToGraph()
    .filter(({ path }) => path.startsWith(`${deltaPath}?`))
    .map(({ path }) =>
      new URL(path, `https://${graphHost}`).searchParams.get("token")
    );

/** `count` files, numbered from `from`. */
const files = (count: number, from = 0): Entry[] =>
  Array.from({ length: count }, (_, index) => file(`file-${from + index}`));

/** Graph's answer limiting a request, asking for 30 seconds. */
const limited = (): Response =>
  Response.json(
    { error: { code: "TooManyRequests" } },
    { status: 429, headers: { "retry-after": "30" } }
  );

/** A permission's grantee: the user `id`. */
const user = (id: string) => ({ user: { id } });

/** Graph's answer of a failure, made for each request: workerd answers none with another's. */
type Failure = () => Response;
const invalid: Failure = () =>
  Response.json({ error: { code: "invalidRequest" } }, { status: 400 });
const broken: Failure = () =>
  Response.json({ error: { code: "generalException" } }, { status: 500 });

/** A folder at the drive's top, with the sharing facet `shared`. */
const folder = (id: string, shared: Record<string, unknown>): Entry => ({
  id,
  name: id,
  eTag: `"{${id}},1"`,
  folder: { childCount: 1 },
  shared,
  parentReference: { driveId, id: "root-id" },
});

/** Each page's records, as how many, and who reads them, in the order they come. */
const shapeOf = (pages: readonly { records: readonly KeptRecord[] }[]) =>
  pages.map(({ records }) => ({
    records: records.length,
    readers: [
      ...new Set(records.map(({ readers }) => JSON.stringify(readers))),
    ],
  }));

/** Each file of `entries` shared with its owner alone. */
const ownedAlone = (entries: readonly Entry[]): Record<string, unknown[]> =>
  Object.fromEntries(entries.map(({ id }) => [id, ownerOnly()]));

/** The drive's owner as the one reader. */
const owner = () => [{ kind: "account", id: ownerId() }];

describe("a person's own OneDrive as the Brain's items", () => {
  it("says of every file its fields, readers and the version the native sync named it by, and its content at that version, through a listing, an edit, a removal, a move away, a shortcut and folders", async () => {
    const { id: connectionId } = await connected(providers);
    // Graph's owner ID in upper case: readers name it in lower case.
    drive.owner = ownerId().toUpperCase();
    const shared = [
      ...ownerOnly(),
      { id: "1", roles: ["read"], grantedToV2: { user: { id: colleague } } },
      { id: "2", roles: ["read"], link: { scope: "organization" } },
    ];
    drive.feed[start] = {
      entries: [
        { id: "root-id", name: "root", root: {}, folder: { childCount: 6 } },
        {
          id: "plans",
          name: "Plans",
          folder: { childCount: 1 },
          parentReference: { driveId },
        },
        file("plan", {
          name: "Plan.docx",
          file: {
            mimeType:
              "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          },
        }),
        file("shared"),
        file("video", { size: 5 * 1024 * 1024 }),
        file("empty", { size: 0 }),
        file("untyped", { file: {} }),
        // Another drive's file, and a shortcut to someone else's: no
        // file of the person's own.
        file("elsewhere", { parentReference: { driveId: "b!other" } }),
        file("shortcut", {
          remoteItem: { id: "x", parentReference: { driveId: "b!other" } },
        }),
      ],
      end: "unused",
    };
    drive.feed[listedAt] = { entries: [], end: "t1" };
    drive.permissions = {
      plan: ownerOnly(),
      shared,
      video: ownerOnly(),
      empty: ownerOnly(),
      untyped: ownerOnly(),
    };
    drive.contents = { plan: "PK-plan", shared: "shared", untyped: "bytes" };

    const kept = fresh();
    const listing = await readOn(connectionId, kept);
    const records = listing.flatMap(({ records: each }) => each);
    const contents = await contentOf(
      connectionId,
      records.map(({ id }) => id)
    );
    const readers = {
      plan: owner(),
      shared: [
        ...owner(),
        { kind: "account", id: colleague },
        { kind: "link" },
      ],
      video: owner(),
      empty: owner(),
      untyped: owner(),
    };
    const recordOf = async (
      id: string,
      title: string,
      read: unknown
    ): Promise<Record<string, unknown>> => ({
      id,
      kind: "file",
      version: await versionOf(eTagOf(id), read),
      changedAt: "2026-11-10T09:00:00Z",
      title,
      readers: read,
      changedBy: ownerId(),
      partOf: null,
    });
    const versions = {
      plan: await versionOf(eTagOf("plan"), readers.plan),
      shared: await versionOf(eTagOf("shared"), readers.shared),
      video: await versionOf(eTagOf("video"), readers.video),
      empty: await versionOf(eTagOf("empty"), readers.empty),
      untyped: await versionOf(eTagOf("untyped"), readers.untyped),
    };
    expect({
      records,
      contents: byId(contents, "content"),
      read: byId(contents, "version"),
    }).toStrictEqual({
      records: [
        await recordOf("plan", "Plan.docx", readers.plan),
        await recordOf("shared", "shared.pdf", readers.shared),
        await recordOf("video", "video.pdf", readers.video),
        await recordOf("empty", "empty.pdf", readers.empty),
        await recordOf("untyped", "untyped.pdf", readers.untyped),
      ],
      contents: {
        plan: {
          type: "file",
          contentType:
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          base64: btoa("PK-plan"),
        },
        shared: {
          type: "file",
          contentType: "application/pdf",
          base64: btoa("shared"),
        },
        // Past 4 MiB, and empty: none to read, at the version they are.
        video: null,
        empty: null,
        untyped: {
          type: "file",
          contentType: "application/octet-stream",
          base64: btoa("bytes"),
        },
      },
      // Each at the version its record names: nothing changed meanwhile.
      read: versions,
    });

    // The listing's catch-up, from the latest token it took when it
    // began: nothing changed meanwhile.
    const caughtUp = await readOn(connectionId, kept);

    // Edited, removed, moved to another drive, made a shortcut, made and
    // removed in one round, a folder removed.
    drive.feed.t1 = {
      entries: [
        file("plan", {
          eTag: '"{plan},2"',
          lastModifiedDateTime: "2026-11-11T09:00:00Z",
          lastModifiedBy: { user: { id: colleague } },
        }),
        { id: "video", deleted: { state: "deleted" } },
        file("untyped", { parentReference: { driveId: "b!other" } }),
        file("shared", { remoteItem: { id: "y" } }),
        file("draft"),
        { id: "draft", deleted: {} },
        { id: "plans", deleted: {} },
      ],
      end: "t2",
    };
    drive.feed.t2 = { entries: [], end: "t2" };
    drive.permissions = { plan: ownerOnly() };
    const changes = await readOn(connectionId, kept);
    expect({
      records: changes.flatMap(({ records: each }) => each),
      deleted: changes.flatMap(({ deleted }) => deleted ?? []).toSorted(),
    }).toStrictEqual({
      records: [
        {
          id: "plan",
          kind: "file",
          version: await versionOf(eTagOf("plan", 2), owner()),
          changedAt: "2026-11-11T09:00:00Z",
          title: "plan.pdf",
          readers: owner(),
          changedBy: colleague,
          partOf: null,
        },
      ],
      // A folder's ID too: one the Brain never held.
      deleted: ["draft", "plans", "shared", "untyped", "video"],
    });
    expect({
      caughtUp: caughtUp.map(({ records: each, deleted }) => [
        each.length,
        deleted?.length,
      ]),
      kept: [...kept.items.keys()].toSorted(),
    }).toStrictEqual({ caughtUp: [[0, 0]], kept: ["empty", "plan"] });
  });

  it("asks Graph's feed for sharing at the roots of its hierarchies and no parents, and the drive and its items with no preference, reading a file's item and sharing again once its bytes came", async () => {
    const { id: connectionId } = await connected(providers);
    drive.feed[start] = { entries: [file("plan")], end: "unused" };
    drive.feed[listedAt] = { entries: [], end: "t1" };
    drive.permissions = { plan: ownerOnly() };
    drive.contents = { plan: "plan" };
    internet.sent.length = 0;
    await readOn(connectionId, fresh());
    await contentOf(connectionId, ["plan"]);
    const asked = sentToGraph();
    const others = asked
      .filter((each) => !isFeed(each))
      .map((each) => [each.path.split("?")[0], each.headers.prefer]);
    expect({
      feeds: [...new Set(asked.filter(isFeed).map(preferenceOf))],
      others: others.slice(0, -2),
      // Sent together, in whichever order they reach Graph.
      after: others
        .slice(-2)
        .toSorted((one, other) => String(one).localeCompare(String(other))),
    }).toStrictEqual({
      feeds: [
        JSON.stringify({
          prefer: "hierarchicalsharing",
          deltaexcludeparent: "true",
        }),
      ],
      // The drive's and the file's sharing, by the listing; the drive's,
      // the file and its bytes, by the content read, then the file and its
      // sharing again.
      others: [
        [drivePath, undefined],
        [`${drivePath}/items/plan/permissions`, undefined],
        [drivePath, undefined],
        [`${drivePath}/items/plan`, undefined],
        [`${drivePath}/items/plan/content`, undefined],
      ],
      after: [
        [`${drivePath}/items/plan`, undefined],
        [`${drivePath}/items/plan/permissions`, undefined],
      ],
    });
  });

  it("pages a drive Graph answers 30 entries a page of, taking no page size, reading the sharing of 12 files a page, splitting Graph's page and going on at its next, none skipped or passed twice", async () => {
    const { id: connectionId } = await connected(providers);
    drive.honoursTop = false;
    drive.graphPage = 30;
    drive.feed[start] = { entries: files(70), end: "unused" };
    drive.feed[listedAt] = { entries: [], end: "t1" };
    drive.permissions = ownedAlone(drive.feed[start].entries);
    const pages = await readOn(connectionId, fresh());
    const ids = pages.flatMap(({ records }) => records.map(({ id }) => id));
    expect({
      sizes: pages.map(({ records }) => records.length),
      ids: ids.length,
      once: new Set(ids).size,
      tokens: deltaTokens(),
    }).toStrictEqual({
      sizes: [12, 12, 6, 12, 12, 6, 10],
      ids: 70,
      once: 70,
      // The latest token, then each of Graph's pages read once a page of
      // ours, split where its files' sharing runs out; a page done where
      // Graph's ends goes on at Graph's next.
      tokens: ["latest", null, null, null, "~30", "~30", "~30", "~60"],
    });
  });

  it("ends a page where Graph's page of 100 ends and reads Graph's next page from its link, each once", async () => {
    const { id: connectionId } = await connected(providers);
    drive.feed[start] = { entries: [], end: "unused" };
    drive.feed[listedAt] = {
      entries: files(300).map(({ id }) => ({ id, deleted: {} })),
      end: "t1",
    };
    const kept = fresh();
    await readOn(connectionId, kept);
    const changes = await readOn(connectionId, kept);
    expect({
      sizes: changes.map((each) => each.deleted?.length),
      once: new Set(changes.flatMap((each) => each.deleted ?? [])).size,
      tokens: deltaTokens(),
    }).toStrictEqual({
      sizes: [100, 100, 100],
      once: 300,
      tokens: ["latest", null, listedAt, `${listedAt}~100`, `${listedAt}~200`],
    });
  });

  it("names more than 100 removals over pages of changes, at most 100 a page, each once", async () => {
    const { id: connectionId } = await connected(providers);
    drive.honoursTop = false;
    drive.feed[start] = { entries: files(250), end: "unused" };
    drive.feed[listedAt] = {
      entries: files(250).map(({ id }) => ({ id, deleted: {} })),
      end: "t1",
    };
    const kept = fresh();
    await readOn(connectionId, kept);
    const changes = await readOn(connectionId, kept);
    const deleted = changes.flatMap((each) => each.deleted ?? []);
    expect({
      sizes: changes.map((each) => each.deleted?.length),
      once: new Set(deleted).size,
      left: kept.items.size,
    }).toStrictEqual({ sizes: [100, 100, 50], once: 250, left: 0 });
  });

  it("starts a new listing once from a token Graph no longer knows, and fails, never starting over, a read that sent none it kept", async () => {
    const { id: connectionId } = await connected(providers);
    drive.feed[start] = { entries: [file("plan")], end: "unused" };
    drive.feed[listedAt] = { entries: [], end: "t1" };
    drive.permissions = { plan: ownerOnly() };
    const kept = fresh();
    await readOn(connectionId, kept);
    // Graph forgot the token the changes go on from: 410 with a resync
    // code, or 404.
    const { feed } = drive;
    drive.feed = Object.fromEntries(
      Object.entries(feed).filter(([token]) => token !== listedAt)
    );
    const gone = await refusalOf(connectionId, "changes", kept.checkpoint);
    drive.answer = (url) =>
      url.pathname === deltaPath && url.searchParams.get("token") === listedAt
        ? Response.json({ error: { code: "itemNotFound" } }, { status: 404 })
        : undefined;
    const missing = await refusalOf(connectionId, "changes", kept.checkpoint);
    // The new listing reads from the start, once, and goes on.
    drive.answer = undefined;
    drive.feed = feed;
    const relisted = await readOn(connectionId, fresh());
    // Neither the latest token nor a listing's first page sent a token it
    // kept: Graph's 410 to either fails the page as Graph answered it.
    drive.answer = (url) =>
      url.pathname === deltaPath && url.searchParams.get("token") === "latest"
        ? resync()
        : undefined;
    const latest = await refusalOf(connectionId, "listing", null);
    drive.answer = (url) =>
      url.pathname === deltaPath && !url.searchParams.has("token")
        ? resync()
        : undefined;
    const first = await refusalOf(connectionId, "listing", null);
    expect({
      gone,
      missing,
      relisted: relisted.map(({ records }) => records.map(({ id }) => id)),
      latest,
      first,
    }).toStrictEqual({
      gone: "restart",
      missing: "restart",
      relisted: [["plan"]],
      latest: "gone",
      first: "gone",
    });
  });

  it("fails a page Graph cuts short, with no link on or a last link with no token, never ending the listing or passing changes on", async () => {
    const { id: connectionId } = await connected(providers);
    drive.feed[start] = { entries: [file("plan")], end: "unused" };
    drive.feed[listedAt] = { entries: [], end: "t1" };
    const kept = fresh();
    await readOn(connectionId, kept);
    drive.answer = cut({});
    const listingCut = await refusalOf(connectionId, "listing", null);
    const changesCut = await refusalOf(
      connectionId,
      "changes",
      kept.checkpoint
    );
    drive.answer = cut({
      "@odata.deltaLink": `https://${graphHost}${deltaPath}`,
    });
    const noToken = await refusalOf(connectionId, "listing", null);
    expect({ listingCut, changesCut, noToken }).toStrictEqual({
      listingCut: "failed",
      changesCut: "failed",
      noToken: "failed",
    });
  });

  it("passes nothing on, and reads no file's sharing, of a drive whose owner isn't the signed-in person: another ID, none, a group or an empty ID", async () => {
    const { id: connectionId } = await connected(providers);
    drive.feed[start] = { entries: [file("plan")], end: "unused" };
    drive.permissions = { plan: ownerOnly() };
    const owners: Record<string, unknown> = {
      other: { user: { id: colleague } },
      none: undefined,
      group: { group: { id: sales } },
      empty: { user: { id: "" } },
    };
    const refusals: Record<string, string> = {};
    for (const [name, said] of Object.entries(owners)) {
      drive.answer = (url) =>
        url.pathname === drivePath
          ? Response.json({ id: driveId, driveType: "business", owner: said })
          : undefined;
      // oxlint-disable-next-line no-await-in-loop -- one drive's owner after another
      refusals[name] = await refusalOf(connectionId, "listing", null);
    }
    // Its feed is read beside the drive, and nothing of it passed on.
    expect({
      refusals,
      sharing: sentToGraph().filter(({ path }) =>
        path.includes("/permissions")
      ),
    }).toStrictEqual({
      refusals: {
        other: "failed",
        none: "failed",
        group: "failed",
        empty: "failed",
      },
      sharing: [],
    });
  });

  it("reads the drive and its content on a connection that holds only the right to read the person's own files", async () => {
    const { id: connectionId } = await connected(providers, ["read-own"]);
    drive.feed[start] = { entries: [file("plan")], end: "unused" };
    drive.feed[listedAt] = { entries: [], end: "t1" };
    drive.permissions = { plan: ownerOnly() };
    drive.contents = { plan: "plan" };
    const pages = await readOn(connectionId, fresh());
    const contents = await contentOf(connectionId, ["plan"]);
    expect({
      listed: pages.flatMap(({ records }) => records.map(({ id }) => id)),
      content: byId(contents, "content"),
    }).toStrictEqual({
      listed: ["plan"],
      content: {
        plan: {
          type: "file",
          contentType: "application/pdf",
          base64: btoa("plan"),
        },
      },
    });
  });
});

describe("who reads each file of a person's own OneDrive", () => {
  it("names each file's readers case by case, failing closed where the list is paged or refused, its version naming them", async () => {
    const { id: connectionId } = await connected(providers);
    const permissions: Record<string, unknown[]> = {
      "owner-alone": ownerOnly(),
      // No permission listed at all: the owner still reads it.
      "none-listed": [],
      // Graph's IDs in upper case: readers name them in lower case.
      "with-colleague": [
        ...ownerOnly(),
        {
          id: "1",
          roles: ["write"],
          grantedToV2: user(colleague.toUpperCase()),
        },
      ],
      "with-group": [
        ...ownerOnly(),
        { id: "1", roles: ["read"], grantedToV2: { group: { id: sales } } },
      ],
      // Inherited from the folder it is in: Graph lists what applies now.
      inherited: [
        ...ownerOnly(),
        {
          id: "1",
          roles: ["read"],
          grantedToV2: user(colleague),
          inheritedFrom: { driveId, id: "plans" },
        },
      ],
      "anyone-link": [
        ...ownerOnly(),
        {
          id: "1",
          roles: ["read"],
          link: { scope: "anonymous", type: "view" },
        },
      ],
      "organisation-link": [
        ...ownerOnly(),
        {
          id: "1",
          roles: ["read"],
          link: { scope: "organization", type: "edit" },
          // An organisation link names who used it: still nobody.
          grantedToIdentitiesV2: [user(colleague)],
        },
      ],
      "unnamed-link": [
        ...ownerOnly(),
        { id: "1", roles: ["read"], link: { type: "view" } },
      ],
      "people-link": [
        ...ownerOnly(),
        {
          id: "1",
          roles: ["read"],
          link: { scope: "users", type: "view" },
          grantedToIdentitiesV2: [user(colleague), { group: { id: sales } }],
        },
      ],
      "existing-access-link": [
        ...ownerOnly(),
        {
          id: "1",
          roles: ["read"],
          link: { scope: "existingAccess" },
          grantedToIdentitiesV2: [user(colleague)],
        },
      ],
      // An invitation nobody redeemed, a SharePoint site user and site
      // group, and an app: nobody.
      nobody: [
        ...ownerOnly(),
        { id: "1", roles: ["read"], invitation: { email: "x@outside.test" } },
        { id: "2", roles: ["read"], grantedToV2: { siteUser: { id: "7" } } },
        { id: "3", roles: ["read"], grantedToV2: { siteGroup: { id: "3" } } },
        { id: "4", roles: ["read"], grantedToV2: { application: { id: "a" } } },
      ],
      paged: ownerOnly(),
      refused: ownerOnly(),
      // Time-limited grants: expired, still running, with Microsoft's
      // value for none (DateTime.MinValue), and one that can't be read.
      "expired-grant": [
        ...ownerOnly(),
        {
          id: "1",
          roles: ["read"],
          grantedToV2: user(colleague),
          expirationDateTime: "2020-01-01T00:00:00Z",
        },
      ],
      "running-grant": [
        ...ownerOnly(),
        {
          id: "1",
          roles: ["read"],
          grantedToV2: user(colleague),
          expirationDateTime: "2999-01-01T00:00:00Z",
        },
      ],
      "no-expiry-grant": [
        ...ownerOnly(),
        {
          id: "1",
          roles: ["read"],
          grantedToV2: user(colleague),
          expirationDateTime: "0001-01-01T00:00:00Z",
        },
      ],
      "unreadable-expiry": [
        ...ownerOnly(),
        {
          id: "1",
          roles: ["read"],
          grantedToV2: user(colleague),
          expirationDateTime: "next week",
        },
      ],
      "expired-people-link": [
        ...ownerOnly(),
        {
          id: "1",
          roles: ["read"],
          link: { scope: "users", type: "view" },
          grantedToIdentitiesV2: [user(colleague)],
          expirationDateTime: "2020-01-01T00:00:00Z",
        },
      ],
      "expired-anyone-link": [
        ...ownerOnly(),
        {
          id: "1",
          roles: ["read"],
          link: { scope: "anonymous", type: "view" },
          expirationDateTime: "2020-01-01T00:00:00Z",
        },
      ],
      // Grants that let nobody read: no role, none said, the owner role,
      // and one Microsoft doesn't list (Limited Access).
      "no-role": [
        ...ownerOnly(),
        { id: "1", roles: [], grantedToV2: user(colleague) },
      ],
      "role-unsaid": [
        ...ownerOnly(),
        { id: "1", grantedToV2: user(colleague) },
      ],
      "owner-role": [
        ...ownerOnly(),
        { id: "1", roles: ["owner"], grantedToV2: user(colleague) },
      ],
      "unknown-role": [
        ...ownerOnly(),
        {
          id: "1",
          roles: ["sp.limited access"],
          grantedToV2: { group: { id: sales } },
        },
      ],
    };
    // Graph no longer has the item it listed: no permissions for it.
    const ids = [...Object.keys(permissions), "vanished"];
    // Empty files: no content of them is read.
    drive.feed[start] = {
      entries: ids.map((id) => file(id, { size: 0 })),
      end: "unused",
    };
    drive.feed[listedAt] = { entries: [], end: "t1" };
    drive.permissions = permissions;
    drive.answer = (url) => {
      if (url.pathname === `${drivePath}/items/paged/permissions`) {
        return Response.json({
          value: ownerOnly(),
          "@odata.nextLink": `https://${graphHost}${drivePath}/items/paged/permissions?$skiptoken=2`,
        });
      }
      return url.pathname === `${drivePath}/items/refused/permissions`
        ? Response.json({ error: { code: "accessDenied" } }, { status: 403 })
        : undefined;
    };
    const listed = await readOn(connectionId, fresh());
    const declared = listed.flatMap(({ records }) => records);
    const me = owner();
    const them = { kind: "account", id: colleague };
    const group = { kind: "group", id: sales };
    const link = { kind: "link" };
    const alike = {
      "owner-alone": me,
      "none-listed": me,
      "with-colleague": [...me, them],
      "with-group": [...me, group],
      inherited: [...me, them],
      "anyone-link": [...me, link],
      "organisation-link": [...me, link],
      "unnamed-link": [...me, link],
      "people-link": [...me, them, group],
      "existing-access-link": me,
      nobody: me,
      paged: null,
      "expired-grant": me,
      "running-grant": [...me, them],
      "no-expiry-grant": [...me, them],
      "unreadable-expiry": me,
      "expired-people-link": me,
      "expired-anyone-link": me,
      "no-role": me,
      "role-unsaid": me,
      "owner-role": me,
      "unknown-role": me,
    };
    // A refused list keeps the file for its owner alone, as one paged
    // does. Gone from Graph, it isn't listed.
    const readers = { ...alike, refused: null };
    expect({
      readers: byId(declared, "readers"),
      versions: byId(declared, "version"),
    }).toStrictEqual({
      readers,
      versions: Object.fromEntries(
        await Promise.all(
          Object.entries(readers).map(
            async ([id, read]): Promise<[string, string]> => [
              id,
              await versionOf(eTagOf(id), read),
            ]
          )
        )
      ),
    });
  });

  it("gives no readers, reading no sharing, to a file whose ID can't go in a path, and none, passing the rest on, to one whose sharing is past what a read answers", async () => {
    const { id: connectionId } = await connected(providers);
    drive.feed[start] = {
      entries: [file("in/two"), file(".."), file("huge"), file("plan")],
      end: "unused",
    };
    drive.feed[listedAt] = { entries: [], end: "t1" };
    drive.permissions = {
      plan: ownerOnly(),
      // Past the 10 MiB connect's egress reads of one answer.
      huge: [
        ...ownerOnly(),
        ...Array.from({ length: 11 }, (_, index) => ({
          id: `${index}`,
          roles: ["read"],
          grantedToV2: {
            user: { id: colleague, displayName: "x".repeat(1024 * 1024) },
          },
        })),
      ],
    };
    const listed = await readOn(connectionId, fresh());
    expect({
      readers: byId(
        listed.flatMap(({ records }) => records),
        "readers"
      ),
      sharing: sentToGraph()
        .map(({ path }) => path)
        .filter((path) => path.endsWith("/permissions")),
    }).toStrictEqual({
      readers: { "in/two": null, "..": null, huge: null, plan: owner() },
      sharing: [
        `${drivePath}/items/huge/permissions`,
        `${drivePath}/items/plan/permissions`,
      ],
    });
  });

  it("names a file Graph no longer has sharing for as deleted in a page of changes", async () => {
    const { id: connectionId } = await connected(providers);
    drive.feed[start] = {
      entries: [file("plan"), file("notes")],
      end: "unused",
    };
    drive.feed[listedAt] = { entries: [], end: "t1" };
    drive.permissions = { plan: ownerOnly(), notes: ownerOnly() };
    const kept = fresh();
    await readOn(connectionId, kept);
    await readOn(connectionId, kept);
    // Edited, then gone before its sharing was read: Graph answers 404.
    drive.feed.t1 = {
      entries: [file("plan", { eTag: '"{plan},2"' }), file("notes")],
      end: "t2",
    };
    drive.permissions = { plan: ownerOnly() };
    const [changed] = await readOn(connectionId, kept);
    expect({
      records: changed?.records.map(({ id }) => id),
      deleted: changed?.deleted,
      kept: [...kept.items.keys()],
    }).toStrictEqual({ records: ["plan"], deleted: ["notes"], kept: ["plan"] });
  });

  it("fails a page as throttled where Graph refuses a file's sharing with a wait, never giving it no readers", async () => {
    const { id: connectionId } = await connected(providers);
    drive.feed[start] = { entries: [file("plan")], end: "unused" };
    drive.feed[listedAt] = { entries: [], end: "t1" };
    drive.permissions = { plan: ownerOnly() };
    drive.answer = (url) =>
      url.pathname === `${drivePath}/items/plan/permissions`
        ? Response.json(
            { error: { code: "accessDenied" } },
            { status: 403, headers: { "retry-after": "30" } }
          )
        : undefined;
    await expect(refusalOf(connectionId, "listing", null)).resolves.toBe(
      "throttled"
    );
  });

  it("fails a page as throttled where Graph limits its delta feed, and a content read where it limits a download, never answering it with none, the connection waiting as long as Graph asks each time", async () => {
    const { id: connectionId } = await connected(providers);
    drive.feed[start] = { entries: [file("plan")], end: "unused" };
    drive.feed[listedAt] = { entries: [], end: "t1" };
    drive.permissions = { plan: ownerOnly() };
    drive.contents = { plan: "%PDF-1.7" };
    /** How many seconds from `since` the connection waits. */
    const waitsFor = async (since: number): Promise<number> => {
      const row = await env.DB.prepare(
        "SELECT paused_until AS until FROM connection_tokens WHERE connection_id = ?"
      )
        .bind(connectionId)
        .first<{ until: number | null }>();
      return Math.round(((row?.until ?? since) - since) / 1000);
    };
    drive.answer = (url) =>
      url.pathname === deltaPath ? limited() : undefined;
    const feedAt = Date.now();
    const feed = await refusalOf(connectionId, "listing", null);
    const feedWait = await waitsFor(feedAt);
    await pauseWaitedOut(connectionId);
    drive.answer = (url) =>
      url.pathname === `${drivePath}/items/plan/content`
        ? limited()
        : undefined;
    const contentAt = Date.now();
    const refusedWith = async (): Promise<unknown> => {
      try {
        await contentOf(connectionId, ["plan"]);
        return "answered";
      } catch (error) {
        return syncErrors.codeOf(error) ?? error;
      }
    };
    const content = await refusedWith();
    const contentWait = await waitsFor(contentAt);
    // The next read while the connection waits is refused at connect,
    // asking Graph nothing.
    const whileWaiting = await refusedWith();
    expect({
      feed,
      feedWait,
      content,
      contentWait,
      whileWaiting,
      downloads: sentToGraph().filter(({ path }) =>
        path.startsWith(`${drivePath}/items/plan/content`)
      ).length,
    }).toStrictEqual({
      feed: "throttled",
      feedWait: 30,
      // Failed, never answered with none: core reads it again.
      content: "sync.provider_failed",
      contentWait: 30,
      whileWaiting: "sync.throttled",
      downloads: 1,
    });
  });

  it("reads Graph's page from its top again when the file a page stopped after changed meanwhile, skipping none", async () => {
    const { id: connectionId } = await connected(providers);
    const twenty = files(20);
    drive.feed[start] = { entries: twenty, end: "unused" };
    drive.feed[listedAt] = { entries: [], end: "t1" };
    drive.permissions = ownedAlone(twenty);
    const kept = fresh();
    const first = await page(connectionId, kept.mode, kept.checkpoint);
    kept.checkpoint = first.cursor;
    // The twelfth file, where the page stopped, changed again: Graph's
    // page from the same token has it last now.
    const [stoppedAt] = twenty.slice(11, 12);
    if (stoppedAt === undefined) {
      throw new Error("Expected a twelfth file");
    }
    drive.feed[start] = {
      entries: [
        ...twenty.filter(({ id }) => id !== stoppedAt.id),
        { ...stoppedAt, eTag: eTagOf(stoppedAt.id, 2) },
      ],
      end: "unused",
    };
    const rest = await readOn(connectionId, kept);
    const versions = new Map(
      [first, ...rest].flatMap(({ records }) =>
        records.map(({ id, version }) => [id, version.split(" ")[0]])
      )
    );
    expect({
      first: first.records.map(({ id }) => id),
      next: rest[0]?.records[0]?.id,
      listed: [...kept.items.keys()].toSorted(),
      changed: versions.get(stoppedAt.id),
    }).toStrictEqual({
      first: twenty.slice(0, 12).map(({ id }) => id),
      // From the top again: the entry before where it stopped is another.
      next: "file-0",
      listed: twenty.map(({ id }) => id).toSorted(),
      changed: eTagOf(stoppedAt.id, 2),
    });
  });

  it("tells core of a change of a file's sharing alone, an un-share and a move out of a shared folder, each as a changed record of its readers at a new version though its eTag is the same, and of nothing unchanged", async () => {
    const { id: connectionId } = await connected(providers);
    const toColleague = {
      id: "1",
      roles: ["read"],
      grantedToV2: { user: { id: colleague } },
    };
    drive.feed[start] = {
      entries: [file("plan"), file("notes"), file("brief"), file("still")],
      end: "unused",
    };
    drive.feed[listedAt] = { entries: [], end: "t1" };
    drive.permissions = {
      plan: ownerOnly(),
      notes: [...ownerOnly(), toColleague],
      brief: [
        ...ownerOnly(),
        { ...toColleague, inheritedFrom: { id: "team" } },
      ],
      still: ownerOnly(),
    };
    const kept = fresh();
    const [listed] = await readOn(connectionId, kept);
    const listing = await indexed(connectionId, "listing", {
      records: await hashed(listed?.records ?? []),
      checkpoint: kept.checkpoint ?? "",
    });
    await readOn(connectionId, kept);

    // Shared; un-shared; moved to the top, its inherited share gone with
    // the folder it left; and one unchanged, its entry read again. Each
    // with the eTag it had: Graph's eTag needn't move with sharing.
    drive.feed.t1 = {
      entries: [
        file("plan"),
        file("notes"),
        file("brief", { parentReference: { driveId, id: "root-id" } }),
        file("still"),
      ],
      end: "t2",
    };
    drive.permissions = {
      plan: [...ownerOnly(), toColleague],
      notes: ownerOnly(),
      brief: ownerOnly(),
      still: ownerOnly(),
    };
    const [changed] = await readOn(connectionId, kept);
    const told = await indexed(connectionId, "changes", {
      records: await hashed(changed?.records ?? []),
      checkpoint: kept.checkpoint ?? "",
    });
    const me = { kind: "account", id: ownerId() };
    const them = { kind: "account", id: colleague };
    expect({
      listing: listing.toSorted(),
      listed: versionsAndReaders(listed?.records),
      told: told.toSorted(),
      changed: versionsAndReaders(changed?.records),
    }).toStrictEqual({
      listing: ["brief", "notes", "plan", "still"],
      listed: {
        plan: {
          version: await versionOf(eTagOf("plan"), [me]),
          readers: [me],
        },
        notes: {
          version: await versionOf(eTagOf("notes"), [me, them]),
          readers: [me, them],
        },
        brief: {
          version: await versionOf(eTagOf("brief"), [me, them]),
          readers: [me, them],
        },
        still: {
          version: await versionOf(eTagOf("still"), [me]),
          readers: [me],
        },
      },
      told: ["brief", "notes", "plan"],
      changed: {
        plan: {
          version: await versionOf(eTagOf("plan"), [me, them]),
          readers: [me, them],
        },
        notes: {
          version: await versionOf(eTagOf("notes"), [me]),
          readers: [me],
        },
        brief: {
          version: await versionOf(eTagOf("brief"), [me]),
          readers: [me],
        },
        still: {
          version: await versionOf(eTagOf("still"), [me]),
          readers: [me],
        },
      },
    });
  });

  it("reads every file's sharing again once the round of changes that un-shared a folder ends, then the changes on from there, and only once until that round ends, a file un-shared alone waiting otherwise", async () => {
    const { id: connectionId } = await connected(providers);
    const toColleague = {
      id: "1",
      roles: ["read"],
      grantedToV2: { user: { id: colleague } },
    };
    const inherited = { ...toColleague, inheritedFrom: { id: "team" } };
    // A folder shared with a colleague, its 25 files sharing it, and a
    // file of the drive's top shared with them alone.
    const team = Array.from({ length: 25 }, (_, at) =>
      file(`team-${String(at).padStart(2, "0")}`, {
        parentReference: { driveId, id: "team" },
      })
    );
    drive.feed[start] = {
      entries: [
        folder("team", { scope: "users" }),
        ...team,
        file("alone"),
        file("later"),
      ],
      end: "unused",
    };
    drive.feed[listedAt] = { entries: [], end: "t1" };
    const sharedTeam = Object.fromEntries(
      team.map(({ id }) => [id, [...ownerOnly(), inherited]])
    );
    drive.permissions = {
      ...sharedTeam,
      alone: [...ownerOnly(), toColleague],
      later: [...ownerOnly(), toColleague],
    };
    const kept = fresh();
    await readOn(connectionId, kept);
    await readOn(connectionId, kept);

    // The folder un-shared, the feed naming the folder alone, with an
    // empty sharing facet; the file at the top un-shared too, which the
    // feed doesn't name.
    drive.feed.t1 = { entries: [folder("team", {})], end: "t2" };
    // Another folder un-shared while the round after the re-read goes on.
    drive.feed.t2 = { entries: [folder("other", {})], end: "t3" };
    drive.feed.t3 = { entries: [], end: "t3" };
    drive.permissions = {
      ...ownedAlone(team),
      alone: ownerOnly(),
      later: [...ownerOnly(), toColleague],
    };
    const rereading = await readOn(connectionId, kept);
    const readersAfter = versionsAndReaders([...kept.items.values()]);

    // A file un-shared alone afterwards, the feed naming nothing: it
    // waits for the daily relisting. A folder un-shared in a round that
    // watches again has the drive read again.
    drive.permissions = { ...drive.permissions, later: ownerOnly() };
    const quiet = await readOn(connectionId, kept);
    drive.feed.t3 = { entries: [folder("third", {})], end: "t4" };
    drive.feed.t4 = { entries: [], end: "t4" };
    const again = await readOn(connectionId, kept);

    const me = { kind: "account", id: ownerId() };
    const them = { kind: "account", id: colleague };
    expect({
      rereading: shapeOf(rereading),
      team: team.every(
        ({ id }) =>
          JSON.stringify(readersAfter[id]?.readers) === JSON.stringify([me])
      ),
      alone: readersAfter.alone?.readers,
      later: readersAfter.later?.readers,
      quiet: shapeOf(quiet),
      again: shapeOf(again).length,
      laterAgain: kept.items.get("later")?.readers,
    }).toStrictEqual({
      // The round that un-shared the folder, then every file's sharing,
      // 12 a page, then the round after it, which leaves the other folder
      // un-shared to the daily relisting: one page a minute.
      rereading: [
        { records: 0, readers: [] },
        { records: 12, readers: [JSON.stringify([me])] },
        { records: 12, readers: [JSON.stringify([me])] },
        {
          records: 3,
          readers: [JSON.stringify([me]), JSON.stringify([me, them])],
        },
        { records: 0, readers: [] },
      ],
      team: true,
      alone: [me],
      later: [me, them],
      quiet: [{ records: 0, readers: [] }],
      // The third folder's round, three pages of the drive, the round after.
      again: 5,
      laterAgain: [me],
    });
  });

  it("reads the sharing of 12 files a page, leaving the rest for the next page, never passing a file on without its readers, nor a removal or a later entry past where the page ends", async () => {
    const { id: connectionId } = await connected(providers);
    drive.feed[start] = { entries: [], end: "unused" };
    // In one of Graph's pages: a file whose last entry comes after the
    // twelfth file, a shared file past the first page's twelve, and a
    // removal at the end.
    const twelve = files(12);
    drive.feed[listedAt] = {
      entries: [
        file("again", { eTag: '"{again},1"' }),
        ...twelve,
        file("again", { eTag: '"{again},2"' }),
        file("shared"),
        { id: "old", deleted: {} },
      ],
      end: "t1",
    };
    drive.permissions = {
      ...ownedAlone(twelve),
      again: ownerOnly(),
      shared: [
        ...ownerOnly(),
        { id: "1", roles: ["read"], grantedToV2: { user: { id: colleague } } },
      ],
    };
    const kept = fresh();
    await readOn(connectionId, kept);
    internet.sent.length = 0;
    const changes = await readOn(connectionId, kept);
    expect({
      pages: changes.map(({ records, deleted }) => ({
        records: Object.fromEntries(
          // Each by the eTag its version starts with.
          records.map((record) => [
            record.id,
            [record.version.split(" ")[0], record.readers?.length],
          ])
        ),
        deleted,
      })),
      sharing: sentToGraph().filter(({ path }) => path.endsWith("/permissions"))
        .length,
    }).toStrictEqual({
      pages: [
        {
          records: Object.fromEntries(
            twelve.map(({ id }) => [id, [`"{${id}},1"`, 1]])
          ),
          deleted: [],
        },
        {
          records: { again: ['"{again},2"', 1], shared: ['"{shared},1"', 2] },
          deleted: ["old"],
        },
      ],
      // Each file's sharing read once.
      sharing: 14,
    });
  });

  it("sends the drive beside the latest token, then the feed, then the files' sharing 6 at a time, and the drive beside the feed on a page of changes", async () => {
    const { id: connectionId } = await connected(providers);
    const listedFiles = files(12);
    drive.feed[start] = { entries: listedFiles, end: "unused" };
    drive.feed[listedAt] = { entries: files(2, 20), end: "t1" };
    drive.permissions = ownedAlone([...listedFiles, ...files(2, 20)]);
    // Answered only once each batch has all arrived: reads sent one after
    // another would never be answered, and the poll would time out.
    drive.together = [2, 1, 6, 6, 2, 2];
    const kept = fresh();
    const listed = await readOn(connectionId, kept);
    const changes = await readOn(connectionId, kept);
    expect({
      listed: listed.map(({ records }) => records.length),
      changes: changes.map(({ records }) => records.length),
      left: drive.together,
    }).toStrictEqual({ listed: [12], changes: [2], left: [] });
  });

  it("fails a page as the first of its reads sent together failed, however soon Graph answered the others", async () => {
    const { id: connectionId } = await connected(providers);
    drive.feed[start] = { entries: [file("a"), file("b")], end: "unused" };
    drive.feed[listedAt] = { entries: [], end: "t1" };
    drive.permissions = { a: ownerOnly(), b: ownerOnly() };
    const failing = (failures: Record<string, Failure>) => (url: URL) =>
      Object.hasOwn(failures, url.pathname)
        ? failures[url.pathname]?.()
        : undefined;
    const outcomes: Record<string, string> = {};
    const orders: Record<string, [Failure, Failure]> = {
      "files invalid first": [invalid, broken],
      "files broken first": [broken, invalid],
    };
    for (const [name, [first, second]] of Object.entries(orders)) {
      // The first file's sharing answers last.
      drive.slow = { path: `${drivePath}/items/a/permissions`, ms: 200 };
      drive.answer = failing({
        [`${drivePath}/items/a/permissions`]: first,
        [`${drivePath}/items/b/permissions`]: second,
      });
      // oxlint-disable-next-line no-await-in-loop -- one order after another
      outcomes[name] = await refusalOf(connectionId, "listing", null);
    }
    // The drive, read beside the latest token, failing last.
    drive.slow = { path: drivePath, ms: 200 };
    drive.answer = (url) => {
      if (url.pathname === drivePath) {
        return broken();
      }
      return url.pathname === deltaPath &&
        url.searchParams.get("token") === "latest"
        ? invalid()
        : undefined;
    };
    outcomes["drive broken, feed invalid"] = await refusalOf(
      connectionId,
      "listing",
      null
    );
    expect(outcomes).toStrictEqual({
      "files invalid first": "invalid",
      "files broken first": "failed",
      "drive broken, feed invalid": "failed",
    });
  });
});

describe("a person's own OneDrive's content", () => {
  it("reads a file through Graph's redirect, never sending the token there, and none for a file past 4 MiB, of another drive, a shortcut or gone, downloading none of those", async () => {
    const { id: connectionId } = await connected(providers);
    drive.feed[start] = {
      entries: [
        file("plan"),
        file("big", { size: 5 * 1024 * 1024 }),
        file("elsewhere", { parentReference: { driveId: "b!other" } }),
        file("shortcut", { remoteItem: { id: "x" } }),
      ],
      end: "unused",
    };
    drive.contents = {
      plan: "PK",
      big: "x",
      elsewhere: "theirs",
      shortcut: "theirs",
    };
    drive.permissions = {
      plan: ownerOnly(),
      big: ownerOnly(),
      elsewhere: ownerOnly(),
      shortcut: ownerOnly(),
    };
    const contents = await contentOf(connectionId, [
      "plan",
      "big",
      "elsewhere",
      "shortcut",
      "gone",
    ]);
    const downloads = internet.sent.filter(({ host }) => host === storageHost);
    expect({
      contents: byId(contents, "content"),
      versions: byId(contents, "version"),
      asked: sentToGraph()
        .map(({ path }) => path)
        .filter((path) => path.endsWith("/content")),
      downloads: downloads.map(({ path, headers }) => ({
        path,
        token: headers.authorization,
      })),
    }).toStrictEqual({
      contents: {
        plan: {
          type: "file",
          contentType: "application/pdf",
          base64: btoa("PK"),
        },
        big: null,
        elsewhere: null,
        shortcut: null,
        gone: null,
      },
      // None to read of one past 4 MiB, at the version it is at; none, at
      // no version, of one no file of the person's drive.
      versions: {
        plan: await versionOf(eTagOf("plan"), owner()),
        big: await versionOf(eTagOf("big"), owner()),
        elsewhere: undefined,
        shortcut: undefined,
        gone: undefined,
      },
      asked: [`${drivePath}/items/plan/content`],
      downloads: [{ path: "/download/plan", token: undefined }],
    });
  });

  it("leaves for a later read a file that doesn't fit what is left of a read, and reads it in one with room", async () => {
    const { id: connectionId } = await connected(providers);
    const large = "x".repeat(3 * 1024 * 1024);
    // Three files of 3 MiB: each 4 MiB in base64, so two don't fit in 8.
    drive.feed[start] = {
      entries: ["a", "b"].map((id) => file(id, { size: large.length })),
      end: "unused",
    };
    drive.contents = { a: large, b: large };
    drive.permissions = { a: ownerOnly(), b: ownerOnly() };
    const both = await contentOf(connectionId, ["a", "b"]);
    const alone = await contentOf(connectionId, ["b"]);
    expect({
      both: both.map(({ id }) => id),
      alone: alone.map(({ id, content }) => [id, content?.type]),
    }).toStrictEqual({ both: ["a"], alone: [["b", "file"]] });
  });

  it("answers a file's content at the version its eTag and readers are once its bytes came, which is another than its page's where its sharing changed since, or while they came", async () => {
    const { id: connectionId } = await connected(providers);
    drive.feed[start] = { entries: [file("plan")], end: "unused" };
    drive.feed[listedAt] = { entries: [], end: "t1" };
    drive.permissions = { plan: ownerOnly() };
    drive.contents = { plan: "PK" };
    const [listed] = await readOn(connectionId, fresh());
    const atPage = await contentOf(connectionId, ["plan"]);
    // Shared with a colleague since the page was read, its eTag the same.
    const toColleague = {
      id: "1",
      roles: ["read"],
      grantedToV2: user(colleague),
    };
    drive.permissions = { plan: [...ownerOnly(), toColleague] };
    const sharedSince = await contentOf(connectionId, ["plan"]);
    // Un-shared while its bytes came.
    drive.answer = (url) => {
      if (url.hostname === storageHost) {
        drive.permissions = { plan: ownerOnly() };
      }
    };
    const unsharedMeanwhile = await contentOf(connectionId, ["plan"]);
    const them = [...owner(), { kind: "account", id: colleague }];
    const answered = (read: Awaited<ReturnType<typeof contentOf>>) =>
      read.map(({ version, moved, content }) => ({
        version,
        moved,
        content: content?.type,
      }));
    expect({
      page: listed?.records.map(({ version }) => version),
      atPage: answered(atPage),
      sharedSince: answered(sharedSince),
      unsharedMeanwhile: answered(unsharedMeanwhile),
    }).toStrictEqual({
      page: [await versionOf(eTagOf("plan"), owner())],
      atPage: [
        {
          version: await versionOf(eTagOf("plan"), owner()),
          moved: undefined,
          content: "file",
        },
      ],
      sharedSince: [
        {
          version: await versionOf(eTagOf("plan"), them),
          moved: undefined,
          content: "file",
        },
      ],
      // Read before the bytes came, shared; after, not: the readers read
      // after them are the ones its version names.
      unsharedMeanwhile: [
        {
          version: await versionOf(eTagOf("plan"), owner()),
          moved: undefined,
          content: "file",
        },
      ],
    });
  });

  it("answers none, moved, with the version it changed to, for a file whose eTag moved while its bytes came, never a plain none core would take it out for", async () => {
    const { id: connectionId } = await connected(providers);
    drive.feed[start] = { entries: [file("plan")], end: "unused" };
    drive.permissions = { plan: ownerOnly() };
    drive.contents = { plan: "PK" };
    drive.answer = (url) => {
      // Edited while its bytes came.
      if (url.hostname === storageHost) {
        drive.feed.t1 = {
          entries: [file("plan", { eTag: eTagOf("plan", 2) })],
          end: "t2",
        };
      }
    };
    const read = await contentOf(connectionId, ["plan"]);
    expect(read).toStrictEqual([
      {
        id: "plan",
        content: null,
        version: await versionOf(eTagOf("plan", 2), owner()),
        moved: true,
      },
    ]);
  });

  it("reads 12 files a read, each its item, its bytes, and its item and sharing again, within the 50 requests a call sends", async () => {
    const { id: connectionId } = await connected(providers);
    const thirteen = files(13);
    drive.feed[start] = { entries: thirteen, end: "unused" };
    drive.permissions = ownedAlone(thirteen);
    drive.contents = Object.fromEntries(thirteen.map(({ id }) => [id, "PK"]));
    const read = await contentOf(
      connectionId,
      thirteen.map(({ id }) => id)
    );
    expect(read.map(({ id }) => id)).toStrictEqual(
      thirteen.slice(0, 12).map(({ id }) => id)
    );
  });

  it("reads no content of a drive whose owner isn't the signed-in person, downloading nothing", async () => {
    const { id: connectionId } = await connected(providers);
    drive.feed[start] = { entries: [file("plan")], end: "unused" };
    drive.contents = { plan: "PK-plan" };
    drive.owner = colleague;
    const refused = await contentOf(connectionId, ["plan"])
      .then(() => "answered")
      .catch((error: unknown) => syncErrors.codeOf(error) ?? String(error));
    expect({
      refused,
      read: sentToGraph()
        .map(({ path }) => path)
        .filter((path) => path.startsWith(`${drivePath}/items/`)),
      downloads: internet.sent.filter(({ host }) => host === storageHost),
    }).toStrictEqual({
      refused: "sync.provider_failed",
      read: [],
      downloads: [],
    });
  });

  // The content read's own function, with a stub API: connect's isolate
  // sets the deadline itself, so no read through connect can be handed one
  // already past, and Graph's fake can't make time pass without a wall
  // clock.
  it("sends nothing once the deadline it is handed has passed", async () => {
    const asked: string[] = [];
    const refuse = (route: string): never => {
      asked.push(route);
      throw new Error("Not reached");
    };
    const api: Api = {
      get: async (route: string) => await Promise.resolve(refuse(route)),
      head: async (route: string) => await Promise.resolve(refuse(route)),
      post: async (route: string) => await Promise.resolve(refuse(route)),
      put: async (route: string) => await Promise.resolve(refuse(route)),
      patch: async (route: string) => await Promise.resolve(refuse(route)),
    };
    const read = await onedriveContent({ ids: ["a", "b"], deadline: 0 }, api);
    expect({ read, asked }).toStrictEqual({ read: [], asked: [] });
  });

  // As above, a stub: the deadline passes while the item is read.
  it("leaves a file for later when the deadline passes between its item and its download", async () => {
    const deadline = Date.parse("2026-12-08T10:00:00Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(deadline - 1000);
    const asked: string[] = [];
    const answer = async (route: string): Promise<unknown> => {
      asked.push(route);
      if (route === "/me/drive") {
        return await Promise.resolve({
          id: driveId,
          owner: { user: { id: colleague } },
        });
      }
      if (route === "/me") {
        return await Promise.resolve({ id: colleague });
      }
      vi.setSystemTime(deadline);
      return await Promise.resolve({
        id: "a",
        size: 8,
        file: { mimeType: "application/pdf" },
        parentReference: { driveId },
      });
    };
    // SAFETY: the stub answers only the drive's and the item's reads, as Graph does.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const get = answer as Api["get"];
    const api: Api = { get, head: get, post: get, put: get, patch: get };
    try {
      const read = await onedriveContent({ ids: ["a", "b"], deadline }, api);
      expect({ read, asked }).toStrictEqual({
        read: [],
        asked: ["/me/drive", "/me", "/me/drive/items/{item}"],
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the tool that reads a file of the person's own OneDrive", () => {
  it("reads it through Graph's redirect to SharePoint, never sending the token there, on the right to read the person's own files", async () => {
    const connection = await connected(providers, ["read-own"]);
    drive.feed[start] = { entries: [file("plan")], end: "unused" };
    drive.contents = { plan: "PK-plan" };
    await expect(
      outputOf(callTool(connection, tool, { item: "plan", as: "base64" }))
    ).resolves.toStrictEqual({
      id: "plan",
      name: "plan.pdf",
      contentType: "application/pdf",
      size: 7,
      encoding: "base64",
      content: btoa("PK-plan"),
    });
    expect(
      parsedRequests(internet.sent).map(({ host, path, headers }) => ({
        host,
        path,
        token: headers.authorization !== undefined,
      }))
    ).toStrictEqual([
      { host: graphHost, path: drivePath, token: true },
      { host: graphHost, path: `${drivePath}/items/plan`, token: true },
      { host: graphHost, path: `${drivePath}/items/plan/content`, token: true },
      { host: storageHost, path: "/download/plan", token: false },
    ]);
  });

  it("refuses an item of another drive, or a shortcut to someone else's, before asking for any download", async () => {
    const connection = await connected(providers);
    drive.feed[start] = {
      entries: [
        file("elsewhere", { parentReference: { driveId: "b!other" } }),
        file("nowhere", { parentReference: {} }),
        file("shortcut", { remoteItem: { id: "x" } }),
      ],
      end: "unused",
    };
    drive.contents = { elsewhere: "x", nowhere: "x", shortcut: "x" };
    const refusals = await Promise.all(
      ["elsewhere", "nowhere", "shortcut"].map(
        async (item) => await toolError(callTool(connection, tool, { item }))
      )
    );
    expect({
      refusals,
      downloads: sentToGraph().filter(({ path }) => path.endsWith("/content")),
    }).toMatchObject({
      refusals: Array.from({ length: 3 }, () => ({
        error: { code: "not_found" },
      })),
      downloads: [],
    });
  });

  it("follows the download's redirect only to SharePoint over HTTPS", async () => {
    const connection = await connected(providers);
    drive.feed[start] = {
      entries: [file("away"), file("plain")],
      end: "unused",
    };
    // To a host that isn't SharePoint's, and to SharePoint without HTTPS.
    const redirects: Record<string, string> = {
      [`${drivePath}/items/away/content`]: "https://files.elsewhere.test/away",
      [`${drivePath}/items/plain/content`]: `http://${storageHost}/download/plain`,
    };
    drive.answer = (url) => {
      const to = redirects[url.pathname];
      return to === undefined ? to : Response.redirect(to, 302);
    };
    const outcomes = await Promise.all(
      ["away", "plain"].map(
        async (item) => await toolError(callTool(connection, tool, { item }))
      )
    );
    expect({
      outcomes,
      followed: internet.sent.filter(({ host }) => host !== graphHost),
    }).toMatchObject({
      outcomes: [
        { error: { code: "egress_failed" } },
        { error: { code: "egress_failed" } },
      ],
      followed: [],
    });
  });

  it("follows no second redirect, from SharePoint on", async () => {
    const connection = await connected(providers);
    drive.feed[start] = { entries: [file("plan")], end: "unused" };
    drive.contents = { plan: "PK-plan" };
    drive.answer = (url) =>
      url.hostname === storageHost && url.pathname === "/download/plan"
        ? Response.redirect(`https://${storageHost}/download/again`, 302)
        : undefined;
    const refused = await toolError(
      callTool(connection, tool, { item: "plan" })
    );
    expect({
      refused,
      storage: internet.sent
        .filter(({ host }) => host === storageHost)
        .map(({ path }) => path),
    }).toMatchObject({
      refused: { error: { code: "egress_failed" } },
      storage: ["/download/plan"],
    });
  });

  it("takes no item ID that steps out of its path segment, sending nothing", async () => {
    const connection = await connected(providers);
    drive.feed[start] = { entries: [file("plan")], end: "unused" };
    drive.contents = { plan: "PK-plan" };
    const refusals = await Promise.all(
      ["../plan", "..", "plan%2fcontent", "root:/plan:", "plan/content"].map(
        async (item) => await toolError(callTool(connection, tool, { item }))
      )
    );
    // Refused as the tool's input, before its code runs.
    expect({ refusals, sent: internet.sent }).toStrictEqual({
      refusals: Array.from(
        { length: 5 },
        () => "Invalid input: value.invalid_segment at item"
      ),
      sent: [],
    });
  });

  it("refuses a folder, and a file past 4 MiB, downloading neither", async () => {
    const connection = await connected(providers);
    drive.feed[start] = {
      entries: [
        file("plans", { file: undefined, folder: { childCount: 1 } }),
        file("video", { size: 4 * 1024 * 1024 + 1 }),
      ],
      end: "unused",
    };
    drive.contents = { plans: "x", video: "x" };
    const refusals = await Promise.all(
      ["plans", "video"].map(
        async (item) => await toolError(callTool(connection, tool, { item }))
      )
    );
    expect({
      refusals,
      downloads: sentToGraph().filter(({ path }) => path.endsWith("/content")),
    }).toMatchObject({
      refusals: [
        { error: { code: "not_a_file" } },
        { error: { code: "too_large" } },
      ],
      downloads: [],
    });
  });
});
