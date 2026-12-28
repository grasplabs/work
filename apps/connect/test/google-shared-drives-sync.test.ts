import { brainPagePartSchema } from "@grasp-os/shared/brain-sync";
import { relistDueAt } from "@grasp-os/shared/source-readers";
import { deliveredConnectorEventSchema } from "@grasp-os/shared/workflows";
import { env, exports } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { brainListings } from "../src/db/schema.ts";
import { pollIntervalMs } from "../src/events/event-polling.ts";
import {
  connectAccount,
  heldPicks,
  mailboxAccount,
  someone,
  trackRunners,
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

// A picked drive must be in both the admin's picks and the last whole
// listing of the shared account's drives. Its files have the connection's
// Brain audience. Neither a personal drive nor an unpicked one may be
// read. A staged page can outlive membership, even when individual files
// remain readable. Test through the same page and content RPCs core uses.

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

const type = `google-workspace/${feed}`;

const sync = async (connectionId: string) =>
  await exports.default.syncBrainSources({
    connections: [connectionId],
    syncs: [type, "google-workspace/drive"],
    dropped: [],
  });

const take = async () => {
  const pages = await exports.default.takeBrainPages();
  return pages.map(({ id, event }) => {
    const delivered = deliveredConnectorEventSchema.parse(JSON.parse(event));
    return {
      id,
      type: delivered.type,
      place: delivered.resource,
      ...brainPagePartSchema.parse(delivered.payload),
    };
  });
};

const acknowledge = async (pages: readonly { id: string }[]) => {
  await exports.default.ackBrainPages({
    done: pages.map(({ id }) => id),
    failed: [],
    triggered: [],
    expired: [],
    rejected: [],
  });
};

/** Make just the membership listing due, leaving the staged files alone. */
const relist = async (connectionId: string) => {
  await drizzle(env.DB)
    .update(brainListings)
    .set({ dueAt: new Date(0) })
    .where(
      and(
        eq(brainListings.connectionId, connectionId),
        eq(brainListings.feed, feed)
      )
    );
  return await sync(connectionId);
};

describe("syncing a shared connection's picked shared drives", () => {
  it("shows an admin the shared drives the account is in, and lists only those picked", async () => {
    const { admin, connectionId } = await sharedConnection();
    await pick(admin, connectionId, [sales.id]);

    const { via, loads } = trackRunners();
    expect({
      choices: await via.syncPlaceChoices({
        person: admin,
        connectionId,
        cursor: null,
      }),
      places: await via.listSyncPlaces({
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
    expect(loads()).toStrictEqual({ kept: 1, fresh: 0 });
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

  it("confirms an initially empty drive to the Brain only after a second whole listing", async () => {
    const { admin, connectionId } = await sharedConnection();
    await pick(admin, connectionId, [sales.id]);
    google.files = [];
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const due = await relistDueAt(
      { connectionId, type, resource: sales.id },
      Date.now()
    );
    await sync(connectionId);
    const first = await take();
    await acknowledge(first);
    // A quiet page of changes gives the daily relist its turn.
    vi.setSystemTime(due + pollIntervalMs);
    await sync(connectionId);
    vi.setSystemTime(Date.now() + pollIntervalMs);
    await sync(connectionId);
    const repeated = await take();
    await acknowledge(repeated);
    expect(first).toMatchObject([
      {
        type,
        place: sales.id,
        stream: "listing",
        records: [],
        complete: false,
      },
    ]);
    expect(repeated).toMatchObject([
      { type, place: sales.id, stream: "listing", records: [], complete: true },
    ]);
  });

  it("reads a picked drive whole, then its changes, with no reader copied from Google", async () => {
    const { admin, connectionId } = await sharedConnection();
    await pick(admin, connectionId, [sales.id]);

    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    // Keep both polls in one relist interval.
    vi.setSystemTime(
      (await relistDueAt(
        { connectionId, type, resource: sales.id },
        Date.now()
      )) + pollIntervalMs
    );
    google.files.push(fileIn(sales.id, "memo"), fileIn(sales.id, "brief"));
    await sync(connectionId);
    const first = await take();
    expect(first).toMatchObject([
      {
        type,
        place: sales.id,
        stream: "listing",
        records: [
          {
            id: "price-list",
            kind: "file",
            version: "3",
            changedAt: "2026-11-10T09:00:00.000Z",
            title: "price-list.pdf",
            readers: null,
            changedBy: "owner@acme.test",
            partOf: null,
          },
          { id: "contract", readers: null },
          { id: "memo", readers: null },
          { id: "brief", readers: null },
        ],
      },
    ]);
    await expect(
      exports.default.readSyncContent({
        connectionId,
        type,
        place: sales.id,
        ids: ["price-list", "nda"],
      })
    ).resolves.toStrictEqual({
      contents: [
        {
          id: "price-list",
          version: "3",
          content: {
            type: "file",
            contentType: pdf,
            base64: btoa("Coffee 3.20"),
          },
        },
      ],
      notHeld: ["nda"],
    });
    await acknowledge(first);

    // Edited at Google: the file is at version 4 now. And a brief that
    // moved into Legal, which the account can read there.
    google.files = [
      ...google.files
        .filter(({ id }) => id !== "brief")
        .map((file) =>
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
    vi.setSystemTime(Date.now() + 15 * pollIntervalMs);
    await sync(connectionId);
    const changes = await take();
    expect(changes).toMatchObject([
      {
        type,
        place: sales.id,
        stream: "changes",
        records: [{ id: "price-list", version: "4", readers: null }],
        deleted: ["contract", "memo", "brief"],
      },
    ]);
    await acknowledge(changes);
  });

  it("refuses content of unpicked drives and the account's own Drive without asking Google", async () => {
    const { admin, connectionId } = await sharedConnection();
    await pick(admin, connectionId, [sales.id]);
    await sync(connectionId);
    const pages = await take();
    expect(pages.map(({ type: name, place }) => [name, place])).toStrictEqual([
      [type, sales.id],
    ]);
    const before = sentToGoogle().length;
    const read = async (syncType: string, place: string, id: string) =>
      await exports.default.readSyncContent({
        connectionId,
        type: syncType,
        place,
        ids: [id],
      });
    await expect(read(type, legal.id, "nda")).rejects.toMatchObject({
      code: "sync.not_found",
    });
    await expect(
      read("google-workspace/drive", "", "own-notes")
    ).rejects.toMatchObject({ code: "sync.not_found" });
    expect(sentToGoogle().slice(before)).toStrictEqual([]);
    await acknowledge(pages);
  });

  it("blocks pending content as soon as the drive is missing and withdraws its source only after a complete listing", async () => {
    const { admin, connectionId } = await sharedConnection();
    const picked = await pick(admin, connectionId, [sales.id]);
    const initial = await sync(connectionId);
    const pending = await take();
    const read = async () =>
      await exports.default.readSyncContent({
        connectionId,
        type,
        place: sales.id,
        ids: ["price-list"],
      });
    // Drive still serves the file if asked by ID. Membership must be
    // checked before the first file request, even on an already taken page.
    google.drives = [legal];
    const before = sentToGoogle().length;
    await expect(read()).rejects.toMatchObject({
      code: "sync.provider_failed",
    });
    const during = sentToGoogle()
      .slice(before)
      .map(({ pathname }) => pathname);

    google.failures.push({ status: 500 });
    const failed = await relist(connectionId);
    // One more drive than 50 pages of 100. Absence from the first
    // 50 pages alone is not evidence that the account lost membership.
    google.drives = Array.from({ length: 5001 }, (_, index) => ({
      id: `drive-${index}`,
      name: `Drive ${index}`,
    }));
    const partial = await relist(connectionId);
    const missing = await sync(connectionId);
    const stopped = sentToGoogle().length;
    await expect(read()).rejects.toMatchObject({ code: "sync.not_found" });
    expect({
      during,
      after: sentToGoogle().slice(stopped),
      picked: await heldPicks(connectionId, feed),
    }).toStrictEqual({
      during: [`/drive/v3/drives/${sales.id}`],
      after: [],
      picked: [sales.id],
    });

    // The pick survives. Membership restored starts a new listing even
    // when the file versions haven't changed.
    google.drives = [sales, legal];
    const restored = await relist(connectionId);
    const fresh = await take();
    const listing = [
      {
        type,
        place: sales.id,
        stream: "listing",
        records: [{ id: "price-list" }, { id: "contract" }],
      },
    ];
    expect({
      pending,
      fresh,
      restarted: pending[0]?.source !== fresh[0]?.source,
    }).toMatchObject({
      pending: listing,
      fresh: listing,
      restarted: true,
    });
    await acknowledge(fresh);
    const active = {
      connectionId,
      feed,
      version: picked.version,
      places: [sales.id],
    };
    expect([
      initial.picks,
      failed.picks,
      partial.picks,
      missing.picks,
      restored.picks,
    ]).toStrictEqual([
      [active],
      [active],
      [active],
      [{ ...active, version: picked.version + 1, places: [] }],
      [{ ...active, version: picked.version + 2 }],
    ]);
  });
});
