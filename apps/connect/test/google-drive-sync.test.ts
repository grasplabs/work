import { syncErrors } from "@grasp-os/shared/sync";
import type { SyncPageRequest } from "@grasp-os/shared/sync";
import { exports } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import {
  connectAccount,
  heldPicks,
  mailboxAccount,
  someone,
} from "./connect.ts";
import { scopeRefusal, syncGrant } from "./google-scopes.ts";
import { fakeInternet } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";

// How the Google Workspace connector's native sync reads Drive's files
// (drive-sync.ts), on a picked shared drive of a shared connection
// (shared-drive-sync.ts), through connect's real read (src/sync.ts): a
// fresh isolate, the egress that adds the token, and Google mocked at its
// host. The ways it can fail come first: a deletion, a trip to the bin or
// a move out of the drive missed, a change made during the first listing
// lost, new bytes kept under an older version, a page past what a read
// may send, a slow file holding up the rest, a gone cursor or a rate
// limit taken for a failure, and a connection marked for connecting again
// for what no connection fixes.

const providers = fakeProviders();

const apisHost = "www.googleapis.com";
const folder = "application/vnd.google-apps.folder";
const doc = "application/vnd.google-apps.document";
const form = "application/vnd.google-apps.form";

type DriveFile = Record<string, unknown> & { id: string };

/** What Drive holds, for each test to set. */
interface Drive {
  start: string;
  /** Every file of the picked drive, in listing order. */
  owned: DriveFile[];
  /** The change feed, by page token. */
  changes: Record<string, Record<string, unknown>>;
  /** Each file's content, by ID. */
  contents: Record<string, string>;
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
  versions: {},
};

/** The shared drive the tests pick. */
const driveId = "drive-sales";

const reset = (): void => {
  drive.start = "100";
  drive.owned = [];
  drive.changes = {};
  drive.contents = {};
  drive.versions = {};
  drive.answer = undefined;
  drive.slow = undefined;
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
  // The picked drive, which each read asks for before anything else.
  if (path === `/drive/v3/drives/${driveId}`) {
    return Response.json({ id: driveId });
  }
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

const feed = "shared-drives";

/**
 * A Google account an admin connected for the company, with what the sync
 * holds (`granted`), as a consent with `options`' classes on comes back,
 * its shared drive picked.
 */
const connected = async (
  granted = syncGrant,
  options: Parameters<typeof connectAccount>[3] = {}
): Promise<string> => {
  reset();
  const admin = someone("admin");
  const connectionId = await connectAccount(
    providers,
    admin,
    { ...mailboxAccount("google"), granted },
    { ...options, provider: "google", scope: "shared" }
  );
  await exports.default.pickSyncPlaces({
    person: admin,
    connectionId,
    feed,
    from: await heldPicks(connectionId, feed),
    places: [driveId],
    audience: { kind: "everyone" },
  });
  return connectionId;
};

const request = (
  connectionId: string,
  cursor: string | null
): SyncPageRequest => ({ connectionId, feed, place: driveId, cursor });

const read = async (connectionId: string, cursor: string | null) =>
  await exports.default.readSyncPage(request(connectionId, cursor));

const owner = "owner@acme.test";

/** A file of the picked shared drive. */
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
  driveId,
  lastModifyingUser: { emailAddress: "Owner@Acme.test" },
  ...fields,
});

const priceList = ownedFile("price-list", {
  name: "Price list",
  mimeType: doc,
  size: undefined,
  version: "7",
});

const contract = ownedFile("contract");
const survey = ownedFile("survey", { mimeType: form, size: undefined });
const video = ownedFile("video", {
  mimeType: "video/mp4",
  size: String(5 * 1024 * 1024),
});

describe("reading Drive's files for a native sync", () => {
  it("brings in every file of the drive, with no reader, from where the change feed stands", async () => {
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
        // The connection's audience reads it: none of the drive's members.
        readers: null,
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

    // Only the drive's files were listed, after the drive itself, and the
    // change feed's start was taken before the listing, so nothing changed
    // meanwhile is missed.
    const [picked, start, list] = sentToGoogle();
    expect([
      picked?.path.split("?")[0],
      start?.path.split("?")[0],
    ]).toStrictEqual([
      `/drive/v3/drives/${driveId}`,
      "/drive/v3/changes/startPageToken",
    ]);
    const listed = new URL(`https://${apisHost}${list?.path ?? ""}`);
    expect({
      q: listed.searchParams.get("q"),
      corpora: listed.searchParams.get("corpora"),
      driveId: listed.searchParams.get("driveId"),
    }).toStrictEqual({
      q: `trashed = false and mimeType != '${folder}'`,
      corpora: "drive",
      driveId,
    });
    expect(
      sentToGoogle().some(({ path }) =>
        path.startsWith("/drive/v3/files/video")
      )
    ).toBeFalsy();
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
          // Edited.
          {
            fileId: "price-list",
            time: "2026-11-17T10:00:00.000Z",
            file: { ...priceList, version: "8" },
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
          // Moved to another shared drive: no longer this place's.
          {
            fileId: "video",
            time: "2026-11-17T10:03:00.000Z",
            file: { ...video, driveId: "drive-legal" },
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
        readers: null,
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
