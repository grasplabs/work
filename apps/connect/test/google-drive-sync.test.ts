import { syncErrors } from "@grasp-os/shared/sync";
import type { SyncPage, SyncPageRequest } from "@grasp-os/shared/sync";
import { exports } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { connectAccount, ownAccount, someone } from "./connect.ts";
import { scopeRefusal, syncGrant } from "./google-scopes.ts";
import { fakeInternet } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";

// The Google Workspace connector's Drive sync (drive-sync.ts), through
// connect's real read (src/sync.ts): a fresh isolate, the egress that adds
// the token, and Google mocked at its host. The ways it can fail come
// first: a file shared with the person synced by their connection (only
// its owner sees its whole reader list), a shared drive read through a
// person's own connection, "anyone with the link" taken as a reader, a
// deletion, a trip to the bin or a lost ownership missed, a change made
// during the first listing lost, a page past what a read may send, a gone
// cursor or a rate limit taken for a failure.

const providers = fakeProviders();

const apisHost = "www.googleapis.com";
const folder = "application/vnd.google-apps.folder";
const doc = "application/vnd.google-apps.document";
const form = "application/vnd.google-apps.form";

type DriveFile = Record<string, unknown> & { id: string };

/** What Drive holds, for each test to set. */
interface Drive {
  start: string;
  /** Every file the person owns, in listing order. */
  owned: DriveFile[];
  /** The change feed, by page token. */
  changes: Record<string, Record<string, unknown>>;
  /** Each file's content, by ID. */
  contents: Record<string, string>;
  /**
   * The person's folders, by ID: the one each is in (none for the top of
   * their Drive), and whether its access is limited, which Google gives a
   * folder alone.
   */
  folders: Record<
    string,
    { parent?: string; limited?: boolean; throttled?: boolean }
  >;
  /** Whether Drive refuses the top of My Drive (its `root` alias). */
  rootRefused?: boolean;
  /** A file's version now, by ID, when it moved since it was listed or changed. */
  versions: Record<string, string>;
  /** Answers every request instead, when it answers. */
  answer?: (url: URL) => Response | undefined;
  /**
   * A path whose answer Google starts at once but whose bytes stall, and
   * for how long.
   */
  slow?: { path: string; ms: number };
}

const drive: Drive = {
  start: "100",
  owned: [],
  changes: {},
  contents: {},
  folders: {},
  versions: {},
};

/** The top of the person's My Drive: no folder above it. */
const myDrive = "my-drive";

const reset = (): void => {
  drive.start = "100";
  drive.owned = [];
  drive.changes = {};
  drive.contents = {};
  drive.folders = { [myDrive]: {} };
  drive.versions = {};
  drive.answer = undefined;
  drive.slow = undefined;
  drive.rootRefused = undefined;
};

const listing = (url: URL): Response => {
  const size = Number(url.searchParams.get("pageSize") ?? 100);
  const from = Number(url.searchParams.get("pageToken") ?? 0);
  const next = from + size;
  return Response.json({
    files: drive.owned.slice(from, next),
    ...(next < drive.owned.length ? { nextPageToken: String(next) } : {}),
  });
};

/** An answer whose headers come at once and whose bytes stall for `ms`. */
const stalled = (ms: number): Response =>
  new Response(
    new ReadableStream({
      start: async (controller) => {
        controller.enqueue(new TextEncoder().encode("Coffee"));
        await scheduler.wait(ms);
        controller.close();
      },
    })
  );

const fileVersion = z.looseObject({ id: z.string(), version: z.string() });
const changesPage = z.looseObject({
  changes: z.array(z.looseObject({ file: fileVersion.nullish() })).nullish(),
});

/** A file's version now: as it moved, else as the change feed or the listing last gave it. */
const versionOf = (id: string): string => {
  const changed = Object.values(drive.changes)
    .flatMap((page) => changesPage.parse(page).changes ?? [])
    .flatMap(({ file }) => (file?.id === id ? [file.version] : []));
  const listed = fileVersion.safeParse(
    drive.owned.find((file) => file.id === id)
  );
  return (
    drive.versions[id] ??
    changed.at(-1) ??
    (listed.success ? listed.data.version : "")
  );
};

/**
 * A folder's own fields, as Drive answers them: the top of My Drive by its
 * alias ("The alias root can be used to refer to the root folder anywhere
 * a file ID is provided"), each folder where it is and whether its access
 * is limited, which only a folder carries, or a rate limit; none for
 * anything else.
 */
const folderCall = (id: string): Response | undefined => {
  if (id === "root") {
    return drive.rootRefused === true
      ? Response.json({ error: { code: 403 } }, { status: 403 })
      : Response.json({ id: myDrive, inheritedPermissionsDisabled: false });
  }
  const held = drive.folders[id];
  if (held?.throttled === true) {
    return Response.json(
      {
        error: {
          code: 403,
          message: "Rate limit exceeded",
          errors: [{ reason: "rateLimitExceeded" }],
        },
      },
      { status: 403 }
    );
  }
  return held === undefined
    ? undefined
    : Response.json({
        id,
        ...(held.parent === undefined ? {} : { parents: [held.parent] }),
        inheritedPermissionsDisabled: held.limited === true,
      });
};

const internet = fakeInternet((request, url) => {
  const refused = scopeRefusal(providers, request, url);
  if (refused !== undefined) {
    return refused;
  }
  if (drive.slow?.path === url.pathname) {
    return stalled(drive.slow.ms);
  }
  const answered = drive.answer?.(url);
  if (answered !== undefined) {
    return answered;
  }
  if (url.hostname !== apisHost) {
    return new Response(null, { status: 404 });
  }
  const path = url.pathname;
  if (path === "/drive/v3/changes/startPageToken") {
    return Response.json({ startPageToken: drive.start });
  }
  if (path === "/drive/v3/changes") {
    const page = drive.changes[url.searchParams.get("pageToken") ?? ""];
    return page === undefined
      ? Response.json({ error: { code: 404 } }, { status: 404 })
      : Response.json(page);
  }
  if (path === "/drive/v3/files") {
    return listing(url);
  }
  const [id = "", exported] = path.slice("/drive/v3/files/".length).split("/");
  const asFolder = exported === undefined ? folderCall(id) : undefined;
  if (asFolder !== undefined) {
    return asFolder;
  }
  const content = drive.contents[id];
  if (content === undefined) {
    return Response.json({ error: { code: 404 } }, { status: 404 });
  }
  if (exported === "export" || url.searchParams.get("alt") === "media") {
    return new Response(content);
  }
  // A file's metadata: its version as it now is.
  return Response.json({ version: versionOf(id) });
});

/** What reached Google. */
const sentToGoogle = () =>
  internet.sent.filter(({ host }) => host === apisHost);

/**
 * Someone's own Google account, connected with what the sync holds
 * (`granted`), as a consent with `options`' classes on comes back.
 */
const connected = async (
  granted = syncGrant,
  options: Parameters<typeof connectAccount>[3] = {}
): Promise<string> => {
  reset();
  const person = someone();
  return await connectAccount(
    providers,
    person,
    { ...ownAccount(person, "google"), granted },
    options
  );
};

const request = (
  connectionId: string,
  cursor: string | null
): SyncPageRequest => ({ connectionId, feed: "drive", place: "own", cursor });

const read = async (connectionId: string, cursor: string | null) =>
  await exports.default.readSyncPage(request(connectionId, cursor));

const owner = "owner@acme.test";
const colleague = "colleague@acme.test";

/** A file the person owns, shared as `permissions`. */
const ownedFile = (
  id: string,
  fields: Record<string, unknown> = {}
): DriveFile => ({
  id,
  name: `${id}.pdf`,
  mimeType: "application/pdf",
  size: "12",
  modifiedTime: "2026-11-10T09:00:00.000Z",
  version: "3",
  ownedByMe: true,
  lastModifyingUser: { emailAddress: "Owner@Acme.test" },
  parents: [myDrive],
  permissions: [{ type: "user", emailAddress: owner }],
  ...fields,
});

const priceList = ownedFile("price-list", {
  name: "Price list",
  mimeType: doc,
  size: undefined,
  version: "7",
  permissions: [
    { type: "user", emailAddress: "Owner@Acme.test" },
    { type: "group", emailAddress: "Sales@Acme.test" },
    { type: "domain", domain: "Acme.test", allowFileDiscovery: true },
    { type: "domain", domain: "partner.test", allowFileDiscovery: false },
    { type: "anyone" },
    { type: "user", emailAddress: "left@acme.test", deleted: true },
  ],
});

const contract = ownedFile("contract");
const survey = ownedFile("survey", { mimeType: form, size: undefined });
const video = ownedFile("video", {
  mimeType: "video/mp4",
  size: String(5 * 1024 * 1024),
});

describe("syncing a person's own Drive", () => {
  it("brings in every file they own, with its readers, from where the change feed stands", async () => {
    const connectionId = await connected();
    drive.owned = [priceList, contract, survey, video];
    drive.contents = { "price-list": "Coffee 3.20", contract: "%PDF-1.7" };

    const first = await read(connectionId, null);
    expect(first.items).toStrictEqual([
      {
        gone: false,
        id: "price-list",
        kind: "file",
        version: "7",
        changedAt: "2026-11-10T09:00:00.000Z",
        title: "Price list",
        content: { type: "text", text: "Coffee 3.20" },
        // A domain that can't find it in its own search, and anyone with
        // the link, are links: they count for nobody. A deleted account
        // isn't there.
        readers: [
          { kind: "account", id: owner },
          { kind: "group", id: "sales@acme.test" },
          { kind: "tenant", id: "acme.test" },
          { kind: "link" },
          { kind: "link" },
        ],
        changedBy: owner,
        partOf: null,
      },
      expect.objectContaining({
        id: "contract",
        content: {
          type: "file",
          contentType: "application/pdf",
          base64: btoa("%PDF-1.7"),
        },
      }),
      // A form has no text, and a file larger than a read takes comes
      // without its content: core counts them as skipped.
      expect.objectContaining({ id: "survey", content: null }),
      expect.objectContaining({ id: "video", content: null }),
    ]);
    expect(first.more).toBeTruthy();

    // Only the person's own files were listed, not what is shared with
    // them or in a shared drive, and the change feed's start was taken
    // before the listing, so nothing changed meanwhile is missed.
    const [start, list] = sentToGoogle();
    expect(start?.path).toBe("/drive/v3/changes/startPageToken");
    const listed = new URL(`https://${apisHost}${list?.path ?? ""}`);
    expect({
      q: listed.searchParams.get("q"),
      corpora: listed.searchParams.get("corpora"),
      allDrives: listed.searchParams.get("includeItemsFromAllDrives"),
    }).toStrictEqual({
      q: `'me' in owners and trashed = false and mimeType != '${folder}'`,
      corpora: "user",
      allDrives: null,
    });
    expect(
      sentToGoogle().some(({ path }) =>
        path.startsWith("/drive/v3/files/video")
      )
    ).toBeFalsy();
  });

  it("gives a file in a folder with limited access only to its owner and those it is shared with on the file itself", async () => {
    const connectionId = await connected();
    drive.folders.hr = { parent: myDrive, limited: true };
    drive.owned = [
      ownedFile("salaries", {
        parents: ["hr"],
        permissions: [
          { type: "user", emailAddress: owner, role: "owner" },
          // Shared on the folder above: My Drive doesn't say where from.
          {
            type: "user",
            emailAddress: "colleague@acme.test",
            role: "reader",
            permissionDetails: [{ inherited: true }],
          },
          {
            type: "user",
            emailAddress: "hr@acme.test",
            role: "reader",
            permissionDetails: [{ inherited: false }],
          },
        ],
      }),
    ];
    drive.contents.salaries = "salaries";

    const { items } = await read(connectionId, null);

    expect(
      items.flatMap((item) => (item.gone ? [] : [item.readers]))
    ).toStrictEqual([
      [
        { kind: "account", id: owner },
        { kind: "account", id: "hr@acme.test" },
      ],
    ]);
  });

  it("gives nobody a file whose folders don't reach the top of the person's My Drive, and keeps a file there as it is", async () => {
    const connectionId = await connected();
    // Someone else's folder the person's file is in, with nothing above it
    // the person can see; and a folder Drive no longer gives.
    drive.folders["their-folder"] = {};
    // Each shared with a colleague, which only a file at the top keeps.
    const shared = (id: string, parents?: string[]) =>
      ownedFile(id, {
        parents,
        permissions: [
          { type: "user", emailAddress: owner, role: "owner" },
          { type: "user", emailAddress: colleague, role: "reader" },
        ],
      });
    drive.owned = [
      shared("at-top", [myDrive]),
      shared("in-theirs", ["their-folder"]),
      shared("in-lost", ["lost-folder"]),
      shared("nowhere"),
    ];
    for (const { id } of drive.owned) {
      drive.contents[id] = id;
    }

    const { items } = await read(connectionId, null);

    expect(
      items.map((item) => (item.gone ? undefined : [item.id, item.readers]))
    ).toStrictEqual([
      [
        "at-top",
        [
          { kind: "account", id: owner },
          { kind: "account", id: colleague },
        ],
      ],
      ["in-theirs", null],
      ["in-lost", null],
      ["nowhere", null],
    ]);
  });

  it("gives nobody a file at all when Drive refuses the top of My Drive", async () => {
    const connectionId = await connected();
    drive.rootRefused = true;
    drive.owned = [
      ownedFile("plan", {
        permissions: [
          { type: "user", emailAddress: owner, role: "owner" },
          { type: "user", emailAddress: colleague, role: "reader" },
        ],
      }),
    ];
    drive.contents.plan = "plan";

    const { items } = await read(connectionId, null);

    expect(
      items.map((item) => (item.gone ? undefined : item.readers))
    ).toStrictEqual([null]);
  });

  it("moves on past a file whose folders take every request a read has left, and one more or one fewer", async () => {
    // A read's room (50 requests): the change feed's start and the
    // listing, then the top of My Drive, leave 47 for the file's folders.
    const outcomes = [];
    for (const depth of [46, 47, 48]) {
      // oxlint-disable-next-line no-await-in-loop -- one Drive after another
      const connectionId = await connected();
      const chain = Array.from(
        { length: depth },
        (_, index) => `deep-${index}`
      );
      for (const [index, id] of chain.entries()) {
        drive.folders[id] = { parent: chain[index + 1] ?? myDrive };
      }
      drive.owned = [ownedFile("deep", { parents: [chain[0] ?? myDrive] })];
      drive.contents.deep = "deep";
      const pages: (number | string)[] = [];
      let cursor: string | null = null;
      // Two reads at most: the second passes over a file late on the first.
      for (let at = 0; at < 3; at += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one read after another
        const page: SyncPage | string = await exports.default
          .readSyncPage(request(connectionId, cursor))
          .catch((error: unknown) => syncErrors.codeOf(error) ?? "failed");
        pages.push(typeof page === "string" ? page : page.items.length);
        if (typeof page === "string") {
          break;
        }
        ({ cursor } = page);
        if (page.items.length > 0) {
          break;
        }
      }
      outcomes.push({ depth, pages });
    }

    expect(outcomes).toStrictEqual([
      { depth: 46, pages: [0, 1] },
      { depth: 47, pages: [0, 1] },
      { depth: 48, pages: [0, 1] },
    ]);
  });

  it("reads the top of My Drive once a read, whatever the files", async () => {
    const connectionId = await connected();
    drive.owned = Array.from({ length: 4 }, (_, index) =>
      ownedFile(`top-${index}`)
    );
    for (const { id } of drive.owned) {
      drive.contents[id] = id;
    }
    const before = sentToGoogle().length;

    await read(connectionId, null);

    expect(
      sentToGoogle()
        .slice(before)
        .filter(({ path }) => path.startsWith("/drive/v3/files/root"))
    ).toHaveLength(1);
  });

  it("waits when Google throttles a folder's read, rather than giving its files nobody", async () => {
    const connectionId = await connected();
    drive.folders.slow = { parent: myDrive, throttled: true };
    drive.owned = [ownedFile("plan", { parents: ["slow"] })];
    drive.contents.plan = "plan";

    await expect(
      exports.default
        .readSyncPage(request(connectionId, null))
        .then(() => "ok")
        .catch((error: unknown) => syncErrors.codeOf(error))
    ).resolves.toBe("sync.throttled");
  });

  it("then brings only what changed, and what went away", async () => {
    const connectionId = await connected();
    drive.owned = [priceList, contract, survey, video];
    drive.contents = { "price-list": "Coffee 3.20", contract: "%PDF-1.7" };
    const first = await read(connectionId, null);

    drive.changes = {
      100: {
        newStartPageToken: "105",
        changes: [
          // Shared with fewer people.
          {
            fileId: "price-list",
            time: "2026-11-17T10:00:00.000Z",
            file: {
              ...priceList,
              version: "8",
              permissions: [{ type: "user", emailAddress: owner }],
            },
          },
          // Deleted, or out of the connection's reach.
          {
            fileId: "contract",
            removed: true,
            time: "2026-11-17T10:01:00.000Z",
          },
          // In the bin.
          {
            fileId: "survey",
            time: "2026-11-17T10:02:00.000Z",
            file: { ...survey, trashed: true },
          },
          // Given to someone else: their connection syncs it now.
          {
            fileId: "video",
            time: "2026-11-17T10:03:00.000Z",
            file: { ...video, ownedByMe: false },
          },
          // A folder is no item.
          {
            fileId: "folder-1",
            time: "2026-11-17T10:04:00.000Z",
            file: ownedFile("folder-1", { mimeType: folder }),
          },
        ],
      },
      105: { newStartPageToken: "105", changes: [] },
    };
    const changes = await read(connectionId, first.cursor);
    expect(changes.items).toStrictEqual([
      expect.objectContaining({
        id: "price-list",
        version: "8",
        changedAt: "2026-11-17T10:00:00.000Z",
        readers: [{ kind: "account", id: owner }],
      }),
      { gone: true, id: "contract", kind: "file" },
      { gone: true, id: "survey", kind: "file" },
      { gone: true, id: "video", kind: "file" },
    ]);
    expect(changes.more).toBeFalsy();

    // Nothing changed since: an empty page, and the same place.
    const quiet = await read(connectionId, changes.cursor);
    expect(quiet).toStrictEqual({
      items: [],
      cursor: changes.cursor,
      more: false,
    });
  });

  it("never skips a file when one before it goes to the bin between two reads", async () => {
    const connectionId = await connected();
    const many = Array.from({ length: 60 }, (_, index) =>
      ownedFile(`file-${index}`)
    );
    drive.owned = [...many];
    drive.contents = Object.fromEntries(many.map(({ id }) => [id, id]));
    drive.changes = { 100: { newStartPageToken: "100", changes: [] } };

    const seen = new Set<string>();
    let page = await read(connectionId, null);
    for (const { id } of page.items) {
      seen.add(id);
    }
    // A full page stopped inside Google's page: binning its first file
    // moves every later one up.
    expect(seen.size).toBeLessThan(many.length);
    drive.owned = many.slice(1);
    let reads = 1;
    while (page.more && reads < 10) {
      const before = sentToGoogle().length;
      // oxlint-disable-next-line no-await-in-loop -- pages come one after another
      page = await read(connectionId, page.cursor);
      // Within what a connector's isolate may send.
      expect(sentToGoogle().length - before).toBeLessThanOrEqual(50);
      for (const { id } of page.items) {
        seen.add(id);
      }
      reads += 1;
    }
    expect([...seen].toSorted()).toStrictEqual(
      many.map(({ id }) => id).toSorted()
    );
  });

  it("exports a spreadsheet as a workbook with every sheet", async () => {
    const connectionId = await connected();
    const xlsx =
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    drive.owned = [
      ownedFile("prices", {
        mimeType: "application/vnd.google-apps.spreadsheet",
        size: undefined,
      }),
    ];
    // Its metadata answers its version; its export, as asked.
    drive.contents = { prices: "" };
    // Google's CSV export holds the first sheet only.
    drive.answer = (url) =>
      url.pathname === "/drive/v3/files/prices/export"
        ? new Response(
            url.searchParams.get("mimeType") === xlsx
              ? "workbook: Coffee, Tea"
              : "Coffee only"
          )
        : undefined;
    const { items } = await read(connectionId, null);
    expect(items).toStrictEqual([
      expect.objectContaining({
        id: "prices",
        content: {
          type: "file",
          contentType: xlsx,
          base64: btoa("workbook: Coffee, Tea"),
        },
      }),
    ]);
  });

  it("answers in time with what it gathered when a file's bytes are slow, and goes on after the last file it handled", async () => {
    const connectionId = await connected();
    drive.owned = [
      ownedFile("quick"),
      ownedFile("slow", { mimeType: doc, size: undefined }),
      ownedFile("next"),
    ];
    drive.contents = { quick: "q", slow: "s", next: "n" };
    // Its headers come at once; its bytes take longer than a page may.
    drive.slow = { path: "/drive/v3/files/slow/export", ms: 20_000 };
    const first = await read(connectionId, null);
    expect(first.items.map(({ id }) => id)).toStrictEqual(["quick"]);
    expect(first.more).toBeTruthy();

    drive.slow = undefined;
    const second = await read(connectionId, first.cursor);
    expect(second.items.map(({ id }) => id)).toStrictEqual(["slow", "next"]);
  });

  it("passes over a file that is always too slow, so the sync moves on", async () => {
    const connectionId = await connected();
    drive.owned = [
      ownedFile("slow", { mimeType: doc, size: undefined }),
      ownedFile("next"),
    ];
    drive.contents = { slow: "s", next: "n" };
    // Slow on every read, and first in its page.
    drive.slow = { path: "/drive/v3/files/slow/export", ms: 20_000 };
    // Late once: nothing yet, so one slow answer costs it nothing.
    const once = await read(connectionId, null);
    expect(once.items).toStrictEqual([]);
    // Late twice in a row: passed over without its content.
    const twice = await read(connectionId, once.cursor);
    expect(twice.items).toStrictEqual([
      expect.objectContaining({ id: "slow", gone: false, content: null }),
    ]);
    const next = await read(connectionId, twice.cursor);
    expect(next.items.map(({ id }) => id)).toStrictEqual(["next"]);
  });

  it("never puts a file's new bytes under the version it was listed at", async () => {
    const connectionId = await connected();
    drive.owned = [ownedFile("edited"), ownedFile("kept")];
    drive.contents = { edited: "new words", kept: "k" };
    // Edited between the listing and its download: the change feed brings
    // the new version.
    drive.versions = { edited: "4" };
    const { items } = await read(connectionId, null);
    expect(items.map(({ id }) => id)).toStrictEqual(["kept"]);
  });

  it("fails as throttled, never an unchanged page, when Google's listing is slower than a page may take", async () => {
    const connectionId = await connected();
    drive.owned = [ownedFile("file-0")];
    drive.contents = { "file-0": "f" };
    drive.slow = { path: "/drive/v3/files", ms: 20_000 };
    await expect(read(connectionId, null)).rejects.toMatchObject({
      code: "sync.throttled",
    });
  });

  it("asks for reconnecting when the connection's grant can't read the Drive, or its token lacks a scope, and never when Google switched the Drive off for Grasp", async () => {
    // The defaults' grant from before Read own read Drive, with no
    // `drive.readonly`: what a consent with Change own alone on is granted.
    const lacking = await connected(
      syncGrant.replace(" https://www.googleapis.com/auth/drive.readonly", ""),
      { classes: ["change-own"] }
    );
    const lacks = await read(lacking, null).catch((error: unknown) => error);

    // A grant that holds every right, refused because the Drive API isn't
    // switched on in the OAuth client's project: as Drive says it, and as
    // the newer APIs do, in the `ErrorInfo` alone.
    const connectionId = await connected();
    const legacy = {
      error: {
        code: 403,
        message:
          "Google Drive API has not been used in project 123 before or it is disabled.",
        errors: [{ domain: "usageLimits", reason: "accessNotConfigured" }],
        status: "PERMISSION_DENIED",
      },
    };
    const newer = {
      error: {
        code: 403,
        message: "Google Drive API has not been used in project 123.",
        status: "PERMISSION_DENIED",
        details: [
          {
            "@type": "type.googleapis.com/google.rpc.Help",
            links: [{ url: "https://console.developers.google.com/" }],
          },
          {
            "@type": "type.googleapis.com/google.rpc.ErrorInfo",
            reason: "SERVICE_DISABLED",
            domain: "googleapis.com",
          },
        ],
      },
    };
    const refusedWith = async (body: unknown) => {
      drive.answer = () => Response.json(body, { status: 403 });
      return await read(connectionId, null).catch((error: unknown) => error);
    };
    const switchedOff = [await refusedWith(legacy), await refusedWith(newer)];
    // Switched on again: the connection reads on, never marked for it.
    drive.answer = undefined;
    drive.owned = [ownedFile("file-0")];
    drive.contents = { "file-0": "f" };
    const after = await read(connectionId, null);
    // A token that lacks a scope, as the newer APIs say it, in the
    // `ErrorInfo` alone: a refusal of the connection's access.
    const scoped = await refusedWith({
      error: {
        code: 403,
        status: "PERMISSION_DENIED",
        details: [
          {
            "@type": "type.googleapis.com/google.rpc.ErrorInfo",
            reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT",
            domain: "googleapis.com",
          },
        ],
      },
    });

    expect({
      lacks,
      switchedOff,
      readAfter: after.items.map(({ id }) => id),
      scoped,
    }).toMatchObject({
      lacks: { code: "sync.inactive" },
      switchedOff: [
        {
          code: "sync.service_off",
          details: { reason: "accessNotConfigured" },
        },
        { code: "sync.service_off", details: { reason: "SERVICE_DISABLED" } },
      ],
      readAfter: ["file-0"],
      scoped: {
        code: "sync.inactive",
        details: { reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" },
      },
    });
  });

  it("never asks for reconnecting when the company's Workspace settings switched Drive apps off, and reads on once they're on again", async () => {
    const connectionId = await connected();
    drive.answer = () =>
      Response.json(
        {
          error: {
            code: 403,
            message: "The domain administrators have disabled Drive apps.",
            errors: [
              {
                domain: "global",
                reason: "domainPolicy",
                message: "The domain administrators have disabled Drive apps.",
              },
            ],
          },
        },
        { status: 403 }
      );
    const blocked = await read(connectionId, null).catch(
      (error: unknown) => error
    );
    drive.answer = undefined;
    drive.owned = [ownedFile("file-0")];
    drive.contents = { "file-0": "f" };
    const after = await read(connectionId, null);

    expect({
      blocked,
      readAfter: after.items.map(({ id }) => id),
    }).toMatchObject({
      blocked: {
        code: "sync.org_blocked",
        details: { reason: "domainPolicy" },
      },
      readAfter: ["file-0"],
    });
  });

  it("lists again when Google no longer has the cursor, or it isn't one the sync wrote", async () => {
    const connectionId = await connected();
    drive.changes = { 100: { newStartPageToken: "105", changes: [] } };
    const listed = await read(connectionId, null);
    const { cursor } = await read(connectionId, listed.cursor);

    // Google forgot the position: its token answers 404, or 410.
    drive.changes = {};
    await expect(read(connectionId, cursor)).rejects.toMatchObject({
      code: "sync.restart",
    });
    drive.answer = (url) =>
      url.pathname === "/drive/v3/changes"
        ? new Response(null, { status: 410 })
        : undefined;
    await expect(read(connectionId, cursor)).rejects.toMatchObject({
      code: "sync.restart",
    });
    await expect(read(connectionId, "x.made-up.0")).rejects.toMatchObject({
      code: "sync.restart",
    });
  });

  it("waits when Google rate limits, as it asks", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const connectionId = await connected();
    drive.answer = () =>
      Response.json(
        { error: { errors: [{ reason: "userRateLimitExceeded" }] } },
        { status: 403 }
      );
    const limited = await read(connectionId, null).catch(
      (error: unknown) => error
    );
    // The connector's `isThrottled` named it: the connection waits a
    // minute, for every caller, without asking Google again.
    const asked = sentToGoogle().length;
    const paused = await read(connectionId, null).catch(
      (error: unknown) => error
    );
    expect({
      limited: syncErrors.codeOf(limited),
      paused,
      askedWhilePaused: sentToGoogle().length - asked,
    }).toMatchObject({
      limited: "sync.throttled",
      paused: { code: "sync.throttled", details: { retryAfterMs: 60_000 } },
      askedWhilePaused: 0,
    });

    vi.setSystemTime(Date.now() + 60_000);
    drive.answer = () =>
      new Response(null, { status: 429, headers: { "retry-after": "30" } });
    await expect(read(connectionId, null)).rejects.toMatchObject({
      code: "sync.throttled",
      details: { retryAfterMs: 30_000 },
    });
  });
});
