import { minTeamShown } from "@grasp-os/shared/onboarding";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { runSync } from "../src/brain-sync.ts";
import { newTeam } from "./brain-next-leaks-harness.ts";
import { inStoreOf } from "./brain-next-out-reads.ts";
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

mockIdpWith(idp);

describe("events from a person's own OneDrive", () => {
  beforeEach(ownSourcesOnly);
  afterEach(() => {
    vi.useRealTimers();
  });

  it(
    "keeps each synced change as one event for each of the owner's teams of five or more, two teammates' identical copies apart, once however often its page is applied",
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
      // Five with both of them, and four with the owner alone.
      const [five, four] = await Promise.all([
        newTeam(owner.userId, teammate.userId, ...others),
        newTeam(owner.userId, ...others),
      ]);
      const note = markerOf();
      // Each with a copy of the same file: same ID, title, text, version.
      const box = outbox({});
      const first = await oneDrivePages(owner, box);
      const second = await oneDrivePages(teammate, box);
      const files = [file("note", `Note ${note}`, "1")];
      const pages = [first.offer(files), second.offer(files)];
      const eventsOf = async () =>
        await inStoreOf("brain", (sql) =>
          sql
            .exec<Record<string, SqlStorageValue>>(
              "SELECT team, step, system, writes, item FROM events WHERE team IN (?, ?) ORDER BY team, key",
              `team:${five}`,
              `team:${four}`
            )
            .toArray()
        );
      await run(box);
      const kept = await eventsOf();
      box.offer(...pages);
      await run(box);

      expect({
        kept: kept.map(({ team, step, system, writes }) => ({
          team,
          step,
          system,
          writes,
        })),
        itemNamed: kept.every(
          ({ item }) => typeof item === "string" && item !== "note"
        ),
        found: [
          await finds(owner.userId, note),
          await finds(teammate.userId, note),
        ],
        again: await eventsOf(),
      }).toStrictEqual({
        kept: [
          {
            team: `team:${five}`,
            step: "file.added",
            system: "microsoft",
            writes: 0,
          },
          {
            team: `team:${five}`,
            step: "file.added",
            system: "microsoft",
            writes: 0,
          },
        ],
        itemNamed: true,
        found: [true, true],
        again: kept,
      });
    }
  );

  it(
    "keeps a change as one event when the read that saved it stopped before its page's commit, and a relist of it adds none",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const others = await Promise.all(
        Array.from({ length: minTeamShown - 1 }, async () => {
          const { userId } = await signedInWithRole(idp, "user");
          return userId;
        })
      );
      const team = await newTeam(owner.userId, ...others);
      const note = markerOf();
      const { connectionId, box, offer } = await oneDrivePages(owner);
      const files = [file("note", `Note ${note}`, "1")];
      offer(files);
      const stepsKept = async () =>
        await inStoreOf("brain", (sql) =>
          sql
            .exec<{ step: string }>(
              "SELECT step FROM events WHERE team = ?",
              `team:${team}`
            )
            .toArray()
            .map(({ step }) => step)
        );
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
      const stopped = await stepsKept();
      await run(box);
      const read = await stepsKept();
      // A day on, its relist reads it again.
      later(24 * 60 * 60 * 1000);
      offer(files, [], true);
      await run(box);

      expect({
        stopped,
        read,
        relisted: await stepsKept(),
        found: await finds(owner.userId, note),
      }).toStrictEqual({
        stopped: [],
        read: ["file.added"],
        relisted: ["file.added"],
        found: true,
      });
    }
  );

  it(
    "keeps a change past a key's first version as one event when the read that saved it stopped before its commit, and takes none from another run's next page around the retry's commit, nor from a later page seeing it again",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const others = await Promise.all(
        Array.from({ length: minTeamShown - 1 }, async () => {
          const { userId } = await signedInWithRole(idp, "user");
          return userId;
        })
      );
      const team = await newTeam(owner.userId, ...others);
      const marks = {
        x: markerOf(),
        x2: markerOf(),
        y: markerOf(),
        y2: markerOf(),
      };
      const { connectionId, box, offer } = await oneDrivePages(owner);
      offer([file("x", `X ${marks.x}`, "1"), file("y", `Y ${marks.y}`, "1")]);
      const stepsKept = async () =>
        await inStoreOf("brain", (sql) =>
          sql
            .exec<{ step: string }>(
              "SELECT step FROM events WHERE team = ? ORDER BY step",
              `team:${team}`
            )
            .toArray()
            .map(({ step }) => step)
        );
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
      const retried = await stepsKept();
      // A later page names x again, as it now is.
      offer([file("x", `X ${marks.x2}`, "2")]);
      await run(box);

      expect({
        retried,
        after: await stepsKept(),
        found: [
          await finds(owner.userId, marks.x2),
          await finds(owner.userId, marks.y2),
        ],
      }).toStrictEqual({
        retried: ["file.added", "file.added", "file.changed", "file.changed"],
        after: ["file.added", "file.added", "file.changed", "file.changed"],
        found: [true, true],
      });
    }
  );
});
