import { brainPagePartSchema } from "@grasp-os/shared/connect";
import type { EventListener } from "@grasp-os/shared/connect";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { relistDueAt } from "@grasp-os/shared/source-readers";
import { syncItemLimits } from "@grasp-os/shared/sync-limits";
import {
  deliveredConnectorEventSchema,
  recordsChangedSchema,
} from "@grasp-os/shared/workflows";
import { env, exports } from "cloudflare:workers";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { declaredSyncTypes } from "../src/declared-events.ts";
import { pollIntervalMs } from "../src/event-polling.ts";
import { auditEvents, classesNow, someone } from "./connect.ts";
import { sampleDealsHost } from "./fixtures/sample-deals/app.ts";
import { fakeInternet } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";

// How long a declared sync's record ID may be: as long as a native sync's
// item ID (`syncItemLimits.idLength`), so a sync that replaces a native
// one keeps every item it kept. Microsoft Graph's IDs run long, and a
// mail's attachment, named `<folder>/<message>/<attachment>`, longer. The
// sample CRM's files and notes (fixtures/sample-deals) carry such IDs,
// read through connect's public path: its files where a trigger listens,
// as core's clock drives it (`syncEventSources`), each page staged in the
// source's index and taken by core from the outbox, read with core's own
// schemas; its notes, the Brain's items, at a pipeline an admin picked,
// through the Brain's own sources (`syncBrainSources`, `takeBrainPages`,
// `ackBrainPages`), and their content read for core by ID
// (`readSyncContent`). What must not happen: a record of an ID within the
// bound left out, so its changes and deletion never reach core, and the
// source lists from the start on every page of changes; a read failed
// whole because the audit log can't name a record; a record past the
// bound taken, past what core keeps.

const files = "sample-deals/pipeline.files";
const notes = "sample-deals/pipeline-notes";

/** A file of the sample CRM's, as it keeps one. */
interface CrmFile {
  id: string;
  title: string;
  version: string;
  at: number;
  gone: boolean;
}

/** The sample CRM's files in pipeline p1. */
let crmFiles: CrmFile[] = [];

/** The sample CRM's feed position: each change moves it on. */
let position = 0;

/** File `id` added or changed. */
const put = (id: string): void => {
  position += 1;
  crmFiles = [
    ...crmFiles.filter((each) => each.id !== id),
    {
      id,
      title: `File ${id.slice(0, 8)}`,
      version: String(position),
      at: position,
      gone: false,
    },
  ];
};

/** File `id` deleted. */
const remove = (id: string): void => {
  position += 1;
  crmFiles = crmFiles.map((each) =>
    each.id === id ? { ...each, at: position, gone: true } : each
  );
};

/**
 * The sample CRM's feed of files: from no `since`, every file there is;
 * from a position, those changed since and the IDs deleted since.
 */
const filesAnswer = (since: string | null): Response => {
  const after = since === null ? null : Number(since);
  const changed = crmFiles.filter((each) => after === null || each.at > after);
  return Response.json({
    items: changed
      .filter(({ gone }) => !gone)
      .map(({ id, title, version }) => ({ id, title, version })),
    deleted:
      after === null
        ? []
        : changed.filter(({ gone }) => gone).map(({ id }) => id),
    at: String(position),
  });
};

/**
 * The sample CRM's notes in pipeline 7, each with its attachments' own
 * IDs, and the IDs it says were deleted, as it lists them.
 */
let crmNotes: { id: string; attachments: string[] }[] = [];
let crmNotesDeleted: string[] = [];

/** The accounts the sample CRM has signed in so far: each key is another's. */
let accounts = 0;

// Registered first: the internet hands sign-in's own requests on to them.
fakeProviders();
fakeInternet((_request, url) => {
  if (url.hostname !== sampleDealsHost) {
    return new Response("Taken");
  }
  if (url.pathname === "/api/v2/users/me") {
    accounts += 1;
    return Response.json({ data: { id: `crm-${accounts}` } });
  }
  if (url.pathname === "/api/v2/pipelines") {
    return Response.json({ pipelines: [{ id: "7", name: "Sales" }] });
  }
  if (url.pathname === "/api/v2/pipelines/p1/files") {
    return filesAnswer(url.searchParams.get("since"));
  }
  if (url.pathname === "/api/v2/pipelines/7/notes") {
    return Response.json({ data: crmNotes, deleted: crmNotesDeleted });
  }
  const attached =
    /^\/api\/v2\/notes\/(?<note>[^/]+)\/attachments\/(?<attachment>[^/]+)$/u.exec(
      url.pathname
    )?.groups;
  if (attached !== undefined) {
    const note = decodeURIComponent(attached.note ?? "");
    const attachment = decodeURIComponent(attached.attachment ?? "");
    return Response.json({
      text: `Attachment ${attachment.length} long of a note ${note.length} long`,
    });
  }
  return Response.json({ error: "No such route" }, { status: 404 });
});
const audit = auditEvents();

/**
 * An ID `length` characters long, as Graph writes its IDs: base64 of
 * letters, digits, `-`, `_` and `=`, after `prefix`.
 */
const idOf = (prefix: string, length: number): string =>
  `${prefix}${"AAMkAGI2THVSAAA-_=".repeat(length).slice(0, length - prefix.length)}`;

/** The longest ID a native sync kept for an item, and so a declared one. */
const longest = syncItemLimits.idLength;

/** An admin's shared connection to the sample CRM. */
const crmConnected = async () => {
  const person = someone("admin");
  const { connectionId } = await exports.default.connectWithKey({
    classes: classesNow.classes,
    person,
    provider: "sample-deals",
    scope: "shared",
    key: "a-deals-key",
  });
  return { id: connectionIdSchema.parse(connectionId), person };
};

/**
 * The clock a minute past the time of day of connection `id`'s source of
 * `type` at `place`, so a test spanning less than a day reads no relist.
 */
const clearOfRelist = async (
  id: string,
  type: string,
  place: string
): Promise<void> => {
  vi.setSystemTime(
    (await relistDueAt(
      { connectionId: id, type, resource: place },
      Date.now()
    )) + pollIntervalMs
  );
};

/**
 * A connection to the sample CRM and the listener of a trigger on its
 * files in pipeline p1, its relist out of the way.
 */
const filesConnected = async () => {
  const { id, person } = await crmConnected();
  const listener: EventListener = {
    type: files,
    connection: id,
    resource: "p1",
    owner: person.userId,
    action: "pipelines.deals.list",
  };
  await clearOfRelist(id, files, "p1");
  return { id, listener };
};

/** Core's clock telling connect who listens: one page of each source due. */
const sync = async (listener: EventListener): Promise<void> => {
  await exports.default.syncEventSources({
    listeners: [listener],
    classesOn: classesNow.classes,
  });
};

/**
 * Core taking one take of the outbox, each event read as core reads it,
 * its payload as `records.changed`, and settling each as delivered: what
 * each told, its records' IDs and the IDs deleted.
 */
const delivered = async () => {
  const taken = await exports.default.takeConnectorEvents();
  if (taken.length > 0) {
    await exports.default.ackConnectorEvents({
      done: taken.map(({ id }) => id),
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });
  }
  return taken.map(({ event }) => {
    const payload = recordsChangedSchema.parse(
      deliveredConnectorEventSchema.parse(JSON.parse(event)).payload
    );
    return {
      records: payload.records.map(({ id }) => id),
      deleted: payload.deleted,
    };
  });
};

/** Long enough for any source to be due again (event-polling.ts's longest quiet wait). */
const later = (): void => {
  vi.setSystemTime(Date.now() + 15 * 60_000);
};

/** A page read where `listener` listens, and what core then took of it. */
const pageTaken = async (listener: EventListener) => {
  later();
  await sync(listener);
  return await delivered();
};

/** Where connection `id`'s files source stands: whether it lost its place. */
const lost = async (id: string): Promise<boolean> => {
  const row = await env.DB.prepare(
    "SELECT lost_at FROM event_sources WHERE connection_id = ? AND type = ?"
  )
    .bind(id, files)
    .first<{ lost_at: number | null }>();
  return row?.lost_at !== null;
};

/** The records each kept read names in the audit log, in order. */
const named = async () => {
  const events = await audit.events();
  return events
    .filter(({ action }) => action === "connection.events.read")
    .map(({ provenance }) => provenance);
};

/** How the audit log names a record whose ID is longer than an event's. */
const hashed = async (id: string): Promise<string> =>
  `sha256:${await sha256Hex(id)}`;

/**
 * How many records the audit log says each read's server left out: a read
 * that kept events says so in its own event, one that kept none in its
 * own `connection.events.dropped`.
 */
const leftOut = async () => {
  const events = await audit.events();
  return events.flatMap(({ action, detail }) => {
    if (action === "connection.events.dropped") {
      return [detail?.count];
    }
    return action === "connection.events.read" && detail?.dropped !== undefined
      ? [detail.dropped]
      : [];
  });
};

/** Core's clock for the Brain: connection `id` named, every sync the release declares taken. */
const brainSync = async (id: string): Promise<void> => {
  await exports.default.syncBrainSources({
    connections: [id],
    syncs: declaredSyncTypes(),
    dropped: [],
  });
};

/** Core settling `taken` of the Brain's pages as applied. */
const brainAck = async (taken: readonly { id: string }[]): Promise<void> => {
  await exports.default.ackBrainPages({
    done: taken.map(({ id }) => id),
    failed: [],
    triggered: [],
    expired: [],
    rejected: [],
  });
};

/** Each part of the Brain's pages in `taken`, read as core reads it. */
const brainParts = (taken: readonly { event: string }[]) =>
  taken.map(({ event }) =>
    brainPagePartSchema.parse(
      deliveredConnectorEventSchema.parse(JSON.parse(event)).payload
    )
  );

describe("a declared sync's record IDs, as long as a native sync's", () => {
  beforeEach(async () => {
    crmFiles = [];
    crmNotes = [];
    crmNotesDeleted = [];
    position = 0;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-02T09:00:00Z"));
    await env.DB.batch([
      env.DB.prepare("DELETE FROM event_sources"),
      env.DB.prepare("DELETE FROM connector_events"),
    ]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("lists, changes and deletes a record of the longest ID through the index and core, leaving nothing out and the source in its place", async () => {
    const { id, listener } = await filesConnected();
    // A mail's attachment as Graph names it: its folder's, its message's
    // and its own ID.
    const attachment = [
      idOf("folder-", 180),
      idOf("message-", 160),
      idOf("attachment-", longest - 180 - 160 - 2),
    ].join("/");
    put("short");
    put(attachment);
    await sync(listener);
    const listing = await delivered();
    put(attachment);
    const changed = await pageTaken(listener);
    remove(attachment);
    const deleted = await pageTaken(listener);
    // Quiet: nothing left to tell, nothing listed again.
    const quiet = await pageTaken(listener);
    expect({
      length: attachment.length,
      listing,
      changed,
      deleted,
      quiet,
      lost: await lost(id),
      leftOut: await leftOut(),
      named: await named(),
    }).toStrictEqual({
      length: 1024,
      listing: [{ records: ["short", attachment], deleted: [] }],
      changed: [{ records: [attachment], deleted: [] }],
      deleted: [{ records: [], deleted: [attachment] }],
      quiet: [],
      lost: false,
      leftOut: [],
      // By its hash: an audit identifier is shorter than a record's ID.
      // In the order of their IDs as text, as the index hands them out.
      named: [
        [await hashed(attachment), "short"],
        [await hashed(attachment)],
        [await hashed(attachment)],
      ],
    });
  });

  it("leaves out a record of an ID one past the longest, counted, never told to core, and lists again after a page of changes left it out", async () => {
    const { id, listener } = await filesConnected();
    const past = idOf("file-", longest + 1);
    put("short");
    put(past);
    await sync(listener);
    const listing = await delivered();
    const listedLost = await lost(id);
    put(past);
    put("short");
    const changed = await pageTaken(listener);
    const changedLost = await lost(id);
    expect({
      listing,
      listedLost,
      changed,
      changedLost,
      leftOut: await leftOut(),
    }).toStrictEqual({
      // The listing tells the rest, and deletes nothing at its end.
      listing: [{ records: ["short"], deleted: [] }],
      listedLost: false,
      // A page of changes that left a record out is applied, and the
      // source lists from the start again: the record may be stale.
      changed: [{ records: ["short"], deleted: [] }],
      changedLost: true,
      leftOut: [1, 1],
    });
  });

  it("hands the Brain a note's attachment of the longest ID, the note it is part of named, its content read by that ID, then its deletion", async () => {
    const { id, person } = await crmConnected();
    await exports.default.pickSyncPlaces({
      person,
      connectionId: id,
      feed: "pipeline-notes",
      from: [],
      places: ["7"],
      audience: { kind: "everyone" },
    });
    await clearOfRelist(id, notes, "7");
    const note = idOf("note-", 400);
    const own = idOf("attachment-", longest - note.length - 1);
    const attachment = `${note}/${own}`;
    crmNotes = [{ id: note, attachments: [own] }];
    await brainSync(id);
    const listing = await exports.default.takeBrainPages();
    // Core reads what a page names before it acks it.
    const content = await exports.default.readSyncContent({
      connectionId: id,
      type: notes,
      place: "7",
      ids: [attachment],
    });
    await brainAck(listing);
    crmNotes = [{ id: note, attachments: [] }];
    crmNotesDeleted = [attachment];
    later();
    await brainSync(id);
    const changes = await exports.default.takeBrainPages();
    await brainAck(changes);
    expect({
      length: attachment.length,
      listed: brainParts(listing).map(({ stream, records }) => ({
        stream,
        records: records.map((record) => [record.id, record.partOf]),
      })),
      content,
      changed: brainParts(changes).map(({ stream, records, deleted }) => ({
        stream,
        records: records.length,
        deleted,
      })),
      leftOut: await leftOut(),
    }).toStrictEqual({
      length: 1024,
      listed: [
        {
          stream: "listing",
          records: [
            [note, null],
            [attachment, note],
          ],
        },
      ],
      content: {
        contents: [
          {
            id: attachment,
            content: {
              type: "text",
              text: `Attachment ${longest - note.length - 1} long of a note 400 long`,
            },
          },
        ],
        notHeld: [],
      },
      changed: [{ stream: "changes", records: 0, deleted: [attachment] }],
      leftOut: [],
    });
  });
});
