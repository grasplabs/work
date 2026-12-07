import { syncErrors } from "@grasp-os/shared/sync";
import type { SyncPage } from "@grasp-os/shared/sync";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import {
  connectAccount,
  heldPicks,
  mailboxAccount,
  someone,
} from "./connect.ts";
import { fakeProviders } from "./oauth-provider.ts";
import {
  fileIn,
  graphHost,
  legalDocs,
  listedAt,
  ownOneDrive,
  reset,
  salesContracts,
  salesDocs,
  sharePoint,
  sharePointGraph,
} from "./sharepoint-graph.ts";

// The Microsoft 365 connector's sync of a shared connection's picked
// SharePoint document libraries (library-sync.ts), through connect's real
// read (src/sync.ts): a fresh isolate, the egress that adds the token and
// follows a download's redirect without it, and Graph mocked at its host.
// The mocked Graph follows the reference pages: each call answers only the
// query options its page lists, and a `$select` only of the resource's
// properties. The ways it can fail come first: a library nobody picked
// read; a pick that names someone's OneDrive read; the connected
// account's own OneDrive or mail read through a shared connection; a
// deleted file or a shortcut kept; the library's own permissions taken as
// the readers; a personal site offered as a place.

const providers = fakeProviders();

const { internet, sentToGraph } = sharePointGraph();

/** A Microsoft account an admin connected for the company. */
const sharedConnection = async () => {
  reset();
  const admin = someone("admin");
  const connectionId = await connectAccount(
    providers,
    admin,
    mailboxAccount(),
    { scope: "shared" }
  );
  return { admin, connectionId };
};

const feed = "libraries";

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
): Promise<SyncPage> =>
  await exports.default.readSyncPage({ connectionId, feed, place, cursor });

/** The code a call was refused with, or "ok". */
const outcomeOf = async (call: () => Promise<unknown>): Promise<string> => {
  try {
    await call();
    return "ok";
  } catch (error) {
    return syncErrors.codeOf(error) ?? String(error);
  }
};

/** Reads `place` from `from` (the start: null) until nothing more is due at once. */
const readAll = async (
  connectionId: string,
  place: string,
  from: string | null = null
) => {
  const pages: SyncPage[] = [];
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

describe("syncing a shared connection's picked SharePoint libraries", () => {
  it("shows an admin the document libraries of the sites the account finds, never a OneDrive", async () => {
    const { admin, connectionId } = await sharedConnection();
    await pick(admin, connectionId, [salesContracts.id, legalDocs.id]);

    const choices = await exports.default.syncPlaceChoices({
      person: admin,
      connectionId,
      feed,
      cursor: null,
    });
    expect({
      // Every pick, in no order of note.
      choices:
        choices === null
          ? null
          : { ...choices, picks: [...choices.picks].toSorted() },
      places: await exports.default.listSyncPlaces({
        connectionId,
        feed,
        cursor: null,
      }),
    }).toStrictEqual({
      choices: {
        feed: "libraries",
        choices: [
          {
            place: salesDocs.id,
            title: "Documents",
            within: "Sales",
            picked: false,
          },
          {
            place: salesContracts.id,
            title: "Contracts",
            within: "Sales",
            picked: true,
          },
          {
            place: legalDocs.id,
            title: "Documents",
            within: "Legal",
            picked: true,
          },
        ],
        picks: [salesContracts.id, legalDocs.id].toSorted(),
        cursor: null,
      },
      places: { places: [salesContracts.id, legalDocs.id], cursor: null },
    });
  });

  it("lists a site with more pages of drives than one read can take, across reads, every library once, no read past its requests", async () => {
    const { admin, connectionId } = await sharedConnection();
    // One drive a page: a read's room (`connectorIsolateRequests`, less
    // the page of sites each read starts from) holds 49 of them. Sizes
    // around that, and one that takes three reads.
    const sizes = [48, 49, 50, 101];
    const sites = sizes.map((size, at) => ({
      id: `acme.sharepoint.com,site-${at},web`,
      displayName: `Site ${size}`,
      size,
    }));
    sharePoint.sitePages = [
      sites.map(({ id, displayName }) => ({ id, displayName })),
    ];
    sharePoint.drives = Object.fromEntries(
      sites.map(({ id, size }, at) => [
        id,
        Array.from({ length: size }, (_, index) => ({
          id: `b!s${at}-${index}`,
          name: `Library ${index}`,
          driveType: "documentLibrary",
        })),
      ])
    );
    sharePoint.drivesPerPage = 1;

    const listed: string[] = [];
    const perRead: number[] = [];
    let cursor: string | null = null;
    for (;;) {
      const before = internet.sent.filter(
        ({ host }) => host === graphHost
      ).length;
      // oxlint-disable-next-line no-await-in-loop -- one read after another, each from the last one's cursor
      const answer = await exports.default.syncPlaceChoices({
        person: admin,
        connectionId,
        feed,
        cursor,
      });
      perRead.push(
        internet.sent.filter(({ host }) => host === graphHost).length - before
      );
      listed.push(...(answer?.choices ?? []).map(({ place }) => place));
      cursor = answer?.cursor ?? null;
      if (cursor === null) {
        break;
      }
      // Each read must move on: far fewer reads than this list every one.
      if (perRead.length > 20) {
        throw new Error("The listing never ended");
      }
    }

    const expected = sites.flatMap(({ size }, at) =>
      Array.from({ length: size }, (_, index) => `b!s${at}-${index}`)
    );
    expect({
      listed,
      // `connectorIsolateRequests`: what connect loads a connector's
      // isolate with.
      overLimit: perRead.filter((requests) => requests > 50),
      reads: perRead.length > 1,
    }).toStrictEqual({ listed: expected, overLimit: [], reads: true });
  });

  it("reads a picked library whole, catches up from when it began, then its changes, with no reader copied", async () => {
    const { admin, connectionId } = await sharedConnection();
    await pick(admin, connectionId, [salesDocs.id]);
    const before = sentToGraph().length;

    const listing = await readAll(connectionId, salesDocs.id);
    expect(listing.items).toStrictEqual([
      {
        gone: false,
        id: `${salesDocs.id}-file`,
        kind: "file",
        version: `"{${salesDocs.id}-file},1"`,
        changedAt: "2026-11-10T09:00:00Z",
        title: `${salesDocs.id}-file.pdf`,
        content: {
          type: "file",
          contentType: "application/pdf",
          base64: btoa(`bytes of ${salesDocs.id}`),
        },
        // The connection's Brain audience reads it, chosen in Grasp.
        readers: null,
        changedBy: "5d33dd65-0000-4000-8000-000000000001",
        partOf: null,
      },
    ]);
    // The listing, then a catch-up from its start by Graph's own clock.
    expect(
      internet.sent
        .slice(before)
        .filter(({ path }) => path.includes("/root/delta"))
        .map(({ path }) =>
          new URL(`https://${graphHost}${path}`).searchParams.get("token")
        )
    ).toStrictEqual([null, listedAt]);

    sharePoint.feeds[salesDocs.id] = {
      ...sharePoint.feeds[salesDocs.id],
      t1: {
        entries: [
          fileIn(salesDocs, "plan", { eTag: '"{plan},2"' }),
          // Deleted.
          { id: `${salesDocs.id}-file`, deleted: { state: "deleted" } },
          // A shortcut to another drive's item.
          fileIn(salesDocs, "shortcut", { remoteItem: { id: "elsewhere" } }),
          // Of another drive.
          fileIn(legalDocs, "moved"),
        ],
        end: "t2",
      },
      t2: { entries: [], end: "t2" },
    };
    sharePoint.contents.plan = "the plan";
    // Readable where it now is: only its other drive makes it gone here.
    sharePoint.contents.moved = "moved bytes";
    const changes = await readAll(connectionId, salesDocs.id, listing.cursor);
    expect(changes.items).toStrictEqual([
      expect.objectContaining({
        id: "plan",
        version: '"{plan},2"',
        readers: null,
      }),
      { gone: true, id: `${salesDocs.id}-file`, kind: "file" },
      { gone: true, id: "shortcut", kind: "file" },
      { gone: true, id: "moved", kind: "file" },
    ]);
    // Nothing of the account's own, and no permissions read.
    expect(
      sentToGraph().filter(
        (path) => path.startsWith("/v1.0/me") || path.endsWith("/permissions")
      )
    ).toStrictEqual([]);
  });

  it("never reads a library nobody picked, nor a pick that names someone's OneDrive", async () => {
    const { admin, connectionId } = await sharedConnection();
    await pick(admin, connectionId, [salesDocs.id, ownOneDrive.id]);
    const before = sentToGraph().length;

    const outcomes = {
      unpicked: await outcomeOf(
        async () => await read(connectionId, legalDocs.id, null)
      ),
      oneDrive: await outcomeOf(
        async () => await read(connectionId, ownOneDrive.id, null)
      ),
      ownDrive: await outcomeOf(
        async () =>
          await exports.default.readSyncPage({
            connectionId,
            feed: "drive",
            place: "own",
            cursor: null,
          })
      ),
    };
    const places = await exports.default.listSyncPlaces({
      connectionId,
      feed,
      cursor: null,
    });

    expect({
      outcomes,
      asked: sentToGraph()
        .slice(before)
        .filter((path) => path !== "/v1.0/sites" && !path.endsWith("/drives")),
      places,
    }).toStrictEqual({
      outcomes: {
        unpicked: "sync.place_refused",
        // Read as a drive, found no library, and refused before its files.
        oneDrive: "sync.provider_failed",
        ownDrive: "sync.place_refused",
      },
      asked: [`/v1.0/drives/${encodeURIComponent(ownOneDrive.id)}`],
      // A OneDrive is never among the places, picked or not.
      places: { places: [salesDocs.id], cursor: null },
    });
  });
});
