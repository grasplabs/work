import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  cutOver,
  fileIn,
  heldOf,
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
  setUpTime,
  sharePointHolds,
} from "./brain-sync-world.ts";
import { mockIdpWith } from "./idp.ts";
import { signedInApi, unique } from "./sign-in.ts";

mockIdpWith(idp);
describe("personal OneDrive through Microsoft Graph", () => {
  beforeEach(ownSourcesOnly);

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
          "UPDATE brain_sync_sources SET kind = 'file', place = 'own', cursor = 'delta', relist_cursor = 'previous', lease_id = 'stale', lease_until = 8640000000000000, added = 1 WHERE connection_id = ? AND feed = 'drive'"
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
        "SELECT place, kind, cursor, relist_cursor, lease_id, added, account, (SELECT count(*) FROM brain_sync_catch_ups WHERE connection_id = ?1) AS pending FROM brain_sync_sources WHERE connection_id = ?1 AND feed = 'drive'"
      )
        .bind(connectionId)
        .first();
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
      pages.t1 = { entries: [fileIn(driveId, "report", report)], end: "t2" };
      pages.t2 = { entries: [], end: "t2" };
      await share([]);
      await runOnce(connectionId);
      expect({
        source,
        after,
        shared,
        unshared: await visible(),
      }).toStrictEqual({
        source: {
          place: "",
          kind: null,
          cursor: null,
          relist_cursor: null,
          lease_id: null,
          added: 0,
          account: subject,
          pending: 0,
        },
        after: before,
        shared: [true, true, false, true],
        unshared: [true, true, false, false],
      });
    }
  );
});
