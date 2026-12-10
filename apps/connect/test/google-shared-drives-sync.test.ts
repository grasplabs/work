import { connectionErrors } from "@grasp-os/shared/connect";
import { roleErrors } from "@grasp-os/shared/roles";
import { syncErrors } from "@grasp-os/shared/sync";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import {
  connectAccount,
  heldPicks,
  mailboxAccount,
  someone,
} from "./connect.ts";
import {
  fileIn,
  google,
  googleDrive,
  legal,
  pdf,
  reset,
  sales,
} from "./google-drive.ts";
import { syncGrant } from "./google-scopes.ts";
import { fakeProviders } from "./oauth-provider.ts";

// The Google Workspace connector's sync of a shared connection's picked
// shared drives (shared-drive-sync.ts), through connect's real read
// (src/sync.ts) with Google mocked at its host (google-drive.ts). The
// ways it can fail come first: a drive
// nobody picked read; the connected account's own Drive read through a
// shared connection; a file that left the drive, went to the bin or was
// deleted kept; a drive the account no longer sees read at all; the
// drive's own members taken as the readers.

const providers = fakeProviders();
const { sentToGoogle } = googleDrive(providers);

/** A Google account an admin connected for the company, with what the sync holds. */
const sharedConnection = async () => {
  reset();
  const admin = someone("admin");
  const connectionId = await connectAccount(
    providers,
    admin,
    { ...mailboxAccount("google"), granted: syncGrant },
    { provider: "google", scope: "shared" }
  );
  return { admin, connectionId };
};

const feed = "shared-drives";

const pick = async (
  admin: ReturnType<typeof someone>,
  connectionId: string,
  places: string[]
) =>
  await exports.default.pickSyncPlaces({
    person: admin,
    connectionId,
    feed,
    from: await heldPicks(connectionId, feed),
    places,
    audience: { kind: "everyone" },
  });

const read = async (
  connectionId: string,
  place: string,
  cursor: string | null
) => await exports.default.readSyncPage({ connectionId, feed, place, cursor });

/** The code a call was refused with, or "ok". */
const outcomeOf = async (call: () => Promise<unknown>): Promise<string> => {
  try {
    await call();
    return "ok";
  } catch (error) {
    return (
      syncErrors.codeOf(error) ??
      roleErrors.codeOf(error) ??
      connectionErrors.codeOf(error) ??
      String(error)
    );
  }
};

/** Reads `place` from `from` (the start: null) until nothing more is due at once. */
const readAll = async (
  connectionId: string,
  place: string,
  from: string | null = null
) => {
  const pages = [];
  let cursor = from;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- one page after another
    const page = await read(connectionId, place, cursor);
    pages.push(page);
    ({ cursor } = page);
    if (!page.more) {
      return { items: pages.flatMap(({ items }) => items), cursor };
    }
  }
};

describe("syncing a shared connection's picked shared drives", () => {
  it("shows an admin the shared drives the account is in, and lists only those picked", async () => {
    const { admin, connectionId } = await sharedConnection();
    await pick(admin, connectionId, [sales.id]);

    expect({
      choices: await exports.default.syncPlaceChoices({
        person: admin,
        connectionId,
        feed,
        cursor: null,
      }),
      places: await exports.default.listSyncPlaces({
        connectionId,
        feed,
        cursor: null,
      }),
    }).toStrictEqual({
      choices: {
        feed: "shared-drives",
        choices: [
          { place: sales.id, title: "Sales", within: null, picked: true },
          { place: legal.id, title: "Legal", within: null, picked: false },
        ],
        picks: [sales.id],
        cursor: null,
      },
      places: { places: [sales.id], cursor: null },
    });
  });

  it("goes on through Google's pages of shared drives", async () => {
    const { admin, connectionId } = await sharedConnection();
    google.drives = Array.from({ length: 150 }, (_, index) => ({
      id: `drive-${index}`,
      name: `Drive ${index}`,
    }));
    await pick(admin, connectionId, ["drive-149"]);
    const places = await exports.default.listSyncPlaces({
      connectionId,
      feed,
      cursor: null,
    });
    expect(places).toStrictEqual({ places: ["drive-149"], cursor: null });
  });

  it("reads a picked drive whole, then its changes, with no reader copied from Google", async () => {
    const { admin, connectionId } = await sharedConnection();
    await pick(admin, connectionId, [sales.id]);

    const first = await read(connectionId, sales.id, null);
    expect(first.items).toStrictEqual([
      {
        gone: false,
        id: "price-list",
        kind: "file",
        version: "3",
        changedAt: "2026-11-10T09:00:00.000Z",
        title: "price-list.pdf",
        content: {
          type: "file",
          contentType: pdf,
          base64: btoa("Coffee 3.20"),
        },
        // The connection's Brain audience reads it, chosen in Grasp.
        readers: null,
        changedBy: "owner@acme.test",
        partOf: null,
      },
      expect.objectContaining({ id: "contract", readers: null }),
    ]);

    // Edited at Google: the file is at version 4 now. And a brief that
    // moved into Legal, which the account can read there.
    google.files = [
      ...google.files.map((file) =>
        file.id === "price-list" ? { ...file, version: "4" } : file
      ),
      fileIn(legal.id, "brief"),
    ];
    google.contents.brief = "brief";
    google.changes = {
      ...google.changes,
      [`${sales.id}-1`]: {
        newStartPageToken: `${sales.id}-2`,
        changes: [
          {
            fileId: "price-list",
            time: "2026-11-17T10:00:00.000Z",
            file: fileIn(sales.id, "price-list", { version: "4" }),
          },
          // Deleted, or out of the account's reach.
          {
            fileId: "contract",
            removed: true,
            time: "2026-11-17T10:01:00.000Z",
          },
          // In the bin.
          {
            fileId: "memo",
            time: "2026-11-17T10:02:00.000Z",
            file: fileIn(sales.id, "memo", { trashed: true }),
          },
          // Moved to another shared drive: no longer this place's.
          {
            fileId: "brief",
            time: "2026-11-17T10:03:00.000Z",
            file: fileIn(legal.id, "brief"),
          },
        ],
      },
    };
    const changes = await readAll(connectionId, sales.id, first.cursor);
    expect(changes.items).toStrictEqual([
      expect.objectContaining({ id: "price-list", version: "4", gone: false }),
      { gone: true, id: "contract", kind: "file" },
      { gone: true, id: "memo", kind: "file" },
      { gone: true, id: "brief", kind: "file" },
    ]);
    // Nothing it doesn't use: no permissions asked of Drive, in the
    // listing or the change feed.
    const asked = sentToGoogle().filter(({ pathname }) =>
      ["/drive/v3/files", "/drive/v3/changes"].includes(pathname)
    );
    expect({
      calls: asked.length > 0,
      permissions: asked.filter((url) =>
        (url.searchParams.get("fields") ?? "").includes("permissions")
      ),
    }).toStrictEqual({ calls: true, permissions: [] });
  });

  it("never reads the connected account's own Drive, nor a drive nobody picked", async () => {
    const { admin, connectionId } = await sharedConnection();
    await pick(admin, connectionId, [sales.id]);
    await readAll(connectionId, sales.id);
    const unpicked = await outcomeOf(
      async () => await read(connectionId, legal.id, null)
    );
    const own = await outcomeOf(
      async () =>
        await exports.default.readSyncPage({
          connectionId,
          feed: "drive",
          place: "own",
          cursor: null,
        })
    );

    const sent = sentToGoogle();
    expect({
      unpicked,
      own,
      // Every call named the picked drive, or a file of it, or the drive
      // listing; nothing read the account's own files or another drive.
      outsideThePick: sent.filter(
        (url) =>
          url.searchParams.get("driveId") !== sales.id &&
          !url.pathname.startsWith("/drive/v3/files/") &&
          url.pathname !== `/drive/v3/drives/${sales.id}`
      ),
      files: sent
        .filter(({ pathname }) => pathname.startsWith("/drive/v3/files/"))
        .map(({ pathname }) => pathname.split("/")[4]),
    }).toStrictEqual({
      unpicked: "sync.place_refused",
      // No native sync reads an account's own Drive: its declared sync
      // reads a person's own connection alone.
      own: "sync.not_found",
      outsideThePick: [],
      files: ["price-list", "price-list", "contract", "contract"],
    });
  });

  it("fails a drive the account no longer sees before asking for any of its files, and stops listing it", async () => {
    const { admin, connectionId } = await sharedConnection();
    await pick(admin, connectionId, [sales.id, legal.id]);
    google.drives = [legal];
    const before = sentToGoogle().length;

    const outcome = await outcomeOf(
      async () => await read(connectionId, sales.id, null)
    );
    const asked = sentToGoogle()
      .slice(before)
      .map(({ pathname }) => pathname);
    const places = await exports.default.listSyncPlaces({
      connectionId,
      feed,
      cursor: null,
    });

    expect({ outcome, asked, places }).toStrictEqual({
      outcome: "sync.provider_failed",
      asked: [`/drive/v3/drives/${sales.id}`],
      places: { places: [legal.id], cursor: null },
    });
  });
});
