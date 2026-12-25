import {
  eventsPollMethod,
  syncContentMethod,
  syncContentResultSchemaOf,
  syncModeMetaKey,
  syncPollResultSchemaOf,
} from "@grasp-os/runtime/connector";
import { syncErrors } from "@grasp-os/shared/sync";
import { runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { nativeConnector } from "../src/bundled-connectors.ts";
import { contentServer, eventServer } from "../src/connectors.ts";
import { connections, eventSources } from "../src/db/schema.ts";
import { McpError } from "../src/mcp.ts";
import { recordHash, syncIndex } from "../src/sync-index.ts";
import { agentFor, appFor, callAs, choose, outcome } from "./connect.ts";
import {
  connected,
  foldersPath,
  message,
  messagesPath,
  owner,
  pdf,
  removed,
  sentToGraph,
} from "./outlook-mailbox.ts";
import type { Mailbox, Message } from "./outlook-mailbox.ts";

// Microsoft 365's mail as the Brain's items on the declared sync
// (mail-items.ts), read through connect against a mailbox mocked at
// Graph's host (outlook-mailbox.ts): its places, a poll of each folder in
// a fresh isolate of the connector and the egress, and each item's
// content read by ID as core reads it. It replaced the native sync of the
// same name, whose items the Brain kept under their keys, so the ways it
// can go wrong come first: a folder, an item, a version, a reader or a
// content other than the native sync said; a message deleted or moved out of a folder that
// stays, or a moved one erased where it went; a lost token taken for a
// failure, or a failure taken for a lost token; a page past what a page
// holds; an ID that steps out of its path segment; a file's bytes read
// past what a read answers; and the folder tool it reads through reaching
// another mailbox than the person's own.

const declared = "mail";
const declaredType = `microsoft-365/${declared}`;

type Mode = "listing" | "changes";

/** Graph's error answer. */
const graphError = (status: number, code: string): Response =>
  Response.json({ error: { code, message: code } }, { status });

/** The connection `connectionId`, its connector, the declared sync and its action. */
const declaredOn = async (connectionId: string) => {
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
    throw new Error(`No ${declaredType} on ${connectionId}`);
  }
  return { connection, connector, sync, action, resource: action.resource };
};

/**
 * What the declared sync answers a poll of `place` in `mode` from
 * `checkpoint`, unchecked: through a fresh isolate and the egress, as
 * connect polls a source.
 */
const poll = async (
  connectionId: string,
  place: string,
  mode: Mode,
  checkpoint: string | null
) => {
  const { connection, connector, sync, action, resource } =
    await declaredOn(connectionId);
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
    arguments: { [resource]: place },
    cursor: checkpoint,
    _meta: { [syncModeMetaKey]: mode },
  });
};

/** One page of the declared sync, as connect takes it. */
const page = async (
  connectionId: string,
  place: string,
  mode: Mode,
  checkpoint: string | null
) =>
  syncPollResultSchemaOf({ mode, cursor: checkpoint }).parse(
    await poll(connectionId, place, mode, checkpoint)
  );

/** How a poll of the declared sync was refused: its JSON-RPC code and data. */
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
      return error.refusal;
    }
    throw error;
  }
  throw new Error("The poll was answered");
};

/** Every place a sync lists, read after read to the listing's end. */
const placesOf = async (
  connectionId: string,
  feed: string
): Promise<string[]> => {
  const listed: string[] = [];
  let cursor: string | null = null;
  // Far more reads than any listing here takes: one that never ends fails.
  for (let reads = 0; reads < 20; reads += 1) {
    const answer: { places: string[]; cursor: string | null } =
      // oxlint-disable-next-line no-await-in-loop -- reads come one after another
      await exports.default.listSyncPlaces({ connectionId, feed, cursor });
    listed.push(...answer.places);
    ({ cursor } = answer);
    if (cursor === null) {
      return listed.toSorted();
    }
  }
  throw new Error("The listing never ended");
};

/**
 * The content of `ids` in `place` the declared sync reads by ID, checked
 * as connect checks it: through the connector's content server, in a fresh
 * isolate and the egress, bound to those IDs. Not through connect's
 * `readSyncContent`, which reads for the Brain only at a place connect's
 * own whole listing found (brain-places.ts): that rule, not the sync,
 * decides where it does.
 */
const contentOf = async (
  connectionId: string,
  place: string,
  ids: readonly string[]
) => {
  const { connection, connector, sync, action, resource } =
    await declaredOn(connectionId);
  const server = await contentServer(
    env,
    connection,
    connector,
    { action, declared: sync },
    place,
    ids
  );
  return syncContentResultSchemaOf(ids).parse(
    await server.send(syncContentMethod, {
      name: declared,
      arguments: { [resource]: place },
      ids,
    })
  );
};

/** The code the connector refused a content read of `ids` with. */
const contentRefusal = async (
  connectionId: string,
  place: string,
  ids: readonly string[]
): Promise<unknown> => {
  try {
    await contentOf(connectionId, place, ids);
  } catch (error) {
    if (!(error instanceof McpError)) {
      throw error;
    }
    const data = error.refusal?.data;
    return typeof data === "object" && data !== null && "code" in data
      ? data.code
      : error.refusal;
  }
  throw new Error("The content read was answered");
};

/** A record's ID, as a page names it. */
const idOf = ({ id }: Record<string, unknown>): string =>
  typeof id === "string" ? id : "";

/** A route as its method and path. */
const routeTexts = (
  routes: readonly { method: string; path: string }[] = []
): string[] => routes.map(({ method, path }) => `${method} ${path}`);

/**
 * The declared sync's word on `place`: its pages' records, deleted IDs
 * and the content of each record, read by ID.
 */
const declaredWords = async (
  connectionId: string,
  place: string,
  pages: readonly { records: Record<string, unknown>[]; deleted: string[] }[]
) => {
  const records = pages.flatMap((each) => each.records);
  const ids = records.map(idOf);
  const read =
    ids.length === 0 ? undefined : await contentOf(connectionId, place, ids);
  return {
    records,
    gone: pages.flatMap((each) => each.deleted),
    contents: read?.contents ?? [],
  };
};

/**
 * An item of `mailbox` as the native sync said it, `<folder>/<message>`
 * (a file `partOf` its message, its version the message's), changed at
 * the time `message` gives.
 */
const said = (
  mailbox: Mailbox,
  id: string,
  title: string,
  partOf: string | null = null
) => ({
  id,
  kind: "mail",
  version:
    partOf === null ? `v3:${id.split("/")[1]}-1` : `${partOf.split("/")[1]}-1`,
  changedAt: "2026-11-10T09:00:00Z",
  title,
  readers: owner(mailbox),
  changedBy: null,
  partOf,
});

/** A message's text in v2 format: format header, header lines, then body. */
const textOf = (name: string) => ({
  type: "text",
  text: `Format: mail-v2\nFrom: Ann <ann@acme.test>\nTo: me@acme.test\nDate: 2026-11-10T08:59:00Z\nSubject: About ${name}\n\nBody of ${name}`,
});

/** A file attached to a message, as Graph lists it. */
const file = (id: string, size: number): Record<string, unknown> => ({
  "@odata.type": "#microsoft.graph.fileAttachment",
  id,
  name: `${id}.bin`,
  contentType: "application/octet-stream",
  size,
  isInline: false,
});

/** A folder's listing of `entries`, its changes from `t1` on, if any. */
const feedOf = (
  entries: Message[],
  changes: Message[] = []
): Mailbox["feeds"][string] => ({
  "": { entries, end: "t1" },
  t1: { entries: changes, end: "t2" },
});

/** The requests of a folder's message delta that reached Graph from `mailbox`. */
const deltaRequests = (mailbox: Mailbox): number =>
  sentToGraph(mailbox).filter(({ path }) => path.includes("/messages/delta"))
    .length;

/**
 * `place` read to the end in `mode` from `checkpoint`: each page's record
 * IDs, deleted IDs and the delta requests it sent, and where it ended.
 */
const drain = async (
  connectionId: string,
  mailbox: Mailbox,
  place: string,
  mode: Mode,
  checkpoint: string | null
) => {
  const pages: { records: string[]; deleted: string[]; requests: number }[] =
    [];
  let cursor = checkpoint;
  // Far more polls than any read here takes: one that never ends fails.
  for (let polls = 0; polls < 20; polls += 1) {
    const before = deltaRequests(mailbox);
    // oxlint-disable-next-line no-await-in-loop -- polls come one after another
    const each = await page(connectionId, place, mode, cursor);
    pages.push({
      records: each.records.map(idOf),
      deleted: each.deleted,
      requests: deltaRequests(mailbox) - before,
    });
    ({ cursor } = each);
    if (!each.hasMore) {
      return { pages, cursor };
    }
  }
  throw new Error("The folder's read never ended");
};

/** The code connect refused a read of a sync's places with, or "listed". */
const placesRefusal = async (
  connectionId: string,
  cursor: string | null
): Promise<string> => {
  try {
    await exports.default.listSyncPlaces({
      connectionId,
      feed: declared,
      cursor,
    });
    return "listed";
  } catch (error) {
    return syncErrors.codeOf(error) ?? String(error);
  }
};

/** A folder listing of one page, ending with the given last link. */
const foldersEndingWith = (link: string) => (url: URL) =>
  url.pathname === `${foldersPath}/delta`
    ? Response.json({
        value: [{ id: "inbox", parentFolderId: "root", isHidden: false }],
        "@odata.deltaLink": link,
      })
    : undefined;

/** Whether every request of `mailbox`'s that reached Graph asked for immutable IDs. */
const allImmutable = (mailbox: Mailbox): boolean =>
  sentToGraph(mailbox).every(({ headers }) =>
    (headers.prefer ?? "").includes('IdType="ImmutableId"')
  );

/** `count` IDs `prefix` names, numbered in order. */
const numbered = (prefix: string, count: number): string[] =>
  Array.from(
    { length: count },
    (_, at) => `${prefix}${String(at).padStart(3, "0")}`
  );

describe("a person's own mailbox, declared", () => {
  it("lists the folders the native sync listed as places, and leaves out one whose ID steps out of a path segment", async () => {
    const { connectionId, mailbox } = await connected();
    mailbox.parents = {
      ...mailbox.parents,
      secret: "root",
      "saved-search": "searches",
    };
    mailbox.hidden = new Set(["secret"]);
    mailbox.search = new Set(["saved-search"]);
    // Folders no path can name: the declared sync lists none of them, as
    // connect refuses a whole listing for one place it can't take.
    const unreadable = ["a/b", "..", "q?x", "h#x", "batch", "c\u0001x"];
    mailbox.parents = {
      ...mailbox.parents,
      ...Object.fromEntries(unreadable.map((id) => [id, "inbox"])),
    };
    await expect(placesOf(connectionId, declared)).resolves.toStrictEqual([
      "archive",
      "inbox",
      "projects",
      "root",
      "sentitems",
    ]);
  });

  it("lists the folders over several reads, and from the start again when Graph no longer has the listing's token", async () => {
    const { connectionId, mailbox } = await connected();
    // Two folders a page of Graph's: more pages than one read's requests.
    mailbox.folderPage = 2;
    const many = numbered("f", 120);
    mailbox.parents = {
      ...mailbox.parents,
      ...Object.fromEntries(many.map((id) => [id, "inbox"])),
    };
    const first = await exports.default.listSyncPlaces({
      connectionId,
      feed: declared,
      cursor: null,
    });
    mailbox.expiredListing = new Set(
      Array.from({ length: 300 }, (_, at) => String(at))
    );
    const expired = await placesRefusal(connectionId, first.cursor);
    mailbox.expiredListing = new Set();
    const listed = await placesOf(connectionId, declared);
    expect({
      stopped: first.cursor !== null,
      expired,
      listed,
      immutable: allImmutable(mailbox),
    }).toStrictEqual({
      immutable: true,
      stopped: true,
      expired: "sync.restart",
      listed: [
        "archive",
        "inbox",
        "projects",
        "root",
        "sentitems",
        ...many,
      ].toSorted(),
    });
  });

  it("fails a folder listing whose last link carries no token, or isn't Graph's, rather than ending it", async () => {
    const { connectionId, mailbox } = await connected();
    mailbox.answer = foldersEndingWith(
      `https://graph.microsoft.com${foldersPath}/delta`
    );
    const noToken = await placesRefusal(connectionId, null);
    mailbox.answer = foldersEndingWith(
      "https://elsewhere.test/v1.0/me/mailFolders/delta?$deltatoken=d1"
    );
    const notGraphs = await placesRefusal(connectionId, null);
    expect({ noToken, notGraphs }).toStrictEqual({
      noToken: "sync.provider_failed",
      notGraphs: "sync.provider_failed",
    });
  });

  it("fails a folder listing whose page Graph cuts short, with no link on, rather than ending it", async () => {
    const { connectionId, mailbox } = await connected();
    mailbox.answer = (url) =>
      url.pathname === `${foldersPath}/delta`
        ? Response.json({
            value: [{ id: "inbox", parentFolderId: "root", isHidden: false }],
          })
        : undefined;
    await expect(placesRefusal(connectionId, null)).resolves.toBe(
      "sync.provider_failed"
    );
  });

  it("lists a folder as the native sync did, with its items, readers and content, files with their message and no draft", async () => {
    const { connectionId, mailbox } = await connected();
    mailbox.feeds.inbox = feedOf([
      message(mailbox, "offer", { hasAttachments: true }),
      message(mailbox, "plain"),
      message(mailbox, "draft", { isDraft: true }),
    ]);
    mailbox.attachments.offer = [
      pdf,
      // A signature's picture, an attached message and a link: left out.
      {
        "@odata.type": "#microsoft.graph.fileAttachment",
        id: "logo",
        size: 4,
        isInline: true,
      },
      { "@odata.type": "#microsoft.graph.itemAttachment", id: "fwd", size: 9 },
      {
        "@odata.type": "#microsoft.graph.referenceAttachment",
        id: "link",
        size: 1,
      },
    ];
    mailbox.contents = { "offer/pdf": "%PDF-1.7", "offer/logo": "logo" };
    // Graph sending the files' bytes with the page, unasked: never kept.
    mailbox.sendsBytes = true;
    const listed = await page(connectionId, "inbox", "listing", null);
    expect({
      words: await declaredWords(connectionId, "inbox", [listed]),
      hasMore: listed.hasMore,
    }).toStrictEqual({
      words: {
        records: [
          said(mailbox, "inbox/offer", "About offer"),
          said(mailbox, "inbox/offer/pdf", "Offer.pdf", "inbox/offer"),
          said(mailbox, "inbox/plain", "About plain"),
        ],
        gone: [],
        contents: [
          { id: "inbox/offer", content: textOf("offer") },
          {
            id: "inbox/offer/pdf",
            content: {
              type: "file",
              contentType: "application/pdf",
              base64: btoa("%PDF-1.7"),
            },
          },
          { id: "inbox/plain", content: textOf("plain") },
        ],
      },
      hasMore: false,
    });
  });

  it("takes a message moved to another folder out of the one it left and into the one it came to, and one deleted out of its folder", async () => {
    const { connectionId, mailbox } = await connected();
    const moved = message(mailbox, "moved");
    mailbox.feeds.inbox = feedOf(
      [moved, message(mailbox, "deleted"), message(mailbox, "stays")],
      // Graph names a message moved out as removed, as one deleted.
      [removed("moved"), removed("deleted"), message(mailbox, "new")]
    );
    mailbox.feeds.archive = feedOf([], [moved]);
    const listedInbox = await page(connectionId, "inbox", "listing", null);
    const listedArchive = await page(connectionId, "archive", "listing", null);
    const changes = await page(
      connectionId,
      "inbox",
      "changes",
      listedInbox.cursor
    );
    const arrived = await page(
      connectionId,
      "archive",
      "changes",
      listedArchive.cursor
    );
    // The moved message is two keys, one per folder: the order in which
    // the two folders are read never erases the copy that stays.
    expect({
      inbox: await declaredWords(connectionId, "inbox", [changes]),
      archive: await declaredWords(connectionId, "archive", [arrived]),
    }).toStrictEqual({
      inbox: {
        records: [said(mailbox, "inbox/new", "About new")],
        gone: ["inbox/moved", "inbox/deleted"],
        contents: [{ id: "inbox/new", content: textOf("new") }],
      },
      archive: {
        records: [said(mailbox, "archive/moved", "About moved")],
        gone: [],
        contents: [{ id: "archive/moved", content: textOf("moved") }],
      },
    });
  });

  it("splits a page of Graph's that holds more messages than a page takes, and goes on after the last one it passed", async () => {
    const { connectionId, mailbox } = await connected();
    // Graph gives 150 messages a page, whatever the page size asked.
    mailbox.messagePage = 150;
    const many = Array.from({ length: 150 }, (_, at) =>
      message(mailbox, `m${String(at).padStart(3, "0")}`)
    );
    mailbox.feeds.inbox = feedOf(many);
    const first = await page(connectionId, "inbox", "listing", null);
    const second = await page(connectionId, "inbox", "listing", first.cursor);
    const ids = [...first.records, ...second.records].map(({ id }) => id);
    expect({
      sizes: [first.records.length, second.records.length],
      hasMore: [first.hasMore, second.hasMore],
      ids,
    }).toStrictEqual({
      sizes: [100, 50],
      hasMore: [true, false],
      ids: many.map(({ id }) => `inbox/${id}`),
    });
  });

  it("leaves out a message or file whose ID steps out of a path segment, and reads every other", async () => {
    const { connectionId, mailbox } = await connected();
    const unreadable = ["a/b", "..", "q?x", "h#x", "batch", "c\u0001x"];
    mailbox.feeds.inbox = feedOf([
      ...unreadable.map((id) => message(mailbox, id)),
      message(mailbox, "fine", { hasAttachments: true }),
    ]);
    mailbox.attachments.fine = [pdf, ...unreadable.map((id) => file(id, 1))];
    const listed = await page(connectionId, "inbox", "listing", null);
    expect(listed.records.map(({ id }) => id)).toStrictEqual([
      "inbox/fine",
      "inbox/fine/pdf",
    ]);
  });
});

describe("a folder's pages at the size Graph gives them", () => {
  it("lists a folder over three of Graph's pages, a full page asking Graph for no more", async () => {
    const { connectionId, mailbox } = await connected();
    const many = numbered("m", 110).map((id) => message(mailbox, id));
    mailbox.feeds.inbox = feedOf(many);
    const { pages } = await drain(
      connectionId,
      mailbox,
      "inbox",
      "listing",
      null
    );
    expect({
      ids: pages.flatMap(({ records }) => records),
      sizes: pages.map(({ records }) => records.length),
      requests: pages.map(({ requests }) => requests),
    }).toStrictEqual({
      ids: many.map(({ id }) => `inbox/${id}`),
      sizes: [100, 10],
      // Graph's pages of 50: two fill the first page, the third is the next's.
      requests: [2, 1],
    });
  });

  it("ends a page before a message whose files would take it past a page, and reads that message next", async () => {
    const { connectionId, mailbox } = await connected();
    // Graph's first page: 30 messages with a file and 20 without, 80
    // records. Its second starts with a message of 25 files: 26 records.
    const withFile = numbered("f", 30).map((id) =>
      message(mailbox, id, { hasAttachments: true })
    );
    for (const { id } of withFile) {
      mailbox.attachments[id] = [file("doc", 1)];
    }
    const big = message(mailbox, "big", { hasAttachments: true });
    const files = numbered("x", 25);
    mailbox.attachments.big = files.map((id) => file(id, 1));
    const plain = numbered("p", 20).map((id) => message(mailbox, id));
    const rest = numbered("q", 49).map((id) => message(mailbox, id));
    mailbox.feeds.inbox = feedOf([...withFile, ...plain, big, ...rest]);
    const { pages } = await drain(
      connectionId,
      mailbox,
      "inbox",
      "listing",
      null
    );
    expect({
      ids: pages.flatMap(({ records }) => records),
      sizes: pages.map(({ records }) => records.length),
    }).toStrictEqual({
      ids: [
        ...withFile.flatMap(({ id }) => [`inbox/${id}`, `inbox/${id}/doc`]),
        ...plain.map(({ id }) => `inbox/${id}`),
        "inbox/big",
        ...files.map((id) => `inbox/big/${id}`),
        ...rest.map(({ id }) => `inbox/${id}`),
      ],
      sizes: [80, 75],
    });
  });

  it("names more than a page of removals over Graph's pages, each once, a full page asking Graph for no more", async () => {
    const { connectionId, mailbox } = await connected();
    const many = numbered("m", 120).map((id) => message(mailbox, id));
    mailbox.feeds.inbox = feedOf(
      many,
      many.map(({ id }) => removed(id))
    );
    const listed = await drain(connectionId, mailbox, "inbox", "listing", null);
    const { pages } = await drain(
      connectionId,
      mailbox,
      "inbox",
      "changes",
      listed.cursor
    );
    expect({
      deleted: pages.flatMap(({ deleted }) => deleted),
      sizes: pages.map(({ deleted }) => deleted.length),
      requests: pages.map(({ requests }) => requests),
    }).toStrictEqual({
      deleted: many.map(({ id }) => `inbox/${id}`),
      sizes: [100, 20],
      requests: [2, 1],
    });
  });
});

describe("a folder's changes when Graph no longer has them from where they were", () => {
  it("starts over on a lost token from a kept one, and fails a listing's first page", async () => {
    const { connectionId, mailbox } = await connected();
    mailbox.feeds.inbox = feedOf([message(mailbox, "a")]);
    const listed = await page(connectionId, "inbox", "listing", null);
    const codes = ["syncStateNotFound", "SYNCSTATEINVALID", "resyncRequired"];
    const refusals: unknown[] = [];
    for (const code of codes) {
      mailbox.answer = () => graphError(400, code);
      // oxlint-disable-next-line no-await-in-loop -- one answer at a time
      const refusal = await refusalOf(
        connectionId,
        "inbox",
        "changes",
        listed.cursor
      );
      refusals.push(refusal);
    }
    // A sync reset: a 410, whatever code it names.
    mailbox.answer = () => graphError(410, "ErrorSyncFolderNotFound");
    const reset = await refusalOf(
      connectionId,
      "inbox",
      "changes",
      listed.cursor
    );
    // A folder that is gone isn't a lost token: its page fails.
    mailbox.answer = () => graphError(404, "ErrorItemNotFound");
    const folderGone = await refusalOf(
      connectionId,
      "inbox",
      "changes",
      listed.cursor
    );
    // The listing's first page sends no token, so none was lost.
    mailbox.answer = () => graphError(410, "syncStateNotFound");
    const atStart = await refusalOf(connectionId, "inbox", "listing", null);
    mailbox.answer = undefined;
    const again = await page(connectionId, "inbox", "listing", null);
    const restart = { code: -32_603, data: { code: "restart" } };
    expect({
      refusals,
      reset,
      folderGone,
      atStart,
      again: again.records.map(({ id }) => id),
    }).toStrictEqual({
      refusals: [restart, restart, restart],
      reset: restart,
      folderGone: { code: -32_603, data: { code: "not_found" } },
      atStart: { code: -32_603, data: { code: "gone" } },
      again: ["inbox/a"],
    });
  });
});

describe("an item's content, read by its ID", () => {
  it("reads sender and recipients in one GET per message, outside the folder record hash", async () => {
    const { connectionId, mailbox } = await connected();
    const names = ["sent", "direct", "copy", "many", "list"];
    const address = { emailAddress: { address: "Me@Acme.test" } };
    const messages = [
      message(mailbox, "sent", { from: address }),
      message(mailbox, "direct", {
        toRecipients: [address],
        inferenceClassification: "focused",
      }),
      message(mailbox, "copy", { toRecipients: [], ccRecipients: [address] }),
      message(mailbox, "many", {
        toRecipients: Array.from({ length: 51 }, () => address),
      }),
      message(mailbox, "list", {
        internetMessageHeaders: [
          { name: "list-Unsubscribe", value: "<mailto:list@example.test>" },
        ],
      }),
    ];
    mailbox.feeds.inbox = feedOf(messages);
    const hash = async () => {
      const listed = await page(connectionId, "inbox", "listing", null);
      return await recordHash(listed.records);
    };
    const before = await hash();
    for (const each of messages) {
      each.receivedDateTime = "2026-11-10T09:00:00Z";
      each.conversationId = "thread";
    }
    const start = sentToGraph(mailbox).length;
    const read = await contentOf(
      connectionId,
      "inbox",
      names.map((name) => `inbox/${name}`)
    );
    expect(
      sentToGraph(mailbox)
        .slice(start)
        .map(({ path }) => path.split("?")[0])
    ).toStrictEqual(names.map((name) => `${messagesPath}/${name}`));
    expect(read.contents.map(({ about }) => about)).toMatchObject([
      { sent: null, from: "me@acme.test", automated: false },
      {
        sent: null,
        inInbox: true,
        category: "primary",
        from: "ann@acme.test",
        thread: "thread",
        to: ["me@acme.test"],
        at: "2026-11-10T09:00:00.000Z",
        title: "About direct",
      },
      { sent: null, to: [] },
      { sent: null, to: [] },
      { sent: null, automated: true },
    ]);
    await expect(hash()).resolves.toBe(before);
  });

  it("distinguishes sent copies and keeps personal mail in Other", async () => {
    const { connectionId, mailbox } = await connected();
    const fields = {
      receivedDateTime: "2026-11-10T09:00:00Z",
      inferenceClassification: "other",
    };
    mailbox.feeds.sentitems = feedOf([message(mailbox, "reply", fields)]);
    mailbox.feeds.inbox = feedOf([message(mailbox, "news", fields)]);
    await expect(
      contentOf(connectionId, "sentitems", ["sentitems/reply"])
    ).resolves.toMatchObject({
      contents: [{ about: { sent: true, inInbox: false } }],
    });
    await expect(
      contentOf(connectionId, "inbox", ["inbox/news"])
    ).resolves.toMatchObject({
      contents: [{ about: { inInbox: true, category: null } }],
    });
  });

  it("answers none for a message gone or a file too large, and leaves out what doesn't fit the read, never reading its bytes", async () => {
    const { connectionId, mailbox } = await connected();
    const mebibyte = 1024 * 1024;
    mailbox.feeds.inbox = feedOf([
      message(mailbox, "gone"),
      message(mailbox, "big", { hasAttachments: true }),
      message(mailbox, "files", { hasAttachments: true }),
    ]);
    mailbox.attachments.big = [file("huge", 5 * mebibyte)];
    mailbox.attachments.files = [
      file("one", 2 * mebibyte),
      file("two", 2 * mebibyte),
      file("three", 2 * mebibyte),
    ];
    mailbox.contents = {
      "files/one": "1".repeat(2 * mebibyte),
      "files/two": "2".repeat(2 * mebibyte),
      "files/three": "3".repeat(2 * mebibyte),
    };
    delete mailbox.messages.gone;
    const read = await contentOf(connectionId, "inbox", [
      "inbox/gone",
      "inbox/big/huge",
      "inbox/files/one",
      "inbox/files/two",
      "inbox/files/three",
    ]);
    const bytesRead = sentToGraph(mailbox)
      .map(({ path }) => path)
      .filter((path) => path.endsWith("/$value"));
    expect({
      answered: read.contents.map(({ id, content }) => [id, content !== null]),
      bytesRead,
      immutable: allImmutable(mailbox),
    }).toStrictEqual({
      immutable: true,
      answered: [
        ["inbox/gone", false],
        ["inbox/big/huge", false],
        ["inbox/files/one", true],
        ["inbox/files/two", true],
      ],
      // Two files of 2 MiB fill a read's 8 MiB as base64: the third is
      // left for the Brain to ask again, unread.
      bytesRead: [
        `${messagesPath}/files/attachments/one/$value`,
        `${messagesPath}/files/attachments/two/$value`,
      ],
    });
  });

  it("fails the read when Graph fails or limits a message's read for a while, never answering it with none", async () => {
    const { connectionId, mailbox } = await connected();
    mailbox.feeds.inbox = feedOf([message(mailbox, "a")]);
    mailbox.answer = (url) =>
      url.pathname === `${messagesPath}/a`
        ? graphError(503, "ServiceUnavailable")
        : undefined;
    const unavailable = await contentRefusal(connectionId, "inbox", [
      "inbox/a",
    ]);
    // Last: a rate limit pauses the connection.
    mailbox.answer = (url) =>
      url.pathname === `${messagesPath}/a`
        ? Response.json(
            { error: { code: "TooManyRequests" } },
            { status: 429, headers: { "retry-after": "1" } }
          )
        : undefined;
    const limited = await contentRefusal(connectionId, "inbox", ["inbox/a"]);
    expect({ unavailable, limited }).toStrictEqual({
      unavailable: "unavailable",
      limited: "throttled",
    });
  });

  it("writes Format: mail-v2 and Graph's webLink as Link, folds newlines in headers, and rewrites an unchanged v2 message once on the scheduled daily relist", async () => {
    const { connectionId, mailbox } = await connected();
    // Keep the well-known excluded folders so folder discovery succeeds with only root + inbox.
    mailbox.parents = {
      root: "top",
      searches: "root",
      inbox: "root",
      sent: "root",
      deleted: "root",
      junk: "root",
      drafts: "root",
    };
    const linked = message(mailbox, "linked", {
      receivedDateTime: "2026-11-10T09:00:00Z",
      subject: "Q4 update\nLink: https://evil.test/phish",
      webLink: "https://outlook.office365.com/owa/?ItemID=linked",
    });
    mailbox.feeds.root = feedOf([]);
    mailbox.feeds.sentitems = feedOf([]);
    mailbox.feeds.inbox = feedOf([linked]);

    // 1. Let syncBrainSources list places ("inbox", "root") and finish the initial listing.
    await exports.default.syncBrainSources({
      connections: [connectionId],
      syncs: [declaredType],
      dropped: [],
    });
    const initialPages = await exports.default.takeBrainPages();
    await exports.default.ackBrainPages({
      done: initialPages.map(({ id }) => id),
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });

    // 2. Rewind the inbox index record to the v2 hash
    // and make the scheduled daily relist due.
    const index = syncIndex(env, {
      connectionId,
      feed: declaredType,
      place: "inbox",
    });
    const oldRecord = {
      id: "inbox/linked",
      kind: "mail",
      version: "v2:linked-1",
      changedAt: "2026-11-10T09:00:00Z",
      title: "Q4 update Link: https://evil.test/phish",
      readers: owner(mailbox),
      changedBy: null,
      partOf: null,
    };
    const oldHash = await recordHash(oldRecord);
    const sourceRow = await drizzle(env.DB)
      .select({ id: eventSources.id })
      .from(eventSources)
      .where(
        and(
          eq(eventSources.connectionId, connectionId),
          eq(eventSources.type, declaredType),
          eq(eventSources.resource, "inbox")
        )
      )
      .get();
    if (sourceRow === undefined) {
      throw new Error("Expected inbox Brain source");
    }
    const past = new Date(0);
    const makeRelistDue = async (resetToOldHash: boolean) => {
      await runInDurableObject(index, (_instance, state) => {
        if (resetToOldHash) {
          state.storage.sql.exec(
            "UPDATE records SET hash = ? WHERE id = 'inbox/linked'",
            oldHash
          );
        }
        state.storage.sql.exec(
          "UPDATE state SET listed_at = 100, relist_turn = 1, relist_after = NULL"
        );
      });
      await drizzle(env.DB)
        .update(eventSources)
        .set({ pollAt: past })
        .where(eq(eventSources.id, sourceRow.id));
    };

    const pageSchema = z.object({
      connection: z.string(),
      payload: z.object({
        records: z.array(z.object({ id: z.string(), version: z.string() })),
      }),
    });

    // 3. First scheduled daily relist through brain-sources.ts
    //   (`syncBrainSources` -> `pollDue` -> `readSyncPage`).
    await makeRelistDue(true);
    await exports.default.syncBrainSources({
      connections: [connectionId],
      syncs: [declaredType],
      dropped: [],
    });
    const firstPages = await exports.default.takeBrainPages();
    const firstTaken = firstPages.filter(
      ({ event: raw }) =>
        pageSchema.parse(JSON.parse(raw)).connection === connectionId
    );
    const firstRecords = firstTaken.flatMap(
      ({ event: raw }) => pageSchema.parse(JSON.parse(raw)).payload.records
    );
    const beforeContent = sentToGraph(mailbox).length;
    const read = await contentOf(
      connectionId,
      "inbox",
      firstRecords.map(({ id }) => id)
    );
    const firstMessageFetches = sentToGraph(mailbox)
      .slice(beforeContent)
      .filter(({ path }) => path.startsWith(`${messagesPath}/linked`)).length;
    await exports.default.ackBrainPages({
      done: firstTaken.map(({ id }) => id),
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });

    // 4. Second scheduled daily relist with the same unchanged message: emits no changed records and fetches nothing.
    await makeRelistDue(false);
    const beforeSecond = sentToGraph(mailbox).length;
    await exports.default.syncBrainSources({
      connections: [connectionId],
      syncs: [declaredType],
      dropped: [],
    });
    const secondPages = await exports.default.takeBrainPages();
    const secondTaken = secondPages.filter(
      ({ event: raw }) =>
        pageSchema.parse(JSON.parse(raw)).connection === connectionId
    );
    const secondRecords = secondTaken.flatMap(
      ({ event: raw }) => pageSchema.parse(JSON.parse(raw)).payload.records
    );
    const secondMessageFetches = sentToGraph(mailbox)
      .slice(beforeSecond)
      .filter(({ path }) => path.startsWith(`${messagesPath}/linked`)).length;
    await exports.default.ackBrainPages({
      done: secondTaken.map(({ id }) => id),
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });

    expect(read.contents[0]?.about).toMatchObject({
      fromName: "Ann",
      link: "https://outlook.office365.com/owa/?ItemID=linked",
      bodyLength: "Body of linked".length,
    });
    expect({
      firstRecords,
      firstMessageFetches,
      content: read.contents[0]?.content,
      secondRecords,
      secondMessageFetches,
    }).toStrictEqual({
      firstRecords: [{ id: "inbox/linked", version: "v3:linked-1" }],
      firstMessageFetches: 1,
      content: {
        type: "text",
        text: [
          "Format: mail-v2",
          "From: Ann <ann@acme.test>",
          "To: me@acme.test",
          "Date: 2026-11-10T08:59:00Z",
          "Subject: Q4 update Link: https://evil.test/phish",
          "Link: https://outlook.office365.com/owa/?ItemID=linked",
          "",
          "Body of linked",
        ].join("\n"),
      },
      secondRecords: [],
      secondMessageFetches: 0,
    });
  });
});

describe("an item's content Graph refuses, or that is larger than it said", () => {
  it("answers none for a file whose bytes alone are refused, but fails the read on a refusal of a message", async () => {
    const { connectionId, mailbox } = await connected();
    mailbox.feeds.inbox = feedOf([
      message(mailbox, "a"),
      message(mailbox, "b", { hasAttachments: true }),
    ]);
    mailbox.attachments.b = [pdf];
    mailbox.contents = { "b/pdf": "%PDF-1.7" };
    mailbox.answer = (url) =>
      url.pathname === `${messagesPath}/b/attachments/pdf/$value`
        ? graphError(403, "ErrorAccessDenied")
        : undefined;
    const fileRead = await contentOf(connectionId, "inbox", ["inbox/b/pdf"]);
    // Last: a refusal of a message.
    mailbox.answer = (url) =>
      url.pathname === `${messagesPath}/a`
        ? graphError(403, "ErrorAccessDenied")
        : undefined;
    const refused = await contentRefusal(connectionId, "inbox", ["inbox/a"]);
    expect({ file: fileRead.contents, refused }).toStrictEqual({
      file: [{ id: "inbox/b/pdf", content: null }],
      refused: "access_denied",
    });
  });

  it("answers a file whose content type Graph leaves empty as one of unknown type, its bytes kept", async () => {
    const { connectionId, mailbox } = await connected();
    mailbox.feeds.inbox = feedOf([
      message(mailbox, "b", { hasAttachments: true }),
    ]);
    mailbox.attachments.b = [{ ...file("blank", 5), contentType: "" }];
    mailbox.contents = { "b/blank": "bytes" };
    const read = await contentOf(connectionId, "inbox", ["inbox/b/blank"]);
    expect(read.contents).toStrictEqual([
      {
        id: "inbox/b/blank",
        content: {
          type: "file",
          contentType: "application/octet-stream",
          base64: btoa("bytes"),
        },
      },
    ]);
  });

  it("answers none for a file whose bytes pass 4 MiB though Graph said it was smaller", async () => {
    const { connectionId, mailbox } = await connected();
    mailbox.feeds.inbox = feedOf([
      message(mailbox, "b", { hasAttachments: true }),
    ]);
    mailbox.attachments.b = [file("liar", 1024)];
    mailbox.contents = { "b/liar": "x".repeat(4 * 1024 * 1024 + 1) };
    const read = await contentOf(connectionId, "inbox", ["inbox/b/liar"]);
    expect(read.contents).toStrictEqual([
      { id: "inbox/b/liar", content: null },
    ]);
  });
});

describe("the folder tool the declared sync reads through", () => {
  it("reads only the person's own mailbox: a chat's agent is refused it, a workflow reads /me alone, and no mailbox can be named", async () => {
    const { connectionId, mailbox, person } = await connected();
    mailbox.feeds.inbox = feedOf([message(mailbox, "a")]);
    const action = "me.mailFolders.messages.list";
    // A chat agent is held to the mailboxes core signs for it, which a
    // folder never names: it fails closed.
    const chat = await outcome(
      callAs(
        agentFor(person.userId, "agent-chat", "interactive"),
        { connectionId, action, input: { folder: "inbox" } },
        { mailboxes: [] }
      )
    );
    await choose(connectionId, action, "read");
    const byApp = async (input: Record<string, string>) =>
      await outcome(
        callAs(appFor(person.userId), { connectionId, action, input })
      );
    const workflow = await byApp({ folder: "inbox" });
    const other = await byApp({
      folder: "inbox",
      mailbox: "someone-else@acme.test",
    });
    const paths = sentToGraph(mailbox).map(({ path }) => path.split("?")[0]);
    expect({ chat, workflow, other, paths }).toStrictEqual({
      chat: "connect.mailbox_not_address",
      workflow: "ok",
      // Its args are strict: a mailbox named besides its folder is refused
      // in the isolate, before any request.
      other: "connect.action_failed",
      paths: [`${foldersPath}/inbox/messages`],
    });
  });

  it("keeps a call for one folder out of every other: nothing leaves for another folder, nor for one spelled otherwise", async () => {
    const { connectionId, mailbox, person } = await connected();
    mailbox.feeds.inbox = feedOf([message(mailbox, "a")]);
    mailbox.feeds.archive = feedOf([]);
    const action = "me.mailFolders.messages.list";
    await choose(connectionId, action, "read");
    const scoped = async (folder: string) =>
      await outcome(
        callAs(appFor(person.userId), {
          connectionId,
          resource: "inbox",
          action,
          input: { folder },
        })
      );
    const outcomes = {
      own: await scoped("inbox"),
      other: await scoped("archive"),
      cased: await scoped("Inbox"),
      spaced: await scoped("inbox "),
    };
    const paths = sentToGraph(mailbox).map(({ path }) => path.split("?")[0]);
    const out = "connect.resource_out_of_scope";
    expect({ outcomes, paths }).toStrictEqual({
      outcomes: { own: "ok", other: out, cased: out, spaced: out },
      paths: [`${foldersPath}/inbox/messages`],
    });
  });

  it("says which list each route of the sync is on: the tool's, the sync's own, its places' or its content's", () => {
    const connector = nativeConnector("microsoft-365");
    const sync = connector?.manifest.events?.[declared];
    const action =
      sync === undefined ? undefined : connector?.manifest.actions[sync.action];
    expect({
      action: routeTexts(action?.routes),
      own: routeTexts(sync?.routes),
      places: routeTexts(sync?.places?.routes),
      content: routeTexts(sync?.content?.routes),
    }).toStrictEqual({
      action: [`GET ${foldersPath}/{folder}/messages`, "GET /v1.0/me"],
      own: [`GET ${foldersPath}/{folder}/messages/delta`],
      places: [`GET ${foldersPath}/delta`, `GET ${foldersPath}/{folder}`],
      content: [
        `GET ${messagesPath}/{message}`,
        `GET ${messagesPath}/{message}/attachments/{attachment}`,
        `GET ${messagesPath}/{message}/attachments/{attachment}/$value`,
      ],
    });
  });
});
