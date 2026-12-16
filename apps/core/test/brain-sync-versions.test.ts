import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  fileIn,
  relisted,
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
  pollMs,
  setUpTime,
  sharePointHolds,
  syncAt,
} from "./brain-sync-world.ts";
import { mockIdpWith } from "./idp.ts";
import { signedInApi, unique } from "./sign-in.ts";
import { connectDb } from "./test-env.ts";

mockIdpWith(idp);
describe("OneDrive file versions", () => {
  beforeEach(ownSourcesOnly);

  it(
    "removes an inaccessible copy immediately and restores it on an identical listing",
    setUpTime,
    async () => {
      const [owner, reader] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      await connectMicrosoft(reader);
      const { connectionId, subject } = await connectMicrosoft(
        owner,
        "Files.Read.All"
      );
      const driveId = `b!personal-${unique()}`;
      const plan = markerOf();
      const memo = markerOf();
      const planFile = fileIn(driveId, "plan", plan);
      const files = [planFile, fileIn(driveId, "memo", memo)];
      const world = worldOf({ [driveId]: [planFile] }, { plan });
      await sharePointHolds(subject, {
        ...world,
        personal: { driveId, readers: {} },
      });
      await settle(connectionId);
      await expect(finds(owner.userId, plan)).resolves.toBeTruthy();

      // Sharing changes without an edit. Moving the plan to the shared
      // store needs a fresh read, but Graph returns 404 for its metadata.
      const personal = {
        driveId,
        readers: { plan: [String(reader.person.oid)] },
      };
      const pages = world.feeds[driveId] ?? {};
      pages.t1 = { entries: files, end: "expired" };
      await sharePointHolds(subject, {
        ...world,
        personal,
        contents: { memo },
      });
      await runOnce(connectionId);
      await expect(finds(owner.userId, plan)).resolves.toBeFalsy();
      await expect(finds(reader.userId, plan)).resolves.toBeFalsy();
      await expect(finds(owner.userId, memo)).resolves.toBeTruthy();

      // The token expires. Only the listing repeats the same record.
      await sharePointHolds(subject, {
        ...relisted(driveId, files, { plan, memo }),
        personal,
      });
      await settle(connectionId);
      await expect(finds(reader.userId, plan)).resolves.toBeTruthy();
    }
  );

  // The delta's readers may see neither a private draft Graph still serves
  // nor a later edit. Either eTag could be the one lagging the delta.
  it(
    "retries mismatched downloads, then lets the next page through and accepts the same eTag again",
    setUpTime,
    async () => {
      const [owner, reader] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      await connectMicrosoft(reader);
      const { connectionId, subject } = await connectMicrosoft(
        owner,
        "Files.Read.All"
      );
      const driveId = `b!personal-${unique()}`;
      const readers = [String(reader.person.oid)];
      const personal = { driveId, readers: { plan: readers, memo: readers } };
      const world = worldOf({ [driveId]: [] }, {});
      const publish = async () => {
        await sharePointHolds(subject, { ...world, personal });
      };
      await publish();
      // Connect timestamps the page on its own clock. Start this test's
      // clock alongside it, independent of other tests' long waits.
      let now = Date.now();
      const poll = async () => {
        await dueNow();
        now += pollMs;
        await syncAt(now);
      };
      for (let run = 0; run < 4; run += 1) {
        // oxlint-disable-next-line no-await-in-loop -- finish the initial listing before the delta
        await poll();
      }

      const draft = markerOf();
      const laterEdit = markerOf();
      const plan = markerOf();
      const memo = markerOf();
      const next = markerOf();
      const planFile = fileIn(driveId, "plan", plan, 2);
      const memoFile = fileIn(driveId, "memo", memo, 2);
      // The fake serves the last entry for each item at its metadata
      // endpoint. The delta never links to the metadata snapshot.
      const pages = world.feeds[driveId] ?? {};
      pages.t1 = { entries: [planFile, memoFile], end: "t2" };
      pages.t2 = { entries: [fileIn(driveId, "next", next)], end: "t3" };
      pages.t3 = { entries: [], end: "t3" };
      const ahead = fileIn(driveId, "memo", laterEdit, 3);
      pages.metadata = { entries: [fileIn(driveId, "plan", draft), ahead] };
      world.contents = { plan: draft, memo: laterEdit, next };
      await publish();
      await poll();
      const visible = async () => ({
        draft: await finds(reader.userId, draft),
        laterEdit: await finds(reader.userId, laterEdit),
        plan: await finds(reader.userId, plan),
        memo: await finds(reader.userId, memo),
        next: await finds(owner.userId, next),
      });
      const hidden = {
        draft: false,
        laterEdit: false,
        plan: false,
        memo: false,
        next: false,
      };
      await expect(visible()).resolves.toStrictEqual(hidden);

      // Only the plan has caught up. No further delta names it.
      const redeliver = async () => {
        await connectDb()
          .prepare(
            "UPDATE connector_events SET retry_at = 0 WHERE connection_id = ?"
          )
          .bind(connectionId)
          .run();
        await poll();
      };
      pages.metadata = { entries: [planFile, ahead] };
      world.contents.plan = plan;
      await publish();
      await redeliver();
      await expect(visible()).resolves.toStrictEqual({ ...hidden, plan: true });

      now += 31 * 60_000;
      await redeliver();
      await poll();
      await expect(visible()).resolves.toStrictEqual({
        ...hidden,
        plan: true,
        next: true,
      });

      // The memo's original delta record, down to its readers and eTag.
      pages.t3 = { entries: [memoFile], end: "t4" };
      pages.metadata = { entries: [planFile, memoFile] };
      world.contents.memo = memo;
      await publish();
      await poll();
      await expect(visible()).resolves.toStrictEqual({
        ...hidden,
        plan: true,
        next: true,
        memo: true,
      });
    }
  );
});
