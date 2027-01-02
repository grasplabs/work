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

import { nativeConnector } from "../src/connectors/bundled-connectors.ts";
import { eventServer } from "../src/connectors/connectors.ts";
import { connections, eventSources } from "../src/db/schema.ts";
import { McpError } from "../src/mcp/mcp.ts";
import { recordHash, syncIndex } from "../src/sync/sync-index.ts";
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

// Read OneDrive through connect's poll, a fresh isolate, and the egress
// against a mocked Graph host. Read each file's content by ID as core
// does, and exercise the action carrying the sync through connect's call
// path. The ways it can go wrong come first: content read at a different
// version from its record; a reader named whom the file isn't
// shared with (a permission removed, one inherited from a folder the file
// left, a link for anyone or the organisation, a list Graph pages or
// refuses), or one left out (the owner); a revoked token mistaken for
// deleted files; a change of sharing alone, or an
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
  const read = syncPollResultSchemaOf({
    mode,
    cursor: checkpoint,
    record: "brainItem",
  }).parse(await poll(connectionId, mode, checkpoint));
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
    deleted?: readonly string[];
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
    deleted: [...(read.deleted ?? [])],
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

/** A permission's grantee: the user `id`. */
const user = (id: string) => ({ user: { id } });

/** Graph's answer of a failure, made for each request: workerd answers none with another's. */
type Failure = () => Response;
const invalid: Failure = () =>
  Response.json({ error: { code: "invalidRequest" } }, { status: 400 });
const broken: Failure = () =>
  Response.json({ error: { code: "generalException" } }, { status: 500 });

/** Each file of `entries` shared with its owner alone. */
const ownedAlone = (entries: readonly Entry[]): Record<string, unknown[]> =>
  Object.fromEntries(entries.map(({ id }) => [id, ownerOnly()]));

/** The drive's owner as the one reader. */
const owner = () => [{ kind: "account", id: ownerId() }];

describe("a person's own OneDrive as the Brain's items", () => {
  it("keeps each file, its readers and its content through a listing, an edit, a removal, a move away and a shortcut", async () => {
    const { id: connectionId } = await connected(providers);
    // Graph's owner ID in upper case: records name the owner in lower case.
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
    expect(listing.flatMap(({ deleted }) => deleted)).toStrictEqual([]);
    const records = listing.flatMap(({ records: each }) => each);
    const contents = await contentOf(
      connectionId,
      records.map(({ id }) => id)
    );
    const pdf = (id: string) => ({
      id,
      kind: "file",
      version: `"{${id}},1"`,
      title: `${id}.pdf`,
      changedAt: "2026-11-10T09:00:00Z",
      readers: owner(),
      changedBy: ownerId(),
      partOf: null,
    });
    expect(records).toStrictEqual([
      { ...pdf("plan"), title: "Plan.docx" },
      {
        ...pdf("shared"),
        readers: [
          ...owner(),
          { kind: "account", id: colleague },
          { kind: "link" },
        ],
      },
      pdf("video"),
      pdf("empty"),
      pdf("untyped"),
    ]);
    expect(byId(contents, "content")).toStrictEqual({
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
      video: null,
      empty: null,
      untyped: {
        type: "file",
        contentType: "application/octet-stream",
        base64: btoa("bytes"),
      },
    });

    // The listing's catch-up starts at the latest token taken before it.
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
          ...pdf("plan"),
          version: '"{plan},2"',
          changedAt: "2026-11-11T09:00:00Z",
          changedBy: colleague,
        },
      ],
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

  it("asks only the delta feed for hierarchical sharing and exclusion of parents", async () => {
    const { id: connectionId } = await connected(providers);
    drive.feed[start] = { entries: [file("plan")], end: "unused" };
    drive.feed[listedAt] = { entries: [], end: "t1" };
    drive.permissions = { plan: ownerOnly() };
    drive.contents = { plan: "plan" };
    await readOn(connectionId, fresh());
    await contentOf(connectionId, ["plan"]);
    const asked = sentToGraph();
    expect({
      feeds: [...new Set(asked.filter(isFeed).map(preferenceOf))],
      others: asked
        .filter((each) => !isFeed(each))
        .map((each) => [each.path.split("?")[0], each.headers.prefer]),
    }).toStrictEqual({
      feeds: [
        JSON.stringify({
          prefer: "hierarchicalsharing",
          deltaexcludeparent: "true",
        }),
      ],
      // The listing checks the drive and the file's sharing. The content
      // read checks the drive and the item's version around its download.
      others: [
        [drivePath, undefined],
        [`${drivePath}/items/plan/permissions`, undefined],
        [drivePath, undefined],
        [`${drivePath}/items/plan`, undefined],
        [`${drivePath}/items/plan/content`, undefined],
        [`${drivePath}/items/plan`, undefined],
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

  it("finds a changed split point and catches up on files created before it during the listing", async () => {
    const { id: connectionId } = await connected(providers);
    drive.deltaLinkForm = "query";
    const original = files(13);
    drive.feed[start] = { entries: original, end: "unused" };
    drive.permissions = { ...ownedAlone(original), made: ownerOnly() };
    const first = await page(connectionId, "listing", null);

    // Graph moved the twelfth file to the end and advanced its eTag.
    // Re-read this page from the start instead of skipping file 13.
    drive.feed[start] = {
      entries: [file("file-12"), file("file-11", { eTag: '"{file-11},2"' })],
      end: "unused",
    };
    drive.feed[listedAt] = { entries: [file("made")], end: "t1" };
    const last = await page(connectionId, "listing", first.cursor);
    const changes = await page(connectionId, "changes", last.cursor);
    expect({
      split: first.records.at(-1)?.id,
      resumed: last.records.map(({ id, version }) => [id, version]),
      caughtUp: changes.records.map(({ id }) => id),
      tokens: deltaTokens(),
    }).toStrictEqual({
      split: "file-11",
      resumed: [
        ["file-12", '"{file-12},1"'],
        ["file-11", '"{file-11},2"'],
      ],
      caughtUp: ["made"],
      tokens: ["latest", null, null, listedAt],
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
    const malformed = await refusalOf(
      connectionId,
      "changes",
      "not-a-checkpoint"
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
      malformed,
      gone,
      missing,
      relisted: relisted.map(({ records }) => records.map(({ id }) => id)),
      latest,
      first,
    }).toStrictEqual({
      malformed: "restart",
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
  it("names each file's readers and fails closed where the list is paged or refused", async () => {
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
    expect(listed.flatMap(({ deleted }) => deleted)).toStrictEqual([
      "refused",
      "vanished",
    ]);
    const declared = listed.flatMap(({ records }) => records);
    const me = owner();
    const them = { kind: "account", id: colleague };
    const group = { kind: "group", id: sales };
    const link = { kind: "link" };
    expect(byId(declared, "readers")).toStrictEqual({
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

  it("drops files whose permissions Graph refuses or no longer has and continues to the next change", async () => {
    const { id: connectionId } = await connected(providers);
    const entries = [file("refused"), file("notes"), file("plan")];
    drive.feed[start] = { entries, end: "unused" };
    drive.feed[listedAt] = { entries: [], end: "t1" };
    drive.permissions = ownedAlone(entries);
    const kept = fresh();
    const [listed] = await readOn(connectionId, kept);
    await indexed(connectionId, "listing", {
      records: await hashed(listed?.records ?? []),
      checkpoint: kept.checkpoint ?? "",
    });
    await readOn(connectionId, kept);
    drive.feed.t1 = { entries, end: "t2" };
    drive.permissions = { plan: ownerOnly() };
    drive.contents = { refused: "previously readable", plan: "still readable" };
    drive.answer = (url) =>
      url.pathname === `${drivePath}/items/refused/permissions`
        ? new Response(null, { status: 403 })
        : undefined;
    const [changed] = await readOn(connectionId, kept);
    await indexed(connectionId, "changes", {
      records: await hashed(changed?.records ?? []),
      deleted: changed?.deleted ?? [],
      checkpoint: kept.checkpoint ?? "",
    });
    const read = await exports.default.readSyncContent({
      connectionId,
      type: declaredType,
      place: "",
      ids: entries.map(({ id }) => id),
    });
    drive.feed.t2 = { entries: [file("later")], end: "t3" };
    drive.permissions.later = ownerOnly();
    await readOn(connectionId, kept);
    expect({
      deleted: changed?.deleted,
      notHeld: read.notHeld.toSorted(),
      read: read.contents.map(({ id }) => id),
      kept: [...kept.items.keys()],
    }).toStrictEqual({
      deleted: ["refused", "notes"],
      notHeld: ["notes", "refused"],
      read: ["plan"],
      kept: ["plan", "later"],
    });
  });

  it("fails the poll when Graph rejects the connection while reading permissions", async () => {
    const { id: connectionId } = await connected(providers);
    drive.feed[start] = { entries: [file("plan")], end: "unused" };
    drive.answer = (url) =>
      url.pathname === `${drivePath}/items/plan/permissions`
        ? Response.json({ error: { code: "accessDenied" } }, { status: 401 })
        : undefined;
    await expect(refusalOf(connectionId, "listing", null)).resolves.toBe(
      "access_denied"
    );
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
    await expect(poll(connectionId, "listing", null)).rejects.toMatchObject({
      refusal: { data: { code: "throttled", retryAfterSeconds: 30 } },
    });
  });

  it("tells core of a change of a file's sharing alone, an un-share and a move out of a shared folder, each as a changed record of its readers at the same version, and of nothing unchanged", async () => {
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
        plan: { version: '"{plan},1"', readers: [me] },
        notes: { version: '"{notes},1"', readers: [me, them] },
        brief: { version: '"{brief},1"', readers: [me, them] },
        still: { version: '"{still},1"', readers: [me] },
      },
      told: ["brief", "notes", "plan"],
      changed: {
        plan: { version: '"{plan},1"', readers: [me, them] },
        notes: { version: '"{notes},1"', readers: [me] },
        brief: { version: '"{brief},1"', readers: [me] },
        still: { version: '"{still},1"', readers: [me] },
      },
    });
  });

  it("refreshes inherited readers once when only a folder loses sharing, then catches up on changes during the scan", async () => {
    const { id: connectionId } = await connected(providers);
    const folder = { id: "plans", folder: { childCount: 1 } };
    const revoked = { ...folder, shared: {} };
    const plan = file("plan", { parentReference: { driveId, id: "plans" } });
    drive.feed[start] = { entries: [folder, plan], end: "unused" };
    drive.permissions = {
      plan: [
        ...ownerOnly(),
        {
          id: "1",
          roles: ["read"],
          grantedToV2: user(colleague),
          inheritedFrom: { id: "plans" },
        },
      ],
    };
    const kept = fresh();
    await readOn(connectionId, kept);
    expect(kept.items.get("plan")?.readers).toStrictEqual([
      ...owner(),
      { kind: "account", id: colleague },
    ]);
    drive.feed[listedAt] = {
      entries: [
        { ...folder, shared: { owner: {} } },
        { id: "root", root: {}, folder: {}, shared: {} },
      ],
      end: "t1",
    };
    await readOn(connectionId, kept);

    // The signal comes before the round's final deletion. A split scan
    // must keep its place and the delta token it will catch up from.
    drive.graphPage = 1;
    drive.feed.t1 = {
      entries: [revoked, { id: "old", deleted: {} }],
      end: "t2",
    };
    drive.feed[start] = { entries: [revoked, plan], end: "unused" };
    drive.permissions = { plan: ownerOnly(), made: ownerOnly() };
    drive.feed.t2 = { entries: [revoked, file("made")], end: "t3" };
    drive.feed.t3 = { entries: [], end: "t3" };
    const changes = await readOn(connectionId, kept);
    const quiet = await readOn(connectionId, kept);
    expect({
      readers: kept.items.get("plan")?.readers,
      ids: changes.flatMap(({ records }) => records.map(({ id }) => id)),
      deleted: changes.flatMap(({ deleted }) => deleted ?? []),
      tokens: deltaTokens(),
      quiet: quiet.map(({ hasMore }) => hasMore),
    }).toStrictEqual({
      readers: owner(),
      ids: ["plan", "made"],
      deleted: ["old"],
      tokens: [
        "latest",
        null,
        listedAt,
        "t1",
        "t1~1",
        null,
        "~1",
        "t2",
        "t2~1",
        "t3",
      ],
      quiet: [false],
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
          records.map((record) => [
            record.id,
            [record.version, record.readers?.length],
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
    const contents = await contentOf(connectionId, [
      "plan",
      "big",
      "elsewhere",
      "shortcut",
      "gone",
    ]);
    const downloads = internet.sent.filter(({ host }) => host === storageHost);
    expect({
      unavailable: contents
        .filter((item) => item.unavailable)
        .map(({ id }) => id),
      contents: byId(contents, "content"),
      asked: sentToGraph()
        .map(({ path }) => path)
        .filter((path) => path.endsWith("/content")),
      downloads: downloads.map(({ path, headers }) => ({
        path,
        token: headers.authorization,
      })),
    }).toStrictEqual({
      unavailable: ["gone"],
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
      asked: [`${drivePath}/items/plan/content`],
      downloads: [{ path: "/download/plan", token: undefined }],
    });
  });

  it("withholds a file refused before or after download and reads the next file", async () => {
    const { id: connectionId } = await connected(providers);
    const ids = ["before", "after", "next"];
    drive.feed[start] = { entries: ids.map((id) => file(id)), end: "unused" };
    drive.contents = { before: "private", after: "private", next: "ok" };
    let downloaded = false;
    drive.answer = (url) => {
      if (url.pathname === "/download/after") {
        downloaded = true;
      }
      const forbidden =
        url.pathname === `${drivePath}/items/before` ||
        (downloaded && url.pathname === `${drivePath}/items/after`);
      return forbidden ? new Response(null, { status: 403 }) : undefined;
    };
    const read = await contentOf(connectionId, ids);
    expect(read).toStrictEqual([
      { id: "before", content: null, unavailable: true },
      { id: "after", content: null, unavailable: true },
      {
        id: "next",
        version: '"{next},1"',
        content: {
          type: "file",
          contentType: "application/pdf",
          base64: btoa("ok"),
        },
      },
    ]);
    expect(
      internet.sent
        .filter(({ host }) => host === storageHost)
        .map(({ path }) => path)
        .toSorted((one, other) => one.localeCompare(other))
    ).toStrictEqual(["/download/after", "/download/next"]);
  });

  it.each(["plan", "plan/content"])(
    "fails the whole read on a 401 for %s",
    async (path) => {
      const { id: connectionId } = await connected(providers);
      drive.feed[start] = { entries: [file("plan")], end: "unused" };
      drive.answer = (url) =>
        url.pathname === `${drivePath}/items/${path}`
          ? new Response(null, { status: 401 })
          : undefined;
      const refused = await contentOf(connectionId, ["plan"])
        .then(() => "answered")
        .catch((error: unknown) => syncErrors.codeOf(error) ?? String(error));
      expect(refused).toBe("sync.provider_failed");
    }
  );

  it("binds bytes to a stable eTag and withholds them for an edit, a move out of the drive or a missing version", async () => {
    const { id: connectionId } = await connected(providers);
    drive.feed[start] = {
      entries: [
        file("stable"),
        file("edited"),
        file("moved"),
        file("unknown", { eTag: null }),
        file("blocked"),
      ],
      end: "unused",
    };
    drive.contents = {
      stable: "ok",
      edited: "new",
      moved: "elsewhere",
      unknown: "unknown",
    };
    drive.answer = (url) => {
      if (url.pathname === "/download/edited") {
        drive.feed.edited = {
          entries: [file("edited", { eTag: '"{edited},2"', size: 0 })],
          end: "unused",
        };
      }
      if (url.pathname === "/download/moved") {
        drive.feed.moved = {
          entries: [file("moved", { parentReference: { driveId: "b!other" } })],
          end: "unused",
        };
      }
      return url.pathname === `${drivePath}/items/blocked/content`
        ? Response.json({ error: { code: "accessDenied" } }, { status: 403 })
        : undefined;
    };
    const read = await contentOf(connectionId, [
      "stable",
      "edited",
      "moved",
      "unknown",
      "blocked",
    ]);
    expect(read).toStrictEqual([
      {
        id: "stable",
        version: '"{stable},1"',
        content: {
          type: "file",
          contentType: "application/pdf",
          base64: btoa("ok"),
        },
      },
      { id: "edited", version: '"{edited},2"', content: null, moved: true },
      { id: "moved", content: null },
      { id: "unknown", content: null },
      { id: "blocked", content: null, unavailable: true },
    ]);
    expect(
      internet.sent
        .filter(({ host }) => host === storageHost)
        .map(({ path }) => path)
        .toSorted((one, other) => one.localeCompare(other))
    ).toStrictEqual([
      "/download/edited",
      "/download/moved",
      "/download/stable",
    ]);
  });

  it("reserves the final version check for every download within the request budget", async () => {
    const { id: connectionId } = await connected(providers);
    const entries = files(17);
    const ids = entries.map(({ id }) => id);
    drive.feed[start] = { entries, end: "unused" };
    drive.contents = Object.fromEntries(ids.map((id) => [id, id]));
    // Two identity reads leave room for sixteen files at three requests each.
    const read = await contentOf(connectionId, ids);
    expect(read.map(({ id, version }) => [id, version])).toStrictEqual(
      ids.slice(0, 16).map((id) => [id, `"{${id}},1"`])
    );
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
    const both = await contentOf(connectionId, ["a", "b"]);
    // Either is read first: the read after asks for the other.
    const left = ["a", "b"].filter((id) =>
      both.every((read) => read.id !== id)
    );
    const alone = await contentOf(connectionId, left);
    expect({
      both: both.length,
      left: left.length,
      found: [...both, ...alone]
        .map(({ id, content }) => [id, content?.type])
        .toSorted(([one = ""], [other = ""]) => one.localeCompare(other)),
    }).toStrictEqual({
      both: 1,
      left: 1,
      found: [
        ["a", "file"],
        ["b", "file"],
      ],
    });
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
        eTag: '"{a},1"',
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

  // As above, a stub: both files read at once are still under way at the
  // deadline, and each is confirmed after it: "b" changed meanwhile.
  it("answers the files it was downloading when the deadline passed, each only at the version it was read at", async () => {
    const deadline = Date.parse("2026-12-08T10:00:00Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(deadline - 1000);
    const downloaded: string[] = [];
    const answer = async (
      route: string,
      { path = {} }: { path?: Readonly<Record<string, string>> } = {}
    ): Promise<unknown> => {
      if (route === "/me/drive") {
        return await Promise.resolve({
          id: driveId,
          owner: { user: { id: colleague } },
        });
      }
      if (route === "/me") {
        return await Promise.resolve({ id: colleague });
      }
      const { item = "" } = path;
      if (route.endsWith("/content")) {
        downloaded.push(item);
        // Both are asked for before either ends.
        await vi.waitUntil(() => downloaded.length === 2);
        vi.setSystemTime(deadline);
        return new Uint8Array(8);
      }
      return await Promise.resolve({
        id: item,
        eTag: `"{${item}},${item === "b" && downloaded.length > 0 ? 2 : 1}"`,
        size: 8,
        file: { mimeType: "application/pdf" },
        parentReference: { driveId },
      });
    };
    // SAFETY: the stub answers the drive's, an item's and its content's reads, as Graph does.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const get = answer as Api["get"];
    const api: Api = { get, head: get, post: get, put: get, patch: get };
    try {
      const read = await onedriveContent(
        { ids: ["a", "b", "c"], deadline },
        api
      );
      expect(
        read.map(({ id, content }) => [id, content !== null])
      ).toStrictEqual([
        ["a", true],
        ["b", false],
      ]);
      expect(downloaded).toHaveLength(2);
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
