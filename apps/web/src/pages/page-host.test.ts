import type { FrameCall } from "@grasp-os/runtime/page";
import type { DraftTold } from "@grasp-os/shared/drafts";
import { appIdSchema } from "@grasp-os/shared/ids";
import { pageLimits } from "@grasp-os/shared/page-limits";
import type { AppVersionPush, PageBundle } from "@grasp-os/shared/pages";
import type { PreviewBundle, PreviewRefresh } from "@grasp-os/shared/previews";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { CoreConnection } from "../core/core-connection.ts";
import { wait } from "../core/core.ts";
import type { Session } from "../core/core.ts";
import { coreStandIn } from "../testing/test-core.ts";
import type { FrameTarget } from "./page-bridge.ts";
import { appPage } from "./page-host.ts";
import type { FrameLinks, FrameLocation, PageOpening } from "./page-host.ts";
import { failureOf } from "./page-state.ts";
import type { FailureReason, PageState } from "./page-state.ts";
import { previewPage, previewTarget } from "./preview-host.ts";
import type { DraftTellings } from "./preview-host.ts";
import { tabLink } from "./tab-link.ts";
import type { FrameLink } from "./tab-link.ts";

// What the page does for a frame on the tab's connection: what is its
// alone (the App's version, its build's delivery, decisions, renewals),
// never the frame's calls, which go to the App's own address.

/** No decision answer here asks the person: none is confirmed. */
const confirmNothing = async (): Promise<boolean> =>
  await Promise.resolve(false);

/** A link confirmation the person never gives. */
const confirmNoLink = async (): Promise<boolean> =>
  await Promise.resolve(false);

/** Where in the App a frame is: at its `/`, which nothing moves. */
const atRoot: FrameLocation = {
  current: () => "/",
  moved: () => {
    // The page keeps no address here.
  },
  follow: () => {
    // The page's address never moves here.
  },
};

/** An App's pages at its `/`, holding nothing to confirm leaving. */
const noNavigation: PageOpening = {
  location: atRoot,
  leaveGuard: () => {
    // Nothing to confirm.
  },
};

/** A frame the person never acted or clicked in. */
const untouched: FrameLinks = {
  acted: () => false,
  take: () => false,
};

/** Core never refuses the build here. */
const neverRefused = (): void => {
  // Nothing to stop.
};

// Core stands in here as one connection, signed in as Ada, whose
// `pages.delivery` answers as the test says.

/**
 * The tab's connection to a stand-in core, each connection it makes
 * signed in as Ada, with what `parts` makes for it beside: the `n`th
 * connection made (from 1), and `broke`, which breaks it as a socket that
 * drops does. A frame's link on it, how many connections it made, and how
 * many times it was asked whether it still answers (`ping`).
 */
const tabAsAda = (
  parts: (n: number, broke: () => void) => Record<string, unknown>
) => {
  let pings = 0;
  let made = 0;
  const core = new CoreConnection({
    onSessionEnded: () => {
      // Nobody signs out here.
    },
    connect: () => {
      made += 1;
      let broken: ((error: unknown) => void) | undefined;
      const session = {
        whoami: async () => await Promise.resolve({ userId: "ada" }),
        ...parts(made, () => {
          broken?.(new Error("Peer closed WebSocket: 1006"));
        }),
      };
      return coreStandIn({
        authenticate: async () => await Promise.resolve(session),
        ping: async () => {
          pings += 1;
          return await Promise.resolve("pong");
        },
        onRpcBroken: (onBroken) => {
          broken = onBroken;
        },
      }).api;
    },
    watchPage: () => {
      // The page never comes back here.
    },
    // A tab in front, which connects again at once.
    clock: { now: () => Date.now(), visible: () => true },
  });
  const joined = tabLink(core, () => {
    // Never ends here.
  });
  return { ...joined, connections: () => made, pings: () => pings };
};

/** A link to core signed in as Ada, whose `pages.delivery` calls `present`. */
const linkAsAda = (
  present: () => Promise<string>,
  /** Core following the App's version for the page (`watchVersion`). */
  watchVersion: (
    app: string,
    onVersion: (push: AppVersionPush) => void
  ) => Promise<unknown> = async () =>
    await Promise.resolve({
      release: async () => {
        await Promise.resolve();
      },
    })
): FrameLink =>
  tabAsAda(() => ({
    pages: { delivery: present, watchVersion },
  })).link;

const bundle: PageBundle = {
  app: appIdSchema.parse("notes"),
  name: "Notes",
  version: 1,
  artifact: "artifact",
  frame: { address: "https://app.example", code: "code", key: "key" },
};

/** Whether `value` is one core can let go of, as a push's callback is. */
const isDisposable = (value: object): value is Disposable =>
  Symbol.dispose in value;

/** The notes App's page, running for Ada. */
const runningPage = async (
  present: () => Promise<string>,
  states: PageState[] = []
) => {
  // What core pushes the page about the App's version, once it follows it.
  const following = Promise.withResolvers<(push: AppVersionPush) => void>();
  const source = appPage(
    bundle.app,
    confirmNothing,
    confirmNoLink,
    noNavigation
  );
  const link = linkAsAda(present, async (_app, onVersion) => {
    following.resolve(onVersion);
    return await Promise.resolve({
      release: async () => {
        await Promise.resolve();
      },
    });
  });
  const cleanups: (() => void)[] = [];
  const { running } = source.connect(
    link,
    bundle,
    neverRefused,
    cleanups,
    untouched
  );
  running?.((state) => {
    states.push(state);
  });
  const pushVersion = await following.promise;
  /** Core's push of the App's version, once the page has taken it. */
  const pushed = async (push: AppVersionPush): Promise<void> => {
    pushVersion(push);
    // The page asks core about its build in a turn of its own.
    await wait(0);
  };
  return { cleanups, pushed };
};

describe("what a running page asks core for its frame", () => {
  it("answers a decision for the build the page opened, once the person confirmed it", async () => {
    const asked: unknown[][] = [];
    const tab = tabAsAda(() => ({
      pages: {
        reviewDecision: async (...args: unknown[]) => {
          asked.push(["review", ...args]);
          return await Promise.resolve({
            state: "open",
            decision: { revision: "r1" },
            response: { approved: true },
          });
        },
        confirmDecision: async (...args: unknown[]) => {
          asked.push(["confirm", ...args]);
          return await Promise.resolve({ confirmation: "c1" });
        },
        decide: async (...args: unknown[]) => {
          asked.push(["decide", ...args]);
          return await Promise.resolve("decided");
        },
      },
    }));
    const { target } = appPage(
      bundle.app,
      async () => await Promise.resolve(true),
      confirmNoLink,
      noNavigation
    ).connect(tab.link, bundle, neverRefused, [], untouched);
    const decided = await target.decide("run-1", "approve", { ok: 1 });
    tab.leave();

    const build = { artifact: "artifact", version: 1 };
    expect({ decided, asked }).toStrictEqual({
      decided: "decided",
      asked: [
        ["review", "notes", build, "run-1", "approve", { ok: 1 }],
        [
          "confirm",
          "notes",
          build,
          "run-1",
          "approve",
          "r1",
          { approved: true },
        ],
        [
          "decide",
          "notes",
          build,
          "run-1",
          "approve",
          { approved: true },
          "c1",
        ],
      ],
    });
  });

  it("asks core where to save a file only for the person's click, for the build the page opened, and passes core's refusal on in the person's words", async () => {
    const asked: unknown[][] = [];
    const tab = tabAsAda(() => ({
      pages: {
        saveFile: async (...args: unknown[]) => {
          asked.push(args);
          await Promise.resolve();
          throw Object.assign(new Error("That file isn't available."), {
            code: "file.not_found",
          });
        },
      },
    }));
    const clicks = [false, true];
    const cleanups: (() => void)[] = [];
    const { target } = appPage(
      bundle.app,
      confirmNothing,
      confirmNoLink,
      noNavigation
    ).connect(tab.link, bundle, neverRefused, cleanups, {
      acted: () => false,
      take: () => clicks.shift() ?? false,
    });
    const file = "00000000-0000-4000-8000-000000000001";
    const outcome = async (): Promise<string> => {
      try {
        await target.save?.("attachments", file, async () => {
          await Promise.resolve();
        });
        return "saved";
      } catch (error) {
        return error instanceof Error ? error.message : "refused";
      }
    };
    const unclicked = await outcome();
    const clicked = await outcome();
    for (const cleanup of cleanups) {
      cleanup();
    }
    tab.leave();

    expect({ unclicked, clicked, asked }).toStrictEqual({
      unclicked: "A file is downloaded only when you ask for it, with a click.",
      clicked: "This file no longer exists, or it isn't shared with you.",
      asked: [
        ["notes", { artifact: "artifact", version: 1 }, "attachments", file],
      ],
    });
  });

  it("holds the connection's heartbeat while a frame's call waits, and tells the frame once its connection to core dropped, until it lets go", async () => {
    const breaks: (() => void)[] = [];
    const tab = tabAsAda((_made, broke) => {
      breaks.push(broke);
      return { pages: {} };
    });
    await tab.link.session();
    const { target } = appPage(
      bundle.app,
      confirmNothing,
      confirmNoLink,
      noNavigation
    ).connect(tab.link, bundle, neverRefused, [], untouched);
    const dropped: string[] = [];
    const letGo = target.keepAlive(() => {
      dropped.push("dropped");
    });
    const pinged = tab.pings();
    // The connection the call waited on drops.
    breaks.at(-1)?.();
    const toldWhileHeld = dropped.length;
    letGo();
    await tab.link.session();
    breaks.at(-1)?.();
    tab.leave();

    expect({ pinged, toldWhileHeld, toldAfter: dropped.length }).toStrictEqual({
      // The heartbeat asks at once as it is held.
      pinged: 1,
      toldWhileHeld: 1,
      toldAfter: 1,
    });
  });
});

describe("a page core refuses to open", () => {
  // As the refusal reaches the page over the connection: its code, with
  // core's message, never a reason of the page's own.
  it.each([
    ["page.not_found", "not-found"],
    ["page.unreviewed", "unreviewed"],
    ["version.artifact_corrupt", "corrupt"],
    ["version.manifest_corrupt", "corrupt"],
    ["version.not_sealed", "not-sealed"],
    ["version.revoked", "version-revoked"],
    ["version.outdated", "outdated"],
    ["version.nothing_like_this", "unknown"],
  ])("on %s, says it failed as %s", (code, reason) => {
    expect(
      failureOf(Object.assign(new Error("Refused."), { code }))
    ).toStrictEqual(reason);
  });
});

describe("a running page whose App's version core refuses the person", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ["role.forbidden", { status: "failed", reason: "forbidden" }],
    ["app.not_found", { status: "failed", reason: "not-found" }],
    ["app.unreadable", { status: "failed", reason: "unreadable" }],
    ["permission.person_inactive", { status: "failed", reason: "forbidden" }],
    [
      "auth.principal_changed",
      { status: "failed", reason: "principal-changed" },
    ],
    ["auth.unauthenticated", { status: "signed-out" }],
  ])("on %s, ends as %o, offering no new version", async (code, ended) => {
    const states: PageState[] = [];
    const { cleanups, pushed } = await runningPage(
      async () => await Promise.resolve("open"),
      states
    );
    await pushed({ type: "refused", error: { code, message: "Refused." } });
    for (const cleanup of cleanups) {
      cleanup();
    }
    // How it ended, without what core said of it (`detail`).
    expect(
      states.map((state) =>
        state.status === "failed"
          ? { status: state.status, reason: state.reason }
          : state
      )
    ).toStrictEqual(ended === undefined ? [] : [ended]);
  });
});

describe("a running page as its App's version changes", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows a new version gone live once, and nothing for the version it runs", async () => {
    const states: PageState[] = [];
    const { cleanups, pushed } = await runningPage(
      async () => await Promise.resolve("open"),
      states
    );
    await pushed({ type: "current", version: 1, recheck: false });
    const before = [...states];
    await pushed({ type: "current", version: 2, recheck: false });
    await pushed({ type: "current", version: 3, recheck: false });
    for (const cleanup of cleanups) {
      cleanup();
    }
    expect({ before, after: states }).toStrictEqual({
      before: [],
      after: [{ status: "updated" }],
    });
  });

  it("asks core about its build when access may have dropped, and stops once it no longer gets the data", async () => {
    let delivery = "open";
    const refused: string[] = [];
    let pushVersion: ((push: AppVersionPush) => void) | undefined;
    const link = linkAsAda(
      async () => await Promise.resolve(delivery),
      async (_app, onVersion) => {
        pushVersion = onVersion;
        return await Promise.resolve({
          release: async () => {
            await Promise.resolve();
          },
        });
      }
    );
    const cleanups: (() => void)[] = [];
    const { running } = appPage(
      bundle.app,
      confirmNothing,
      confirmNoLink,
      noNavigation
    ).connect(
      link,
      bundle,
      (reason) => {
        refused.push(reason);
      },
      cleanups,
      untouched
    );
    running?.(() => {
      // Only core's refusal of the build matters here.
    });
    await vi.waitFor(() => {
      expect(pushVersion).toBeDefined();
    });
    pushVersion?.({ type: "current", version: 1, recheck: false });
    delivery = "revoked";
    await wait(0);
    const unasked = [...refused];
    pushVersion?.({ type: "current", version: 1, recheck: true });
    await vi.waitFor(() => {
      expect(refused).toStrictEqual(["revoked"]);
    });
    for (const cleanup of cleanups) {
      cleanup();
    }
    expect(unasked).toStrictEqual([]);
  });

  it("asks core about its build again once its connection is back, when every ask before failed, and stops once it no longer gets the data", async () => {
    vi.useFakeTimers();
    // Core can't answer until the connection is back, then says the build
    // gets no data.
    let back = false;
    let asked = 0;
    const refused: string[] = [];
    const subscriptions: ((push: AppVersionPush) => void)[] = [];
    const link = linkAsAda(
      async () => {
        asked += 1;
        await Promise.resolve();
        if (!back) {
          throw new Error("Peer closed WebSocket: 1006");
        }
        return "revoked";
      },
      async (_app, onVersion) => {
        subscriptions.push(onVersion);
        return await Promise.resolve({
          release: async () => {
            await Promise.resolve();
          },
        });
      }
    );
    const cleanups: (() => void)[] = [];
    const { running } = appPage(
      bundle.app,
      confirmNothing,
      confirmNoLink,
      noNavigation
    ).connect(
      link,
      bundle,
      (reason) => {
        refused.push(reason);
      },
      cleanups,
      untouched
    );
    running?.(() => {
      // Only core's refusal of the build matters here.
    });
    await vi.advanceTimersByTimeAsync(0);
    // Access may have dropped; core can't answer, ask after ask, and the
    // page stops asking for now.
    subscriptions[0]?.({ type: "current", version: 1, recheck: true });
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    const failedAsks = asked;
    // The connection is back: core lets go of the subscription it held,
    // the page follows the App again, and core pushes the version, with
    // nothing said of access.
    back = true;
    const [first] = subscriptions;
    if (first !== undefined && isDisposable(first)) {
      first[Symbol.dispose]();
    }
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    subscriptions[1]?.({ type: "current", version: 1, recheck: false });
    await vi.advanceTimersByTimeAsync(0);
    for (const cleanup of cleanups) {
      cleanup();
    }
    vi.useRealTimers();

    expect({ failedAsks, refused }).toStrictEqual({
      failedAsks: 6,
      refused: ["revoked"],
    });
  });

  it.each(["page.rate_limited", "page.too_many_subscriptions"])(
    "follows the App again once core's wait for %s is over, never dropping it",
    async (code) => {
      vi.useFakeTimers();
      let asked = 0;
      const link = linkAsAda(
        async () => await Promise.resolve("open"),
        async () => {
          asked += 1;
          if (asked === 1) {
            throw Object.assign(new Error("Wait."), {
              code,
              details: { retryAfterMs: 60_000 },
            });
          }
          return await Promise.resolve({
            release: async () => {
              await Promise.resolve();
            },
          });
        }
      );
      const told: AppVersionPush[] = [];
      const stop = link.followVersion("notes", (push) => {
        told.push(push);
      });
      await vi.advanceTimersByTimeAsync(59_000);
      const early = asked;
      await vi.advanceTimersByTimeAsync(2000);
      stop();
      vi.useRealTimers();
      expect({ early, later: asked, told }).toStrictEqual({
        early: 1,
        later: 2,
        told: [],
      });
    }
  );

  it("shares one subscription of the App among the frames of a tab, the last version told to one that opens later", async () => {
    let followed = 0;
    let pushVersion: ((push: AppVersionPush) => void) | undefined;
    let released = 0;
    const link = linkAsAda(
      async () => await Promise.resolve("open"),
      async (_app, onVersion) => {
        followed += 1;
        pushVersion = onVersion;
        return await Promise.resolve({
          release: async () => {
            released += 1;
            await Promise.resolve();
          },
        });
      }
    );
    const first: AppVersionPush[] = [];
    const second: AppVersionPush[] = [];
    const stopFirst = link.followVersion("notes", (push) => {
      first.push(push);
    });
    await vi.waitFor(() => {
      expect(pushVersion).toBeDefined();
    });
    pushVersion?.({ type: "current", version: 2, recheck: false });
    const stopSecond = link.followVersion("notes", (push) => {
      second.push(push);
    });
    await vi.waitFor(() => {
      expect(second).toHaveLength(1);
    });
    stopFirst();
    const afterFirst = released;
    stopSecond();
    await vi.waitFor(() => {
      expect(released).toBe(1);
    });
    expect({ followed, afterFirst, first, second }).toStrictEqual({
      followed: 1,
      afterFirst: 0,
      first: [{ type: "current", version: 2, recheck: false }],
      second: [{ type: "current", version: 2, recheck: false }],
    });
  });
});

describe("where in the App a frame is, as the page carries it", () => {
  it("hands the frame the page's address, and moves the page's address a new entry only for the person's own act in the frame", () => {
    const moved: { href: string; push: boolean }[] = [];
    const guards: boolean[] = [];
    const opening: PageOpening = {
      location: {
        current: () => "/notes/n1",
        moved: (href, push) => {
          moved.push({ href, push });
        },
        follow: () => {
          // The page's address doesn't move here.
        },
      },
      leaveGuard: (guarded) => {
        guards.push(guarded);
      },
    };
    const link = linkAsAda(async () => await Promise.resolve("open"));
    const cleanups: (() => void)[] = [];
    // The person acted in the frame once.
    let acts = 1;
    const { target } = appPage(
      bundle.app,
      confirmNothing,
      confirmNoLink,
      opening
    ).connect(link, bundle, neverRefused, cleanups, {
      acted: () => {
        acts -= 1;
        return acts >= 0;
      },
      take: () => false,
    });
    const location = target.location();
    target.navigated("/notes/n2", true);
    // No act left: the App moved on its own, in place of the entry.
    target.navigated("/notes/n3", true);
    target.navigated("/notes/n4", false);
    target.leaveGuard(true);
    for (const cleanup of cleanups) {
      cleanup();
    }
    expect({ location, moved, guards }).toStrictEqual({
      location: "/notes/n1",
      moved: [
        { href: "/notes/n2", push: true },
        { href: "/notes/n3", push: false },
        { href: "/notes/n4", push: false },
      ],
      guards: [true],
    });
  });

  it("moves the address of a draft's full page a new entry only for the person's own act in its frame, as a running page's", () => {
    const moved: { href: string; push: boolean }[] = [];
    // The person acted in the frame once.
    let acts = 1;
    const target = previewTarget(
      linkAsAda(async () => await Promise.resolve("open")),
      { ...bundle, revision: 1, pages: ["/"] },
      {
        ...atRoot,
        moved: (href, push) => {
          moved.push({ href, push });
        },
      },
      neverRefused,
      () => {
        acts -= 1;
        return acts >= 0;
      }
    );
    target.navigated("/notes/n2", true);
    // No act left: the App moved on its own, in place of the entry.
    target.navigated("/notes/n3", true);
    target.navigated("/notes/n4", false);
    expect(moved).toStrictEqual([
      { href: "/notes/n2", push: true },
      { href: "/notes/n3", push: false },
      { href: "/notes/n4", push: false },
    ]);
  });
});

/**
 * A preview's target, what it tells the page counted: each problem, each
 * call answered, and why it stopped the frame; the revision its reports
 * name as `reporting` says.
 */
const previewOver = () => {
  let problems = 0;
  let answered = 0;
  const stopped: FailureReason[] = [];
  // The revision the frame's reports are of, as its updates say.
  const reporting = { at: 1 };
  const target = previewTarget(
    linkAsAda(async () => await Promise.resolve("open")),
    { ...bundle, revision: 1, pages: ["/"] },
    atRoot,
    (reason) => {
      stopped.push(reason);
    },
    untouched.acted,
    {
      problem: () => {
        problems += 1;
      },
      called: () => {
        answered += 1;
      },
      followUpdates: () => {
        // The frame's receiver isn't handed over here.
      },
      runningAt: () => reporting.at,
    }
  );
  return {
    target,
    reporting,
    stopped,
    problems: () => problems,
    answered: () => answered,
  };
};

/** A mutation of the page's answered with `code`; null once it went through. */
const answered = (code: string | null): FrameCall => ({
  name: "notes.create",
  kind: "mutation",
  outcome: code === null ? "succeeded" : "failed",
  code,
  waiting: 0,
});

describe("a preview's frame as its draft changes", () => {
  it("counts what the page let through as a problem, but neither a library's warning nor what the App handled and logged", () => {
    const { target, problems } = previewOver();
    const named = [
      target.reported?.("warning"),
      target.reported?.("console"),
      target.reported?.("error"),
      target.reported?.("rejection"),
    ];
    expect({ named, problems: problems() }).toStrictEqual({
      named: [1, 1, 1, 1],
      problems: 2,
    });
  });

  it("names the revision the frame runs as each report arrives, the update it tries included", () => {
    const { target, reporting } = previewOver();
    // The frame is trying revision 2: its failure comes before its answer.
    reporting.at = 2;
    const update = target.reported?.("error");
    // Rolled back: what it reports now is the page shown's.
    reporting.at = 1;
    expect([update, target.reported?.("error")]).toStrictEqual([2, 1]);
  });

  it("leaves a call the draft's own code failed to what its calls say, which is over once it works, never a problem that stays", () => {
    const { target, problems } = previewOver();
    target.called?.(answered("contract.invalid_return"));
    expect(problems()).toBe(0);
  });

  it("tells the page of each call answered, which may have written the test data, never of what a query read or it reports", () => {
    const preview = previewOver();
    preview.target.called?.(answered(null));
    preview.target.called?.(answered("contract.invalid_return"));
    preview.target.called?.({ ...answered(null), kind: "query" });
    preview.target.reported?.("error");
    expect(preview.answered()).toBe(2);
  });
});

// A preview takes the builds core pushes on the draft's watch the page
// already follows (`DraftTellings`), asking core nothing for them: core
// stands in as connections signed in as Ada, answering only the open. A
// page that follows the draft again (its connection back after a drop)
// is told the latest build once more, which converges the frame without
// handing it twice.

/** The draft's pages at `revision`, as core pushes them. */
const pagesAt = (revision: number): PreviewRefresh => ({
  revision,
  entry: `desk-${revision}`,
  modules: { [`desk-${revision}`]: 10 },
  css: "",
  kit: [],
  kitOpened: 0,
  packages: {},
  pages: ["/"],
});

/** The build of the draft at `revision`, as the watch tells it. */
const builtAt = (revision: number): Required<DraftTold> => ({
  revision,
  preview: { refresh: pagesAt(revision) },
});

/** The tab's connection to core as Ada, each call it is asked recorded. */
const answeringOpens = () => {
  const asked: string[] = [];
  const tab = tabAsAda((connection) => ({
    apps: {
      preview: {
        open: async (app: string) => {
          asked.push(`open on ${connection}`);
          return await Promise.resolve({
            app,
            name: "Notes",
            artifact: "artifact",
            frame: { address: "https://app.example", code: "code", key: "key" },
            revision: 1,
            refresh: pagesAt(1),
          });
        },
      },
    },
    pages: {
      // The App's version, which the preview follows for a refusal alone.
      watchVersion: async () =>
        await Promise.resolve({
          release: async () => {
            await Promise.resolve();
          },
        }),
    },
  }));
  return { ...tab, asked };
};

/** The preview `open` opens on `link`, as a frame's start opens it. */
const openedOn = async (
  link: FrameLink,
  open: (session: Session) => Promise<PreviewBundle>
): Promise<PreviewBundle> => await link.retrying(open);

/** A preview of the notes App following `tellings`, opened on `link`, the entries its frame was handed. */
const previewFollowing = async (
  link: FrameLink,
  tellings: DraftTellings,
  onHandled?: (entry: string, target: FrameTarget) => void
) => {
  /** What the page said of its state, its calls and the build it shows, in turn. */
  const said: unknown[] = [];
  const { source, stateOf } = previewPage(
    { app: bundle.app },
    atRoot,
    ({ status }) => {
      said.push(status);
    },
    tellings,
    {
      trouble: (trouble) => {
        said.push(trouble?.code ?? "works");
      },
      shows: (at) => {
        said.push(at);
      },
    }
  );
  const opened = await openedOn(link, source.open);
  const cleanups: (() => void)[] = [];
  const { target, running } = source.connect(
    link,
    opened,
    neverRefused,
    cleanups,
    untouched
  );
  stateOf({ status: "running" });
  running?.(stateOf);
  const handed: string[] = [];
  target.followUpdates?.(async ({ entry }) => {
    handed.push(entry);
    onHandled?.(entry, target);
    return await Promise.resolve("applied");
  });
  return {
    handed,
    target,
    said,
    close: () => {
      for (const cleanup of cleanups) {
        cleanup();
      }
    },
  };
};

describe("a preview on the tab's connection", () => {
  it("opens on the connection the shell has, and takes the draft's next write as the watch pushes its build, asking core nothing for it", async () => {
    const tab = answeringOpens();
    const tellings: DraftTellings = {
      latest: 1,
      built: undefined,
      listener: undefined,
    };
    const preview = await previewFollowing(tab.link, tellings);
    tellings.listener?.({ revision: 2 });
    tellings.listener?.(builtAt(2));
    await vi.waitFor(() => {
      expect(preview.handed).toStrictEqual(["desk-2"]);
    });
    preview.close();
    tab.leave();
    expect({ asked: tab.asked, connections: tab.connections() }).toStrictEqual({
      asked: ["open on 1"],
      connections: 1,
    });
  });

  it("says a call its draft failed only until that call works, a build's own as the frame tried it included, and names the build shown only once it is", async () => {
    const tab = answeringOpens();
    const tellings: DraftTellings = {
      latest: 1,
      built: undefined,
      listener: undefined,
    };
    const fault = "contract.invalid_return";
    const preview = await previewFollowing(
      tab.link,
      tellings,
      // Revision 2's first render calls, and fails.
      (_entry, target) => {
        target.called?.(answered(fault));
      }
    );
    preview.target.called?.(answered(fault));
    preview.target.called?.(answered(null));
    const retried = [...preview.said];
    preview.said.length = 0;
    tellings.listener?.({ revision: 2 });
    const coming = [...preview.said];
    tellings.listener?.(builtAt(2));
    await vi.waitFor(() => {
      expect(preview.said).toContain(2);
    });
    preview.target.called?.(answered(null));
    preview.close();
    tab.leave();
    expect({ retried, coming, updated: preview.said }).toStrictEqual({
      retried: ["running", 1, fault, "works"],
      coming: ["behind"],
      updated: ["behind", fault, 2, "running", "works"],
    });
  });

  it("says the calls work again once they do, however often they failed and worked before, and nothing once its frame is gone", async () => {
    const tab = answeringOpens();
    const preview = await previewFollowing(tab.link, {
      latest: 1,
      built: undefined,
      listener: undefined,
    });
    vi.useFakeTimers();
    try {
      const fault = "contract.invalid_return";
      const missing: FrameCall = {
        ...answered("permission.unavailable"),
        name: "emails.top",
      };
      const { burst } = pageLimits.requests;
      /** Fails and works by turns, each a change told, until the page heeds no more at once: last, a fault. */
      const flaps = () => {
        preview.said.length = 0;
        preview.target.called?.(missing);
        for (let at = 1; at < burst; at += 1) {
          preview.target.called?.(answered(at % 2 === 1 ? fault : null));
        }
        return { told: preview.said.length, last: preview.said.at(-1) };
      };
      const works = () => {
        preview.target.called?.(answered(null));
        preview.target.called?.({
          ...missing,
          outcome: "succeeded",
          code: null,
        });
      };
      const flapped = flaps();
      works();
      const held = preview.said.length;
      await vi.advanceTimersByTimeAsync(60_000);
      const settled = preview.said.slice(held);
      flaps();
      works();
      preview.close();
      const closed = preview.said.length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect({
        flapped,
        held,
        settled,
        afterClose: preview.said.length - closed,
      }).toStrictEqual({
        flapped: { told: burst, last: fault },
        held: burst,
        settled: ["works"],
        afterClose: 0,
      });
    } finally {
      vi.useRealTimers();
      tab.leave();
    }
  });

  it("takes a build pushed while its frame opened, and once only as the page follows the draft again and is told it once more, converging on the newest", async () => {
    const tab = answeringOpens();
    // Pushed while the frame opened: the page heard it first.
    const tellings: DraftTellings = {
      latest: 2,
      built: builtAt(2),
      listener: undefined,
    };
    const preview = await previewFollowing(tab.link, tellings);
    await vi.waitFor(() => {
      expect(preview.handed).toStrictEqual(["desk-2"]);
    });
    // The connection dropped and is back: the page follows the draft
    // again and is told the latest, the same build; then a newer write's,
    // the one it missed while it was down.
    tellings.listener?.(builtAt(2));
    tellings.listener?.(builtAt(3));
    await vi.waitFor(() => {
      expect(preview.handed).toStrictEqual(["desk-2", "desk-3"]);
    });
    preview.close();
    tab.leave();
    expect(tab.asked).toStrictEqual(["open on 1"]);
  });

  it("shows the newest build pushed when it comes once the page knows a newer revision, which then doesn't build", async () => {
    const tab = answeringOpens();
    const tellings: DraftTellings = {
      latest: 1,
      built: undefined,
      listener: undefined,
    };
    const preview = await previewFollowing(tab.link, tellings);
    // The page knows of revision 3 before revision 2's build comes; then
    // revision 3 doesn't build.
    tellings.listener?.({ revision: 3 });
    tellings.listener?.(builtAt(2));
    tellings.listener?.({
      revision: 3,
      preview: { failed: "page.build_failed" },
    });
    await vi.waitFor(() => {
      expect(preview.handed).toStrictEqual(["desk-2"]);
    });
    preview.close();
    tab.leave();
  });
});

// A builder removed from the App, or the App unshared from them, sees the
// draft's code and test data no longer: the tab's subscription of the
// App's version refuses them, or core refuses the frame's next call, and
// the preview stops its frame (`runFrame` empties it), whether it follows
// the draft or shows a checkpoint read-only.

/**
 * A preview of the notes App connected on Ada's tab, following the draft
 * or (`readOnly`) a checkpoint's: why it stopped its frame, the frame's
 * target, and core's push of the App's version.
 */
const previewLosing = async (readOnly: boolean) => {
  const following = Promise.withResolvers<(push: AppVersionPush) => void>();
  const link = linkAsAda(
    async () => await Promise.resolve("open"),
    async (_app, onVersion) => {
      following.resolve(onVersion);
      return await Promise.resolve({
        release: async () => {
          await Promise.resolve();
        },
      });
    }
  );
  const { source } = previewPage(
    readOnly ? { app: bundle.app, point: 2 } : { app: bundle.app },
    atRoot,
    () => {
      // The frame's state isn't asked about here.
    },
    readOnly ? undefined : { latest: 1, built: undefined, listener: undefined }
  );
  const stopped: FailureReason[] = [];
  const cleanups: (() => void)[] = [];
  const { target } = source.connect(
    link,
    readOnly
      ? { ...bundle, revision: 1, pages: ["/"] }
      : { ...bundle, pages: undefined, revision: 1, refresh: pagesAt(1) },
    (reason) => {
      stopped.push(reason);
    },
    cleanups,
    untouched
  );
  const pushVersion = await following.promise;
  return {
    stopped,
    target,
    push: pushVersion,
    close: () => {
      for (const cleanup of cleanups) {
        cleanup();
      }
    },
  };
};

describe("a preview whose builder loses the App", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ["the draft's", false],
    ["a checkpoint's read-only", true],
  ])(
    "stops %s preview once the App's version subscription refuses them, and not for a new version",
    async (_which, readOnly) => {
      const preview = await previewLosing(readOnly);
      preview.push({ type: "current", version: 2, recheck: true });
      const before = [...preview.stopped];
      preview.push({
        type: "refused",
        error: { code: "role.forbidden", message: "Refused." },
      });
      preview.close();
      expect({ before, after: preview.stopped }).toStrictEqual({
        before: [],
        after: ["forbidden"],
      });
    }
  );

  it.each([
    ["role.forbidden", ["forbidden"]],
    ["app.unreadable", ["unreadable"]],
    ["request.forbidden", ["forbidden"]],
    ["app.not_found", ["not-found"]],
    // Renewed by the frame and asked again; an ended session is the tab's.
    ["auth.unauthenticated", []],
    ["auth.principal_changed", []],
    ["page.rate_limited", []],
  ])(
    "on a call of its frame core refused with %s, before its page ran, stops as %o",
    async (code, stopped) => {
      const preview = await previewLosing(false);
      preview.target.called?.(answered(code));
      preview.close();
      expect(preview.stopped).toStrictEqual(stopped);
    }
  );

  it("reopens an editable preview once only for the person's click, and never on a read-only preview", async () => {
    const states: PageState[] = [];
    const tab = answeringOpens();
    const { source } = previewPage(
      { app: bundle.app },
      atRoot,
      (state) => {
        states.push(state);
      },
      { latest: 1, built: undefined, listener: undefined }
    );
    const opened = await openedOn(tab.link, source.open);
    const cleanups: (() => void)[] = [];
    const clicks = [false, true, true];
    const { target } = source.connect(
      tab.link,
      opened,
      neverRefused,
      cleanups,
      {
        acted: () => false,
        take: () => clicks.shift() ?? false,
      }
    );

    // Without a click: ignored (never auto-loops).
    target.reopen?.();
    const withoutClick = [...states];
    // With a click: requests a fresh open once.
    target.reopen?.();
    const afterFirstClick = [...states];
    // A second call on the same frame does nothing.
    target.reopen?.();
    const afterSecondClick = [...states];

    for (const cleanup of cleanups) {
      cleanup();
    }
    tab.leave();

    // Read-only previews (checkpoint or version) have no reopen target.
    const readOnly = await previewLosing(true);
    const readOnlyHasReopen = readOnly.target.reopen !== undefined;
    readOnly.close();

    expect({
      withoutClick,
      afterFirstClick,
      afterSecondClick,
      readOnlyHasReopen,
    }).toStrictEqual({
      withoutClick: [],
      afterFirstClick: [{ status: "updated", why: "retried" }],
      afterSecondClick: [{ status: "updated", why: "retried" }],
      readOnlyHasReopen: false,
    });
  });
});
