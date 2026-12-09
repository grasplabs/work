import { mailSync } from "@grasp-os/connector-microsoft-365/mail-sync";
import { connectorIsolateRequests } from "@grasp-os/runtime/connector";
import { syncErrors } from "@grasp-os/shared/sync";
import type { SyncPage } from "@grasp-os/shared/sync";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import {
  chainOf,
  connected,
  foldersPath,
  inProcess,
  message,
  messagesPath,
  newMailbox,
  owner,
  pdf,
  removed,
  sentToGraph,
} from "./outlook-mailbox.ts";
import type { Mailbox } from "./outlook-mailbox.ts";

// The Microsoft 365 connector's mail sync (mail-sync.ts), by message delta
// per folder, through connect's real reads (src/sync.ts): the folders as
// places (`listSyncPlaces`), each folder's pages (`readSyncPage`), a fresh
// isolate, the egress that adds the token, and Graph mocked at its host
// (outlook-mailbox.ts).
// The ways it can fail come first: Deleted Items, Junk Email, Drafts or a
// folder under them synced; a draft synced; a message deleted or moved
// out of a folder kept, or a moved one erased where it went; a message or
// file larger than connect reads stalling a folder; a slow message or
// file holding the sync; a field name Graph doesn't know; a made-up
// cursor or a rate limit taken for a failure.

/** One read of a folder listing, from its cursor. */
type ListRead = (
  cursor: string | null
) => Promise<{ places: string[]; cursor: string | null }>;

/**
 * The mailbox's folders listed to the end, read after read: whether it
 * finished, what it listed, and whether every read stayed within an
 * isolate's requests, counted at the fake Graph.
 */
const listAll = async (
  mailbox: Mailbox,
  listRead: ListRead
): Promise<{ done: boolean; places: Set<string>; withinRequests: boolean }> => {
  const places = new Set<string>();
  let cursor: string | null = null;
  let withinRequests = true;
  // Far more reads than any listing here takes: a listing that never ends
  // fails instead of hanging.
  for (let reads = 0; reads < 100; reads += 1) {
    const before = mailbox.requests;
    // oxlint-disable-next-line no-await-in-loop -- reads come one after another
    const answer = await listRead(cursor);
    withinRequests &&= mailbox.requests - before <= connectorIsolateRequests;
    for (const place of answer.places) {
      places.add(place);
    }
    ({ cursor } = answer);
    if (cursor === null) {
      return { done: true, places, withinRequests };
    }
  }
  return { done: false, places, withinRequests };
};

/** A read of the listing through connect, as core asks for it. */
const throughConnect =
  (connectionId: string): ListRead =>
  async (cursor) =>
    await exports.default.listSyncPlaces({
      connectionId,
      feed: "mail",
      cursor,
    });

/**
 * A read of the listing by the sync itself, in this test, against the
 * mailbox: what connect runs in the connector's isolate, without the
 * isolate and egress around each request.
 */
const inThisTest =
  (mailbox: Mailbox): ListRead =>
  async (cursor) => {
    const answer = await inProcess.run(
      mailbox,
      async () => await mailSync.places({ name: "mail", cursor })
    );
    if ("failure" in answer) {
      throw new Error(`The listing failed: ${answer.failure.code}`);
    }
    if (!("places" in answer)) {
      throw new Error("The listing answered places to pick");
    }
    return answer;
  };

const read = async (
  connectionId: string,
  place: string,
  cursor: string | null
): Promise<SyncPage> =>
  await exports.default.readSyncPage({
    connectionId,
    feed: "mail",
    place,
    cursor,
  });

/** A page's items, each with whether it came with its content. */
const withContent = (page: SyncPage) =>
  page.items.map((item) => [item.id, !item.gone && item.content !== null]);

describe("syncing a person's own mailbox, folder by folder", () => {
  it("lists every mail folder as a place, and not the bin, junk, drafts, hidden or search folders or what is under them", async () => {
    const { connectionId, mailbox } = await connected();
    mailbox.parents = {
      ...mailbox.parents,
      secret: "root",
      "saved-search": "searches",
      "loose-search": "root",
    };
    mailbox.hidden = new Set(["secret"]);
    mailbox.search = new Set(["saved-search", "loose-search"]);
    const { places, cursor } = await exports.default.listSyncPlaces({
      connectionId,
      feed: "mail",
      cursor: null,
    });
    expect({ places: places.toSorted(), cursor }).toStrictEqual({
      places: ["archive", "inbox", "projects", "root"],
      cursor: null,
    });
  });

  it("finishes a chain ninety folders deep listed deepest first, a folder a page", async () => {
    const { connectionId, mailbox } = await connected();
    // The inbox and 89 folders under it, one in the next. Each walk up is
    // longer than a read's requests, its parents are on pages still to
    // come, and the second read's walk ends on its last request.
    mailbox.folderPage = 1;
    const chain = chainOf(mailbox, 89);
    const listing = await listAll(mailbox, throughConnect(connectionId));
    expect(listing).toStrictEqual({
      done: true,
      places: new Set(["root", "inbox", "projects", "archive", ...chain]),
      withinRequests: true,
    });
  });

  it("finishes chains around a read's requests listed deepest first, each read within them", async () => {
    // Driven in this test, not through connect: a few milliseconds. Each
    // request keeps a timer for the page's 15 s (`AbortSignal.timeout`),
    // and a Worker holds 10,000 at once, so the depths are a handful.
    const limit = connectorIsolateRequests;
    const cases = [
      ...[
        1,
        2,
        limit - 1,
        limit,
        limit + 1,
        2 * limit - 1,
        2 * limit,
        2 * limit + 1,
      ].map((depth) => ({ depth, folderPage: 1 })),
      { depth: limit, folderPage: 2 },
      { depth: 2 * limit, folderPage: 2 },
    ];
    const failed: string[] = [];
    for (const { depth, folderPage } of cases) {
      const mailbox = newMailbox("owner");
      mailbox.folderPage = folderPage;
      const chain = chainOf(mailbox, depth);
      const listing =
        // oxlint-disable-next-line no-await-in-loop -- one listing after another
        await listAll(mailbox, inThisTest(mailbox)).catch(() => null);
      const whole = new Set(["root", "inbox", "projects", "archive", ...chain]);
      if (
        listing === null ||
        !listing.done ||
        !listing.withinRequests ||
        listing.places.size !== whole.size ||
        [...whole].some((id) => !listing.places.has(id))
      ) {
        failed.push(`${depth} folders, ${folderPage} a page`);
      }
    }
    expect(failed).toStrictEqual([]);
  });

  it("tries a message again whole when its read drops part-way, never passing it over", async () => {
    const { connectionId, mailbox } = await connected();
    mailbox.feeds.inbox = {
      "": { entries: [message(mailbox, "a")], end: "t1" },
    };
    mailbox.dropOnce = new Set(["a"]);
    const dropped = await read(connectionId, "inbox", null).catch(
      (error: unknown) => error
    );
    const again = await read(connectionId, "inbox", null);
    expect({
      dropped: syncErrors.codeOf(dropped),
      again: withContent(again),
    }).toStrictEqual({
      dropped: "sync.provider_failed",
      again: [["inbox/a", true]],
    });
  });

  it("asks Graph for a thousand folders a page", async () => {
    const { connectionId, mailbox } = await connected();
    await exports.default.listSyncPlaces({
      connectionId,
      feed: "mail",
      cursor: null,
    });
    const listings = sentToGraph(mailbox).filter(({ path }) =>
      path.startsWith(`${foldersPath}/delta`)
    );
    expect(
      listings.length > 0 &&
        listings.every(
          ({ headers }) =>
            headers.prefer?.includes("odata.maxpagesize=1000") === true
        )
    ).toBeTruthy();
  });

  it("waits as for a rate limit when a folder listing read moves nothing on", async () => {
    const { connectionId, mailbox } = await connected();
    // Graph answers no folder and the same place on, page after page.
    mailbox.stuckListing = true;
    const first = await exports.default.listSyncPlaces({
      connectionId,
      feed: "mail",
      cursor: null,
    });
    const again = await exports.default
      .listSyncPlaces({ connectionId, feed: "mail", cursor: first.cursor })
      .catch((error: unknown) => error);
    expect({
      first: first.places,
      again: syncErrors.codeOf(again),
    }).toStrictEqual({ first: [], again: "sync.throttled" });
  });

  it("lists the folders again from the start when Graph no longer knows the listing's token", async () => {
    const { connectionId, mailbox } = await connected();
    // Graph gives two folders a page: the first read stops partway, on a
    // skip token Graph then forgets.
    mailbox.folderPage = 2;
    const many = Array.from({ length: 120 }, (_, index) => `f${index}`);
    mailbox.parents = {
      ...mailbox.parents,
      ...Object.fromEntries(many.map((id) => [id, "inbox"])),
    };
    const first = await exports.default.listSyncPlaces({
      connectionId,
      feed: "mail",
      cursor: null,
    });
    mailbox.expiredListing = new Set(
      Array.from({ length: 200 }, (_, index) => `${index}`)
    );
    const expired = await exports.default
      .listSyncPlaces({ connectionId, feed: "mail", cursor: first.cursor })
      .catch((error: unknown) => error);
    mailbox.expiredListing = new Set();
    const listed: string[] = [];
    let cursor: string | null = null;
    let reads = 0;
    do {
      const answer: { places: string[]; cursor: string | null } =
        // oxlint-disable-next-line no-await-in-loop -- reads come one after another
        await exports.default.listSyncPlaces({
          connectionId,
          feed: "mail",
          cursor,
        });
      listed.push(...answer.places);
      ({ cursor } = answer);
      reads += 1;
    } while (cursor !== null && reads < 10);
    expect({
      stopped: first.cursor !== null,
      expired: syncErrors.codeOf(expired),
      done: cursor,
      places: new Set(listed),
    }).toStrictEqual({
      stopped: true,
      expired: "sync.restart",
      done: null,
      places: new Set(["root", "inbox", "projects", "archive", ...many]),
    });
  });

  it("lists the folders on every page of Graph's, across reads when they don't fit one", async () => {
    const { connectionId, mailbox } = await connected();
    // Graph gives two folders a page: more pages than one read has requests.
    mailbox.folderPage = 2;
    const many = Array.from({ length: 120 }, (_, index) => `f${index}`);
    mailbox.parents = {
      ...mailbox.parents,
      ...Object.fromEntries(many.map((id) => [id, "inbox"])),
    };
    const listed: string[] = [];
    let cursor: string | null = null;
    let reads = 0;
    do {
      const answer: { places: string[]; cursor: string | null } =
        // oxlint-disable-next-line no-await-in-loop -- reads come one after another
        await exports.default.listSyncPlaces({
          connectionId,
          feed: "mail",
          cursor,
        });
      listed.push(...answer.places);
      ({ cursor } = answer);
      reads += 1;
    } while (cursor !== null && reads < 10);
    expect({ reads: reads > 1, places: new Set(listed) }).toStrictEqual({
      reads: true,
      places: new Set(["root", "inbox", "projects", "archive", ...many]),
    });
  });

  it("brings in a folder's messages and their files, and no draft", async () => {
    const { connectionId, mailbox } = await connected();
    mailbox.feeds.inbox = {
      "": {
        entries: [
          message(mailbox, "offer", { hasAttachments: true }),
          message(mailbox, "draft", { isDraft: true }),
        ],
        end: "t1",
      },
    };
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
    mailbox.contents = { "offer/pdf": "%PDF-1.7" };

    const page = await read(connectionId, "inbox", null);
    expect(page).toStrictEqual({
      items: [
        {
          gone: false,
          id: "inbox/offer",
          kind: "mail",
          version: "offer-1",
          changedAt: "2026-11-10T09:00:00Z",
          title: "About offer",
          content: {
            type: "text",
            text: "From: Ann <ann@acme.test>\nTo: me@acme.test\nDate: 2026-11-10T08:59:00Z\nSubject: About offer\n\nBody of offer",
          },
          readers: owner(mailbox),
          changedBy: null,
          partOf: null,
        },
        {
          gone: false,
          id: "inbox/offer/pdf",
          kind: "mail",
          version: "offer-1",
          changedAt: "2026-11-10T09:00:00Z",
          title: "Offer.pdf",
          content: {
            type: "file",
            contentType: "application/pdf",
            base64: btoa("%PDF-1.7"),
          },
          readers: owner(mailbox),
          changedBy: null,
          partOf: "inbox/offer",
        },
      ],
      // SAFETY: an asymmetric matcher is compared as the string it
      // matches; `unknown` keeps its `any` from spreading.
      cursor: expect.any(String) as unknown,
      more: false,
    });
    // Immutable IDs on every read, and only the folder's own delta.
    expect(
      sentToGraph(mailbox).every(
        ({ headers }) =>
          headers.prefer?.includes('IdType="ImmutableId"') === true
      )
    ).toBeTruthy();
  });

  it("then brings only what changed, and what was deleted or moved out", async () => {
    const { connectionId, mailbox } = await connected();
    mailbox.feeds.inbox = {
      "": {
        entries: [message(mailbox, "a"), message(mailbox, "b")],
        end: "t1",
      },
      t1: {
        entries: [message(mailbox, "a", { changeKey: "a-2" }), removed("b")],
        end: "t2",
      },
      t2: { entries: [], end: "t2" },
    };
    const first = await read(connectionId, "inbox", null);
    const changes = await read(connectionId, "inbox", first.cursor);
    const quiet = await read(connectionId, "inbox", changes.cursor);
    expect({
      changes: changes.items.map((item) => [
        item.id,
        item.gone ? "gone" : item.version,
      ]),
      quiet,
    }).toStrictEqual({
      changes: [
        ["inbox/a", "a-2"],
        ["inbox/b", "gone"],
      ],
      quiet: { items: [], cursor: changes.cursor, more: false },
    });
  });

  it("keeps a message moved to another folder there, whatever order the two folders are read in", async () => {
    const { connectionId, mailbox } = await connected();
    // m keeps its ID when it moves (immutable IDs).
    mailbox.feeds.inbox = { "": { entries: [removed("m")], end: "t1" } };
    mailbox.feeds.archive = {
      "": { entries: [message(mailbox, "m")], end: "t1" },
    };
    const archive = await read(connectionId, "archive", null);
    const inbox = await read(connectionId, "inbox", null);
    expect({
      archive: archive.items.map(({ id, gone }) => [id, gone]),
      inbox: inbox.items.map(({ id, gone }) => [id, gone]),
    }).toStrictEqual({
      archive: [["archive/m", false]],
      inbox: [["inbox/m", true]],
    });
  });

  it("passes over a message larger than connect reads, without its content, and goes on", async () => {
    const { connectionId, mailbox } = await connected();
    const huge = "x".repeat(11 * 1024 * 1024);
    mailbox.feeds.inbox = {
      "": {
        entries: [
          message(mailbox, "huge", {
            body: { contentType: "text", content: huge },
          }),
          message(mailbox, "next"),
        ],
        end: "t1",
      },
    };
    const page = await read(connectionId, "inbox", null);
    expect(
      page.items.map((item) => [item.id, !item.gone && item.content !== null])
    ).toStrictEqual([
      ["inbox/huge", false],
      ["inbox/next", true],
    ]);
  });

  it(
    "leaves a message whose file is late to the next page once the page holds one, and passes the first over when late twice",
    { timeout: 180_000 },
    async () => {
      const { connectionId, mailbox } = await connected();
      mailbox.feeds.inbox = {
        "": {
          entries: [
            message(mailbox, "a"),
            message(mailbox, "b", { hasAttachments: true }),
          ],
          end: "t1",
        },
      };
      mailbox.attachments.b = [pdf];
      mailbox.contents = { "b/pdf": "%PDF" };
      // Always past the page's deadline, and past the 30 s connect waits.
      mailbox.slow = {
        path: `${messagesPath}/b/attachments/pdf/$value`,
        ms: 35_000,
      };
      const first = await read(connectionId, "inbox", null);
      // As the page's first, late once: it is left for the next read.
      const second = await read(connectionId, "inbox", first.cursor);
      // Late again: it can't hold the sync, so it comes without its content.
      const third = await read(connectionId, "inbox", second.cursor);
      mailbox.slow = undefined;
      expect({
        first: first.items.map(({ id }) => id),
        second: withContent(second),
        third: withContent(third),
      }).toStrictEqual({
        first: ["inbox/a"],
        second: [],
        third: [["inbox/b", false]],
      });
    }
  );

  it("goes through a folder of many messages, each page within what a read may send, skipping none", async () => {
    const { connectionId, mailbox } = await connected();
    const many = Array.from({ length: 120 }, (_, index) =>
      message(mailbox, `m${index}`)
    );
    mailbox.feeds.inbox = { "": { entries: many, end: "t1" } };
    const seen: string[] = [];
    let cursor: string | null = null;
    let page: SyncPage;
    let reads = 0;
    do {
      const sent = sentToGraph(mailbox).length;
      // oxlint-disable-next-line no-await-in-loop -- pages come one after another
      page = await read(connectionId, "inbox", cursor);
      expect(sentToGraph(mailbox).length - sent).toBeLessThanOrEqual(50);
      seen.push(...page.items.map(({ id }) => id));
      ({ cursor } = page);
      reads += 1;
    } while (page.more && reads < 10);
    expect(new Set(seen)).toStrictEqual(
      new Set(many.map(({ id }) => `inbox/${id}`))
    );
  });

  it("lists a folder again when Graph no longer knows its token, or the cursor isn't one the sync wrote", async () => {
    const { connectionId, mailbox } = await connected();
    mailbox.feeds.inbox = { "": { entries: [], end: "t1" } };
    const { cursor } = await read(connectionId, "inbox", null);
    mailbox.feeds.inbox = {};
    await expect(read(connectionId, "inbox", cursor)).rejects.toMatchObject({
      code: "sync.restart",
    });
    await expect(read(connectionId, "inbox", "m.s")).rejects.toMatchObject({
      code: "sync.restart",
    });
  });

  it("waits when Graph throttles, as long as it asks", async () => {
    const { connectionId, mailbox } = await connected();
    mailbox.answer = () =>
      new Response(null, { status: 429, headers: { "retry-after": "30" } });
    const limited = await read(connectionId, "inbox", null).catch(
      (error: unknown) => error
    );
    expect(syncErrors.codeOf(limited)).toBe("sync.throttled");
    expect(limited).toMatchObject({ details: { retryAfterMs: 30_000 } });
  });
});
