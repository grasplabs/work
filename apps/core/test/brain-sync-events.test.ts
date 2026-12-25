import { minTeamShown } from "@grasp-os/shared/onboarding";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { runSync } from "../src/brain/sync.ts";
import { newTeam } from "./brain-leaks-harness.ts";
import { inStoreOf } from "./brain-out-reads.ts";
import { appliedOf } from "./brain-sync-libraries-world.ts";
import { oneDrivePages, outbox, run } from "./brain-sync-outbox.ts";
import {
  idp,
  setUpTime,
  pollMs,
  markerOf,
  finds,
  later,
  syncOn,
  commitStatement,
  ownSourcesOnly,
} from "./brain-sync-world.ts";
import { interleaving } from "./d1-interleaving.ts";
import { mockIdpWith } from "./idp.ts";
import { signedInApi, signedInWithRole } from "./sign-in.ts";

const file = (id: string, text: string, version: string) => ({
  id,
  text,
  version,
});

const addition = {
  feed: "drive",
  added: 1,
  changed: 0,
  removed: 0,
  skipped: 0,
};
const change = { ...addition, added: 0, changed: 1 };

mockIdpWith(idp);

describe("events from a person's own OneDrive", () => {
  beforeEach(ownSourcesOnly);
  afterEach(() => {
    vi.useRealTimers();
  });

  it(
    "syncs both teammates' copies on replay without attributing the changes to either person",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const teammate = await signedInApi(idp, "user");
      const others = await Promise.all(
        Array.from({ length: minTeamShown - 2 }, async () => {
          const { userId } = await signedInWithRole(idp, "user");
          return userId;
        })
      );
      const team = await newTeam(owner.userId, teammate.userId, ...others);
      const note = markerOf();
      // Each with a copy of the same file: same ID, title, text, version.
      const box = outbox({});
      const first = await oneDrivePages(owner, box);
      const second = await oneDrivePages(teammate, box);
      const files = [file("note", `Note ${note}`, "1")];
      const pages = [first.offer(files), second.offer(files)];
      await run(box);
      box.offer(...pages);
      await run(box);

      expect({
        found: [
          await finds(owner.userId, note),
          await finds(teammate.userId, note),
        ],
        activity: await inStoreOf(
          "brain",
          (sql) =>
            sql
              .exec<{ count: number }>(
                "SELECT count(*) AS count FROM events WHERE team = ?",
                `team:${team}`
              )
              .one().count
        ),
      }).toStrictEqual({
        activity: 0,
        found: [true, true],
      });
    }
  );

  it(
    "audits a retried addition only when its page commits, once across a relist",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const note = markerOf();
      const { connectionId, box, offer } = await oneDrivePages(owner);
      const files = [file("note", `Note ${note}`, "1")];
      offer(files);
      // The first read saves the file and stops before its commit.
      later(pollMs);
      await syncOn({
        ...box.given,
        DB: interleaving(
          { pattern: commitStatement, bound: connectionId },
          async () => {
            await Promise.reject(new Error("Stopped before the commit"));
          }
        ).DB,
      });
      const stopped = await appliedOf(connectionId);
      await run(box);
      const read = await appliedOf(connectionId);
      // A day on, its relist reads it again.
      later(24 * 60 * 60 * 1000);
      offer(files, [], { listing: true });
      await run(box);

      expect({
        stopped,
        read,
        relisted: await appliedOf(connectionId),
        found: await finds(owner.userId, note),
      }).toStrictEqual({
        stopped: [],
        read: [addition],
        relisted: [addition],
        found: true,
      });
    }
  );

  it(
    "audits a retried change and a concurrent next page once each",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const marks = {
        x: markerOf(),
        x2: markerOf(),
        y: markerOf(),
        y2: markerOf(),
      };
      const { connectionId, box, offer } = await oneDrivePages(owner);
      offer([file("x", `X ${marks.x}`, "1"), file("y", `Y ${marks.y}`, "1")]);
      await run(box);
      // x changes on the next page, y on the page after it.
      offer([file("x", `X ${marks.x2}`, "2")]);
      // The first read of x's page saves its change and stops before its
      // commit.
      later(pollMs);
      await syncOn({
        ...box.given,
        DB: interleaving(
          { pattern: commitStatement, bound: connectionId },
          async () => {
            await Promise.reject(new Error("Stopped before the commit"));
          }
        ).DB,
      });
      // Its retry commits, and another run reads the next page, saving y's
      // change, as soon as that commit lets the source go.
      later(pollMs);
      await syncOn({
        ...box.given,
        DB: interleaving(
          { pattern: commitStatement, bound: connectionId },
          async () => {
            await Promise.resolve();
          },
          async () => {
            offer([file("y", `Y ${marks.y2}`, "2")]);
            await runSync(box.given);
          }
        ).DB,
      });
      const retried = await appliedOf(connectionId);
      // A later page names x again, as it now is.
      offer([file("x", `X ${marks.x2}`, "2")]);
      await run(box);

      expect({
        retried,
        after: await appliedOf(connectionId),
        found: [
          await finds(owner.userId, marks.x2),
          await finds(owner.userId, marks.y2),
        ],
      }).toStrictEqual({
        retried: [{ ...addition, added: 2 }, change, change],
        after: [{ ...addition, added: 2 }, change, change],
        found: [true, true],
      });
    }
  );
});
