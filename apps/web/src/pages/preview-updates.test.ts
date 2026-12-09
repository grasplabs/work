import type { PreviewApplied, PreviewLoad } from "@grasp-os/runtime/page";
import type { PreviewAt, PreviewRefresh } from "@grasp-os/shared/chat";
import { platformLimits } from "@grasp-os/shared/platform-limits";
import { describe, expect, it, vi } from "vite-plus/test";

import { PreviewUpdates } from "./preview-updates.ts";
import type { PreviewHealth, PreviewReset } from "./preview-updates.ts";

// The page handing the App's preview the builds core pushes of its
// draft's writes (preview-updates.ts): what can go wrong is the frame
// shown a stale build, an older push overriding a newer one, one pushed
// twice handed twice, or one it can't load as it is; code it ran before
// imported again, which a browser doesn't evaluate twice, so Refresh
// would keep the newer code; and the person shown a broken page rather
// than the last version that worked, with a calm word that it is being
// fixed. Core and the frame are outside: what core pushes is scripted,
// and the frame stands in for a browser's module map, evaluating one
// address once.

/**
 * The page at `revision`, as core pushes it: its module at `desk`, the
 * address of what it says, importing a component at `part`.
 */
const refreshAt = (
  revision: number,
  {
    desk = `desk-${revision}`,
    part = "part",
    bytes = 10,
    kit = ["react.js"],
    packages = {},
    appVersion,
  }: {
    desk?: string;
    part?: string;
    bytes?: number;
    kit?: string[];
    packages?: Record<string, string>;
    appVersion?: number;
  } = {}
): PreviewRefresh => ({
  revision,
  entry: desk,
  modules: { [desk]: bytes, [part]: bytes },
  css: "",
  kit,
  kitOpened: kit.length,
  packages,
  ...(appVersion === undefined ? {} : { appVersion }),
});

/** A version the frame is handed: its revision, entry, visit, and the modules it evaluated anew. */
interface Handed {
  revision: number;
  visit: number;
  evaluated: string[];
}

/**
 * A preview's updates over a scripted frame, core's pushes made by the
 * test (`pushed`, `failed`): the frame answers `frameSays` for each
 * version it is handed, after evaluating, as a browser does, the modules
 * of it it hasn't at that address (visit and address). The frame opened
 * at `opened`, the App's latest version in place of the draft's page when
 * `fallback`, and with a newer build on its way when `behind`.
 */
const following = (
  frameSays: (
    handed: Handed
  ) => PreviewApplied | Promise<PreviewApplied> = () => "applied",
  { opened = refreshAt(1), fallback = false, behind = false } = {}
) => {
  const versions = new Map<string, PreviewRefresh>([[opened.entry, opened]]);
  const moduleMap = new Set(
    Object.keys(opened.modules).map((address) => `0/${address}`)
  );
  const handed: Handed[] = [];
  const health: PreviewHealth[] = [];
  const moved: PreviewAt[] = [];
  // Why the frame started afresh, each time.
  const why: PreviewReset[] = [];
  const seen = { handed, health, moved, why, resets: 0 };
  const updates = new PreviewUpdates(
    opened,
    {
      health: (said) => {
        seen.health.push(said);
      },
      reset: (reason) => {
        seen.resets += 1;
        seen.why.push(reason);
      },
      moved: (at) => {
        seen.moved.push(at);
      },
    },
    { fallback, behind }
  );
  const toFrame = async ({
    entry,
    visit,
  }: PreviewLoad): Promise<PreviewApplied> => {
    await Promise.resolve();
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
    const took = { revision: version.revision, visit, evaluated };
    seen.handed.push(took);
    return await frameSays(took);
  };
  /** Core pushes `refresh`, the build of the draft at its revision. */
  const pushed = (refresh: PreviewRefresh): void => {
    versions.set(refresh.entry, refresh);
    updates.built(refresh.revision, { refresh });
  };
  /** Core pushes that the draft at `revision` didn't build, saying `code`. */
  const failed = (revision: number, code: string): void => {
    updates.built(revision, { failed: code });
  };
  return { updates, seen, toFrame, pushed, failed };
};

/** The revisions handed, in turn. */
const revisionsOf = (handed: Handed[]): number[] =>
  handed.map(({ revision }) => revision);

describe("a preview taking the builds core pushes of its draft's writes in the frame it has open", () => {
  it("hands the frame each newer build, loading only the modules a write changed, its calls following", async () => {
    const { updates, seen, toFrame, pushed } = following();
    updates.follow(toFrame);
    pushed(refreshAt(2));
    await vi.waitFor(() => {
      expect(seen.moved).toStrictEqual([2]);
    });
    expect(seen.handed).toStrictEqual([
      { revision: 2, visit: 0, evaluated: ["desk-2"] },
    ]);
  });

  it("takes a build pushed before the frame handed over its receiver once it does", async () => {
    const { updates, seen, toFrame, pushed } = following();
    pushed(refreshAt(2));
    updates.follow(toFrame);
    await vi.waitFor(() => {
      expect(seen.moved).toStrictEqual([2]);
    });
    expect(revisionsOf(seen.handed)).toStrictEqual([2]);
  });

  it("says it shows an earlier build while a newer revision is on its way, and no more once its build shows, or once there is none to show", async () => {
    const { updates, seen, toFrame, pushed, failed } = following();
    updates.follow(toFrame);
    updates.revise(2);
    const whileBuilding = [...seen.health];
    pushed(refreshAt(2));
    await vi.waitFor(() => {
      expect(seen.moved).toStrictEqual([2]);
    });
    const shown = [...seen.health];
    updates.revise(3);
    // No page left to show: nothing more on its way.
    failed(3, "page.not_found");

    expect({ whileBuilding, shown, after: seen.health }).toStrictEqual({
      whileBuilding: ["behind"],
      shown: ["behind", "working"],
      after: ["behind", "working", "behind", "working"],
    });
  });

  it("hands one build at a time, then only the newest pushed meanwhile, an older push never overriding a newer one", async () => {
    const rendering = Promise.withResolvers<PreviewApplied>();
    const { updates, seen, toFrame, pushed } = following(async ({ revision }) =>
      revision === 2 ? await rendering.promise : "applied"
    );
    updates.follow(toFrame);
    pushed(refreshAt(2));
    await vi.waitFor(() => {
      expect(revisionsOf(seen.handed)).toStrictEqual([2]);
    });
    pushed(refreshAt(3));
    pushed(refreshAt(5));
    // Out of order, as no push comes: older than the one waiting.
    pushed(refreshAt(4));
    rendering.resolve("applied");
    await vi.waitFor(() => {
      expect(seen.moved).toStrictEqual([2, 5]);
    });
    expect(revisionsOf(seen.handed)).toStrictEqual([2, 5]);
  });

  it("says a problem is being fixed when the newest write didn't build while the frame still loads the build before it, once that one shows", async () => {
    const rendering = Promise.withResolvers<PreviewApplied>();
    const { updates, seen, toFrame, pushed, failed } = following(
      async ({ revision }) =>
        revision === 2 ? await rendering.promise : "applied"
    );
    updates.follow(toFrame);
    pushed(refreshAt(2));
    await vi.waitFor(() => {
      expect(revisionsOf(seen.handed)).toStrictEqual([2]);
    });
    // The newest write, past the one loading, doesn't build.
    failed(3, "page.build_failed");
    rendering.resolve("applied");
    await vi.waitFor(() => {
      expect(seen.moved).toStrictEqual([2]);
    });
    expect(updates.health).toBe("fixing");
  });

  it("says a problem is being fixed when the newest write didn't build while the build before it waits for the frame, once that one shows", async () => {
    const rendering = Promise.withResolvers<PreviewApplied>();
    const { updates, seen, toFrame, pushed, failed } = following(
      async ({ revision }) =>
        revision === 2 ? await rendering.promise : "applied"
    );
    updates.follow(toFrame);
    pushed(refreshAt(2));
    await vi.waitFor(() => {
      expect(revisionsOf(seen.handed)).toStrictEqual([2]);
    });
    pushed(refreshAt(3));
    // The newest write, past the one waiting, doesn't build.
    failed(4, "page.build_failed");
    rendering.resolve("applied");
    await vi.waitFor(() => {
      expect(seen.moved).toStrictEqual([2, 3]);
    });
    expect(updates.health).toBe("fixing");
  });

  it("hands a build pushed again while the frame still loads it once, counting what it takes once", async () => {
    const rendering = Promise.withResolvers<PreviewApplied>();
    const { updates, seen, toFrame, pushed } = following(async ({ revision }) =>
      revision === 2 ? await rendering.promise : "applied"
    );
    updates.follow(toFrame);
    pushed(refreshAt(2));
    await vi.waitFor(() => {
      expect(revisionsOf(seen.handed)).toStrictEqual([2]);
    });
    // Following again, the page is told the latest: the build loading.
    pushed(refreshAt(2));
    rendering.resolve("applied");
    await vi.waitFor(() => {
      expect(seen.moved).toStrictEqual([2]);
    });
    pushed(refreshAt(3));
    await vi.waitFor(() => {
      expect(seen.moved).toStrictEqual([2, 3]);
    });
    expect(revisionsOf(seen.handed)).toStrictEqual([2, 3]);
  });

  it("hands a build pushed twice once, and none it is past, as a page told the latest again on following again", async () => {
    const { updates, seen, toFrame, pushed } = following();
    updates.follow(toFrame);
    pushed(refreshAt(3));
    await vi.waitFor(() => {
      expect(seen.moved).toStrictEqual([3]);
    });
    // Following again: the latest again, and an older one.
    pushed(refreshAt(3));
    pushed(refreshAt(2));
    updates.revise(3);
    expect({
      handed: revisionsOf(seen.handed),
      health: seen.health,
    }).toStrictEqual({ handed: [3], health: ["behind", "working"] });
  });

  it("opened behind on a build of the revision it shows, takes the other build of it pushed, starting afresh when that is on another release's kit", async () => {
    const { updates, seen, toFrame, pushed } = following(undefined, {
      behind: true,
    });
    const opened = updates.health;
    updates.follow(toFrame);
    pushed(refreshAt(1, { desk: "desk-rebuilt" }));
    await vi.waitFor(() => {
      expect(seen.handed).toHaveLength(1);
    });
    // A release of the kit: the same App code, on a kit file of the same
    // names holding other bytes, so at another address.
    const kitReleased = following(undefined, { behind: true });
    kitReleased.updates.follow(kitReleased.toFrame);
    kitReleased.pushed(refreshAt(1, { kit: ["react-released.js"] }));
    await vi.waitFor(() => {
      expect(kitReleased.seen.resets).toBe(1);
    });

    expect({
      opened,
      handed: seen.handed,
      health: seen.health,
      kitReleased: kitReleased.seen.handed,
    }).toStrictEqual({
      opened: "behind",
      handed: [{ revision: 1, visit: 0, evaluated: ["desk-rebuilt"] }],
      health: ["working"],
      kitReleased: [],
    });
  });

  it("opened behind on a build of the App's version it shows, takes another build of that version, its calls still on the version", async () => {
    const { updates, seen, toFrame, pushed } = following(undefined, {
      opened: refreshAt(1, { appVersion: 1 }),
      behind: true,
    });
    updates.follow(toFrame);
    pushed(refreshAt(1, { desk: "desk-rebuilt", appVersion: 1 }));
    await vi.waitFor(() => {
      expect(seen.handed).toHaveLength(1);
    });
    expect({
      resets: seen.resets,
      callsAt: updates.runningAt(),
    }).toStrictEqual({ resets: 0, callsAt: { appVersion: 1 } });
  });

  it("stays behind while core builds again a build it stopped at a bound, says a problem is being fixed once core pushes that it keeps stopping, and takes the next write's build", async () => {
    const { updates, seen, toFrame, pushed, failed } = following(undefined, {
      behind: true,
    });
    updates.follow(toFrame);
    const whileStopped = updates.health;
    failed(1, "page.build_slow");
    const keptStopping = updates.health;
    pushed(refreshAt(2));
    await vi.waitFor(() => {
      expect(seen.moved).toStrictEqual([2]);
    });

    expect({
      whileStopped,
      keptStopping,
      health: seen.health,
      handed: revisionsOf(seen.handed),
    }).toStrictEqual({
      whileStopped: "behind",
      keptStopping: "fixing",
      health: ["fixing", "working"],
      handed: [2],
    });
  });

  it("evaluates code it ran before afresh, under a new visit, when a write goes back to it", async () => {
    const { updates, seen, toFrame, pushed } = following();
    updates.follow(toFrame);
    const builds = [
      refreshAt(2, { desk: "desk-b" }),
      // Back to what it opened with.
      refreshAt(3, { desk: "desk-1" }),
      refreshAt(4, { desk: "desk-c" }),
    ];
    for (const build of builds) {
      pushed(build);
      // oxlint-disable-next-line no-await-in-loop -- one write after another
      await vi.waitFor(() => {
        expect(seen.moved.at(-1)).toBe(build.revision);
      });
    }
    expect(seen.handed).toStrictEqual([
      { revision: 2, visit: 0, evaluated: ["desk-b"] },
      { revision: 3, visit: 1, evaluated: ["desk-1", "part"] },
      { revision: 4, visit: 1, evaluated: ["desk-c"] },
    ]);
  });

  it("swaps the last version that rendered back in, evaluated afresh, when a write fails to render, saying it is being fixed until a write fixes it", async () => {
    const { updates, seen, toFrame, pushed, failed } = following(
      ({ revision }) => (revision === 3 ? "broken" : "applied")
    );
    updates.follow(toFrame);
    // Doesn't build.
    updates.revise(2);
    failed(2, "page.build_failed");
    // Builds, and fails to render in the frame.
    pushed(refreshAt(3));
    await vi.waitFor(() => {
      expect(seen.handed).toHaveLength(2);
    });
    const whileBroken = { health: [...seen.health], moved: [...seen.moved] };
    pushed(refreshAt(4));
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
    const { updates, seen, toFrame, pushed } = following(
      ({ revision }) => {
        callsWhileHanded.push(held.updates?.runningAt() ?? -1);
        return revision === 2 ? "broken" : "applied";
      },
      { opened: refreshAt(1, { appVersion: 1 }), fallback: true }
    );
    held.updates = updates;
    updates.follow(toFrame);
    const opened = { health: [...seen.health], callsAt: updates.runningAt() };
    pushed(refreshAt(2));
    await vi.waitFor(() => {
      expect(seen.handed).toHaveLength(2);
    });
    const broken = updates.runningAt();
    pushed(refreshAt(3));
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

  it("names the App's version it shows in its calls, then the draft's revision once a write of the draft shows", async () => {
    const { updates, seen, toFrame, pushed } = following(undefined, {
      opened: refreshAt(0, { appVersion: 1 }),
    });
    updates.follow(toFrame);
    const opened = updates.runningAt();
    pushed(refreshAt(1));
    await vi.waitFor(() => {
      expect(seen.moved).toStrictEqual([1]);
    });

    expect({ opened, callsAt: updates.runningAt() }).toStrictEqual({
      opened: { appVersion: 1 },
      callsAt: 1,
    });
  });

  it("starts afresh on a build of another version of the App than the one it shows, takes nothing of the one it shows, and swaps a version in over the draft's own changes", async () => {
    const another = following(undefined, {
      opened: refreshAt(1, { appVersion: 1 }),
    });
    another.updates.follow(another.toFrame);
    another.pushed(refreshAt(1, { desk: "desk-v2", appVersion: 2 }));
    const same = following(undefined, {
      opened: refreshAt(1, { appVersion: 1 }),
    });
    same.updates.follow(same.toFrame);
    same.pushed(refreshAt(1, { appVersion: 1 }));
    const drafted = following();
    drafted.updates.follow(drafted.toFrame);
    drafted.pushed(refreshAt(2, { desk: "desk-v2", appVersion: 2 }));
    await vi.waitFor(() => {
      expect(drafted.seen.moved).toStrictEqual([{ appVersion: 2 }]);
    });

    expect({
      another: {
        handed: another.seen.handed,
        why: another.seen.why,
      },
      same: { handed: same.seen.handed, resets: same.seen.resets },
      drafted: {
        handed: revisionsOf(drafted.seen.handed),
        resets: drafted.seen.resets,
      },
    }).toStrictEqual({
      another: { handed: [], why: ["version"] },
      same: { handed: [], resets: 0 },
      drafted: { handed: [2], resets: 0 },
    });
  });

  it("never starts afresh on a build older than the one it shows, replayed as it opened: of an earlier revision, or of an earlier version of the App at the same one", async () => {
    // Opened on version 2 of an App whose draft was never written, so its
    // revision stays at 0 as versions go live: the push of version 1's
    // build, from before, replayed.
    const replayed = following(undefined, {
      opened: refreshAt(0, { desk: "desk-v2", appVersion: 2 }),
    });
    replayed.updates.follow(replayed.toFrame);
    replayed.pushed(refreshAt(0, { desk: "desk-v1", appVersion: 1 }));
    // Opened on the draft's revision 3, showing version 2: a push of
    // version 1 at revision 2.
    const past = following(undefined, {
      opened: refreshAt(3, { appVersion: 2 }),
    });
    past.updates.follow(past.toFrame);
    past.pushed(refreshAt(2, { desk: "desk-old", appVersion: 1 }));
    // Version 3 going live under it then: the frame starts afresh on it.
    replayed.pushed(refreshAt(0, { desk: "desk-v3", appVersion: 3 }));
    await vi.waitFor(() => {
      expect(replayed.seen.resets).toBe(1);
    });

    expect({
      replayed: { handed: replayed.seen.handed, why: replayed.seen.why },
      past: {
        handed: past.seen.handed,
        resets: past.seen.resets,
        health: past.seen.health,
      },
    }).toStrictEqual({
      replayed: { handed: [], why: ["version"] },
      past: { handed: [], resets: 0, health: [] },
    });
  });

  it("files what the frame reports while it tries a build under that build's revision, and the rest under the one it shows", async () => {
    const reportedAt: PreviewAt[] = [];
    const held: { updates?: PreviewUpdates } = {};
    const run = following(({ revision }) => {
      // The frame reports the build's render error before it answers.
      reportedAt.push(held.updates?.runningAt() ?? -1);
      return revision === 2 ? "broken" : "applied";
    });
    const { updates } = run;
    held.updates = updates;
    const before = updates.runningAt();
    updates.follow(run.toFrame);
    run.pushed(refreshAt(2));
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
    "keeps saying a problem is being fixed when a build that %s is applied",
    async () => {
      const held: { updates?: PreviewUpdates } = {};
      const run = following(() => {
        // The frame reports what the build ran into before it answers
        // that it shows it.
        held.updates?.problem();
        return "applied";
      });
      held.updates = run.updates;
      run.updates.follow(run.toFrame);
      run.updates.revise(2);
      run.pushed(refreshAt(2));
      await vi.waitFor(() => {
        expect(run.seen.moved).toStrictEqual([2]);
      });
      expect(run.seen.health).toStrictEqual(["behind", "fixing"]);
    }
  );

  it("says a problem the page reported is being fixed, once", () => {
    const { updates, seen } = following();
    updates.problem();
    updates.problem();
    expect(seen.health).toStrictEqual(["fixing"]);
  });

  it("starts the frame afresh for a build it can't load as it is", async () => {
    // On another release's kit, which the frame's import map doesn't name.
    const kitReleased = following();
    kitReleased.updates.follow(kitReleased.toFrame);
    kitReleased.pushed(refreshAt(2, { kit: ["react-released.js"] }));
    const tooLarge = following();
    tooLarge.updates.follow(tooLarge.toFrame);
    tooLarge.pushed(refreshAt(2, { bytes: platformLimits.previewResetBytes }));
    const refreshGaveUp = following(({ revision }) =>
      revision === 2 ? "reset" : "applied"
    );
    refreshGaveUp.updates.follow(refreshGaveUp.toFrame);
    refreshGaveUp.pushed(refreshAt(2));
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
      { handed: [], why: ["kit"] },
      // Past what one frame takes, which the page says.
      { handed: [], why: ["full"] },
      { handed: [2], why: ["frame"] },
    ]);
  });

  it("starts the frame afresh for a build loading a file of the App's packages its import map names no integrity for, or another, never loading it unchecked", async () => {
    const charts = { chart: "a".repeat(64) };
    const opened = refreshAt(1, { packages: charts });
    // Packages approved since it opened: a file its map doesn't name.
    const approved = following(undefined, { opened });
    approved.updates.follow(approved.toFrame);
    approved.pushed(
      refreshAt(2, { packages: { ...charts, dates: "b".repeat(64) } })
    );
    // The same address, other bytes than its map names.
    const changed = following(undefined, { opened });
    changed.updates.follow(changed.toFrame);
    changed.pushed(refreshAt(2, { packages: { chart: "c".repeat(64) } }));
    // The files it opened with, or fewer: taken through Refresh.
    const same = following(undefined, { opened });
    same.updates.follow(same.toFrame);
    same.pushed(refreshAt(2, { packages: charts }));
    same.pushed(refreshAt(3));
    await vi.waitFor(() => {
      expect(
        [approved, changed, same].map(({ seen }) => [
          seen.resets,
          seen.handed.length,
        ])
      ).toStrictEqual([
        [1, 0],
        [1, 0],
        [0, 2],
      ]);
    });
    expect(
      [approved, changed, same].map(({ seen }) => ({
        handed: revisionsOf(seen.handed),
        why: seen.why,
      }))
    ).toStrictEqual([
      { handed: [], why: ["packages"] },
      { handed: [], why: ["packages"] },
      { handed: [2, 3], why: [] },
    ]);
  });

  it("starts a frame afresh at once, mounted or still starting, on another build of the revision it opened on whose package files core named anew, which a failed import of one never keeps it from", async () => {
    const opened = refreshAt(1, { packages: { chart: "a".repeat(64) } });
    // Core's build again of the revision, once a file was found gone.
    const renamed = refreshAt(1, { packages: { chart: "b".repeat(64) } });
    // Its document still loading: no receiver handed over yet.
    const starting = following(undefined, { opened });
    starting.pushed(renamed);
    const running = following(undefined, { opened });
    running.updates.follow(running.toFrame);
    running.pushed(renamed);
    // The same build told again, as the page follows again: nothing.
    const replayed = following(undefined, { opened });
    replayed.updates.follow(replayed.toFrame);
    replayed.pushed(opened);
    await Promise.resolve();
    expect(
      [starting, running, replayed].map(({ seen }) => ({
        handed: revisionsOf(seen.handed),
        why: seen.why,
      }))
    ).toStrictEqual([
      { handed: [], why: ["packages"] },
      { handed: [], why: ["packages"] },
      { handed: [], why: [] },
    ]);
  });

  it("starts the frame afresh, rather than a new visit, for a write going back to code it ran that loads a file of the App's packages: no file of them ever loads at an address its import map doesn't name", async () => {
    const charts = { chart: "a".repeat(64) };
    const opened = refreshAt(1, { desk: "desk-1", packages: charts });
    const { updates, seen, toFrame, pushed } = following(undefined, {
      opened,
    });
    updates.follow(toFrame);
    pushed(refreshAt(2, { desk: "desk-b", packages: charts }));
    await vi.waitFor(() => {
      expect(seen.moved.at(-1)).toBe(2);
    });
    // Back to what it opened with: a new visit, under which its package
    // files would load at the visit's addresses.
    pushed(refreshAt(3, { desk: "desk-1", packages: charts }));
    await vi.waitFor(() => {
      expect(seen.resets).toBe(1);
    });
    expect({ handed: seen.handed, why: seen.why }).toStrictEqual({
      handed: [{ revision: 2, visit: 0, evaluated: ["desk-b"] }],
      why: ["packages"],
    });
  });

  it("counts what every version a frame took evaluated toward its reset, those that failed to render and the version swapped back for each, not only those it took", async () => {
    // Each module an eighth of what one frame may evaluate.
    const bytes = platformLimits.previewResetBytes / 8;
    const revisions = Array.from({ length: 8 }, (_, at) => at + 2);
    const { updates, seen, toFrame, pushed } = following(
      ({ revision }) => (revision === 1 ? "applied" : "broken"),
      { opened: refreshAt(1, { bytes }) }
    );
    updates.follow(toFrame);
    for (const revision of revisions) {
      if (seen.resets > 0) {
        break;
      }
      const before = seen.handed.length;
      pushed(refreshAt(revision, { bytes }));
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
    const { updates, seen, toFrame, pushed } = following();
    updates.follow(toFrame);
    for (const revision of revisions) {
      pushed(refreshAt(revision, { desk: `desk-${Math.ceil(revision / 2)}` }));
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

  it("starts the frame afresh, never sitting on a problem, when an undo to code it ran doesn't evaluate", async () => {
    const { updates, seen, toFrame, pushed } = following(({ visit }) =>
      visit === 0 ? "applied" : "failed"
    );
    updates.follow(toFrame);
    updates.revise(2);
    pushed(refreshAt(2));
    await vi.waitFor(() => {
      expect(seen.moved).toStrictEqual([2]);
    });
    // Back to the page it opened on, which it no longer runs.
    updates.revise(3);
    pushed(refreshAt(3, { desk: "desk-1" }));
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
      why: ["frame"],
      health: ["behind", "working", "behind"],
    });
  });

  it("keeps the frame, the problem being fixed, when code a write changed doesn't evaluate", async () => {
    const { updates, seen, toFrame, pushed } = following(({ revision }) =>
      revision === 2 ? "failed" : "applied"
    );
    updates.follow(toFrame);
    updates.revise(2);
    pushed(refreshAt(2));
    await vi.waitFor(() => {
      expect(seen.health).toStrictEqual(["behind", "fixing"]);
    });
    expect({ handed: seen.handed, resets: seen.resets }).toStrictEqual({
      handed: [{ revision: 2, visit: 0, evaluated: ["desk-2"] }],
      resets: 0,
    });
  });
});
