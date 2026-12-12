import { driveContent } from "@grasp-os/connector-google-workspace/drive-items";
import {
  droppedEventsMetaKey,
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
import { connections, eventSources, syncPicks } from "../src/db/schema.ts";
import { McpError } from "../src/mcp.ts";
import { recordHash, syncIndex } from "../src/sync-index.ts";
import {
  connectAccount,
  heldPicks,
  mailboxAccount,
  pauseWaitedOut,
  someone,
} from "./connect.ts";
import {
  apisHost,
  fileIn,
  google,
  googleDrive,
  legal,
  ownFile,
  pdf,
  reset,
  sales,
} from "./google-drive.ts";
import { syncGrant } from "./google-scopes.ts";
import { fakeProviders } from "./oauth-provider.ts";

// The Google Workspace connector's picked shared drives as the Brain's
// items (drive-items.ts), declared with `sync`, through connect's real
// isolate and egress, against a Drive fake (test/google-drive.ts). Drive
// takes a shared drive in the query, so the egress binds only
// `drives.get` to the place and `{item}` to the IDs asked for: what holds
// the rest is the sync's code. What it must never do comes first: say of
// an item anything other than the native sync it replaced said (an ID,
// Drive's version, a title, a time, who changed it, no readers), as core
// kept the Brain's items under the same keys and markers through the
// cut-over; read the connected account's own Drive, or another drive
// than the place; hand over content of a file that is in the bin, in
// another drive, or changed while it came; keep reading from a page token
// Drive no longer knows, or start a new listing on a failure that isn't
// that; end a listing or a page of changes that was cut short; read past
// a content read's bounds or its request budget; follow a link Google
// gives to another host.

const providers = fakeProviders();
const { internet, sentToGoogle } = googleDrive(providers);

const declared = "shared-drives";
const declaredType = `google-workspace/${declared}`;

const docType = "application/vnd.google-apps.document";
const sheetType = "application/vnd.google-apps.spreadsheet";
const formType = "application/vnd.google-apps.form";
const folderType = "application/vnd.google-apps.folder";
const xlsx =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** A Google account an admin connected for the company, `picked` picked. */
const sharedConnection = async (picked: readonly string[] = []) => {
  reset();
  const admin = someone("admin");
  const connectionId = await connectAccount(
    providers,
    admin,
    { ...mailboxAccount("google"), granted: syncGrant },
    { provider: "google", scope: "shared" }
  );
  if (picked.length > 0) {
    await exports.default.pickSyncPlaces({
      person: admin,
      connectionId,
      feed: declared,
      from: [],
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
  const connector = nativeConnector("google-workspace");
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

/**
 * How a poll was refused: its JSON-RPC data's code and wait; `error` for
 * a failure that names none, as a mistake of the caller's is.
 */
const refusalOf = async (
  connectionId: string,
  place: string,
  mode: Mode,
  checkpoint: string | null
) => {
  try {
    await poll(connectionId, place, mode, checkpoint);
  } catch (error) {
    if (error instanceof McpError && error.refusal?.data === undefined) {
      return { code: "error", retryAfterSeconds: undefined };
    }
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

const failed = { code: "failed", retryAfterSeconds: undefined };
const restarted = { code: "restart", retryAfterSeconds: undefined };
const placeGone = { code: "place_gone", retryAfterSeconds: undefined };
const notFoundRead = { code: "not_found", retryAfterSeconds: undefined };

/** 404s for a drive in other words than Drive's own `notFound`: no body, an HTML page's, Google's newer APIs' status alone. */
const otherNotFounds = {
  bare: () => new Response(null, { status: 404 }),
  html: () =>
    new Response("<html><body>Not Found</body></html>", {
      status: 404,
      headers: { "content-type": "text/html" },
    }),
  status: () =>
    Response.json(
      { error: { code: 404, status: "NOT_FOUND" } },
      { status: 404 }
    ),
};

/** A drive's items as a reader of the declared sync keeps them, and where it goes on. */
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
 * Has the declared sync's `place` on `connectionId` read, as a source of
 * the Brain's, and its index hold `ids`, as a page core took would.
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

/** The IDs a content read answered, each with what it found: a type, or none. */
const answeredOf = (read: Awaited<ReturnType<typeof contentOf>>) =>
  typeof read === "string"
    ? read
    : read.contents.map(({ id, content }) => [id, content?.type ?? null]);

/** Each item of a drive as the declared sync's reader keeps it, with its content: by ID, sorted. */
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
 * The choices of `feed` on `connectionId`, read by `admin` from the
 * start, each read from the last one's cursor, until none is left.
 */
const choicesRead = async (
  admin: ReturnType<typeof someone>,
  connectionId: string,
  feed: string
) => {
  const listed: { place: string; title: string }[] = [];
  let cursor: string | null = null;
  for (let reads = 0; reads < 10; reads += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one read after another, each from the last one's cursor
    const answer = await exports.default.syncPlaceChoices({
      person: admin,
      connectionId,
      feed,
      cursor,
    });
    listed.push(
      ...(answer?.choices ?? []).map(({ place, title }) => ({ place, title }))
    );
    cursor = answer?.cursor ?? null;
    if (cursor === null) {
      break;
    }
  }
  return listed;
};

/**
 * `file` as a Brain item, changed at `changedAt` (its `modifiedTime` in a
 * listing, the change's time in changes), with `content`: no readers, as
 * the connection's Brain audience reads it.
 */
const itemOf = (
  file: ReturnType<typeof fileIn>,
  changedAt: string,
  content: unknown,
  changedBy = "owner@acme.test"
) => ({
  id: file.id,
  kind: "file",
  version: file.version,
  changedAt,
  title: file.name,
  readers: null,
  changedBy,
  partOf: null,
  content,
});

/** A change of the feed: the file as it now is, at `time`. */
const changeOf = (file: ReturnType<typeof fileIn>, time: string) => ({
  fileId: file.id,
  time,
  file,
});

/** The paths of the requests Google got since `before`, with their file IDs. */
const pathsSince = (before: number) =>
  sentToGoogle()
    .slice(before)
    .map(({ pathname }) => pathname);

/** A file whose bytes are `size` long, as Drive says, with content of that length. */
const sized = (id: string, size: number) => {
  google.files.push(fileIn(sales.id, id, { size: String(size) }));
  google.contents[id] = "x".repeat(size);
};

/** The listing of a drive of `ids` only, files of `sales`, each with its bytes. */
const salesOf = (ids: readonly string[]) => {
  google.files = [
    ...ids.map((id) => fileIn(sales.id, id)),
    ...google.files.filter(({ driveId }) => driveId !== sales.id),
  ];
  for (const id of ids) {
    google.contents[id] = `bytes of ${id}`;
  }
};

const pdfOf = (text: string) => ({
  type: "file",
  contentType: pdf,
  base64: btoa(text),
});

describe("the picked shared drives as the Brain's items", () => {
  it("says of every item what the native sync it replaced said, field by field, through a listing over Google's pages, an edit, a deletion, the bin, a move to another drive and folders", async () => {
    const { connectionId } = await sharedConnection([sales.id, legal.id]);
    // The sales drive over Google's pages of three: stored files, Google's
    // own formats, a folder and a file already in the bin.
    google.listingPage = 3;
    google.files = [
      fileIn(sales.id, "price-list", { name: "Price list.pdf" }),
      fileIn(sales.id, "reports", { name: "Reports", mimeType: folderType }),
      fileIn(sales.id, "agenda", { name: "Agenda", mimeType: docType }),
      fileIn(sales.id, "forecast", { name: "Forecast", mimeType: sheetType }),
      fileIn(sales.id, "survey", { name: "Survey", mimeType: formType }),
      fileIn(sales.id, "binned", { trashed: true }),
      fileIn(sales.id, "contract"),
      fileIn(legal.id, "nda"),
      ownFile,
    ];
    google.contents = {
      "price-list": "Coffee 3.20",
      agenda: "Monday: plan",
      forecast: "PK workbook",
      binned: "binned",
      contract: "%PDF-1.7",
      nda: "secret",
    };

    const keptA = fresh();
    const keptB = fresh();
    const listingA = await readOn(connectionId, sales.id, keptA);
    await readOn(connectionId, legal.id, keptB);
    // Every file either drive ever lists, as core takes the pages.
    const everyId = ["price-list", "agenda", "forecast", "survey", "contract"];
    await held(connectionId, sales.id, everyId);
    await held(connectionId, legal.id, ["nda", "brief"]);
    const first = {
      a: await declaredView(connectionId, sales.id, keptA),
      b: await declaredView(connectionId, legal.id, keptB),
    };
    const listedAt = "2026-11-10T09:00:00.000Z";
    expect(first).toStrictEqual({
      a: [
        itemOf(
          fileIn(sales.id, "agenda", { name: "Agenda", mimeType: docType }),
          listedAt,
          { type: "text", text: "Monday: plan" }
        ),
        itemOf(fileIn(sales.id, "contract"), listedAt, pdfOf("%PDF-1.7")),
        itemOf(
          fileIn(sales.id, "forecast", {
            name: "Forecast",
            mimeType: sheetType,
          }),
          listedAt,
          { type: "file", contentType: xlsx, base64: btoa("PK workbook") }
        ),
        itemOf(
          fileIn(sales.id, "price-list", { name: "Price list.pdf" }),
          listedAt,
          pdfOf("Coffee 3.20")
        ),
        itemOf(
          fileIn(sales.id, "survey", { name: "Survey", mimeType: formType }),
          listedAt,
          null
        ),
      ],
      b: [itemOf(fileIn(legal.id, "nda"), listedAt, pdfOf("secret"))],
    });
    expect({
      ids: first.a.map(({ id }) => id),
      pages: listingA.length,
      contents: first.a.map(({ id, content }) => [id, content]),
    }).toStrictEqual({
      ids: ["agenda", "contract", "forecast", "price-list", "survey"],
      pages: 3,
      contents: [
        ["agenda", { type: "text", text: "Monday: plan" }],
        ["contract", pdfOf("%PDF-1.7")],
        [
          "forecast",
          { type: "file", contentType: xlsx, base64: btoa("PK workbook") },
        ],
        ["price-list", pdfOf("Coffee 3.20")],
        ["survey", null],
      ],
    });

    // An edit, the agenda edited twice, a deletion, a file to the bin, a
    // file moved to the legal drive, a folder renamed, and a change of
    // the drive itself, which names no file.
    const agenda = (version: string) =>
      fileIn(sales.id, "agenda", {
        name: "Agenda",
        mimeType: docType,
        version,
        lastModifyingUser: { emailAddress: "Editor@Acme.test" },
      });
    const brief = fileIn(legal.id, "brief", { name: "Brief.pdf" });
    google.files = [
      fileIn(sales.id, "price-list", { name: "Price list.pdf", version: "4" }),
      agenda("6"),
      fileIn(sales.id, "survey", { name: "Survey", mimeType: formType }),
      fileIn(sales.id, "memo", { trashed: true }),
      brief,
      fileIn(legal.id, "nda"),
    ];
    google.contents.agenda = "Monday: plan, again";
    google.contents.brief = "the brief";
    google.changes = {
      ...google.changes,
      [`${sales.id}-1`]: {
        newStartPageToken: `${sales.id}-2`,
        changes: [
          changeOf(
            fileIn(sales.id, "price-list", {
              name: "Price list.pdf",
              version: "4",
            }),
            "2026-11-17T10:00:00.000Z"
          ),
          changeOf(agenda("5"), "2026-11-17T10:01:00.000Z"),
          { fileId: "contract", removed: true, time: "2026-11-17T10:02:00Z" },
          changeOf(
            fileIn(sales.id, "memo", { trashed: true }),
            "2026-11-17T10:03:00.000Z"
          ),
          changeOf(brief, "2026-11-17T10:04:00.000Z"),
          changeOf(
            fileIn(sales.id, "reports", {
              name: "Reports 2026",
              mimeType: folderType,
            }),
            "2026-11-17T10:05:00.000Z"
          ),
          { removed: false, time: "2026-11-17T10:06:00.000Z" },
          changeOf(agenda("6"), "2026-11-17T10:07:00.000Z"),
          // Edited, then deleted, in the same page: deleted.
          changeOf(
            fileIn(sales.id, "forecast", {
              name: "Forecast",
              mimeType: sheetType,
              version: "4",
            }),
            "2026-11-17T10:08:00.000Z"
          ),
          { fileId: "forecast", removed: true, time: "2026-11-17T10:09:00Z" },
        ],
      },
      [`${sales.id}-2`]: { newStartPageToken: `${sales.id}-2`, changes: [] },
      [`${legal.id}-1`]: {
        newStartPageToken: `${legal.id}-2`,
        changes: [changeOf(brief, "2026-11-17T10:04:00.000Z")],
      },
      [`${legal.id}-2`]: { newStartPageToken: `${legal.id}-2`, changes: [] },
    };
    const changesA = await readOn(connectionId, sales.id, keptA);
    await readOn(connectionId, legal.id, keptB);
    const after = {
      a: await declaredView(connectionId, sales.id, keptA),
      b: await declaredView(connectionId, legal.id, keptB),
    };
    expect(after).toStrictEqual({
      a: [
        itemOf(
          agenda("6"),
          "2026-11-17T10:07:00.000Z",
          { type: "text", text: "Monday: plan, again" },
          "editor@acme.test"
        ),
        itemOf(
          fileIn(sales.id, "price-list", {
            name: "Price list.pdf",
            version: "4",
          }),
          "2026-11-17T10:00:00.000Z",
          pdfOf("Coffee 3.20")
        ),
        itemOf(
          fileIn(sales.id, "survey", { name: "Survey", mimeType: formType }),
          listedAt,
          null
        ),
      ],
      b: [
        itemOf(brief, "2026-11-17T10:04:00.000Z", pdfOf("the brief")),
        itemOf(fileIn(legal.id, "nda"), listedAt, pdfOf("secret")),
      ],
    });
    expect({
      a: after.a.map(({ id, version }) => [id, version]),
      b: after.b.map(({ id }) => id),
      // Gone from the sales drive: deleted, in the bin, moved to the legal
      // drive (which carries it), edited then deleted. Each file once a
      // page, as its last change has it: the agenda at 6, the forecast gone.
      deleted: changesA.flatMap(({ deleted }) => deleted ?? []).toSorted(),
      records: changesA.flatMap(({ records }) => records.map(({ id }) => id)),
    }).toStrictEqual({
      a: [
        ["agenda", "6"],
        ["price-list", "4"],
        ["survey", "3"],
      ],
      b: ["brief", "nda"],
      deleted: ["brief", "contract", "forecast", "memo"],
      records: ["price-list", "agenda"],
    });
  });

  it("offers the shared drives the account is in, over Google's pages and more than one read, each by its ID and name, none that no place can be", async () => {
    const { admin, connectionId } = await sharedConnection();
    // 51 of Google's pages of 100: more than one read of 50 requests takes.
    google.drives = [
      ...Array.from({ length: 5050 }, (_, index) => ({
        id: `drive-${index}`,
        name: `Drive ${index}`,
      })),
      { id: "own", name: "Not a place" },
      { id: "a:b", name: "No path segment" },
    ];
    await expect(
      choicesRead(admin, connectionId, declared)
    ).resolves.toStrictEqual(
      Array.from({ length: 5050 }, (_, index) => ({
        place: `drive-${index}`,
        title: `Drive ${index}`,
      }))
    );
  });

  it("goes on past a read whose pages of Google's offered no place", async () => {
    const { admin, connectionId } = await sharedConnection();
    // 50 of Google's pages of 100, a whole read's requests, of drives no
    // place can be, then one that can.
    google.drives = [
      ...Array.from({ length: 5000 }, (_, index) => ({
        id: `a:${index}`,
        name: `No path segment ${index}`,
      })),
      sales,
    ];
    await expect(
      choicesRead(admin, connectionId, declared)
    ).resolves.toStrictEqual([{ place: sales.id, title: "Sales" }]);
  });

  it("starts the choices over from a cursor it didn't write, or from a page token Google rejects", async () => {
    const { admin, connectionId } = await sharedConnection();
    const outcome = async (cursor: string) =>
      await exports.default
        .syncPlaceChoices({
          person: admin,
          connectionId,
          feed: declared,
          cursor,
        })
        .then(() => "listed")
        .catch((error: unknown) => syncErrors.codeOf(error));
    const before = sentToGoogle().length;
    // Not base64url of a token: nothing of it is sent to Google.
    const unwritten = await outcome("~~~");
    const askedFor = pathsSince(before);
    expect({
      unwritten,
      askedFor,
      // `bogus`, which Google answers 400 for.
      rejected: await outcome("Ym9ndXM"),
      again: await choicesRead(admin, connectionId, declared),
    }).toStrictEqual({
      unwritten: "sync.restart",
      askedFor: [],
      rejected: "sync.restart",
      again: [
        { place: sales.id, title: "Sales" },
        { place: legal.id, title: "Legal" },
      ],
    });
  });

  it("names the picked drive in every listing and change feed call, reads nothing of the account's own Drive, and sends nothing past www.googleapis.com, whatever links Google gives", async () => {
    const { connectionId } = await sharedConnection();
    const before = sentToGoogle().length;
    const kept = fresh();
    await readOn(connectionId, sales.id, kept);
    google.changes[`${sales.id}-1`] = {
      newStartPageToken: `${sales.id}-2`,
      changes: [changeOf(fileIn(sales.id, "new"), "2026-11-17T10:00:00Z")],
    };
    await readOn(connectionId, sales.id, kept);
    const sent = sentToGoogle().slice(before);
    expect({
      kept: [...kept.items.keys()],
      unscoped: sent.filter(
        (url) =>
          url.searchParams.get("driveId") !== sales.id &&
          url.pathname !== `/drive/v3/drives/${sales.id}`
      ),
      corpora: sent
        .filter(({ pathname }) => pathname === "/drive/v3/files")
        .map((url) => url.searchParams.get("corpora")),
      elsewhere: internet.sent.filter(({ host }) => host !== apisHost),
    }).toStrictEqual({
      kept: ["price-list", "contract", "new"],
      unscoped: [],
      corpora: ["drive"],
      elsewhere: [],
    });
  });

  it("ends a read of a drive the account no longer sees as that place gone, fails one Drive answers as another, each before asking for any of its files, and passes Drive's refusal of it on as a refusal", async () => {
    const { connectionId } = await sharedConnection();
    google.drives = [legal];
    const before = sentToGoogle().length;
    const missing = await refusalOf(connectionId, sales.id, "listing", null);
    const missingChanges = await refusalOf(
      connectionId,
      sales.id,
      "changes",
      JSON.stringify({ changes: { token: `${sales.id}-1` } })
    );
    const asked = pathsSince(before);
    google.aliases[legal.id] = sales.id;
    const another = await refusalOf(connectionId, legal.id, "listing", null);
    google.aliases = {};
    google.refused.add(legal.id);
    const refused = await refusalOf(connectionId, legal.id, "listing", null);
    expect({
      missing,
      missingChanges,
      asked,
      another,
      refused,
    }).toStrictEqual({
      missing: placeGone,
      missingChanges: placeGone,
      asked: [`/drive/v3/drives/${sales.id}`, `/drive/v3/drives/${sales.id}`],
      another: failed,
      refused: { code: "access_denied", retryAfterSeconds: undefined },
    });
  });

  it("ends a read as the place gone only on Drive's own 404 for the drive, never on one with no body, an HTML page's or another reason, which fail the read as not found", async () => {
    const { connectionId } = await sharedConnection();
    google.drives = [legal];
    const readAnswered = async (answer: () => Response) => {
      google.missingDrive = answer;
      return await refusalOf(connectionId, sales.id, "listing", null);
    };
    const otherwise = {
      bare: await readAnswered(otherNotFounds.bare),
      html: await readAnswered(otherNotFounds.html),
      status: await readAnswered(otherNotFounds.status),
    };
    google.missingDrive = undefined;
    expect({
      otherwise,
      own: await refusalOf(connectionId, sales.id, "listing", null),
    }).toStrictEqual({
      otherwise: {
        bare: notFoundRead,
        html: notFoundRead,
        status: notFoundRead,
      },
      own: placeGone,
    });
  });

  it("fails a listing page Drive says it searched incompletely, ending nothing", async () => {
    const { connectionId } = await sharedConnection();
    google.incomplete = true;
    await expect(
      refusalOf(connectionId, sales.id, "listing", null)
    ).resolves.toStrictEqual(failed);
  });

  it("fails a page of changes with neither a next token nor a new start token, passing none of it on", async () => {
    const { connectionId } = await sharedConnection();
    const kept = fresh();
    await readOn(connectionId, sales.id, kept);
    google.changes[`${sales.id}-1`] = {
      changes: [changeOf(fileIn(sales.id, "new"), "2026-11-17T10:00:00Z")],
    };
    await expect(
      refusalOf(connectionId, sales.id, "changes", kept.checkpoint)
    ).resolves.toStrictEqual(failed);
  });

  it("says nothing of a change that names an empty file ID, leaving nothing out, so its drive isn't listed again", async () => {
    const { connectionId } = await sharedConnection();
    const kept = fresh();
    await readOn(connectionId, sales.id, kept);
    google.changes[`${sales.id}-1`] = {
      newStartPageToken: `${sales.id}-2`,
      changes: [
        { fileId: "", removed: true, time: "2026-11-17T10:00:00Z" },
        { fileId: "contract", removed: true, time: "2026-11-17T10:01:00Z" },
      ],
    };
    const changes = await page(
      connectionId,
      sales.id,
      "changes",
      kept.checkpoint
    );
    expect({
      deleted: changes.deleted,
      dropped: changes._meta[droppedEventsMetaKey],
    }).toStrictEqual({ deleted: ["contract"], dropped: 0 });
  });

  it("starts a new listing from a page token Drive no longer knows, of its changes or its listing, and waits out a rate limit from the same checkpoint", async () => {
    const { connectionId } = await sharedConnection();
    const kept = fresh();
    await readOn(connectionId, sales.id, kept);
    const caughtUp = kept.checkpoint;

    google.throttledChanges = 1;
    const throttled = await refusalOf(
      connectionId,
      sales.id,
      "changes",
      caughtUp
    );
    await pauseWaitedOut(connectionId);
    const waited = await page(connectionId, sales.id, "changes", caughtUp);

    const expired: Record<string, unknown> = {};
    for (const status of [410, 404]) {
      google.gone = { [`${sales.id}-1`]: status, "1": status };
      // oxlint-disable-next-line no-await-in-loop -- one answer of Google's at a time
      expired[`changes ${status}`] = await refusalOf(
        connectionId,
        sales.id,
        "changes",
        caughtUp
      );
      // oxlint-disable-next-line no-await-in-loop -- one answer of Google's at a time
      expired[`listing ${status}`] = await refusalOf(
        connectionId,
        sales.id,
        "listing",
        JSON.stringify({ listing: { token: "1", began: `${sales.id}-1` } })
      );
    }
    expect({ throttled, waited: waited.hasMore, expired }).toStrictEqual({
      throttled: { code: "throttled", retryAfterSeconds: 60 },
      waited: false,
      expired: {
        "changes 410": restarted,
        "listing 410": restarted,
        "changes 404": restarted,
        "listing 404": restarted,
      },
    });
  });

  it("fails as Drive answers, starting nothing over, a 410 or a 404 to a request that sent no token it kept", async () => {
    const { connectionId } = await sharedConnection();
    const outcomes: Record<string, unknown> = {};
    for (const status of [410, 404]) {
      google.startFails = status;
      // oxlint-disable-next-line no-await-in-loop -- one answer of Google's at a time
      outcomes[`start ${status}`] = await refusalOf(
        connectionId,
        sales.id,
        "listing",
        null
      );
      google.gone = { "": status };
      // oxlint-disable-next-line no-await-in-loop -- one answer of Google's at a time
      outcomes[`first page ${status}`] = await refusalOf(
        connectionId,
        sales.id,
        "listing",
        null
      );
      google.gone = {};
    }
    const gone = { code: "gone", retryAfterSeconds: undefined };
    const notFound = { code: "not_found", retryAfterSeconds: undefined };
    expect(outcomes).toStrictEqual({
      "start 410": gone,
      "first page 410": gone,
      "start 404": notFound,
      "first page 404": notFound,
    });
  });

  it("starts a new listing from a checkpoint it didn't write, and fails one of the other mode", async () => {
    const { connectionId } = await sharedConnection();
    const unwritten: unknown[] = [];
    for (const checkpoint of [
      "not JSON",
      "{}",
      JSON.stringify({ changes: { token: "" } }),
      JSON.stringify({ listing: { token: "1", began: "" } }),
      JSON.stringify({ changes: { token: "t" }, listing: null }),
    ]) {
      unwritten.push(
        // oxlint-disable-next-line no-await-in-loop -- one poll at a time, as connect polls a source
        await refusalOf(connectionId, sales.id, "changes", checkpoint)
      );
    }
    const otherMode = await refusalOf(
      connectionId,
      sales.id,
      "listing",
      JSON.stringify({ changes: { token: `${sales.id}-1` } })
    );
    expect({ unwritten, otherMode: otherMode.code }).toStrictEqual({
      unwritten: Array.from({ length: 5 }, () => restarted),
      // The caller asked wrong: no restart, which would erase what it holds.
      otherMode: "error",
    });
  });
});

describe("the picked shared drives' content", () => {
  it("reads a stored file's bytes, a document as text and a spreadsheet as a workbook, and none for a form, a folder, a file past the bound, one blocked from download, one too large to export, one refused for a reason not known to pass or text that isn't UTF-8, downloading none of the first three and reading on past each", async () => {
    const { connectionId } = await sharedConnection();
    google.files = [
      fileIn(sales.id, "price-list"),
      fileIn(sales.id, "agenda", { mimeType: docType }),
      fileIn(sales.id, "forecast", { mimeType: sheetType }),
      fileIn(sales.id, "survey", { mimeType: formType }),
      fileIn(sales.id, "reports", { mimeType: folderType }),
      fileIn(sales.id, "huge", { size: String(4 * 1024 * 1024 + 1) }),
      fileIn(sales.id, "blocked"),
      fileIn(sales.id, "ledger", { mimeType: sheetType }),
      fileIn(sales.id, "novel"),
      fileIn(sales.id, "garbled", { mimeType: docType }),
      // Listed, its bytes gone by the time they are asked for.
      fileIn(sales.id, "emptied"),
    ];
    google.contents = {
      "price-list": "Coffee 3.20",
      agenda: "Monday: plan",
      forecast: "PK workbook",
      survey: "never read",
      reports: "never read",
      huge: "said to be large",
      blocked: "blocked bytes",
      ledger: "PK ledger",
      novel: "novel bytes",
    };
    google.rawContents.garbled = new Uint8Array([0xff, 0xfe, 0x41]);
    // Refused for as long as the file stays as it is, and for a reason
    // Google might add: none of them known to pass.
    google.downloadRefusals = {
      blocked: { status: 403, reason: "cannotDownloadFile" },
      ledger: { status: 403, reason: "exportSizeLimitExceeded" },
      novel: { status: 403, reason: "someReasonGoogleAdds" },
    };
    const ids = google.files.map(({ id }) => id);
    await held(connectionId, sales.id, ids);
    const before = sentToGoogle().length;

    const read = await contentsOf(connectionId, sales.id, ids);
    const downloads = sentToGoogle()
      .slice(before)
      .filter(
        (url) =>
          url.pathname.endsWith("/export") ||
          url.searchParams.get("alt") === "media"
      )
      .map(({ pathname }) => pathname.split("/")[4]);
    expect({ read: Object.fromEntries(read), downloads }).toStrictEqual({
      read: {
        "price-list": pdfOf("Coffee 3.20"),
        agenda: { type: "text", text: "Monday: plan" },
        forecast: {
          type: "file",
          contentType: xlsx,
          base64: btoa("PK workbook"),
        },
        survey: null,
        reports: null,
        huge: null,
        blocked: null,
        ledger: null,
        novel: null,
        garbled: null,
        emptied: null,
      },
      downloads: [
        "price-list",
        "agenda",
        "forecast",
        "blocked",
        "ledger",
        "novel",
        "garbled",
        "emptied",
      ],
    });
  });

  it("answers none, downloading nothing, for a file Drive says is in the bin, in another drive, in My Drive, gone, or another than the one asked for", async () => {
    const { connectionId } = await sharedConnection();
    google.files = [
      fileIn(sales.id, "mine"),
      fileIn(sales.id, "binned", { trashed: true }),
      fileIn(legal.id, "moved"),
      { ...fileIn(sales.id, "own"), driveId: undefined, ownedByMe: true },
      fileIn(sales.id, "other"),
    ];
    for (const { id } of google.files) {
      google.contents[id] = `bytes of ${id}`;
    }
    google.aliases.swapped = "other";
    google.contents.swapped = "bytes of swapped";
    const ids = ["mine", "binned", "moved", "own", "vanished", "swapped"];
    await held(connectionId, sales.id, ids);
    const before = sentToGoogle().length;

    const read = await contentsOf(connectionId, sales.id, ids);
    expect({
      read: Object.fromEntries(read),
      downloads: sentToGoogle()
        .slice(before)
        .filter((url) => url.searchParams.get("alt") === "media")
        .map(({ pathname }) => pathname.split("/")[4]),
    }).toStrictEqual({
      read: {
        mine: pdfOf("bytes of mine"),
        binned: null,
        moved: null,
        own: null,
        vanished: null,
        swapped: null,
      },
      downloads: ["mine"],
    });
  });

  it("reads nothing of a drive an admin unpicked, before the Brain's next sync stops its source", async () => {
    const { admin, connectionId } = await sharedConnection();
    salesOf(["mine"]);
    await held(connectionId, sales.id, ["mine"]);
    const picked = await contentOf(connectionId, sales.id, ["mine"]);
    await exports.default.pickSyncPlaces({
      person: admin,
      connectionId,
      feed: declared,
      from: await heldPicks(connectionId, declared),
      places: [],
      audience: { kind: "everyone" },
    });
    const before = sentToGoogle().length;
    expect({
      picked,
      unpicked: await contentOf(connectionId, sales.id, ["mine"]),
      sent: sentToGoogle().slice(before),
    }).toStrictEqual({
      picked: {
        contents: [
          { id: "mine", content: pdfOf("bytes of mine"), version: "3" },
        ],
        notHeld: [],
      },
      unpicked: "sync.not_found",
      sent: [],
    });
  });

  it("gives none for a file that changed, with the version it changed to, or that left the drive or went to the bin while its bytes came, the rest at the version read, and reads it once it holds still", async () => {
    const { connectionId } = await sharedConnection();
    salesOf(["first", "edited", "moved", "binned", "last"]);
    google.changesOnDownload = {
      edited: { version: "4" },
      moved: { driveId: legal.id },
      binned: { trashed: true },
    };
    await held(connectionId, sales.id, [
      "first",
      "edited",
      "moved",
      "binned",
      "last",
    ]);

    const read = await contentOf(connectionId, sales.id, [
      "first",
      "edited",
      "moved",
      "binned",
      "last",
    ]);
    const during =
      typeof read === "string"
        ? read
        : read.contents.map(({ id, content, version }) => [
            id,
            content?.type ?? null,
            version,
          ]);
    google.changesOnDownload = {};
    const still = answeredOf(
      await contentOf(connectionId, sales.id, ["edited"])
    );
    expect({ during, still }).toStrictEqual({
      during: [
        ["first", "file", "3"],
        ["edited", null, "4"],
        ["moved", null, undefined],
        ["binned", null, undefined],
        ["last", "file", "3"],
      ],
      still: [["edited", "file"]],
    });
  });

  it("fails a read whose file Drive refuses as a whole, one Drive rate limits at a download, and one whose download Drive refuses for a reason known to pass or names none, then reads the same files", async () => {
    const { connectionId } = await sharedConnection();
    salesOf(["first", "refused", "last"]);
    await held(connectionId, sales.id, ["first", "refused", "last"]);
    const ids = ["first", "refused", "last"];

    google.refused.add("refused");
    const refused = await contentOf(connectionId, sales.id, ids);
    google.refused.delete("refused");
    google.throttledDownloads = 1;
    const throttled = await contentOf(connectionId, sales.id, ids);
    await pauseWaitedOut(connectionId);
    // None says the file has no content: its download quota passes, a
    // refused token too once connected again, and a token without the
    // scope refuses every file alike.
    google.downloadRefusals.refused = {
      status: 403,
      reason: "downloadQuotaExceeded",
    };
    const quota = await contentOf(connectionId, sales.id, ids);
    google.downloadRefusals.refused = { status: 401, reason: "authError" };
    const unauthorized = await contentOf(connectionId, sales.id, ids);
    google.downloadRefusals.refused = {
      status: 403,
      reason: "insufficientPermissions",
    };
    const unscoped = await contentOf(connectionId, sales.id, ids);
    // One that names no reason can't be told from a token refused.
    google.downloadRefusals.refused = { status: 401 };
    const unnamed = await contentOf(connectionId, sales.id, ids);
    google.downloadRefusals = {};
    const allowed = answeredOf(await contentOf(connectionId, sales.id, ids));
    expect({
      refused,
      throttled,
      quota,
      unauthorized,
      unscoped,
      unnamed,
      allowed,
    }).toStrictEqual({
      refused: "sync.provider_failed",
      // A content read's failure is the vendor's, whichever: the Brain
      // asks again.
      throttled: "sync.provider_failed",
      quota: "sync.provider_failed",
      unauthorized: "sync.provider_failed",
      unscoped: "sync.provider_failed",
      unnamed: "sync.provider_failed",
      allowed: ids.map((id) => [id, "file"]),
    });
  });

  it("answers none for an ID no path can carry, sending nothing for it, and reads the files around it", async () => {
    const { connectionId } = await sharedConnection();
    const odd = ["batch", "..", "a:b", "50%"];
    salesOf(["first", "last"]);
    const ids = ["first", ...odd, "last"];
    await held(connectionId, sales.id, ids);
    const before = sentToGoogle().length;

    const read = await contentsOf(connectionId, sales.id, ids);
    expect({
      read: Object.fromEntries(read),
      files: pathsSince(before).map((path) => path.split("/")[4]),
    }).toStrictEqual({
      read: {
        first: pdfOf("bytes of first"),
        ...Object.fromEntries(odd.map((id) => [id, null])),
        last: pdfOf("bytes of last"),
      },
      // Each of the two: its metadata, its bytes, its metadata again.
      files: ["first", "first", "first", "last", "last", "last"],
    });
  });

  it("answers none for a download larger than a file is read at, or than connect reads, Drive having said less, and reads the files around it", async () => {
    const { connectionId } = await sharedConnection();
    const ids = ["first", "large", "giant", "last"];
    salesOf(ids);
    // 5 MiB, past the 4 MiB a file is read at, and 11 MiB, past the 10 MiB
    // connect's egress reads: each said to be 8 bytes.
    google.contents.large = "x".repeat(5 * 1024 * 1024);
    google.contents.giant = "x".repeat(11 * 1024 * 1024);
    await held(connectionId, sales.id, ids);

    expect(
      answeredOf(await contentOf(connectionId, sales.id, ids))
    ).toStrictEqual([
      ["first", "file"],
      ["large", null],
      ["giant", null],
      ["last", "file"],
    ]);
  });

  it("fails a read whose download Google answers with a redirect, sending nothing to where it points", async () => {
    const { connectionId } = await sharedConnection();
    salesOf(["first", "redirected"]);
    google.redirected.add("redirected");
    await held(connectionId, sales.id, ["first", "redirected"]);

    const read = await contentOf(connectionId, sales.id, [
      "first",
      "redirected",
    ]);
    expect({
      read,
      elsewhere: internet.sent.filter(({ host }) => host !== apisHost),
    }).toStrictEqual({ read: "sync.provider_failed", elsewhere: [] });
  });

  it("reads no more files than a call's requests allow, nor more content together than a read answers, leaving the rest for later and asking nothing past the first that doesn't fit, and none for content past a whole read", async () => {
    const { connectionId } = await sharedConnection();
    const many = Array.from({ length: 50 }, (_, at) => `f${at}`);
    salesOf(many);
    // Three files of 3 MiB: each 4 MiB in base64, so two don't fit in 8.
    const big = ["b0", "b1", "b2"];
    for (const id of big) {
      sized(id, 3 * 1024 * 1024);
    }
    // A file Drive says is small, whose bytes are 3 MiB, and one after it.
    sized("understated", 3 * 1024 * 1024);
    google.files = google.files.map((file) =>
      file.id === "understated" ? { ...file, size: "8" } : file
    );
    sized("after", 8);
    // Three spreadsheets, each 3 MiB as a workbook: Drive says no size of
    // an export, so only its bytes tell.
    const sheets = ["s0", "s1", "s2"];
    for (const id of sheets) {
      google.files.push(fileIn(sales.id, id, { mimeType: sheetType }));
      google.contents[id] = "x".repeat(3 * 1024 * 1024);
    }
    // A document of 2 MiB whose text, as JSON, is 12 MiB: a control
    // character takes six bytes escaped.
    google.files.push(fileIn(sales.id, "escaped", { mimeType: docType }));
    google.contents.escaped = "\u0001".repeat(2 * 1024 * 1024);
    // Two files that leave a read 1 KiB, room for no file even without
    // content: each 4 MiB less 1.5 KiB in base64, 1 KiB besides it.
    const full = ["t0", "t1"];
    for (const id of full) {
      sized(id, ((4 * 1024 * 1024 - 1536) / 4) * 3);
    }
    await held(connectionId, sales.id, [
      ...many,
      ...big,
      "understated",
      "after",
      ...sheets,
      "escaped",
      ...full,
    ]);
    /** Each file a read asked Drive of, a request at a time. */
    const askedIn = async (ids: readonly string[]) => {
      const before = sentToGoogle().length;
      const read = answeredOf(await contentOf(connectionId, sales.id, ids));
      return { read, asked: pathsSince(before).map((at) => at.split("/")[4]) };
    };

    expect({
      many: answeredOf(await contentOf(connectionId, sales.id, many)),
      big: answeredOf(await contentOf(connectionId, sales.id, big)),
      // The second, which Drive says won't fit, never downloaded.
      bigDownloads: sentToGoogle()
        .filter((url) => url.searchParams.get("alt") === "media")
        .map(({ pathname }) => pathname.split("/")[4])
        .filter((id) => big.includes(id ?? "")),
      understated: await askedIn(["b0", "understated", "after"]),
      alone: answeredOf(
        await contentOf(connectionId, sales.id, ["understated"])
      ),
      sheets: await askedIn(sheets),
      escaped: answeredOf(
        await contentOf(connectionId, sales.id, ["escaped", "after"])
      ),
      full: await askedIn([...full, "after"]),
    }).toStrictEqual({
      // Three requests a file, 50 a call.
      many: many.slice(0, 16).map((id) => [id, "file"]),
      big: [["b0", "file"]],
      bigDownloads: ["b0"],
      // Found past the room only once downloaded: left for later, its
      // bytes dropped, and nothing after it asked for; read in a read with
      // room for it.
      understated: {
        read: [["b0", "file"]],
        asked: ["b0", "b0", "b0", "understated", "understated"],
      },
      alone: [["understated", "file"]],
      sheets: { read: [["s0", "file"]], asked: ["s0", "s0", "s0", "s1", "s1"] },
      // Past a whole read: no read has room for it.
      escaped: [
        ["escaped", null],
        ["after", "file"],
      ],
      full: {
        read: [
          ["t0", "file"],
          ["t1", "file"],
        ],
        asked: ["t0", "t0", "t0", "t1", "t1", "t1"],
      },
    });
  });

  // The content read's own function, with a stub API: connect's isolate
  // sets the deadline itself (`Date.now()` and the SDK's `syncPageLimits`,
  // in the isolate), so no read through connect can be handed one already
  // past, and Drive's fake can't make time pass without a wall clock.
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
    const read = await driveContent(
      { ids: ["a", "b"], args: { place: sales.id }, deadline: 0 },
      api
    );
    expect({ read, asked }).toStrictEqual({ read: [], asked: [] });
  });

  // As above, a stub: the deadline passes while the file's metadata is read.
  it("leaves a file for later when the deadline passes between its metadata and its download", async () => {
    const deadline = Date.parse("2026-12-07T10:00:00Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(deadline - 1000);
    const asked: string[] = [];
    const answer = async (route: string): Promise<unknown> => {
      asked.push(route);
      vi.setSystemTime(deadline);
      return await Promise.resolve({
        id: "a",
        mimeType: pdf,
        size: "8",
        version: "3",
        driveId: sales.id,
      });
    };
    // SAFETY: the stub answers only the file's metadata, as Drive does.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const get = answer as Api["get"];
    const api: Api = { get, head: get, post: get, put: get, patch: get };
    try {
      const read = await driveContent(
        { ids: ["a", "b"], args: { place: sales.id }, deadline },
        api
      );
      expect({ read, asked }).toStrictEqual({
        read: [],
        asked: [`${apisHost}/drive/v3/files/{item}`],
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
