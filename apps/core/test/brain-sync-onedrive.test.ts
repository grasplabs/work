import { sha256Hex } from "@grasp-os/shared/encoding";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  drivesToReadOn,
  readOnDriveListings,
} from "../src/brain/sync/drive-listings.ts";
import { syncForStaff } from "../src/brain/sync/staff-view.ts";
import {
  connectStartsOver,
  connectWith,
  fileIn,
  heldOf,
  relisted,
  rootOf,
  runOnce,
  settle,
  worldOf,
} from "./brain-sync-libraries-world.ts";
import {
  connectMicrosoft,
  dueNow,
  finds,
  idp,
  markerOf,
  ownSourcesOnly,
  queuedSpeaker,
  setUpTime,
  sharePointHolds,
} from "./brain-sync-world.ts";
import { pause } from "./connection-pause.ts";
import { mockIdpWith } from "./idp.ts";
import { signedInApi, unique } from "./sign-in.ts";
import { connectDb } from "./test-env.ts";

mockIdpWith(idp);

/** What a run knows of a page it applied. */
const pageOf = (
  type: string,
  owner: string | null,
  stream: "listing" | "changes" = "listing"
) => ({ connectionId: type, type, owner, stream });

/**
 * Someone whose new OneDrive holds `folders` folders, then `count` files,
 * and what has Microsoft ask for its every call to wait (`limits`).
 */
const limitableDriveOf = async (count: number, folders = 0) => {
  const owner = await signedInApi(idp, "user");
  const { connectionId, subject } = await connectMicrosoft(
    owner,
    "Files.Read.All"
  );
  const driveId = `b!personal-${unique()}`;
  const ids = Array.from({ length: count }, (_, at) => `f${at}`);
  const world = {
    ...worldOf(
      {
        [driveId]: [
          ...Array.from({ length: folders }, (_, at) => ({
            ...rootOf(driveId),
            id: `folder${at}`,
            root: undefined,
          })),
          ...ids.map((id) => fileIn(driveId, id, id)),
        ],
      },
      Object.fromEntries(ids.map((id) => [id, id]))
    ),
    personal: { driveId, readers: {} },
  };
  await sharePointHolds(subject, world);
  return {
    connectionId,
    limits: async () => {
      await sharePointHolds(subject, {
        ...world,
        failing: { status: 429, message: "Too many requests", retryAfter: 60 },
      });
    },
  };
};

/** The connection of a new OneDrive as `limitableDriveOf` makes it. */
const newDriveOf = async (count: number, folders = 0) => {
  const { connectionId } = await limitableDriveOf(count, folders);
  return connectionId;
};

describe("personal OneDrive through Microsoft Graph", () => {
  beforeEach(async () => {
    ownSourcesOnly();
    // Drives other tests left part-way would take their share of a run's pages.
    await connectDb()
      .prepare("UPDATE event_sources SET poll_at = ?")
      .bind(Date.now() + 7 * 86_400_000)
      .run();
  });

  it(
    "indexes plain text directly and keeps shared HTML separate from a private parser",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const colleague = await signedInApi(idp, "user");
      await connectMicrosoft(colleague);
      const { connectionId, subject } = await connectMicrosoft(
        owner,
        "Files.Read.All"
      );
      const driveId = `b!personal-${unique()}`;
      const memo = markerOf();
      const plan = markerOf();
      const page = markerOf();
      const shared = markerOf();
      const contents = {
        memo,
        plan: `# ${plan}`,
        page: `<b>${page}</b>`,
        shared: `<b>${shared}</b>`,
      };
      const files = [
        {
          ...fileIn(driveId, "memo", memo),
          lastModifiedBy: { user: { id: owner.person.oid } },
        },
        {
          ...fileIn(driveId, "plan", contents.plan),
          name: "plan.md",
          file: { mimeType: "text/markdown" },
        },
        {
          ...fileIn(driveId, "shared", contents.shared),
          name: "shared.html",
          file: { mimeType: "text/html" },
        },
        {
          ...fileIn(driveId, "page", contents.page),
          name: "page.html",
          file: { mimeType: "text/html" },
        },
      ];
      await sharePointHolds(subject, {
        ...worldOf({ [driveId]: files }, contents),
        personal: {
          driveId,
          readers: { shared: [String(colleague.person.oid)] },
        },
      });
      const loading = vi.spyOn(env.LOADER, "load");
      const getting = vi.spyOn(env.LOADER, "get");
      try {
        await settle(connectionId, { ...env, RUNTIME_PROFILE: "cloudflare" });
        expect(
          loading.mock.calls.filter(([code]) =>
            Object.hasOwn(code.modules, "extractor.js")
          )
        ).toHaveLength(1);
        expect(
          getting.mock.calls.filter(
            ([key]) => key?.startsWith("extractor:html") === true
          )
        ).toHaveLength(1);
      } finally {
        getting.mockRestore();
        loading.mockRestore();
      }
      const key = `${connectionId}/1/${await sha256Hex(JSON.stringify(["drive", "memo"]))}`;
      await expect(queuedSpeaker(key, owner.userId)).resolves.toStrictEqual({
        kind: "outside",
      });
      await expect(
        Promise.all(
          [memo, plan, page].map(
            async (marker) => await finds(owner.userId, marker)
          )
        )
      ).resolves.toStrictEqual([true, true, true]);
      await expect(finds(colleague.userId, shared)).resolves.toBeTruthy();
      await expect(finds(colleague.userId, page)).resolves.toBeFalsy();
    }
  );

  it(
    "reads on in a new drive within a run, five pages of twelve at most, each drive in its turn",
    setUpTime,
    async () => {
      const one = await newDriveOf(50);
      const other = await newDriveOf(50);
      await runOnce(one);
      const first = [await heldOf(one), await heldOf(other)];
      await dueNow();
      await runOnce(one);
      const second = [await heldOf(one), await heldOf(other)];
      expect({
        // Whichever connect read first has the fifth page.
        first: first.map(({ length }) => length).toSorted((a, b) => a - b),
        second: second.map(({ length }) => length),
      }).toStrictEqual({ first: [24, 36], second: [50, 50] });
    }
  );

  it(
    "counts a small drive's only page, and one that holds folders alone, among the run's five",
    setUpTime,
    async () => {
      const large = await newDriveOf(70);
      const small = await newDriveOf(2);
      const foldersFirst = await newDriveOf(14, 200);
      await runOnce(large);
      const held = [
        await heldOf(large),
        await heldOf(small),
        await heldOf(foldersFirst),
      ];
      expect(held.map(({ length }) => length)).toStrictEqual([36, 2, 0]);
    }
  );

  it(
    "reads no drive on in a run that left sources due unread",
    setUpTime,
    async () => {
      const drive = await newDriveOf(30);
      await runOnce(
        drive,
        connectWith({
          syncBrainSources: async (request) => ({
            ...(await env.CONNECT.syncBrainSources(request)),
            polled: { all: false, limited: [], listings: {} },
          }),
        })
      );
      await expect(heldOf(drive)).resolves.toHaveLength(12);
    }
  );

  it.each([{ what: "a drive's page" }, { what: "a page's files" }])(
    "asks nothing of another person's drive once Microsoft asks to wait for $what as it reads on",
    setUpTime,
    async ({ what }) => {
      const drives = [await limitableDriveOf(30), await limitableDriveOf(30)];
      const limitAll = async () => {
        await Promise.all(
          drives.map(async ({ limits }) => {
            await limits();
          })
        );
      };
      const asked: string[] = [];
      await runOnce(
        drives[0]?.connectionId ?? "",
        connectWith({
          syncBrainDelta: async (request) => {
            asked.push(...request.connections);
            if (what === "a drive's page") {
              await limitAll();
            }
            const answer = await env.CONNECT.syncBrainDelta(request);
            await limitAll();
            return answer;
          },
        })
      );
      const held = await Promise.all(
        drives.map(async ({ connectionId }) => await heldOf(connectionId))
      );
      expect({
        asked: asked.length,
        held: held.map(({ length }) => length),
      }).toStrictEqual({ asked: 1, held: [12, 12] });
    }
  );

  it("reads on in Google Drive once Microsoft asks to wait as it reads on", async () => {
    const asked: string[] = [];
    await readOnDriveListings(
      connectWith({
        syncBrainDelta: async ({ connections }) => {
          asked.push(...connections);
          return await Promise.resolve({
            polled: 1,
            pages: [],
            behind: [],
            limited: asked.at(-1) === "first",
          });
        },
      }),
      drizzle(env.DB),
      { left: 100 },
      "lease",
      {
        named: new Set(),
        personal: new Map(),
        erasable: new Set(),
        polled: { all: true, limited: [], listings: {} },
      },
      {
        applied: [
          { ...pageOf("microsoft-365/drive", "ann"), connectionId: "first" },
          { ...pageOf("microsoft-365/drive", "bob"), connectionId: "second" },
          {
            ...pageOf("google-workspace/drive", "ann"),
            connectionId: "google",
          },
        ],
        began: Date.now(),
      }
    );
    expect(asked).toStrictEqual(["first", "google"]);
  });

  it(
    "holds back another OneDrive when the first is paused between passes",
    setUpTime,
    async () => {
      const first = await newDriveOf(30);
      const second = await newDriveOf(30);
      const asked: string[] = [];
      await runOnce(
        first,
        connectWith({
          syncBrainDelta: async (request) => {
            asked.push(...request.connections);
            if (asked.length === 1 && request.connections[0] !== undefined) {
              await pause(request.connections[0], Date.now() + 60_000);
            }
            return await env.CONNECT.syncBrainDelta(request);
          },
        })
      );
      const held = [await heldOf(first), await heldOf(second)];
      expect({
        asked: asked.length,
        held: held.map(({ length }) => length),
      }).toStrictEqual({ asked: 1, held: [12, 12] });
    }
  );

  it("lets an unrelated provider use an unspent slot after a confirmed skip or pause, never after an unconfirmed zero-poll failure", async () => {
    const run = async (
      applied: ReturnType<typeof pageOf>[],
      answer: (connectionId: string) => {
        polled: number;
        pages: [];
        behind: string[];
        notListing?: true;
        paused?: true;
        limited?: boolean;
      }
    ) => {
      const asked: string[] = [];
      await readOnDriveListings(
        connectWith({
          syncBrainDelta: async ({ connections }) => {
            const id = connections[0] ?? "";
            asked.push(id);
            return await Promise.resolve(answer(id));
          },
        }),
        drizzle(env.DB),
        { left: 100 },
        "lease",
        {
          named: new Set(),
          personal: new Map(),
          erasable: new Set(),
          // One page left of the run's five.
          polled: {
            all: true,
            limited: [],
            listings: { "microsoft-365/drive": 4 },
          },
        },
        { applied, began: Date.now() }
      );
      return asked;
    };

    const google = {
      ...pageOf("google-workspace/drive", "ann"),
      connectionId: "google",
    };
    const afterPause = await run(
      [
        { ...pageOf("microsoft-365/drive", "ann"), connectionId: "paused" },
        { ...pageOf("microsoft-365/drive", "bob"), connectionId: "other-ms" },
        google,
      ],
      (id) =>
        id === "paused"
          ? {
              polled: 0,
              pages: [],
              behind: [id],
              limited: true,
              paused: true,
            }
          : { polled: 1, pages: [], behind: [] }
    );
    const afterGone = await run(
      [
        { ...pageOf("microsoft-365/drive", "ann"), connectionId: "gone" },
        google,
      ],
      (id) =>
        id === "gone"
          ? { polled: 0, pages: [], behind: [], notListing: true }
          : { polled: 1, pages: [], behind: [] }
    );
    const afterUnconfirmed = await run(
      [
        { ...pageOf("microsoft-365/drive", "ann"), connectionId: "failed" },
        google,
      ],
      (id) =>
        id === "failed"
          ? { polled: 0, pages: [], behind: [id] }
          : { polled: 1, pages: [], behind: [] }
    );

    expect({ afterPause, afterGone, afterUnconfirmed }).toStrictEqual({
      afterPause: ["paused", "google"],
      afterGone: ["gone", "google"],
      afterUnconfirmed: ["failed"],
    });
  });

  it(
    "reads no drive on in a run in which Microsoft asked to wait, for a drive's page or for its files",
    setUpTime,
    async () => {
      const drive = await newDriveOf(50);
      const limited = await limitableDriveOf(30);
      const files = await limitableDriveOf(30);
      await limited.limits();
      await runOnce(drive);
      const page = [await heldOf(drive), await heldOf(files.connectionId)];
      // Its second page is read, then none of that page's files.
      await dueNow();
      await connectDb()
        .prepare("UPDATE event_sources SET poll_at = ? WHERE connection_id = ?")
        .bind(Date.now() + 86_400_000, limited.connectionId)
        .run();
      await runOnce(
        drive,
        connectWith({
          takeBrainPages: async () => {
            await files.limits();
            return await env.CONNECT.takeBrainPages();
          },
        })
      );
      const content = [await heldOf(drive), await heldOf(files.connectionId)];
      expect({
        page: page.map(({ length }) => length),
        content: content.map(({ length }) => length),
      }).toStrictEqual({ page: [12, 12], content: [24, 12] });
    }
  );

  it("reads on in people's own drives alone, and not in OneDrive beside a library's listing", () => {
    const own = [
      pageOf("google-workspace/drive", "ann"),
      pageOf("microsoft-365/drive", "ann"),
    ];
    const others = [
      pageOf("google-workspace/gmail", "ann"),
      pageOf("google-workspace/shared-drives", null),
      pageOf("microsoft-365/drive", "bob", "changes"),
    ];
    const typesOf = (
      listings: Record<string, number>,
      { all = true, limited = [] }: { all?: boolean; limited?: string[] } = {}
    ) => {
      const { drives, left } = drivesToReadOn([...own, ...others], {
        all,
        limited,
        listings,
      });
      return { types: drives.map(({ type }) => type), left };
    };
    const listed = { "google-workspace/drive": 1, "microsoft-365/drive": 2 };
    expect({
      alone: typesOf(listed),
      besideLibraries: typesOf({ ...listed, "microsoft-365/libraries": 1 }),
      someStillDue: typesOf(listed, { all: false }),
      googleLimited: typesOf(listed, { limited: ["google-workspace"] }),
    }).toStrictEqual({
      alone: {
        types: ["google-workspace/drive", "microsoft-365/drive"],
        left: 2,
      },
      besideLibraries: { types: ["google-workspace/drive"], left: 2 },
      someStillDue: { types: [], left: 0 },
      googleLimited: { types: ["microsoft-365/drive"], left: 2 },
    });
  });

  it(
    "starts no further page of a new drive once half a minute of the run has passed",
    setUpTime,
    async () => {
      const drive = await newDriveOf(30);
      await runOnce(
        drive,
        connectWith({
          takeBrainPages: async () => {
            const taken = await env.CONNECT.takeBrainPages();
            vi.setSystemTime(Date.now() + 30_000);
            return taken;
          },
        })
      );
      await expect(heldOf(drive)).resolves.toHaveLength(12);
    }
  );

  it(
    "retries a private HTML file after an unavailable extractor without another drive change",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const { connectionId, subject } = await connectMicrosoft(
        owner,
        "Files.Read.All"
      );
      const driveId = `b!personal-${unique()}`;
      const marker = markerOf();
      const page = `<b>${marker}</b>`;
      const file = {
        ...fileIn(driveId, "page", page),
        name: "page.html",
        file: { mimeType: "text/html" },
      };
      await sharePointHolds(subject, {
        ...worldOf({ [driveId]: [file] }, { page }),
        personal: { driveId, readers: {} },
      });
      const cloud = { ...env, RUNTIME_PROFILE: "cloudflare" };
      let attempts = 0;
      const loader: WorkerLoader = {
        get(key, getCode) {
          if (key?.startsWith("extractor:") === true) {
            attempts += 1;
            throw new Error("Temporarily unavailable");
          }
          return env.LOADER.get(key, getCode);
        },
        load: (code) => env.LOADER.load(code),
      };
      await settle(connectionId, { ...cloud, LOADER: loader });
      expect(attempts).toBeGreaterThan(0);
      await expect(finds(owner.userId, marker)).resolves.toBeFalsy();
      // Connect has its own clock. Make the failed delivery due again.
      await connectDb()
        .prepare(
          "UPDATE connector_events SET retry_at = 0 WHERE connection_id = ?"
        )
        .bind(connectionId)
        .run();
      await settle(connectionId, cloud);
      await expect(finds(owner.userId, marker)).resolves.toBeTruthy();
    }
  );

  it(
    "sweeps an emptied drive after confirmation, preserving files after one empty response",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const { connectionId, subject } = await connectMicrosoft(
        owner,
        "Files.Read.All"
      );
      const driveId = `b!personal-${unique()}`;
      const personal = { driveId, readers: {} };
      const memo = markerOf();
      await sharePointHolds(subject, {
        ...worldOf({ [driveId]: [fileIn(driveId, "memo", memo)] }, { memo }),
        personal,
      });
      await settle(connectionId);
      await expect(finds(owner.userId, memo)).resolves.toBeTruthy();
      await connectStartsOver();
      const deadline = async () =>
        await env.DB.prepare(
          "SELECT relist_at FROM brain_sync_sources WHERE connection_id = ? AND feed = 'drive'"
        )
          .bind(connectionId)
          .first("relist_at");
      const atStart = await deadline();
      await sharePointHolds(subject, {
        ...worldOf({ [driveId]: [] }, {}),
        personal,
      });
      await settle(connectionId);
      const visible = await finds(owner.userId, memo);
      await expect(deadline()).resolves.toBe(atStart);
      vi.useFakeTimers({
        toFake: ["Date"],
        now: Date.now() + 3 * 24 * 60 * 60_000,
      });
      try {
        const overdue = await syncForStaff(env);
        expect({
          visible,
          overdue: overdue.connections.some(
            ({ feed, relistOverdue }) => feed === "drive" && relistOverdue
          ),
        }).toStrictEqual({ visible: true, overdue: true });
      } finally {
        vi.useRealTimers();
      }
      // Expire the change token to force another whole listing over the
      // same empty index, this time in two pages.
      await sharePointHolds(subject, {
        ...relisted(driveId, [], {}),
        personal,
      });
      await settle(connectionId);
      await expect(finds(owner.userId, memo)).resolves.toBeFalsy();
      await expect(
        env.DB.prepare(
          "SELECT listing_open FROM brain_sync_sources WHERE connection_id = ? AND feed = 'drive'"
        )
          .bind(connectionId)
          .first("listing_open")
      ).resolves.toBe(0);
    }
  );

  it(
    "removes a held file named by a deletion after connect starts over with an empty listing",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const { connectionId, subject } = await connectMicrosoft(
        owner,
        "Files.Read.All"
      );
      const driveId = `b!personal-${unique()}`;
      const personal = { driveId, readers: {} };
      const memo = markerOf();
      await sharePointHolds(subject, {
        ...worldOf({ [driveId]: [fileIn(driveId, "memo", memo)] }, { memo }),
        personal,
      });
      await settle(connectionId);
      await connectStartsOver();
      const empty = worldOf({ [driveId]: [] }, {});
      await sharePointHolds(subject, { ...empty, personal });
      await settle(connectionId);
      await expect(finds(owner.userId, memo)).resolves.toBeTruthy();
      const pages = empty.feeds[driveId] ?? {};
      pages.t1 = { entries: [{ id: "memo", deleted: {} }], end: "t2" };
      await sharePointHolds(subject, { ...empty, personal });
      await runOnce(connectionId);
      await expect(finds(owner.userId, memo)).resolves.toBeFalsy();
    }
  );

  it(
    "keeps files without eTags when connect starts over, shares only after revalidation and removes omitted files",
    setUpTime,
    async () => {
      const [owner, colleague] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      await connectMicrosoft(colleague);
      const { connectionId, subject } = await connectMicrosoft(
        owner,
        "Files.Read.All"
      );
      const driveId = `b!personal-${unique()}`;
      const personal = { driveId, readers: {} };
      const shared = {
        driveId,
        readers: { report: [String(colleague.person.oid)] },
      };
      const memo = markerOf();
      const report = markerOf();
      const plan = markerOf();
      const removed = markerOf();
      const file = fileIn(driveId, "memo", memo);
      const reportFile = fileIn(driveId, "report", report);
      const retained = fileIn(driveId, "plan", plan);
      await sharePointHolds(subject, {
        ...worldOf(
          {
            [driveId]: [
              file,
              reportFile,
              retained,
              fileIn(driveId, "removed", removed),
            ],
          },
          { memo, report, plan, removed }
        ),
        personal: shared,
      });
      await settle(connectionId);
      await expect(finds(colleague.userId, report)).resolves.toBeTruthy();
      await connectStartsOver();
      await sharePointHolds(subject, {
        ...worldOf(
          {
            [driveId]: [
              retained,
              { ...file, eTag: null },
              { ...reportFile, eTag: null },
            ],
          },
          { plan }
        ),
        personal,
      });
      await settle(connectionId);
      const reportAccess = async () => ({
        owner: await finds(owner.userId, report),
        colleague: await finds(colleague.userId, report),
      });
      expect({
        memo: await finds(owner.userId, memo),
        report: await reportAccess(),
        removed: await finds(owner.userId, removed),
      }).toStrictEqual({
        memo: true,
        report: { owner: true, colleague: false },
        removed: false,
      });
      const revised = fileIn(driveId, "report", report, 2);
      const restored = worldOf({ [driveId]: [revised] }, { report });
      const pages = restored.feeds[driveId] ?? {};
      pages.t1 = { entries: [revised], end: "t2" };
      await sharePointHolds(subject, { ...restored, personal: shared });
      await runOnce(connectionId);
      const revalidated = await reportAccess();
      // Once indexed, the same valid record must restore sharing after
      // another named drop even though neither its bytes nor its eTag changed.
      pages.t2 = { entries: [{ ...revised, eTag: null }], end: "t3" };
      await sharePointHolds(subject, { ...restored, personal });
      await runOnce(connectionId);
      const unverified = await reportAccess();
      pages.t3 = { entries: [revised], end: "expired" };
      await sharePointHolds(subject, { ...restored, personal: shared });
      await runOnce(connectionId);
      expect({
        revalidated,
        unverified,
        restored: await reportAccess(),
      }).toStrictEqual({
        revalidated: { owner: true, colleague: true },
        unverified: { owner: true, colleague: false },
        restored: { owner: true, colleague: true },
      });
      await sharePointHolds(subject, {
        ...relisted(driveId, [retained], { plan }),
        personal,
      });
      // Drain the relist triggered by the drop, the expired cursor,
      // both replacement pages, then the index's separate deletions.
      await settle(connectionId);
      await runOnce(connectionId);
      await runOnce(connectionId);
      await expect(finds(owner.userId, memo)).resolves.toBeFalsy();
      await expect(finds(colleague.userId, report)).resolves.toBeFalsy();
    }
  );

  // A change of permissions can leave a file's eTag untouched.
  it(
    "keeps file identity when connect starts over and removes a reader at the same eTag",
    setUpTime,
    async () => {
      const [owner, colleague] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      await connectMicrosoft(colleague);
      const { connectionId, subject } = await connectMicrosoft(
        owner,
        "Files.Read.All"
      );
      const driveId = `b!personal-${unique()}`;
      const report = markerOf();
      const memo = markerOf();
      const contents = { report, memo };
      const files = [
        fileIn(driveId, "report", report),
        fileIn(driveId, "memo", memo),
      ];
      const world = worldOf({ [driveId]: files }, contents);
      const share = async (readers: string[]) => {
        await sharePointHolds(subject, {
          ...world,
          personal: { driveId, readers: { report: readers } },
        });
      };
      await share([String(colleague.person.oid)]);
      await settle(connectionId);
      const before = await heldOf(connectionId);
      expect(before).toMatchObject([
        { itemId: "memo", store: "own", feed: "drive", place: "" },
        { itemId: "report", store: "shared", feed: "drive", place: "" },
      ]);
      await connectStartsOver();
      await settle(connectionId);
      const after = await heldOf(connectionId);
      const visible = async () =>
        await Promise.all([
          finds(owner.userId, memo),
          finds(owner.userId, report),
          finds(colleague.userId, memo),
          finds(colleague.userId, report),
        ]);
      const shared = await visible();
      const pages = world.feeds[driveId] ?? {};
      const reportFile = fileIn(driveId, "report", report);
      pages.t1 = { entries: [reportFile], end: "expired" };
      await share([]);
      await runOnce(connectionId);
      const unshared = await visible();
      // The next delta token expires. A complete replacement listing
      // restores the grant at the same eTag and no longer names the memo.
      await sharePointHolds(subject, {
        ...relisted(driveId, [reportFile], contents),
        personal: {
          driveId,
          readers: { report: [String(colleague.person.oid)] },
        },
      });
      await settle(connectionId);
      expect({
        after,
        shared,
        unshared,
        afterReset: await visible(),
      }).toStrictEqual({
        after: before,
        shared: [true, true, false, true],
        unshared: [true, true, false, false],
        afterReset: [false, true, false, true],
      });
    }
  );
});
