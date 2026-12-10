import { env } from "cloudflare:workers";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { overdueRelists, runSync } from "../src/brain-sync.ts";
import {
  idp,
  setUpTime,
  pollMs,
  markerOf,
  connectSampleFeed,
  mailItem,
  feedPage,
  finds,
  clockAt,
  later,
  sync,
  ownSourcesOnly,
  parkWorkerSources,
} from "./brain-sync-world.ts";
import { mockIdpWith } from "./idp.ts";
import { acmeTenant } from "./sign-in-config.ts";
import { signedInApi } from "./sign-in.ts";

mockIdpWith(idp);

/**
 * A file of the account, as a sync item, which `readers` may open at the
 * source (null: its owner alone).
 */
const fileOf = (id: string, text: string, readers: unknown = null) =>
  mailItem(id, text, { kind: "file", readers });

// Native sync (src/brain-sync.ts, GRA-1758): daily relists: a reader removed at the source, a restart, an overdue relist, and a connector that reads no names or IDs. The shared world,
// fakes and clock are in test/brain-sync-world.ts.

describe("native sync", () => {
  beforeAll(parkWorkerSources, setUpTime.timeout);
  beforeEach(ownSourcesOnly);
  afterEach(() => {
    vi.useRealTimers();
  });

  it(
    "takes away a reader removed with no change in the feed, and a file gone the same way, at the daily relist",
    setUpTime,
    async () => {
      const [owner, colleague] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      // The colleague holds the company's Microsoft tenant by their own
      // connection.
      const still = feedPage([], "80");
      await connectSampleFeed(colleague, { "": still, "80": still });
      const [quiet, vanished] = [markerOf(), markerOf()];
      const texts = {
        quiet: `Pay scales ${quiet}`,
        vanished: `Pitch ${vanished}`,
      };
      // The listing (from the start) names every file and its readers;
      // the feed after it says nothing.
      const { post } = await connectSampleFeed(owner, {
        "": feedPage(
          [
            fileOf("quiet", texts.quiet, [{ kind: "tenant", id: acmeTenant }]),
            fileOf("vanished", texts.vanished),
          ],
          "80"
        ),
        "80": still,
      });
      later(pollMs);
      await sync();
      const before = [
        await finds(colleague.userId, quiet),
        await finds(owner.userId, vanished),
      ];
      // Unshared and deleted at the source, and the feed says nothing.
      await post({
        "": feedPage([fileOf("quiet", texts.quiet)], "80"),
        "80": still,
      });
      later(pollMs);
      await sync();
      const noSignal = [
        await finds(colleague.userId, quiet),
        await finds(owner.userId, vanished),
      ];
      // A day on: the relist has read every file and its readers again.
      later(24 * 60 * 60 * 1000);
      await sync();

      expect({
        before,
        noSignal,
        relisted: [
          await finds(colleague.userId, quiet),
          await finds(owner.userId, vanished),
          await finds(owner.userId, quiet),
        ],
      }).toStrictEqual({
        before: [true, true],
        noSignal: [true, true],
        relisted: [false, false, true],
      });
    }
  );

  it(
    "finishes the daily relist after a restart in it, while changes go on applying",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const [vanished, added] = [markerOf(), markerOf()];
      const { post } = await connectSampleFeed(owner, {
        "": feedPage([fileOf("vanished", `Pitch ${vanished}`)], "100"),
        "100": feedPage([], "100"),
      });
      later(pollMs);
      await sync();
      // Deleted with no signal, which only the relist's end takes out; and
      // the relist's listing (from the start, which the feed now has no
      // page for) is lost to it once, so it starts again.
      await post({ "100": feedPage([], "100") });
      later(24 * 60 * 60 * 1000);
      await sync();
      const afterRestart = await finds(owner.userId, vanished);
      // A change arrives on the ordinary feed meanwhile, and the relist's
      // listing is there again.
      await post({
        "": feedPage([], "101"),
        "100": feedPage([fileOf("added", `Memo ${added}`)], "101"),
        "101": feedPage([], "101"),
      });
      later(pollMs);
      await sync();

      expect({
        afterRestart,
        relisted: await finds(owner.userId, vanished),
        change: await finds(owner.userId, added),
      }).toStrictEqual({ afterRestart: true, relisted: false, change: true });
    }
  );

  it(
    "finishes an overdue relist when changes alone would fill every run, and says it is overdue",
    setUpTime,
    async () => {
      const [owner, ...others] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const still = feedPage([], "110");
      for (const other of others) {
        // oxlint-disable-next-line no-await-in-loop -- one connection at a time
        await connectSampleFeed(other, { "": still, "110": still });
      }
      const vanished = markerOf();
      const { connectionId, post } = await connectSampleFeed(owner, {
        "": feedPage([fileOf("vanished", `Pitch ${vanished}`)], "110"),
        "110": still,
      });
      later(pollMs);
      await sync();
      // Deleted with no signal: only the relist's end takes it out.
      await post({ "": still, "110": still });
      // Two days on, its relist past its day.
      later(2 * 24 * 60 * 60 * 1000);
      vi.useFakeTimers({ toFake: ["Date"], now: clockAt() });
      const overdue = await overdueRelists(env);
      vi.useRealTimers();
      const warned: unknown[] = [];
      const spy = vi.spyOn(console, "warn").mockImplementation((...line) => {
        warned.push(line);
      });
      // Runs a call short of reading every source's changes (claim, read,
      // commit each, after the run's own three), a minute apart, until the
      // relist ends: far within its day.
      const sources = await env.DB.prepare(
        "SELECT count(*) AS count FROM brain_sync_sources"
      ).first<{ count: number }>();
      const left = 3 + 3 * (sources?.count ?? 0) - 1;
      let minutes = 0;
      try {
        for (; minutes < 240; minutes += 1) {
          later(pollMs);
          vi.useFakeTimers({ toFake: ["Date"], now: clockAt() });
          try {
            // oxlint-disable-next-line no-await-in-loop -- one run after another, as the clock runs them
            await runSync(env, { left });
          } finally {
            vi.useRealTimers();
          }
          // oxlint-disable-next-line no-await-in-loop -- read after each run
          if (!(await finds(owner.userId, vanished))) {
            break;
          }
        }
      } finally {
        spy.mockRestore();
      }

      expect({
        overdue: overdue > 0,
        said: JSON.stringify(warned).includes("brain.sync.relist_overdue"),
        saidOf: JSON.stringify(warned).includes(connectionId),
        relisted: await finds(owner.userId, vanished),
        withinItsDay: minutes < 240,
      }).toStrictEqual({
        overdue: true,
        said: true,
        saidOf: true,
        relisted: false,
        withinItsDay: true,
      });
    }
  );

  it(
    "after a restart, takes out what the relist no longer names",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const [kept, gone] = [markerOf(), markerOf()];
      const texts = { kept: `Contract ${kept}`, gone: `Draft ${gone}` };
      const { post } = await connectSampleFeed(owner, {
        "": feedPage(
          [fileOf("kept", texts.kept), fileOf("gone", texts.gone)],
          "40"
        ),
        "40": feedPage([], "40"),
      });
      later(pollMs);
      await sync();
      const before = [
        await finds(owner.userId, kept),
        await finds(owner.userId, gone),
      ];

      // The provider lost the cursor (410), and the file went while it was
      // lost: the listing names it nowhere, and no change says it went.
      await post({
        "": feedPage([fileOf("kept", texts.kept)], "50"),
        "50": feedPage([], "50"),
      });
      // The run that meets the lost cursor, then the one that lists again.
      later(pollMs);
      await sync();
      later(pollMs);
      await sync();

      expect({
        before,
        after: [
          await finds(owner.userId, kept),
          await finds(owner.userId, gone),
        ],
      }).toStrictEqual({ before: [true, true], after: [true, false] });
    }
  );

  it(
    "relists mail in full from a connector that reads no names or IDs: refreshes what changed past its first page, and asks nothing by ID",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const marks = {
        kept: markerOf(),
        draft: markerOf(),
        final: markerOf(),
        went: markerOf(),
      };
      const quiet = { changes: [], next: "q", more: false };
      const { world, fetchedOf } = await connectSampleFeed(owner, {
        "": quiet,
        q: quiet,
      });
      const changes: Record<string, unknown> = {
        "": feedPage(
          [
            mailItem("a/kept", `Kept ${marks.kept}`),
            mailItem("a/changed", `Draft ${marks.draft}`),
            mailItem("a/went", `Gone ${marks.went}`),
          ],
          "c1"
        ),
        c1: feedPage([], "c1"),
      };
      const set = async () => {
        await world({
          places: ["a"],
          folders: { a: { changes, ignores: true } },
        });
      };
      await set();
      later(pollMs);
      await sync();
      // The mailbox's listing now: two pages, the change on the second,
      // the message that went in neither.
      changes[""] = {
        changes: [mailItem("a/kept", `Kept ${marks.kept}`)],
        next: "p2",
        more: true,
      };
      changes.p2 = feedPage(
        [mailItem("a/changed", `Final ${marks.final}`, { version: "2" })],
        "c1"
      );
      await set();
      later(24 * 60 * 60 * 1000);
      for (let run = 0; run < 4; run += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one run after another
        await sync();
        later(pollMs);
      }

      expect({
        kept: await finds(owner.userId, marks.kept),
        draft: await finds(owner.userId, marks.draft),
        final: await finds(owner.userId, marks.final),
        went: await finds(owner.userId, marks.went),
        askedById: await fetchedOf("a"),
      }).toStrictEqual({
        kept: true,
        draft: false,
        final: true,
        went: false,
        askedById: [],
      });
    }
  );
});
