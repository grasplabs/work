import { sha256Hex } from "@grasp-os/shared/encoding";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { syncForStaff } from "../src/brain/sync.ts";
import {
  cutOver,
  fileIn,
  heldOf,
  relisted,
  runOnce,
  settle,
  worldOf,
} from "./brain-sync-libraries-world.ts";
import {
  connectMicrosoft,
  finds,
  idp,
  markerOf,
  ownSourcesOnly,
  queuedSpeaker,
  setUpTime,
  sharePointHolds,
} from "./brain-sync-world.ts";
import { mockIdpWith } from "./idp.ts";
import { signedInApi, unique } from "./sign-in.ts";
import { connectDb } from "./test-env.ts";

mockIdpWith(idp);

/** Replay the cutover with a populated legacy drive and a fresh Connect index. */
const migrateDrive = async (connectionId: string) => {
  await env.CONNECT.syncBrainSources({
    connections: [],
    syncs: [],
    dropped: [],
  });
  await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM brain_sync_sequences WHERE connection_id = ? AND feed = 'drive'"
    ).bind(connectionId),
    env.DB.prepare(
      "UPDATE brain_sync_sources SET kind = 'file', place = 'own', cursor = 'delta', relist_at = 8640000000000000, relist_cursor = 'previous', lease_id = 'stale', lease_until = 8640000000000000, leaves_owed = 1, added = 1 WHERE connection_id = ? AND feed = 'drive'"
    ).bind(connectionId),
    env.DB.prepare(
      "UPDATE brain_sync_items SET place = 'own', marker = 'old-etag-and-readers' WHERE connection_id = ? AND feed = 'drive'"
    ).bind(connectionId),
    env.DB.prepare(
      "INSERT INTO brain_sync_catch_ups (connection_id, feed, place, item_id) VALUES (?, 'drive', 'own', 'memo')"
    ).bind(connectionId),
  ]);
  await cutOver("drive_sync");
  const source = await env.DB.prepare(
    "SELECT relist_at - last_success_at AS grace FROM brain_sync_sources WHERE connection_id = ? AND feed = 'drive'"
  )
    .bind(connectionId)
    .first<{ grace: number }>();
  expect(source?.grace).toBe(86_400_000);
};

describe("personal OneDrive through Microsoft Graph", () => {
  beforeEach(ownSourcesOnly);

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
      await migrateDrive(connectionId);
      const deadline = async () =>
        await env.DB.prepare(
          "SELECT relist_at FROM brain_sync_sources WHERE connection_id = ? AND feed = 'drive'"
        )
          .bind(connectionId)
          .first("relist_at");
      const atCutover = await deadline();
      await sharePointHolds(subject, {
        ...worldOf({ [driveId]: [] }, {}),
        personal,
      });
      await settle(connectionId);
      const visible = await finds(owner.userId, memo);
      await expect(deadline()).resolves.toBe(atCutover);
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
    "removes a migrated file named by a deletion after an empty initial listing",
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
      await migrateDrive(connectionId);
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
    "keeps files without eTags at cutover, shares only after revalidation and removes omitted files",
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
      await migrateDrive(connectionId);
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

  // The old marker includes the file's ACL. Its first SDK read must fetch
  // the bytes under the existing key and verify the eTag before sharing.
  // A later change of permissions can leave that eTag untouched.
  it(
    "moves OneDrive to the whole account, keeps file identity and removes a reader at the same eTag",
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
      await migrateDrive(connectionId);
      const source = await env.DB.prepare(
        "SELECT place, kind, cursor, relist_cursor, lease_id, leaves_owed, added, account, (SELECT count(*) FROM brain_sync_catch_ups WHERE connection_id = ?1) AS pending FROM brain_sync_sources WHERE connection_id = ?1 AND feed = 'drive'"
      )
        .bind(connectionId)
        .first();
      const { results: markers } = await env.DB.prepare(
        "SELECT marker FROM brain_sync_items WHERE connection_id = ? AND feed = 'drive'"
      )
        .bind(connectionId)
        .all();
      expect(markers).toStrictEqual([
        { marker: "old-etag-and-readers" },
        { marker: "old-etag-and-readers" },
      ]);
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
        source,
        after,
        shared,
        unshared,
        afterReset: await visible(),
      }).toStrictEqual({
        source: {
          place: "",
          kind: null,
          cursor: null,
          relist_cursor: null,
          lease_id: null,
          leaves_owed: 1,
          added: 0,
          account: subject,
          pending: 0,
        },
        after: before,
        shared: [true, true, false, true],
        unshared: [true, true, false, false],
        afterReset: [false, true, false, true],
      });
    }
  );
});
