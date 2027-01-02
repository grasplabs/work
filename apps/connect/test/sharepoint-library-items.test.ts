import { driveContent } from "@grasp-os/connector-microsoft-365/drive-delta";
import { libraryContent } from "@grasp-os/connector-microsoft-365/library-items";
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
import { connections, eventSources, syncPicks } from "../src/db/schema.ts";
import { McpError } from "../src/mcp/mcp.ts";
import { recordHash, syncIndex } from "../src/sync/sync-index.ts";
import {
  connectAccount,
  heldPicks,
  mailboxAccount,
  pauseWaitedOut,
  someone,
  trackRunners,
} from "./connect.ts";
import { fakeProviders } from "./oauth-provider.ts";
import {
  fileIn,
  graphHost,
  legalDocs,
  ownOneDrive,
  personalSite,
  reset,
  salesDocs,
  sharePoint,
  sharePointGraph,
  storageHost,
} from "./sharepoint-graph.ts";
import type { Entry } from "./sharepoint-graph.ts";

// The Microsoft 365 connector's picked SharePoint libraries as the Brain's
// items (library-items.ts), declared with `sync`, through connect's real
// isolate and egress, against a Graph fake that follows the reference
// pages. What it must never do comes first: say of an item anything but
// its ID, its version, its title, when and by whom it changed and no
// readers, which the Brain keeps its items by; read a OneDrive; offer a
// library of a personal site; revoke a pick based on site search;
// keep reading from a delta token
// Graph no longer knows; answer no content for a file whose read was
// refused as a whole; read past a content read's bounds or its request
// budget; send the token to SharePoint's storage.

const providers = fakeProviders();
const { internet, sentToGraph } = sharePointGraph();

/** The sync, by the name the admins' picks are kept by. */
const declared = "libraries";
const declaredType = `microsoft-365/${declared}`;

/** A Microsoft account an admin connected for the company, `picked` picked. */
const sharedConnection = async (picked: readonly string[] = []) => {
  reset();
  const admin = someone("admin");
  const connectionId = await connectAccount(
    providers,
    admin,
    mailboxAccount(),
    { scope: "shared" }
  );
  if (picked.length > 0) {
    await exports.default.pickSyncPlaces({
      person: admin,
      connectionId,
      feed: declared,
      from: await heldPicks(connectionId, declared),
      places: [...picked],
      audience: { kind: "everyone" },
    });
  }
  return { admin, connectionId };
};

type Mode = "listing" | "changes";

/**
 * What the declared sync on `connectionId` answers a poll of `place` in
 * `mode` from `checkpoint`, unchecked: through a fresh isolate and the
 * egress, as connect polls it where a listener names it.
 */
const poll = async (
  connectionId: string,
  place: string,
  mode: Mode,
  checkpoint: string | null
) => {
  const [connection] = await drizzle(env.DB)
    .select()
    .from(connections)
    .where(eq(connections.id, connectionId));
  const connector = nativeConnector("microsoft-365");
  const events = connector?.manifest.events ?? {};
  const sync = Object.hasOwn(events, declared) ? events[declared] : undefined;
  const action =
    sync === undefined ? undefined : connector?.manifest.actions[sync.action];
  if (
    connection === undefined ||
    connector === undefined ||
    sync === undefined ||
    action === undefined ||
    action.resource === null
  ) {
    throw new Error(`No ${declared} to poll on ${connectionId}`);
  }
  const server = await eventServer(
    env,
    connection,
    connector,
    { action, declared: sync },
    place,
    2 * 1024 * 1024,
    10_000
  );
  return await server.send(eventsPollMethod, {
    name: declared,
    arguments: { [action.resource]: place },
    cursor: checkpoint,
    _meta: { [syncModeMetaKey]: mode },
  });
};

/** A Brain item as a page carries it, read as far as the tests compare it by. */
const keptRecordSchema = z.looseObject({ id: z.string(), version: z.string() });
type KeptRecord = z.infer<typeof keptRecordSchema>;

/** One page of the declared sync, as connect takes it. */
const page = async (
  connectionId: string,
  place: string,
  mode: Mode,
  checkpoint: string | null
) => {
  const read = syncPollResultSchemaOf({ mode, cursor: checkpoint }).parse(
    await poll(connectionId, place, mode, checkpoint)
  );
  return {
    ...read,
    records: read.records.map((record) => keptRecordSchema.parse(record)),
  };
};

/** What a refusal's data says: its code, and the wait it asks for. */
const refusalDataSchema = z.looseObject({
  code: z.string(),
  retryAfterSeconds: z.number().optional(),
});

/** How a poll was refused: its JSON-RPC data's code and wait. */
const refusalOf = async (
  connectionId: string,
  place: string,
  mode: Mode,
  checkpoint: string | null
) => {
  try {
    await poll(connectionId, place, mode, checkpoint);
  } catch (error) {
    if (error instanceof McpError) {
      const { code, retryAfterSeconds } = refusalDataSchema.parse(
        error.refusal?.data
      );
      return { code, retryAfterSeconds };
    }
    throw error;
  }
  throw new Error("The poll was answered");
};

/** A library's items as a reader of the declared sync keeps them, and where it goes on. */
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
 * Reads `place` from where `kept` is until nothing more is due at once,
 * keeping what the pages say as their reader does: a listing's end drops
 * what it didn't list, changes apply their records and deletions. A
 * listing goes on into changes. Returns the pages read.
 */
const readOn = async (connectionId: string, place: string, kept: Kept) => {
  const pages: Awaited<ReturnType<typeof page>>[] = [];
  let listed = new Map<string, KeptRecord>();
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- one page after another
    const read = await page(connectionId, place, kept.mode, kept.checkpoint);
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
 * Has the declared sync's `place` on `connectionId` read for the Brain,
 * as a source of the Brain's, and its index hold `ids`,
 * as a page core took would.
 */
const held = async (
  connectionId: string,
  place: string,
  ids: readonly string[]
): Promise<void> => {
  const now = new Date();
  await drizzle(env.DB)
    .insert(eventSources)
    .values({
      id: crypto.randomUUID(),
      connectionId,
      type: declaredType,
      resource: place,
      consumer: "brain",
      pollAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
  // Read only where an admin picked it.
  await drizzle(env.DB)
    .insert(syncPicks)
    .values({ connectionId, feed: declared, place, pickedAt: now })
    .onConflictDoNothing();
  const source = await drizzle(env.DB)
    .select({ id: eventSources.id })
    .from(eventSources)
    .where(
      and(
        eq(eventSources.connectionId, connectionId),
        eq(eventSources.type, declaredType),
        eq(eventSources.resource, place)
      )
    )
    .get();
  if (source === undefined) {
    throw new Error("No source listened for");
  }
  const index = syncIndex(env, {
    connectionId,
    feed: declaredType,
    place,
  });
  const at = await index.checkpoint("listing");
  const staged = await index.stage({
    source: source.id,
    stream: "listing",
    from: at.checkpoint,
    after: at.after,
    records: await Promise.all(
      ids.map(async (id) => ({ id, hash: await recordHash({ id }) }))
    ),
    deleted: [],
    checkpoint: "read",
    hasMore: false,
    leaseEnds: Date.now(),
    readAt: Date.now(),
    whole: true,
  });
  if (staged.outcome !== "staged") {
    throw new Error(`Not staged: ${staged.outcome}`);
  }
  await index.commit(staged.pageId);
};

/** What connect answers core's read of `ids`' content in `place`, or the code it refused with. */
const contentOf = async (
  connectionId: string,
  place: string,
  ids: readonly string[]
) => {
  try {
    return await exports.default.readSyncContent({
      connectionId,
      type: declaredType,
      place,
      ids: [...ids],
    });
  } catch (error) {
    return syncErrors.codeOf(error) ?? String(error);
  }
};

/** Each item's content, by ID, as the declared sync reads it: each held already. */
const contentsOf = async (
  connectionId: string,
  place: string,
  ids: readonly string[]
) => {
  if (ids.length === 0) {
    return new Map<string, unknown>();
  }
  const read = await contentOf(connectionId, place, ids);
  if (typeof read === "string") {
    throw new TypeError(`Content refused: ${read}`);
  }
  return new Map(read.contents.map(({ id, content }) => [id, content]));
};

const declaredView = async (
  connectionId: string,
  place: string,
  kept: Kept
) => {
  const ids = [...kept.items.keys()];
  const contents = await contentsOf(connectionId, place, ids);
  return [...kept.items.values()]
    .map((record) => ({ ...record, content: contents.get(record.id) }))
    .toSorted((one, other) => one.id.localeCompare(other.id));
};

/**
 * The declared sync's choices on `connectionId`, read by `admin` from the
 * start, each read from the last one's cursor, until none is left: every
 * place listed, and the requests each read sent Graph.
 */
const choicesRead = async (
  admin: ReturnType<typeof someone>,
  connectionId: string
) => {
  const { via, loads } = trackRunners();
  const listed: string[] = [];
  const perRead: number[] = [];
  let cursor: string | null = null;
  for (;;) {
    const before = sentToGraph().length;
    // oxlint-disable-next-line no-await-in-loop -- one read after another, each from the last one's cursor
    const answer = await via.syncPlaceChoices({
      person: admin,
      connectionId,
      feed: declared,
      cursor,
    });
    perRead.push(sentToGraph().length - before);
    listed.push(...(answer?.choices ?? []).map(({ place }) => place));
    cursor = answer?.cursor ?? null;
    if (cursor === null || perRead.length > 10) {
      return { listed, perRead, loads: loads() };
    }
  }
};

const xlsx =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/**
 * A file as the sync says it with its content, by the defaults of
 * `fileIn` unless `fields` says otherwise.
 */
const itemOf = (
  id: string,
  fields: {
    title?: string;
    version?: string;
    changedAt?: string;
    changedBy?: string;
    contentType?: string;
    text?: string;
  } = {}
) => ({
  id,
  kind: "file",
  version: fields.version ?? `"{${id}},1"`,
  changedAt: fields.changedAt ?? "2026-11-10T09:00:00Z",
  title: fields.title ?? `${id}.pdf`,
  readers: null,
  changedBy: fields.changedBy ?? "5d33dd65-0000-4000-8000-000000000001",
  partOf: null,
  content: {
    type: "file",
    contentType: fields.contentType ?? "application/pdf",
    base64: btoa(fields.text ?? `bytes of ${id}`),
  },
});

/** A folder of `library`, with its own ID. */
const folderIn = (
  library: typeof salesDocs,
  id: string,
  name: string
): Entry => ({
  id,
  name,
  eTag: `"{${id}},1"`,
  lastModifiedDateTime: "2026-11-10T09:00:00Z",
  folder: { childCount: 1 },
  parentReference: { driveId: library.id },
});

describe("the picked SharePoint libraries as the Brain's items", () => {
  it("says of each file its ID, version, title, when and by whom it changed, no readers, and its content, through a listing, an edit, a deletion, moves and folders", async () => {
    const { connectionId } = await sharedConnection([
      salesDocs.id,
      legalDocs.id,
    ]);
    const a = salesDocs;
    const b = legalDocs;
    // The sales library over two Graph pages: a folder, files at the top
    // and in it, a shortcut, and an entry of another drive.
    sharePoint.feeds[a.id] = {
      "": {
        entries: [
          { id: `${a.id}-root`, name: "root", root: {}, folder: {} },
          folderIn(a, "reports", "Reports"),
          folderIn(a, "old", "Old"),
          fileIn(a, "plan", { name: "Plan.docx" }),
          fileIn(a, "q3", {
            name: "Q3 report.xlsx",
            parentReference: { driveId: a.id, id: "reports" },
            file: {
              mimeType:
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            },
          }),
        ],
        end: "t1",
        next: "p2",
      },
      p2: {
        entries: [
          fileIn(a, "contract"),
          fileIn(a, "moving", { name: "Moving.pdf" }),
          fileIn(a, "shortcut", { remoteItem: { id: "elsewhere" } }),
          fileIn(b, "theirs"),
        ],
        end: "t1",
      },
      latest: { entries: [], end: "t1" },
      "2026-11-17T10:00:00Z": { entries: [], end: "t1" },
      t1: { entries: [], end: "t1" },
    };
    sharePoint.feeds[b.id] = {
      "": {
        entries: [
          { id: `${b.id}-root`, name: "root", root: {}, folder: {} },
          fileIn(b, "nda"),
        ],
        end: "u1",
      },
      latest: { entries: [], end: "u1" },
      "2026-11-17T10:00:00Z": { entries: [], end: "u1" },
      u1: { entries: [], end: "u1" },
    };
    for (const id of ["plan", "q3", "contract", "moving", "nda"]) {
      sharePoint.contents[id] = `bytes of ${id}`;
    }

    // The first listing of each.
    const keptA = fresh();
    const keptB = fresh();
    await readOn(connectionId, a.id, keptA);
    await readOn(connectionId, b.id, keptB);
    // Every file either library ever lists, as core takes the pages.
    await held(connectionId, a.id, ["plan", "q3", "contract", "moving"]);
    await held(connectionId, b.id, ["nda", "moving"]);
    const first = {
      a: await declaredView(connectionId, a.id, keptA),
      b: await declaredView(connectionId, b.id, keptB),
    };
    expect(first).toStrictEqual({
      a: [
        itemOf("contract"),
        itemOf("moving", { title: "Moving.pdf" }),
        itemOf("plan", { title: "Plan.docx" }),
        itemOf("q3", { title: "Q3 report.xlsx", contentType: xlsx }),
      ],
      b: [itemOf("nda")],
    });

    // An edit, a deletion, a move within the library, a move to the
    // other picked library (the same ID there), a folder renamed and one
    // deleted.
    sharePoint.feeds[a.id] = {
      ...sharePoint.feeds[a.id],
      t1: {
        entries: [
          fileIn(a, "plan", {
            name: "Plan v2.docx",
            eTag: '"{plan},2"',
            lastModifiedDateTime: "2026-11-18T08:30:00.123Z",
            lastModifiedBy: {
              user: { id: "0A6F7C3E-0000-4000-8000-000000000002" },
            },
          }),
          { id: "contract", deleted: { state: "deleted" } },
          fileIn(a, "q3", {
            name: "Q3 report.xlsx",
            eTag: '"{q3},2"',
            parentReference: { driveId: a.id, id: `${a.id}-root` },
          }),
          fileIn(b, "moving", { name: "Moving.pdf", eTag: '"{moving},2"' }),
          { ...folderIn(a, "reports", "Reports 2026"), eTag: '"{reports},2"' },
          { id: "old", deleted: { state: "deleted" }, folder: {} },
        ],
        end: "t2",
      },
      t2: { entries: [], end: "t2" },
    };
    sharePoint.feeds[b.id] = {
      ...sharePoint.feeds[b.id],
      u1: {
        entries: [
          fileIn(b, "moving", { name: "Moving.pdf", eTag: '"{moving},2"' }),
        ],
        end: "u2",
      },
      u2: { entries: [], end: "u2" },
    };
    sharePoint.contents.plan = "the plan, again";
    const changesA = await readOn(connectionId, a.id, keptA);
    await readOn(connectionId, b.id, keptB);
    const after = {
      a: await declaredView(connectionId, a.id, keptA),
      b: await declaredView(connectionId, b.id, keptB),
    };
    expect({
      ...after,
      // Gone from the sales library: deleted, moved to the legal one
      // (which carries it), a folder.
      deleted: changesA.flatMap(({ deleted }) => deleted ?? []).toSorted(),
    }).toStrictEqual({
      a: [
        itemOf("plan", {
          title: "Plan v2.docx",
          version: '"{plan},2"',
          changedAt: "2026-11-18T08:30:00.123Z",
          changedBy: "0a6f7c3e-0000-4000-8000-000000000002",
          text: "the plan, again",
        }),
        itemOf("q3", {
          title: "Q3 report.xlsx",
          version: '"{q3},2"',
        }),
      ],
      b: [
        itemOf("moving", { title: "Moving.pdf", version: '"{moving},2"' }),
        itemOf("nda"),
      ],
      deleted: ["contract", "moving", "old"],
    });
  });

  it("offers the document libraries of the sites the account finds, never a OneDrive nor a library of a personal site", async () => {
    const { admin, connectionId } = await sharedConnection();
    // A document library on someone's OneDrive site, beside the OneDrive.
    sharePoint.drives[personalSite] = [
      ownOneDrive,
      { id: "b!own-library", name: "Forms", driveType: "documentLibrary" },
    ];
    const choicesOf = async (feed: string) => {
      const read = await exports.default.syncPlaceChoices({
        person: admin,
        connectionId,
        feed,
        cursor: null,
      });
      return read?.choices.map(({ place, title, within }) => ({
        place,
        title,
        within,
      }));
    };
    await expect(choicesOf(declared)).resolves.toStrictEqual([
      { place: "b!sales-docs", title: "Documents", within: "Sales" },
      { place: "b!sales-contracts", title: "Contracts", within: "Sales" },
      { place: "b!legal-docs", title: "Documents", within: "Legal" },
    ]);
  });

  it("keeps a picked library when site search no longer finds its site", async () => {
    const { connectionId } = await sharedConnection([salesDocs.id]);
    sharePoint.sitePages = [[]];
    const { picks } = await exports.default.syncBrainSources({
      connections: [connectionId],
      syncs: [declaredType],
      dropped: [],
    });
    expect(picks).toStrictEqual([
      { connectionId, feed: declared, places: [salesDocs.id], version: 1 },
    ]);
  });

  it("lists a tenant of more sites than one read can take over several reads, every library once, no read past its requests, skipping a site no path can name", async () => {
    const { admin, connectionId } = await sharedConnection();
    // IDs past Latin-1, which the cursor carries.
    const sites = Array.from({ length: 60 }, (_, at) => ({
      id: `acme.sharepoint.com,東京-${at},web`,
      displayName: `Site ${at}`,
    }));
    // A site whose ID the egress would refuse as a path segment.
    const unnamable = { id: "acme.sharepoint.com,50%,web", displayName: "Odd" };
    sharePoint.sitePages = [[unnamable, ...sites]];
    sharePoint.drives = Object.fromEntries(
      sites.map(({ id }, at) => [
        id,
        [{ id: `b!s${at}`, name: "Documents", driveType: "documentLibrary" }],
      ])
    );
    const read = await choicesRead(admin, connectionId);
    expect(read).toStrictEqual({
      loads: { kept: 1, fresh: 0 },
      listed: sites.map((_, at) => `b!s${at}`),
      // A page of sites and 49 sites' libraries; then the page again and
      // the 11 left. The odd site takes none.
      perRead: [50, 12],
    });
  });

  it("goes on inside a site whose libraries take more than one read, from Graph's position in them", async () => {
    const { admin, connectionId } = await sharedConnection();
    const sites = ["a", "b"].map((name) => ({
      id: `acme.sharepoint.com,${name},web`,
      displayName: name,
    }));
    sharePoint.sitePages = [sites];
    // 60 pages of 10 libraries each, in each site.
    sharePoint.drivesPerPage = 10;
    sharePoint.drives = Object.fromEntries(
      sites.map(({ id }, site) => [
        id,
        Array.from({ length: 600 }, (_, at) => ({
          id: `b!${site}-${at}`,
          name: `Library ${at}`,
          driveType: "documentLibrary",
        })),
      ])
    );
    const read = await choicesRead(admin, connectionId);
    expect(read).toStrictEqual({
      loads: { kept: 1, fresh: 0 },
      listed: [0, 1].flatMap((site) =>
        Array.from({ length: 600 }, (_, at) => `b!${site}-${at}`)
      ),
      // The sites and 49 of a's pages; the sites, a's 11 left and 38 of
      // b's; the sites and b's 22 left.
      perRead: [50, 50, 23],
    });
  });

  it("has a cursor it didn't write listed again from the start", async () => {
    const { admin, connectionId } = await sharedConnection();
    const refused = await exports.default
      .syncPlaceChoices({
        person: admin,
        connectionId,
        feed: declared,
        cursor: "not-one-of-ours",
      })
      .then(() => "listed")
      .catch((error: unknown) => syncErrors.codeOf(error));
    const again = await choicesRead(admin, connectionId);
    expect({ refused, again: again.listed }).toStrictEqual({
      refused: "sync.restart",
      again: ["b!sales-docs", "b!sales-contracts", "b!legal-docs"],
    });
  });

  it("pages a library Graph answers more of at once than a page takes, without skipping one, and reads from when the listing began what changed meanwhile", async () => {
    const { connectionId } = await sharedConnection();
    const many = Array.from({ length: 150 }, (_, at) =>
      fileIn(salesDocs, `f${at}`)
    );
    sharePoint.feeds[salesDocs.id] = {
      // Graph's `$top` is a wish: 150 entries on its first page.
      "": { entries: many, end: "t1", next: "p2" },
      p2: { entries: [fileIn(salesDocs, "last")], end: "t1" },
      // Taken before the listing's first page: an edit made while it went on.
      latest: { entries: [], end: "t0" },
      t0: {
        entries: [fileIn(salesDocs, "f7", { eTag: '"{f7},2"' })],
        end: "t1",
      },
      t1: { entries: [], end: "t1" },
    };
    const kept = fresh();
    const listing = await readOn(connectionId, salesDocs.id, kept);
    const listingCounts = listing.map(({ records, hasMore }) => [
      records.length,
      hasMore,
    ]);
    const changes = await readOn(connectionId, salesDocs.id, kept);
    expect({
      listingCounts,
      kept: kept.items.size,
      changed: changes.flatMap(({ records }) =>
        records.map(({ id, version }) => [id, version])
      ),
      f7: kept.items.get("f7")?.version,
    }).toStrictEqual({
      listingCounts: [
        [100, true],
        [50, true],
        [1, false],
      ],
      kept: 151,
      changed: [["f7", '"{f7},2"']],
      f7: '"{f7},2"',
    });
  });

  it("fails, never starting over, a 410 to a read that sent no delta token it kept: the rest of a split first page, and the latest token", async () => {
    const { connectionId } = await sharedConnection();
    const many = Array.from({ length: 150 }, (_, at) =>
      fileIn(salesDocs, `f${at}`)
    );
    sharePoint.feeds[salesDocs.id] = {
      "": { entries: many, end: "t1" },
      latest: { entries: [], end: "t0" },
      t0: { entries: [], end: "t1" },
    };
    const first = await page(connectionId, salesDocs.id, "listing", null);
    // The rest of the first page is read again from no token.
    sharePoint.gone = { "": { status: 410 } };
    const split = await refusalOf(
      connectionId,
      salesDocs.id,
      "listing",
      first.cursor
    );
    // A listing's first page asks for the latest token before anything:
    // `latest` is no kept token, whatever code Graph names.
    sharePoint.gone = {
      latest: { status: 410, error: { code: "resyncRequired" } },
    };
    const latest = await refusalOf(connectionId, salesDocs.id, "listing", null);
    sharePoint.gone = {};
    const again = await page(
      connectionId,
      salesDocs.id,
      "listing",
      first.cursor
    );
    const refused = { code: "gone", retryAfterSeconds: undefined };
    expect({
      first: [first.records.length, first.hasMore],
      split,
      latest,
      again: [again.records.length, again.hasMore],
    }).toStrictEqual({
      first: [100, true],
      split: refused,
      latest: refused,
      // From the checkpoint it kept: the rest of the page, and the end.
      again: [50, false],
    });
  });

  it("goes on from where it split Graph's page when an entry there repeats an earlier one, passing each entry once", async () => {
    const { connectionId } = await sharedConnection();
    const many = Array.from({ length: 150 }, (_, at) =>
      fileIn(salesDocs, `f${at}`)
    );
    // The entry a page splits after, the 100th, says f10 again, as Graph
    // may say an item more than once.
    many[99] = fileIn(salesDocs, "f10");
    sharePoint.feeds[salesDocs.id] = {
      ...sharePoint.feeds[salesDocs.id],
      "": { entries: many, end: "t1" },
    };
    const kept = fresh();
    const listing = await readOn(connectionId, salesDocs.id, kept);
    expect({
      passed: listing.map(({ records }) => records.length),
      kept: kept.items.size,
    }).toStrictEqual({
      // f10 once in the first page, which says it twice.
      passed: [99, 50],
      kept: 149,
    });
  });

  it("fails a listing page that ends with neither a next link nor a delta link, or with a delta link that carries no token, ending nothing", async () => {
    const { connectionId } = await sharedConnection();
    sharePoint.feeds[salesDocs.id] = {
      ...sharePoint.feeds[salesDocs.id],
      "": { entries: [fileIn(salesDocs, "only")] },
    };
    const cut = await refusalOf(connectionId, salesDocs.id, "listing", null);
    // Its last page's delta link is `delta?(token='')`.
    sharePoint.feeds[salesDocs.id] = {
      ...sharePoint.feeds[salesDocs.id],
      "": { entries: [fileIn(salesDocs, "only")], end: "" },
    };
    const tokenless = await refusalOf(
      connectionId,
      salesDocs.id,
      "listing",
      null
    );
    const failed = { code: "failed", retryAfterSeconds: undefined };
    expect({ cut, tokenless }).toStrictEqual({
      cut: failed,
      tokenless: failed,
    });
  });

  it("fails a page of changes longer than a page takes that ends with neither link, passing none of it on", async () => {
    const { connectionId } = await sharedConnection();
    const kept = fresh();
    await readOn(connectionId, salesDocs.id, kept);
    sharePoint.feeds[salesDocs.id] = {
      ...sharePoint.feeds[salesDocs.id],
      t1: {
        entries: Array.from({ length: 150 }, (_, at) =>
          fileIn(salesDocs, `f${at}`)
        ),
      },
    };
    await expect(
      refusalOf(connectionId, salesDocs.id, "changes", kept.checkpoint)
    ).resolves.toStrictEqual({ code: "failed", retryAfterSeconds: undefined });
  });

  it("reads on from a delta token that holds an encoded quote, and fails a delta link whose token can't be decoded", async () => {
    const { connectionId } = await sharedConnection();
    sharePoint.feeds[salesDocs.id] = {
      ...sharePoint.feeds[salesDocs.id],
      // Graph's link is `delta?(token='t%27x')`: the token is `t'x`.
      latest: { entries: [], end: "t%27x" },
      "t'x": { entries: [fileIn(salesDocs, "after")], end: "t1" },
    };
    const kept = fresh();
    await readOn(connectionId, salesDocs.id, kept);
    await readOn(connectionId, salesDocs.id, kept);
    const caughtUp = kept.checkpoint;
    sharePoint.feeds[salesDocs.id] = {
      ...sharePoint.feeds[salesDocs.id],
      // A bare `%`, which no percent-decoding takes.
      t1: { entries: [fileIn(salesDocs, "later")], end: "t%zz" },
    };
    expect({
      kept: [...kept.items.keys()].toSorted(),
      broken: await refusalOf(connectionId, salesDocs.id, "changes", caughtUp),
    }).toStrictEqual({
      kept: ["after", `${salesDocs.id}-file`],
      broken: { code: "failed", retryAfterSeconds: undefined },
    });
  });

  it("passes Graph's refusal of a library on as a refusal, and fails one Graph doesn't have", async () => {
    const { connectionId } = await sharedConnection();
    sharePoint.refused.add(salesDocs.id);
    const refused = await refusalOf(
      connectionId,
      salesDocs.id,
      "listing",
      null
    );
    const missing = await refusalOf(
      connectionId,
      "b!no-such-library",
      "listing",
      null
    );
    expect({ refused, missing }).toStrictEqual({
      refused: { code: "access_denied", retryAfterSeconds: undefined },
      missing: { code: "failed", retryAfterSeconds: undefined },
    });
  });

  it("starts a new listing from a delta token Graph no longer knows, whatever its 410 names or without a body, or from an empty one, and waits out a rate limit from the same checkpoint", async () => {
    const { connectionId } = await sharedConnection();
    const kept = fresh();
    await readOn(connectionId, salesDocs.id, kept);
    const caughtUp = kept.checkpoint;

    sharePoint.throttledDeltas = 1;
    const throttled = await refusalOf(
      connectionId,
      salesDocs.id,
      "changes",
      caughtUp
    );
    // Graph asked for 7 seconds: connect paused the connection for them.
    await pauseWaitedOut(connectionId);
    const waited = await page(connectionId, salesDocs.id, "changes", caughtUp);

    // Each way Graph says it no longer knows a token: a 410 with the
    // error page's code (`resyncRequired`, its detailed code inside), with
    // each of the detailed codes or the delta page's own, with a code no
    // page of Microsoft's names, or with no body at all; and a 404.
    const goneAnswers = {
      resyncRequired: {
        status: 410,
        error: {
          code: "resyncRequired",
          innererror: { code: "resyncChangesApplyDifferences" },
        },
      },
      resyncApplyDifferences: {
        status: 410,
        error: { code: "resyncApplyDifferences" },
      },
      resyncUploadDifferences: {
        status: 410,
        error: { code: "resyncUploadDifferences" },
      },
      resyncChangesApplyDifferences: {
        status: 410,
        error: { code: "resyncChangesApplyDifferences" },
      },
      resyncChangesUploadDifferences: {
        status: 410,
        error: { code: "resyncChangesUploadDifferences" },
      },
      undocumented: { status: 410, error: { code: "deltaTokenExpired" } },
      bare: { status: 410 },
      notFound: { status: 404, error: { code: "itemNotFound" } },
    };
    const expired: Record<string, unknown> = {};
    for (const [name, answer] of Object.entries(goneAnswers)) {
      sharePoint.gone = { t1: answer };
      // oxlint-disable-next-line no-await-in-loop -- one answer of Graph's at a time
      expired[name] = await refusalOf(
        connectionId,
        salesDocs.id,
        "changes",
        caughtUp
      );
    }
    sharePoint.gone = {};
    // A listing's checkpoint whose token is empty: none Graph handed back.
    const empty = await refusalOf(
      connectionId,
      salesDocs.id,
      "listing",
      JSON.stringify({ listing: { token: "", began: "t1", after: null } })
    );
    const again = fresh();
    await readOn(connectionId, salesDocs.id, again);

    const restart = { code: "restart", retryAfterSeconds: undefined };
    expect({
      throttled,
      waited: waited.hasMore,
      expired,
      empty,
      again: [...again.items.keys()],
    }).toStrictEqual({
      throttled: { code: "throttled", retryAfterSeconds: 7 },
      waited: false,
      expired: Object.fromEntries(
        Object.keys(goneAnswers).map((name) => [name, restart])
      ),
      empty: restart,
      again: [`${salesDocs.id}-file`],
    });
  });

  it("refuses a place that is someone's OneDrive before reading any of it", async () => {
    const { connectionId } = await sharedConnection();
    const before = sentToGraph().length;
    const refusal = await refusalOf(
      connectionId,
      ownOneDrive.id,
      "listing",
      null
    );
    expect({
      refusal,
      asked: sentToGraph().slice(before),
    }).toStrictEqual({
      refusal: { code: "failed", retryAfterSeconds: undefined },
      asked: [`/v1.0/drives/${encodeURIComponent(ownOneDrive.id)}`],
    });
  });
});

describe("the picked SharePoint libraries' content", () => {
  it("reads each file through Graph's redirect to SharePoint, never sending it the token, a file past the bound or blocked from download as none, and the others", async () => {
    const { connectionId } = await sharedConnection();
    const files = ["small", "huge", "blocked", "gone", "folder"];
    sharePoint.feeds[salesDocs.id] = {
      ...sharePoint.feeds[salesDocs.id],
      "": {
        entries: [
          ...["small", "huge", "blocked"].map((id) => fileIn(salesDocs, id)),
          folderIn(salesDocs, "folder", "Folder"),
        ],
        end: "t1",
      },
    };
    sharePoint.contents.small = "small bytes";
    sharePoint.contents.huge = "said to be large";
    sharePoint.sizes.huge = 4 * 1024 * 1024 + 1;
    sharePoint.contents.blocked = "blocked bytes";
    sharePoint.blocked.add("blocked");
    await held(connectionId, salesDocs.id, files);
    const before = internet.sent.length;

    const read = await contentOf(connectionId, salesDocs.id, files);
    const sent = internet.sent.slice(before);
    expect({
      read,
      downloads: sent
        .filter(({ path }) => path.endsWith("/content"))
        .map(({ path }) => path.split("/").at(-2) ?? "")
        .toSorted((one, other) => one.localeCompare(other)),
      storage: sent
        .filter(({ host }) => host === storageHost)
        .map(({ path, headers }) => ({
          path,
          authorization: headers.authorization,
        })),
    }).toStrictEqual({
      read: {
        contents: [
          {
            id: "small",
            content: {
              type: "file",
              contentType: "application/pdf",
              base64: btoa("small bytes"),
            },
          },
          // Over 4 MiB: never downloaded.
          { id: "huge", content: null },
          // Its item read, its download refused: a file kept without content.
          { id: "blocked", content: null },
          { id: "gone", content: null },
          { id: "folder", content: null },
        ],
        notHeld: [],
      },
      downloads: ["blocked", "small"],
      storage: [{ path: "/download/small", authorization: undefined }],
    });
    expect(
      sent.every(({ host }) => host === graphHost || host === storageHost)
    ).toBeTruthy();
  });

  it("fails a read whose file Graph refuses as a whole, answering none for it, and reads the same files once Graph allows them", async () => {
    const { connectionId } = await sharedConnection();
    const files = ["first", "refused", "last"];
    sharePoint.feeds[salesDocs.id] = {
      ...sharePoint.feeds[salesDocs.id],
      "": { entries: files.map((id) => fileIn(salesDocs, id)), end: "t1" },
    };
    for (const id of files) {
      sharePoint.contents[id] = `bytes of ${id}`;
    }
    await held(connectionId, salesDocs.id, files);

    // A refusal of the item or a token that expires during download
    // must not be mistaken for an empty file.
    sharePoint.refused.add("refused");
    const refused = await contentOf(connectionId, salesDocs.id, files);
    sharePoint.refused.delete("refused");
    sharePoint.expired.add("refused");
    const expired = await contentOf(connectionId, salesDocs.id, files);
    sharePoint.expired.delete("refused");
    const allowed = await contentsOf(connectionId, salesDocs.id, files);

    expect({
      refused,
      expired,
      allowed: Object.fromEntries(allowed),
    }).toStrictEqual({
      refused: "sync.provider_failed",
      expired: "sync.provider_failed",
      allowed: Object.fromEntries(
        files.map((id) => [
          id,
          {
            type: "file",
            contentType: "application/pdf",
            base64: btoa(`bytes of ${id}`),
          },
        ])
      ),
    });
  });

  it("reads no more files than a call's requests allow, nor more content together than a read answers, leaving the rest for later", async () => {
    const { connectionId } = await sharedConnection();
    const many = Array.from({ length: 50 }, (_, at) => `f${at}`);
    const big = ["b0", "b1", "b2"];
    sharePoint.feeds[salesDocs.id] = {
      ...sharePoint.feeds[salesDocs.id],
      "": {
        entries: [...many, ...big, "understated"].map((id) =>
          fileIn(salesDocs, id)
        ),
        end: "t1",
      },
    };
    for (const id of many) {
      sharePoint.contents[id] = `bytes of ${id}`;
    }
    // Three files of 3 MiB: each 4 MiB in base64, so two don't fit in 8.
    for (const id of [...big, "understated"]) {
      sharePoint.contents[id] = "x".repeat(3 * 1024 * 1024);
    }
    // A file Graph says is small, whose bytes are 3 MiB.
    sharePoint.sizes.understated = 8;
    await held(connectionId, salesDocs.id, [...many, ...big, "understated"]);

    const idsOf = (read: Awaited<ReturnType<typeof contentOf>>) =>
      typeof read === "string"
        ? []
        : read.contents.map(({ id, content }) => [id, content?.type] as const);
    /** Reads `ids` as the Brain does, each read asking for what the last left: how many each read. */
    const readWhole = async (ids: readonly string[]) => {
      const found = new Map<string, string | undefined>();
      const reads: number[] = [];
      while (found.size < ids.length && reads.length < ids.length) {
        const left = ids.filter((id) => !found.has(id));
        // oxlint-disable-next-line no-await-in-loop -- each read asks for what the last left
        const read = idsOf(await contentOf(connectionId, salesDocs.id, left));
        for (const [id, type] of read) {
          found.set(id, type);
        }
        reads.push(read.length);
      }
      return { found: Object.fromEntries(found), reads };
    };
    expect({
      many: idsOf(await contentOf(connectionId, salesDocs.id, many)),
      big: await readWhole(big),
      understated: await readWhole(["b0", "understated"]),
    }).toStrictEqual({
      // Two requests a file, 50 a call.
      many: many.slice(0, 25).map((id) => [id, "file"]),
      big: { found: { b0: "file", b1: "file", b2: "file" }, reads: [1, 1, 1] },
      // Found past the room only once downloaded: still left for later,
      // and read in a read with room for it.
      understated: {
        found: { b0: "file", understated: "file" },
        reads: [1, 1],
      },
    });
  });

  // A stub: only it can hold an answer back and see what is under way.
  it("reads two files at once, and after one fails asks for no other, failing once those under way have ended", async () => {
    /** What was asked for, by file: how each request ends. */
    const gates = new Map<string, PromiseWithResolvers<unknown>>();
    const answer = async (
      _route: string,
      options?: { path?: { item?: string } }
    ): Promise<unknown> => {
      const gate = Promise.withResolvers<unknown>();
      gates.set(options?.path?.item ?? "", gate);
      return await gate.promise;
    };
    // SAFETY: the stub answers only the items' reads, as Graph does.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const get = answer as Api["get"];
    const api: Api = { get, head: get, post: get, put: get, patch: get };
    /** Ends the read of `id`'s item: an empty file, never downloaded. */
    const end = (id: string) => {
      gates.get(id)?.resolve({
        id,
        size: 0,
        file: { mimeType: "application/pdf" },
        parentReference: { driveId: salesDocs.id },
      });
    };
    let settled = false;
    const read = libraryContent(
      {
        ids: ["f0", "f1", "f2", "f3", "f4"],
        args: { place: salesDocs.id },
        deadline: Number.POSITIVE_INFINITY,
      },
      api
    ).finally(() => {
      settled = true;
    });

    await vi.waitFor(() => {
      expect([...gates.keys()]).toStrictEqual(["f0", "f1"]);
    });
    // A place that frees goes to the next file.
    end("f0");
    await vi.waitFor(() => {
      expect([...gates.keys()]).toStrictEqual(["f0", "f1", "f2"]);
    });
    // The later file fails sooner: the read still fails as the first did.
    gates.get("f2")?.reject(new Error("Not this one"));
    await scheduler.wait(0);
    const whileOneIsLeft = settled;
    gates.get("f1")?.reject(new Error("SharePoint is down"));
    await expect(read).rejects.toThrow("SharePoint is down");
    expect({ whileOneIsLeft, asked: [...gates.keys()] }).toStrictEqual({
      whileOneIsLeft: false,
      asked: ["f0", "f1", "f2"],
    });
  });

  // The content read's own function, with a stub API: connect's isolate
  // sets the deadline itself (`Date.now()` and the SDK's `syncPageLimits`,
  // in the isolate), so no read through connect can be handed one already
  // past, and Graph's fake can't make time pass without a wall clock.
  it("stops at the deadline it is handed, sending nothing more", async () => {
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
    const read = await libraryContent(
      { ids: ["a", "b"], args: { place: salesDocs.id }, deadline: 0 },
      api
    );
    expect({ read, asked }).toStrictEqual({ read: [], asked: [] });
  });

  // As above, a stub: the deadline passes while the item is read.
  it("leaves a file for later when the deadline passes between its item and its download", async () => {
    const deadline = Date.parse("2026-12-07T10:00:00Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(deadline - 1000);
    const asked: string[] = [];
    const answer = async (route: string): Promise<unknown> => {
      asked.push(route);
      vi.setSystemTime(deadline);
      return await Promise.resolve({
        id: "a",
        size: 8,
        file: { mimeType: "application/pdf" },
        parentReference: { driveId: salesDocs.id },
      });
    };
    // SAFETY: the stub answers only the item's read, as Graph does.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const get = answer as Api["get"];
    const api: Api = { get, head: get, post: get, put: get, patch: get };
    try {
      const read = await libraryContent(
        { ids: ["a", "b"], args: { place: salesDocs.id }, deadline },
        api
      );
      expect({ read, asked }).toStrictEqual({
        read: [],
        asked: ["/drives/{drive}/items/{item}"],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  // As above, a stub: a sync that spent some of its call's requests first
  // hands the content read only those left.
  it("reads no more files than the requests a caller has left allow, and refuses a drive with no ID", async () => {
    const asked: string[] = [];
    const answer = async (route: string): Promise<unknown> => {
      asked.push(route);
      return await Promise.resolve(
        route.endsWith("/content")
          ? new TextEncoder().encode("bytes")
          : {
              size: 5,
              file: { mimeType: "text/plain" },
              parentReference: { driveId: salesDocs.id },
            }
      );
    };
    // SAFETY: the stub answers an item's read and its download, as Graph does.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const get = answer as Api["get"];
    const api: Api = { get, head: get, post: get, put: get, patch: get };
    const files = {
      driveId: salesDocs.id,
      routes: {
        item: "/drives/{drive}/items/{item}",
        content: "/drives/{drive}/items/{item}/content",
      },
      path: { drive: salesDocs.id },
    };
    const read = await driveContent(api, files, {
      ids: ["a", "b", "c"],
      deadline: Number.POSITIVE_INFINITY,
      requests: 5,
    });
    const noId = await driveContent(
      api,
      { ...files, driveId: "" },
      { ids: ["a"], deadline: Number.POSITIVE_INFINITY, requests: 50 }
    )
      .then(() => "read")
      .catch((error: unknown) =>
        error instanceof Error ? error.message : "?"
      );
    expect({
      read: read.map(({ id }) => id),
      asked: asked.length,
      noId,
    }).toStrictEqual({
      // Two requests a file: 5 left take two files and stop before a third.
      read: ["a", "b"],
      asked: 4,
      noId: "A drive's content is read by the drive's ID",
    });
  });

  it("answers none, sending no download, for an item Graph says is deleted, in another drive, in no drive, empty or a shortcut, and reads one whose drive it names in other case", async () => {
    const { connectionId } = await sharedConnection();
    const files = [
      "mine",
      "upper",
      "removed",
      "moved",
      "unplaced",
      "empty",
      "shortcut",
    ];
    sharePoint.feeds[salesDocs.id] = {
      ...sharePoint.feeds[salesDocs.id],
      "": {
        entries: [
          fileIn(salesDocs, "mine"),
          // Graph's drive IDs compare without case.
          fileIn(salesDocs, "upper", {
            parentReference: { driveId: salesDocs.id.toUpperCase() },
          }),
          fileIn(salesDocs, "removed", { deleted: { state: "deleted" } }),
          // Moved to the legal library under the same ID, new bytes there,
          // before the sales library's delta says so.
          fileIn(legalDocs, "moved"),
          { ...fileIn(salesDocs, "unplaced"), parentReference: undefined },
          fileIn(salesDocs, "empty"),
          fileIn(salesDocs, "shortcut", { remoteItem: { id: "elsewhere" } }),
        ],
        end: "t1",
      },
    };
    for (const id of files) {
      sharePoint.contents[id] = `bytes of ${id}`;
    }
    sharePoint.contents.empty = "";
    // Graph answers its read with the `deleted` facet, not as not found.
    sharePoint.answersDeleted.add("removed");
    await held(connectionId, salesDocs.id, files);
    const before = internet.sent.length;

    const read = await contentsOf(connectionId, salesDocs.id, files);
    expect({
      read: Object.fromEntries(read),
      downloads: internet.sent
        .slice(before)
        .filter(({ path }) => path.endsWith("/content"))
        .map(({ path }) => path.split("/").at(-2) ?? "")
        .toSorted((one, other) => one.localeCompare(other)),
    }).toStrictEqual({
      read: {
        mine: {
          type: "file",
          contentType: "application/pdf",
          base64: btoa("bytes of mine"),
        },
        upper: {
          type: "file",
          contentType: "application/pdf",
          base64: btoa("bytes of upper"),
        },
        removed: null,
        moved: null,
        unplaced: null,
        empty: null,
        shortcut: null,
      },
      downloads: ["mine", "upper"],
    });
  });

  it("answers none for an ID no path can carry, sending nothing for it, and reads the files around it", async () => {
    const { connectionId } = await sharedConnection();
    const odd = ["$batch", "batch", "..", "a:b", "50%"];
    const files = ["first", ...odd, "last"];
    sharePoint.feeds[salesDocs.id] = {
      ...sharePoint.feeds[salesDocs.id],
      "": { entries: files.map((id) => fileIn(salesDocs, id)), end: "t1" },
    };
    for (const id of files) {
      sharePoint.contents[id] = `bytes of ${id}`;
    }
    await held(connectionId, salesDocs.id, files);
    const before = internet.sent.length;

    const read = await contentsOf(connectionId, salesDocs.id, files);
    expect({
      read: Object.fromEntries(read),
      sent: internet.sent.slice(before).length,
    }).toStrictEqual({
      read: {
        first: {
          type: "file",
          contentType: "application/pdf",
          base64: btoa("bytes of first"),
        },
        ...Object.fromEntries(odd.map((id) => [id, null])),
        last: {
          type: "file",
          contentType: "application/pdf",
          base64: btoa("bytes of last"),
        },
      },
      // Each of the two: its item, its download and the redirect's.
      sent: 6,
    });
  });

  it("answers none for a download larger than connect reads, Graph having said less, and reads the files around it", async () => {
    const { connectionId } = await sharedConnection();
    const files = ["first", "giant", "last"];
    sharePoint.feeds[salesDocs.id] = {
      ...sharePoint.feeds[salesDocs.id],
      "": { entries: files.map((id) => fileIn(salesDocs, id)), end: "t1" },
    };
    sharePoint.contents.first = "bytes of first";
    sharePoint.contents.last = "bytes of last";
    // 11 MiB, past the 10 MiB connect's egress reads, said to be 8 bytes.
    sharePoint.contents.giant = "x".repeat(11 * 1024 * 1024);
    sharePoint.sizes.giant = 8;
    await held(connectionId, salesDocs.id, files);

    const read = await contentsOf(connectionId, salesDocs.id, files);
    expect(
      [...read].map(([id, content]) => [
        id,
        content === null ? null : "content",
      ])
    ).toStrictEqual([
      ["first", "content"],
      ["giant", null],
      ["last", "content"],
    ]);
  });
});
