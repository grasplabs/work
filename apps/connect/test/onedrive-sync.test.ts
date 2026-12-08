import { syncErrors } from "@grasp-os/shared/sync";
import type { SyncItem, SyncPage } from "@grasp-os/shared/sync";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { fakeProviders } from "./oauth-provider.ts";
import {
  colleague,
  connected as connectedWith,
  deltaPath,
  drive,
  drivePath,
  file,
  listedAt,
  oneDriveGraph,
  ownerId,
  ownerOnly,
  sales,
  start,
  storageHost,
} from "./onedrive-graph.ts";

// The Microsoft 365 connector's OneDrive sync (onedrive-sync.ts), through
// connect's real read (src/sync.ts): a fresh isolate, the egress that adds
// the token and follows a download's redirect without it, and Graph mocked
// at its host (onedrive-graph.ts). The ways it can fail come first: a link
// taken as a reader, readers taken from an earlier read, a shortcut to
// someone else's file synced as the person's own, a deletion or an item
// the account can no longer read missed, Graph's links followed, an entry
// skipped when a page stops inside Graph's page, a slow file stalling the
// sync, a gone token or a rate limit taken for a failure.

const providers = fakeProviders();
const { internet, sentToGraph } = oneDriveGraph(providers);

/** Someone's own Microsoft account, connected. */
const connected = async (): Promise<string> => {
  const { id } = await connectedWith(providers);
  return id;
};

const read = async (
  connectionId: string,
  cursor: string | null
): Promise<SyncPage> =>
  await exports.default.readSyncPage({
    connectionId,
    feed: "drive",
    place: "own",
    cursor,
  });

/** An item's version, if it is there. */
const versionOf = (item: SyncItem | undefined): string | null =>
  item?.gone === false ? item.version : null;

/** The readers of an item in the feed, by ID. */
const readersById = (items: readonly SyncItem[]) =>
  Object.fromEntries(
    items.map((item) => [item.id, item.gone ? "gone" : item.readers])
  );

describe("syncing a person's own OneDrive", () => {
  it("brings in every file in it, with who may open each as its permissions say", async () => {
    const connectionId = await connected();
    drive.feed[start] = {
      entries: [
        { id: "root-id", name: "root", root: {}, folder: { childCount: 3 } },
        // A shared folder in the listing is no reason to list again.
        {
          id: "folder-1",
          name: "Plans",
          folder: { childCount: 1 },
          shared: { owner: {} },
        },
        file("price-list", { name: "Price list.docx" }),
        file("video", { size: 5 * 1024 * 1024 }),
      ],
      end: "t1",
    };
    drive.permissions = {
      "price-list": [
        ...ownerOnly(),
        // Shared with one colleague, and with a group: its members are
        // core's to know.
        { id: "1", roles: ["write"], grantedToV2: { user: { id: colleague } } },
        { id: "2", roles: ["read"], grantedToV2: { group: { id: sales } } },
        // Anyone with the link, and everyone in the organisation with it:
        // a link, which counts for nobody.
        {
          id: "3",
          roles: ["read"],
          link: { scope: "anonymous", type: "view" },
        },
        {
          id: "4",
          roles: ["read"],
          link: { scope: "organization", type: "view" },
        },
        // A link for specific people: those people.
        {
          id: "5",
          roles: ["read"],
          link: { scope: "users", type: "view" },
          grantedToIdentitiesV2: [{ user: { id: colleague.toUpperCase() } }],
        },
        // A link for those who already have access adds nobody, nor does
        // an invitation nobody redeemed, nor a SharePoint site group.
        { id: "6", roles: ["read"], link: { scope: "existingAccess" } },
        { id: "7", roles: ["read"], invitation: { email: "x@outside.test" } },
        { id: "8", roles: ["read"], grantedToV2: { siteGroup: { id: "3" } } },
      ],
      video: ownerOnly(),
    };
    drive.contents = { "price-list": "PK-docx" };

    const page = await read(connectionId, null);
    expect(page.items).toStrictEqual([
      {
        gone: false,
        id: "price-list",
        kind: "file",
        // SAFETY: an asymmetric matcher is compared as the string it
        // matches; `unknown` keeps its `any` from spreading.
        version: expect.stringMatching(
          /^"\{price-list\},1" [\da-f]{64}$/u
        ) as unknown,
        changedAt: "2026-11-10T09:00:00Z",
        title: "Price list.docx",
        content: {
          type: "file",
          contentType: "application/pdf",
          base64: btoa("PK-docx"),
        },
        readers: [
          { kind: "account", id: ownerId() },
          { kind: "account", id: colleague },
          { kind: "group", id: sales },
          { kind: "link" },
        ],
        changedBy: ownerId(),
        partOf: null,
      },
      // Larger than a read takes: without its content, never downloaded.
      expect.objectContaining({ id: "video", content: null }),
    ]);
    // The listing done, the feed is read again from when it began.
    expect(page.more).toBeTruthy();

    // Only the person's own drive was read, with the sync's own query and
    // no link of Graph's followed, and nothing of the video's content; the
    // download went to SharePoint without the token.
    const paths = sentToGraph().map(({ path }) => path);
    const feedRequest = sentToGraph().find(({ path }) =>
      path.startsWith(deltaPath)
    );
    const download = internet.sent.find(({ host }) => host === storageHost);
    expect({
      ownDriveOnly: paths.every((path) => path.startsWith(drivePath)),
      videoRead: paths.some((path) => path.includes("/items/video/content")),
      prefer: feedRequest?.headers.prefer,
      downloadToken: download?.headers.authorization,
    }).toStrictEqual({
      ownDriveOnly: true,
      videoRead: false,
      prefer: "hierarchicalsharing",
      downloadToken: undefined,
    });
  });

  it("then brings only what changed, and what went away or can no longer be read", async () => {
    const connectionId = await connected();
    const shared = [
      ...ownerOnly(),
      { id: "1", roles: ["read"], grantedToV2: { user: { id: colleague } } },
    ];
    drive.feed[start] = {
      entries: [file("plan"), file("contract"), file("notes"), file("memo")],
      end: "t1",
    };
    drive.permissions = {
      plan: shared,
      contract: ownerOnly(),
      notes: ownerOnly(),
      memo: ownerOnly(),
    };
    drive.contents = {
      plan: "plan",
      contract: "contract",
      notes: "n",
      memo: "m",
    };
    const first = await read(connectionId, null);
    const before = first.items.find(({ id }) => id === "plan");

    drive.feed[listedAt] = {
      entries: [
        // The drive's root, shared at the top of its hierarchy: no reason
        // to list again.
        { id: "root-id", root: {}, folder: {}, shared: {} },
        // Unshared, its eTag the same: still a new version, as its
        // readers were read again.
        file("plan"),
        // Deleted.
        { id: "contract", deleted: { state: "deleted" } },
        // A shortcut to someone else's file: not the person's own.
        file("shortcut", {
          remoteItem: { id: "x", parentReference: { driveId: "b!other" } },
        }),
        // Graph no longer has its permissions, or refuses its content.
        file("notes"),
        file("memo"),
        // Changed twice in the feed: only the last counts.
        file("draft", { eTag: '"{draft},1"' }),
        { id: "draft", deleted: {} },
      ],
      end: "t2",
    };
    drive.permissions = {
      plan: ownerOnly(),
      memo: ownerOnly(),
      draft: ownerOnly(),
    };
    drive.contents.draft = "draft";
    drive.answer = (url) =>
      url.pathname.endsWith("/items/memo/content")
        ? Response.json({ error: { code: "accessDenied" } }, { status: 403 })
        : undefined;
    const changes = await read(connectionId, first.cursor);
    expect(readersById(changes.items)).toStrictEqual({
      plan: [{ kind: "account", id: ownerId() }],
      contract: "gone",
      shortcut: "gone",
      notes: "gone",
      memo: "gone",
      draft: "gone",
    });
    const after = changes.items.find(({ id }) => id === "plan");
    expect({
      drafts: changes.items.filter(({ id }) => id === "draft"),
      newVersion:
        versionOf(after) !== null && versionOf(after) !== versionOf(before),
      more: changes.more,
    }).toStrictEqual({
      drafts: [{ gone: true, id: "draft", kind: "file" }],
      newVersion: true,
      more: false,
    });

    // Nothing changed since: an empty page, from the same place.
    drive.feed.t2 = { entries: [], end: "t2" };
    const quiet = await read(connectionId, changes.cursor);
    expect(quiet).toStrictEqual({
      items: [],
      cursor: changes.cursor,
      more: false,
    });
  });

  it("goes on after the last file a full page took, inside Graph's page, never skipping one", async () => {
    const connectionId = await connected();
    // Three files of 3 MiB: two fill a page's content.
    const large = "x".repeat(3 * 1024 * 1024);
    const many = [
      ...Array.from({ length: 50 }, (_, index) => file(`file-${index}`)),
      ...["big-1", "big-2", "big-3"].map((id) =>
        file(id, { size: large.length })
      ),
    ];
    drive.feed[start] = { entries: many, end: "t1" };
    drive.feed[listedAt] = { entries: [], end: "t1" };
    drive.permissions = Object.fromEntries(
      many.map(({ id }) => [id, ownerOnly()])
    );
    drive.contents = Object.fromEntries(
      many.map(({ id }) => [id, id.startsWith("big") ? large : id])
    );

    const seen: SyncItem[] = [];
    let cursor: string | null = null;
    let page: SyncPage;
    let reads = 0;
    do {
      const sent = sentToGraph().length;
      // oxlint-disable-next-line no-await-in-loop -- pages come one after another
      page = await read(connectionId, cursor);
      // Within what a page may send.
      expect(sentToGraph().length - sent).toBeLessThanOrEqual(50);
      seen.push(...page.items);
      ({ cursor } = page);
      reads += 1;
    } while (page.more && reads < 20);
    expect(page.more).toBeFalsy();
    expect(seen.map(({ id }) => id).toSorted()).toStrictEqual(
      many.map(({ id }) => id).toSorted()
    );
    // Each with its content: a full page left it for the next one.
    expect(
      seen.every((item) => !item.gone && item.content !== null)
    ).toBeTruthy();
  });

  it("reads Graph's page from its top again when the file it stopped after changed meanwhile", async () => {
    const connectionId = await connected();
    const large = "x".repeat(3 * 1024 * 1024);
    const entries = ["a", "b", "c"].map((id) =>
      file(id, { size: large.length })
    );
    drive.feed[start] = { entries, end: "t1" };
    drive.permissions = { a: ownerOnly(), b: ownerOnly(), c: ownerOnly() };
    drive.contents = { a: large, b: large, c: large };
    // One such file fills a page.
    const first = await read(connectionId, null);
    expect(first.items.map(({ id }) => id)).toStrictEqual(["a"]);

    // "a" changed again: Graph's page from the same token has it last now.
    drive.feed[start] = {
      entries: [
        file("b", { size: large.length }),
        file("c", { size: large.length }),
        file("a", { eTag: '"{a},2"', size: large.length }),
      ],
      end: "t1",
    };
    const next = await read(connectionId, first.cursor);
    expect(next.items.map(({ id }) => id)).toStrictEqual(["b"]);
  });

  it(
    "leaves a file whose permissions are late to the next page, and lets it go when it is first",
    { timeout: 120_000 },
    async () => {
      const connectionId = await connected();
      drive.feed[start] = {
        entries: [file("a"), file("slow"), file("b")],
        end: "t1",
      };
      drive.permissions = { a: ownerOnly(), slow: ownerOnly(), b: ownerOnly() };
      drive.contents = { a: "a", slow: "slow", b: "b" };
      // Always past the page's deadline, and past the 30 s connect waits.
      drive.slow = { path: `${drivePath}/items/slow/permissions`, ms: 35_000 };
      const first = await read(connectionId, null);
      // Its readers can't be confirmed, and it can't hold the sync.
      const second = await read(connectionId, first.cursor);
      drive.slow = undefined;
      const third = await read(connectionId, second.cursor);
      expect({
        first: first.items.map(({ id }) => id),
        second: second.items,
        third: third.items.map(({ id }) => id),
      }).toStrictEqual({
        first: ["a"],
        second: [{ gone: true, id: "slow", kind: "file" }],
        third: ["b"],
      });
    }
  );

  it(
    "gives up a download at the page's deadline, so a slow file can never stall the sync",
    { timeout: 60_000 },
    async () => {
      const connectionId = await connected();
      drive.feed[start] = { entries: [file("slow"), file("next")], end: "t1" };
      drive.permissions = { slow: ownerOnly(), next: ownerOnly() };
      drive.contents = { slow: "slow", next: "next" };
      // Past the page's deadline, and past the 30 s connect waits.
      drive.slow = { path: "/download/slow", ms: 35_000 };
      const first = await read(connectionId, null);
      expect(first).toMatchObject({
        items: [{ id: "slow", content: null }],
        more: true,
      });

      drive.slow = undefined;
      const next = await read(connectionId, first.cursor);
      expect(next.items.map(({ id }) => id)).toStrictEqual(["next"]);
    }
  );

  it("relists the drive once when a folder is unshared, as its files don't come", async () => {
    const connectionId = await connected();
    const plans = { id: "plans", name: "Plans", folder: { childCount: 1 } };
    drive.feed[start] = { entries: [plans, file("plan")], end: "t1" };
    // The colleague reads it through the folder's sharing.
    drive.permissions = {
      plan: [
        ...ownerOnly(),
        { id: "1", roles: ["read"], grantedToV2: { user: { id: colleague } } },
      ],
    };
    drive.contents = { plan: "plan" };
    const listed = await read(connectionId, null);

    // A facet that isn't empty (shared with more, or merely the root of a
    // hierarchy) is no reason to list again.
    drive.feed[listedAt] = {
      entries: [{ ...plans, shared: { owner: {} } }],
      end: "t2",
    };
    const shared = await read(connectionId, listed.cursor);

    // Unshared: only the folder comes back, with an emptied facet. The
    // relisting's catch-up sees an emptied facet again, and goes on.
    drive.feed.t2 = { entries: [{ ...plans, shared: {} }], end: "t3" };
    drive.feed[listedAt] = { entries: [{ ...plans, shared: {} }], end: "t3" };
    drive.feed.t3 = { entries: [], end: "t3" };
    drive.permissions = { plan: ownerOnly() };
    const items: SyncItem[] = [];
    let page: SyncPage = shared;
    let reads = 0;
    do {
      // oxlint-disable-next-line no-await-in-loop -- pages come one after another
      page = await read(connectionId, page.cursor);
      items.push(...page.items);
      reads += 1;
    } while (page.more && reads < 10);
    const listings = sentToGraph().filter(
      ({ path }) => path.startsWith(deltaPath) && !path.includes("token=")
    );
    expect({
      sharedRelisted: shared.more,
      done: page.more,
      listings: listings.length,
      readers: readersById(items),
    }).toStrictEqual({
      sharedRelisted: false,
      done: false,
      // The first listing, and one relisting.
      listings: 2,
      readers: { plan: [{ kind: "account", id: ownerId() }] },
    });
  });

  it(
    "leaves a file late past the deadline to the next page once the page holds one",
    { timeout: 60_000 },
    async () => {
      const connectionId = await connected();
      drive.feed[start] = {
        entries: [
          file("huge", { size: 5 * 1024 * 1024 }),
          file("slow"),
          file("next"),
        ],
        end: "t1",
      };
      drive.permissions = {
        huge: ownerOnly(),
        slow: ownerOnly(),
        next: ownerOnly(),
      };
      drive.contents = { slow: "slow", next: "next" };
      drive.slow = { path: "/download/slow", ms: 35_000 };
      const first = await read(connectionId, null);
      expect(first.items.map(({ id }) => id)).toStrictEqual(["huge"]);

      drive.slow = undefined;
      const next = await read(connectionId, first.cursor);
      expect(next.items).toMatchObject([
        { id: "slow", content: { base64: btoa("slow") } },
        { id: "next" },
      ]);
    }
  );

  it("reads the feed again from when the listing began, so nothing made during it is missed", async () => {
    const connectionId = await connected();
    const large = "x".repeat(3 * 1024 * 1024);
    const big = (id: string) => file(id, { size: large.length });
    drive.feed[start] = { entries: [big("a"), big("b")], end: "t1" };
    drive.permissions = { a: ownerOnly(), b: ownerOnly(), made: ownerOnly() };
    drive.contents = { a: large, b: large, made: "made" };
    const first = await read(connectionId, null);

    // Made meanwhile: a new listing has it before where the read goes on.
    drive.feed[start] = {
      entries: [file("made"), big("a"), big("b")],
      end: "t1",
    };
    drive.feed.t1 = { entries: [], end: "t1" };
    drive.feed[listedAt] = { entries: [file("made")], end: "t1" };
    const seen = [...first.items];
    let page = await read(connectionId, first.cursor);
    seen.push(...page.items);
    page = await read(connectionId, page.cursor);
    seen.push(...page.items);
    expect(seen.map(({ id }) => id)).toStrictEqual(["a", "b", "made"]);
    expect(
      sentToGraph().some(({ path }) =>
        path.includes(`token=${encodeURIComponent(listedAt)}`)
      )
    ).toBeTruthy();
  });

  it("goes on from the delta link in each form Graph writes it, and a personal drive from its listing's own", async () => {
    const connectionId = await connected();
    drive.type = "personal";
    drive.deltaLinkForm = "query";
    drive.feed[start] = { entries: [file("plan")], end: "t1" };
    drive.permissions = { plan: ownerOnly() };
    drive.contents = { plan: "plan" };
    const listed = await read(connectionId, null);
    expect(listed.more).toBeFalsy();

    drive.feed.t1 = {
      entries: [{ id: "plan", deleted: {} }],
      end: "t2",
    };
    const changes = await read(connectionId, listed.cursor);
    expect(changes.items).toStrictEqual([
      { gone: true, id: "plan", kind: "file" },
    ]);
  });

  it("lists again when Graph no longer knows the token, or the cursor isn't one the sync wrote", async () => {
    const connectionId = await connected();
    drive.feed[start] = { entries: [], end: "t1" };
    const { cursor } = await read(connectionId, null);

    // Graph forgot the token: 410 with a resync code.
    drive.feed = {};
    await expect(read(connectionId, cursor)).rejects.toMatchObject({
      code: "sync.restart",
    });
    await expect(read(connectionId, "x.bWFkZS11cA")).rejects.toMatchObject({
      code: "sync.restart",
    });
  });

  it("waits when Graph throttles, as long as it asks", async () => {
    const connectionId = await connected();
    drive.answer = () =>
      new Response(null, { status: 429, headers: { "retry-after": "30" } });
    const limited = await read(connectionId, null).catch(
      (error: unknown) => error
    );
    expect(syncErrors.codeOf(limited)).toBe("sync.throttled");
    expect(limited).toMatchObject({ details: { retryAfterMs: 30_000 } });
  });
});
