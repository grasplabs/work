import type { PreviewApplied, PreviewLoad } from "@grasp-os/runtime/page";
import { appErrors } from "@grasp-os/shared/apps";
import type {
  PreviewAt,
  PreviewRefresh,
  PreviewUpdate,
} from "@grasp-os/shared/chat";
import { appIdSchema } from "@grasp-os/shared/ids";
import { pageErrors } from "@grasp-os/shared/pages";
import { platformLimits } from "@grasp-os/shared/platform-limits";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { PreviewUpdates } from "./preview-updates.ts";
import type { PreviewHealth, PreviewReset } from "./preview-updates.ts";

// The page handing the App's preview its draft's writes (preview-updates.ts):
// what can go wrong is the frame shown another App's module, a stale one,
// or one it can't load as it is; code it ran before imported again, which
// a browser doesn't evaluate twice, so Refresh would keep the newer code;
// and the person shown a broken page rather than the last version that
// worked, with a calm word that it is being fixed. Core and the frame are
// outside: what core answers is scripted, and the frame stands in for a
// browser's module map, evaluating one address once.

const app = appIdSchema.parse("a".repeat(32));
const other = appIdSchema.parse("b".repeat(32));

/** The token of the preview's modules the frame opened with, as core makes one. */
const opening = "1800000000000.opening";

/**
 * The page at `revision`, as core answers it: its module at `desk`, the
 * address of what it says, importing a component at `part`.
 */
const refreshAt = (
  revision: number,
  {
    desk = `desk-${revision}`,
    part = "part",
    bytes = 10,
    kit = ["react.js"],
    appVersion,
  }: {
    desk?: string;
    part?: string;
    bytes?: number;
    kit?: string[];
    appVersion?: number;
  } = {}
): PreviewRefresh => ({
  revision,
  entry: desk,
  modules: { [desk]: bytes, [part]: bytes },
  css: "",
  kit,
  kitOpened: kit.length,
  ...(appVersion === undefined ? {} : { appVersion }),
});

/** A version the frame is handed: its revision, entry, visit, and the modules it evaluated anew. */
interface Handed {
  revision: number;
  visit: number;
  evaluated: string[];
}

/**
 * A preview's updates over a scripted core and frame: `answers` is what
 * core answers each ask with, in turn; the frame answers `frameSays` for
 * each version it is handed, after evaluating, as a browser does, the
 * modules of it it hasn't at that address (visit and address). The frame
 * opened at `opened`, the App's latest version in place of the draft's
 * page when `fallback`, and with a newer build on its way when `behind`.
 */
const following = (
  answers: (() => Promise<PreviewUpdate>)[],
  frameSays: (handed: Handed) => PreviewApplied = () => "applied",
  { opened = refreshAt(1), fallback = false, behind = false } = {}
) => {
  const versions = new Map<string, PreviewRefresh>([[opened.entry, opened]]);
  const moduleMap = new Set(
    Object.keys(opened.modules).map((address) => `0/${address}`)
  );
  const handedOver: Handed[] = [];
  const healths: PreviewHealth[] = [];
  const moved: PreviewAt[] = [];
  const askedFor: number[] = [];
  // The App's version the frame said it shows, with each ask.
  const showing: (number | undefined)[] = [];
  // The token the frame was handed each version under.
  const tokens: string[] = [];
  // Why the frame started afresh, each time.
  const why: PreviewReset[] = [];
  const seen = {
    handed: handedOver,
    health: healths,
    moved,
    askedFor,
    showing,
    tokens,
    resets: 0,
    why,
    asked: 0,
  };
  const updates = new PreviewUpdates(
    app,
    opened,
    {
      fetch: async (revision, appVersion) => {
        seen.askedFor.push(revision);
        seen.showing.push(appVersion);
        const answer = answers[seen.asked];
        seen.asked += 1;
        if (answer === undefined) {
          throw new Error("Core was asked more than the test said.");
        }
        const update = await answer();
        if ("refresh" in update) {
          versions.set(update.refresh.entry, update.refresh);
        }
        return update;
      },
      health: (health) => {
        seen.health.push(health);
      },
      reset: (reason) => {
        seen.resets += 1;
        seen.why.push(reason);
      },
      moved: (at) => {
        seen.moved.push(at);
      },
    },
    { token: opening, fallback, behind }
  );
  const toFrame = async ({ entry, visit, token }: PreviewLoad) => {
    await Promise.resolve();
    seen.tokens.push(token);
    const version = versions.get(entry);
    if (version === undefined) {
      return "refused";
    }
    const evaluated = Object.keys(version.modules).filter(
      (address) => !moduleMap.has(`${visit}/${address}`)
    );
    for (const address of evaluated) {
      moduleMap.add(`${visit}/${address}`);
    }
    const handed = { revision: version.revision, visit, evaluated };
    seen.handed.push(handed);
    return frameSays(handed);
  };
  return { updates, seen, toFrame };
};

const answered =
  (refresh: PreviewRefresh, of = app, moduleToken = opening) =>
  async (): Promise<PreviewUpdate> =>
    await Promise.resolve({ app: of, refresh, moduleToken });

/** The revisions handed, in turn. */
const revisionsOf = (handed: Handed[]): number[] =>
  handed.map(({ revision }) => revision);

describe("a preview taking its draft's writes in the frame it has open", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("hands the frame each newer revision, loading only the modules a write changed, its calls following", async () => {
    const { updates, seen, toFrame } = following([answered(refreshAt(2))]);
    updates.follow(toFrame);
    updates.revise(2);
    await vi.waitFor(() => {
      expect(seen.moved).toStrictEqual([2]);
    });
    expect(seen.handed).toStrictEqual([
      { revision: 2, visit: 0, evaluated: ["desk-2"] },
    ]);
  });

  it("hands the frame each version under the token core answered it with, in place: a fresh one, past the first's life, a new visit", async () => {
    const { updates, seen, toFrame } = following([
      answered(refreshAt(2)),
      answered(refreshAt(3), app, "1800003600000.later"),
    ]);
    updates.follow(toFrame);
    updates.revise(2);
    await vi.waitFor(() => {
      expect(seen.moved).toStrictEqual([2]);
    });
    updates.revise(3);
    await vi.waitFor(() => {
      expect(seen.moved).toStrictEqual([2, 3]);
    });
    expect({
      handed: seen.handed,
      tokens: seen.tokens,
      resets: seen.resets,
    }).toStrictEqual({
      handed: [
        { revision: 2, visit: 0, evaluated: ["desk-2"] },
        // Every module at an address of the new token's.
        { revision: 3, visit: 1, evaluated: ["desk-3", "part"] },
      ],
      tokens: [opening, "1800003600000.later"],
      resets: 0,
    });
  });

  it("says it shows an earlier build while a newer revision is on its way, and no more once that shows, or once there is none to show", async () => {
    const building = Promise.withResolvers<PreviewUpdate>();
    const { updates, seen, toFrame } = following([
      async () => await building.promise,
      // The draft moved past it meanwhile: nothing to hand.
      async () =>
        await Promise.reject(appErrors.create("app.preview_outdated")),
    ]);
    updates.follow(toFrame);
    updates.revise(2);
    await vi.waitFor(() => {
      expect(seen.askedFor).toStrictEqual([2]);
    });
    const whileBuilding = [...seen.health];
    building.resolve({ app, refresh: refreshAt(2), moduleToken: opening });
    await vi.waitFor(() => {
      expect(seen.moved).toStrictEqual([2]);
    });
    const shown = [...seen.health];
    updates.revise(3);
    await vi.waitFor(() => {
      expect(seen.health).toHaveLength(4);
    });

    expect({ whileBuilding, shown, after: seen.health }).toStrictEqual({
      whileBuilding: ["behind"],
      shown: ["behind", "working"],
      after: ["behind", "working", "behind", "working"],
    });
  });

  it("opened behind on a build of the revision it shows, asks for that revision once more and takes the other build of it, starting afresh when that is on another release's kit", async () => {
    const { updates, seen, toFrame } = following(
      [answered(refreshAt(1, { desk: "desk-rebuilt" }))],
      undefined,
      { behind: true }
    );
    const opened = updates.health;
    updates.follow(toFrame);
    await vi.waitFor(() => {
      expect(seen.handed).toHaveLength(1);
    });
    // A release of the kit: the same App code, on a kit file of the same
    // names holding other bytes, so at another address.
    const kitReleased = following(
      [answered(refreshAt(1, { kit: ["react-released.js"] }))],
      undefined,
      { behind: true }
    );
    kitReleased.updates.follow(kitReleased.toFrame);
    await vi.waitFor(() => {
      expect(kitReleased.seen.resets).toBe(1);
    });

    expect({
      opened,
      askedFor: seen.askedFor,
      handed: seen.handed,
      health: seen.health,
      kitReleased: {
        askedFor: kitReleased.seen.askedFor,
        handed: kitReleased.seen.handed,
      },
    }).toStrictEqual({
      opened: "behind",
      askedFor: [1],
      handed: [{ revision: 1, visit: 0, evaluated: ["desk-rebuilt"] }],
      health: ["working"],
      kitReleased: { askedFor: [1], handed: [] },
    });
  });

  it("opened behind on a build of the App's version it shows, asks for another build of it naming no version shown, so core answers the build", async () => {
    const { updates, seen, toFrame } = following(
      [answered(refreshAt(1, { desk: "desk-rebuilt", appVersion: 1 }))],
      undefined,
      { opened: refreshAt(1, { appVersion: 1 }), behind: true }
    );
    updates.follow(toFrame);
    await vi.waitFor(() => {
      expect(seen.handed).toHaveLength(1);
    });
    expect({
      showing: seen.showing,
      callsAt: updates.runningAt(),
    }).toStrictEqual({
      showing: [undefined],
      callsAt: { appVersion: 1 },
    });
  });

  it("opened behind on a build core stopped at a bound, asks for it again after a pause, still behind, and takes it once it builds", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    // The jitter's draw, fixed: each pause half its ceiling.
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const startedAt = Date.now();
    const askedAt: number[] = [];
    const { updates, seen, toFrame } = following(
      [
        async () => {
          askedAt.push(Date.now() - startedAt);
          return await Promise.reject(pageErrors.create("page.build_slow"));
        },
        async () => {
          askedAt.push(Date.now() - startedAt);
          return await answered(refreshAt(1, { desk: "desk-rebuilt" }))();
        },
      ],
      undefined,
      { behind: true }
    );
    updates.follow(toFrame);
    await vi.advanceTimersByTimeAsync(999);
    const whileStopped = updates.health;
    await vi.advanceTimersByTimeAsync(1);

    expect({
      whileStopped,
      askedAt,
      handed: seen.handed,
      health: seen.health,
    }).toStrictEqual({
      whileStopped: "behind",
      // At once, then after half of 2 s.
      askedAt: [0, 1000],
      handed: [{ revision: 1, visit: 0, evaluated: ["desk-rebuilt"] }],
      health: ["working"],
    });
  });

  it("says a problem is being fixed once core keeps stopping on the build after a few asks, each after a longer pause, then asks nothing more until the draft's next write", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const startedAt = Date.now();
    const askedAt: number[] = [];
    const stopped = async (): Promise<PreviewUpdate> => {
      askedAt.push(Date.now() - startedAt);
      return await Promise.reject(pageErrors.create("page.build_slow"));
    };
    const { updates, seen, toFrame } = following(
      [stopped, stopped, stopped, stopped, answered(refreshAt(2))],
      undefined,
      { behind: true }
    );
    updates.follow(toFrame);
    const said: PreviewHealth[] = [];
    for (let at = 0; at < 60_000; at += 500) {
      said.push(updates.health);
      // oxlint-disable-next-line no-await-in-loop -- one step of the clock after the other
      await vi.advanceTimersByTimeAsync(500);
    }
    const asks = seen.asked;
    updates.revise(2);
    await vi.advanceTimersByTimeAsync(0);

    expect({
      // Never nothing: behind while it asks again, then being fixed.
      said: [...new Set(said)],
      askedAt,
      asks,
      health: seen.health,
      handed: revisionsOf(seen.handed),
    }).toStrictEqual({
      said: ["behind", "fixing"],
      // At once, then after half of 2, 4 and 8 s; none in the minute after.
      askedAt: [0, 1000, 3000, 7000],
      asks: 4,
      health: ["fixing", "working"],
      handed: [2],
    });
  });

  it("asks for the revision the chat named, one at a time, then only the newest it named meanwhile", async () => {
    const slow = Promise.withResolvers<PreviewUpdate>();
    const { updates, seen, toFrame } = following([
      async () => await slow.promise,
      answered(refreshAt(5)),
    ]);
    updates.follow(toFrame);
    updates.revise(2);
    await vi.waitFor(() => {
      expect(seen.askedFor).toStrictEqual([2]);
    });
    updates.revise(3);
    updates.revise(4);
    updates.revise(5);
    slow.resolve({ app, refresh: refreshAt(2), moduleToken: opening });
    await vi.waitFor(() => {
      expect(seen.moved).toStrictEqual([2, 5]);
    });
    expect({
      askedFor: seen.askedFor,
      handed: revisionsOf(seen.handed),
    }).toStrictEqual({ askedFor: [2, 5], handed: [2, 5] });
  });

  it("never hands the frame another App's module, nor one it is past", async () => {
    const { updates, seen, toFrame } = following([
      answered(refreshAt(2), other),
      answered(refreshAt(1)),
    ]);
    updates.follow(toFrame);
    updates.revise(2);
    await vi.waitFor(() => {
      expect(seen.asked).toBe(1);
    });
    updates.revise(3);
    await vi.waitFor(() => {
      expect(seen.asked).toBe(2);
    });
    expect({ handed: seen.handed, moved: seen.moved }).toStrictEqual({
      handed: [],
      moved: [],
    });
  });

  it("evaluates code it ran before afresh, under a new visit, when a write goes back to it", async () => {
    const { updates, seen, toFrame } = following([
      answered(refreshAt(2, { desk: "desk-b" })),
      // Back to what it opened with.
      answered(refreshAt(3, { desk: "desk-1" })),
      answered(refreshAt(4, { desk: "desk-c" })),
    ]);
    updates.follow(toFrame);
    for (const revision of [2, 3, 4]) {
      updates.revise(revision);
      // oxlint-disable-next-line no-await-in-loop -- one write after another
      await vi.waitFor(() => {
        expect(seen.moved.at(-1)).toBe(revision);
      });
    }
    expect(seen.handed).toStrictEqual([
      { revision: 2, visit: 0, evaluated: ["desk-b"] },
      { revision: 3, visit: 1, evaluated: ["desk-1", "part"] },
      { revision: 4, visit: 1, evaluated: ["desk-c"] },
    ]);
  });

  it("swaps the last version that rendered back in, evaluated afresh, when a write fails to render, saying it is being fixed until a write fixes it", async () => {
    const { updates, seen, toFrame } = following(
      [
        // Doesn't build.
        async () =>
          await Promise.reject(
            pageErrors.create("page.build_failed", { reason: "x" })
          ),
        // Builds, and fails to render in the frame.
        answered(refreshAt(3)),
        answered(refreshAt(4)),
      ],
      ({ revision }) => (revision === 3 ? "broken" : "applied")
    );
    updates.follow(toFrame);
    updates.revise(2);
    await vi.waitFor(() => {
      expect(seen.health).toStrictEqual(["behind", "fixing"]);
    });
    updates.revise(3);
    await vi.waitFor(() => {
      expect(seen.handed).toHaveLength(2);
    });
    const whileBroken = { health: [...seen.health], moved: [...seen.moved] };
    updates.revise(4);
    await vi.waitFor(() => {
      expect(seen.moved).toStrictEqual([4]);
    });
    expect({
      whileBroken,
      handed: seen.handed,
      health: seen.health,
    }).toStrictEqual({
      // Behind while its first write was on its way, which didn't build.
      whileBroken: { health: ["behind", "fixing"], moved: [] },
      handed: [
        { revision: 3, visit: 0, evaluated: ["desk-3"] },
        // The version it opened with, back.
        { revision: 1, visit: 1, evaluated: ["desk-1", "part"] },
        { revision: 4, visit: 1, evaluated: ["desk-4"] },
      ],
      health: ["behind", "fixing", "working"],
    });
  });

  it("keeps the App's version shown in place of a draft that didn't build being fixed, its calls on that version's own code, until a write of the draft shows", async () => {
    // What the page's first render and mount effects call, as each
    // version is handed: the fallback swapped back in too.
    const callsWhileHanded: PreviewAt[] = [];
    const held: { updates?: PreviewUpdates } = {};
    const { updates, seen, toFrame } = following(
      [answered(refreshAt(2)), answered(refreshAt(3))],
      ({ revision }) => {
        callsWhileHanded.push(held.updates?.runningAt() ?? -1);
        return revision === 2 ? "broken" : "applied";
      },
      { opened: refreshAt(1, { appVersion: 1 }), fallback: true }
    );
    held.updates = updates;
    updates.follow(toFrame);
    const opened = { health: [...seen.health], callsAt: updates.runningAt() };
    updates.revise(2);
    await vi.waitFor(() => {
      expect(seen.handed).toHaveLength(2);
    });
    const broken = updates.runningAt();
    updates.revise(3);
    await vi.waitFor(() => {
      expect(seen.moved).toStrictEqual([3]);
    });

    expect({
      opened,
      broken,
      health: seen.health,
      callsAt: updates.runningAt(),
      callsWhileHanded,
    }).toStrictEqual({
      opened: { health: [], callsAt: { appVersion: 1 } },
      broken: { appVersion: 1 },
      health: ["working"],
      callsAt: 3,
      callsWhileHanded: [2, { appVersion: 1 }, 3],
    });
  });

  it("names the App's version it shows in its calls and asks, then the draft's revision once a write of the draft shows", async () => {
    const { updates, seen, toFrame } = following(
      [answered(refreshAt(1))],
      undefined,
      {
        opened: refreshAt(0, { appVersion: 1 }),
      }
    );
    updates.follow(toFrame);
    const opened = updates.runningAt();
    updates.revise(1);
    await vi.waitFor(() => {
      expect(seen.moved).toStrictEqual([1]);
    });

    expect({
      opened,
      showing: seen.showing,
      callsAt: updates.runningAt(),
    }).toStrictEqual({
      opened: { appVersion: 1 },
      showing: [1],
      callsAt: 1,
    });
  });

  it("starts afresh when core says another version of the App is the one to show, takes nothing when it says the one shown is, and asks nothing over the draft's own changes", async () => {
    const drafted = following([]);
    drafted.updates.follow(drafted.toFrame);
    drafted.updates.again();
    const same = following(
      [async () => await Promise.resolve({ app, unchanged: true as const })],
      undefined,
      { opened: refreshAt(1, { appVersion: 1 }) }
    );
    same.updates.follow(same.toFrame);
    same.updates.again();
    await vi.waitFor(() => {
      expect(same.seen.asked).toBe(1);
    });
    const another = following(
      [async () => await Promise.resolve({ app, restart: true as const })],
      undefined,
      { opened: refreshAt(1, { appVersion: 1 }) }
    );
    another.updates.follow(another.toFrame);
    another.updates.again();
    await vi.waitFor(() => {
      expect(another.seen.resets).toBe(1);
    });

    expect({
      same: { handed: same.seen.handed, resets: same.seen.resets },
      another: {
        handed: another.seen.handed,
        askedFor: another.seen.askedFor,
        showing: another.seen.showing,
      },
      drafted: drafted.seen.asked,
    }).toStrictEqual({
      same: { handed: [], resets: 0 },
      another: { handed: [], askedFor: [1], showing: [1] },
      drafted: 0,
    });
  });

  it("files what the frame reports while it tries an update under that update's revision, and the rest under the one it shows", async () => {
    const reportedAt: PreviewAt[] = [];
    const held: { updates?: PreviewUpdates } = {};
    const run = following([answered(refreshAt(2))], ({ revision }) => {
      // The frame reports the update's render error before it answers.
      reportedAt.push(held.updates?.runningAt() ?? -1);
      return revision === 2 ? "broken" : "applied";
    });
    const { updates } = run;
    held.updates = updates;
    const before = updates.runningAt();
    updates.follow(run.toFrame);
    updates.revise(2);
    await vi.waitFor(() => {
      expect(revisionsOf(run.seen.handed)).toStrictEqual([2, 1]);
    });
    // Swapped back: what the frame meets now is the version it shows.
    expect({ before, reportedAt, after: updates.runningAt() }).toStrictEqual({
      before: 1,
      reportedAt: [2, 1],
      after: 1,
    });
  });

  it.each([
    ["renders nothing", "an empty render"],
    ["logs an error without throwing", "a console.error"],
  ])(
    "keeps saying a problem is being fixed when an update that %s is applied",
    async () => {
      const held: { updates?: PreviewUpdates } = {};
      const run = following([answered(refreshAt(2))], () => {
        // The frame reports what the update ran into before it answers
        // that it shows it.
        held.updates?.problem();
        return "applied";
      });
      held.updates = run.updates;
      run.updates.follow(run.toFrame);
      run.updates.revise(2);
      await vi.waitFor(() => {
        expect(run.seen.moved).toStrictEqual([2]);
      });
      expect(run.seen.health).toStrictEqual(["behind", "fixing"]);
    }
  );

  it("says a problem the page reported is being fixed, once", () => {
    const { updates, seen } = following([]);
    updates.problem();
    updates.problem();
    expect(seen.health).toStrictEqual(["fixing"]);
  });

  it("starts the frame afresh for an update it can't load as it is", async () => {
    // On another release's kit, which the frame's import map doesn't name.
    const kitReleased = following([
      answered(refreshAt(2, { kit: ["react-released.js"] })),
    ]);
    kitReleased.updates.follow(kitReleased.toFrame);
    kitReleased.updates.revise(2);
    const tooLarge = following([
      answered(refreshAt(2, { bytes: platformLimits.previewResetBytes })),
    ]);
    tooLarge.updates.follow(tooLarge.toFrame);
    tooLarge.updates.revise(2);
    const refreshGaveUp = following([answered(refreshAt(2))], ({ revision }) =>
      revision === 2 ? "reset" : "applied"
    );
    refreshGaveUp.updates.follow(refreshGaveUp.toFrame);
    refreshGaveUp.updates.revise(2);
    await vi.waitFor(() => {
      expect(
        [kitReleased, tooLarge, refreshGaveUp].map(({ seen }) => seen.resets)
      ).toStrictEqual([1, 1, 1]);
    });
    expect(
      [kitReleased, tooLarge, refreshGaveUp].map(({ seen }) => ({
        handed: revisionsOf(seen.handed),
        why: seen.why,
      }))
    ).toStrictEqual([
      { handed: [], why: ["changed"] },
      // Past what one frame takes, which the page says.
      { handed: [], why: ["full"] },
      { handed: [2], why: ["changed"] },
    ]);
  });

  it("counts what every version a frame took evaluated toward its reset, those that failed to render and the version swapped back for each, not only those it took", async () => {
    // Each module an eighth of what one frame may evaluate.
    const bytes = platformLimits.previewResetBytes / 8;
    const revisions = Array.from({ length: 8 }, (_, at) => at + 2);
    const { updates, seen, toFrame } = following(
      revisions.map((revision) => answered(refreshAt(revision, { bytes }))),
      ({ revision }) => (revision === 1 ? "applied" : "broken"),
      { opened: refreshAt(1, { bytes }) }
    );
    updates.follow(toFrame);
    for (const revision of revisions) {
      if (seen.resets > 0) {
        break;
      }
      const before = seen.handed.length;
      updates.revise(revision);
      // Handed over and swapped back, or the frame started afresh instead.
      // oxlint-disable-next-line no-await-in-loop -- one write after another
      await vi.waitFor(() => {
        expect(
          seen.handed.length === before + 2 || seen.resets > 0
        ).toBeTruthy();
      });
    }
    // Opened on two modules; each broken write evaluates its page's
    // module, and the version swapped back, code the frame left, both of
    // its modules anew: three more a write, so the frame starts afresh
    // on the third, past eight.
    expect({
      resets: seen.resets,
      handed: seen.handed,
    }).toStrictEqual({
      resets: 1,
      handed: [
        { revision: 2, visit: 0, evaluated: ["desk-2"] },
        { revision: 1, visit: 1, evaluated: ["desk-1", "part"] },
        { revision: 3, visit: 1, evaluated: ["desk-3"] },
        { revision: 1, visit: 2, evaluated: ["desk-1", "part"] },
      ],
    });
    expect(seen.why).toStrictEqual(["full"]);
  });

  it("starts the frame afresh, saying why, once it evaluated code of as many versions as one frame takes, a version that evaluates nothing new not counted", async () => {
    const limit = platformLimits.previewResetRevisions;
    // A write of server code alone between each two: the same modules,
    // which the frame evaluated already.
    const revisions = Array.from({ length: 2 * limit + 2 }, (_, at) => at + 2);
    const { updates, seen, toFrame } = following(
      revisions.map((revision) =>
        answered(
          refreshAt(revision, {
            desk: `desk-${Math.ceil(revision / 2)}`,
          })
        )
      )
    );
    updates.follow(toFrame);
    for (const revision of revisions) {
      updates.revise(revision);
      // oxlint-disable-next-line no-await-in-loop -- one write after another
      await vi.waitFor(
        () => {
          expect(
            seen.moved.at(-1) === revision || seen.resets > 0
          ).toBeTruthy();
        },
        { interval: 1 }
      );
      if (seen.resets > 0) {
        break;
      }
    }
    // Opened on desk-1, which counts nothing; desk-2 to desk-513 each
    // evaluated once, of two writes each, desk-514 past what one frame
    // takes.
    expect({
      evaluating: seen.handed.filter(({ evaluated }) => evaluated.length > 0)
        .length,
      why: seen.why,
    }).toStrictEqual({ evaluating: limit, why: ["full"] });
  });

  it("starts the frame afresh, never sitting on a problem, when an undo to code it ran comes under a new token and doesn't evaluate", async () => {
    const { updates, seen, toFrame } = following(
      [
        answered(refreshAt(2)),
        // Back to the page it opened on, past its first token's life.
        answered(refreshAt(3, { desk: "desk-1" }), app, "1800003600000.later"),
      ],
      ({ visit }) => (visit === 0 ? "applied" : "failed")
    );
    updates.follow(toFrame);
    updates.revise(2);
    await vi.waitFor(() => {
      expect(seen.moved).toStrictEqual([2]);
    });
    updates.revise(3);
    await vi.waitFor(() => {
      expect(seen.resets).toBe(1);
    });
    expect({
      handed: seen.handed,
      why: seen.why,
      health: seen.health,
    }).toStrictEqual({
      handed: [
        { revision: 2, visit: 0, evaluated: ["desk-2"] },
        { revision: 3, visit: 1, evaluated: ["desk-1", "part"] },
      ],
      why: ["changed"],
      health: ["behind", "working", "behind"],
    });
  });

  it("keeps the frame, the problem being fixed, when code a write changed doesn't evaluate", async () => {
    const { updates, seen, toFrame } = following(
      [answered(refreshAt(2))],
      ({ revision }) => (revision === 2 ? "failed" : "applied")
    );
    updates.follow(toFrame);
    updates.revise(2);
    await vi.waitFor(() => {
      expect(seen.health).toStrictEqual(["behind", "fixing"]);
    });
    expect({ handed: seen.handed, resets: seen.resets }).toStrictEqual({
      handed: [{ revision: 2, visit: 0, evaluated: ["desk-2"] }],
      resets: 0,
    });
  });

  it("starts the frame afresh when a new token's visit doesn't evaluate, as a module no write changed may not run twice, and the browser keeps its error at the address", async () => {
    const { updates, seen, toFrame } = following(
      [answered(refreshAt(2), app, "1800003600000.later")],
      ({ visit }) => (visit === 0 ? "applied" : "failed")
    );
    updates.follow(toFrame);
    updates.revise(2);
    await vi.waitFor(() => {
      expect(seen.resets).toBe(1);
    });
    expect({
      handed: seen.handed,
      why: seen.why,
      health: seen.health,
    }).toStrictEqual({
      handed: [{ revision: 2, visit: 1, evaluated: ["desk-2", "part"] }],
      why: ["changed"],
      // Never stuck on a problem nobody can fix.
      health: ["behind"],
    });
  });
});
