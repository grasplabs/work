// @vitest-environment happy-dom
import type { InterviewProgress } from "@grasp-os/shared/interview-links";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import {
  afterEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import {
  holdInterview,
  keepNow,
  onRefusedForGood,
  onTaken,
  progressNow,
  releaseInterview,
  update,
  useSaveState,
} from "./kept.ts";
import { freshProgress, withoutLine } from "./progress.ts";

// What the interview page keeps in core (kept.ts), against core's route
// faked as `fetch`: a change made while a save is on its way is never lost
// when the page goes, whether or not that save landed.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** What the page sent core, as JSON, and whether it was kept alive. */
interface Sent {
  readonly body: Record<string, unknown>;
  readonly keepalive: boolean;
}

/** A request's JSON body, as an object. */
const bodyOf = (init: RequestInit): Record<string, unknown> => {
  const parsed: unknown = JSON.parse(
    typeof init.body === "string" ? init.body : "{}"
  );
  return typeof parsed === "object" && parsed !== null
    ? Object.fromEntries(Object.entries(parsed))
    : {};
};

/** The page a save named, by its id. */
const pageOf = (sent: Sent | undefined): unknown => {
  const page = sent?.body.page;
  return typeof page === "object" && page !== null
    ? Reflect.get(page, "id")
    : undefined;
};

/** Where saving stands, as the page reads it. */
const SaveStateProbe = () => useSaveState().state;

/** Where saving stands as the page shows it, read as the test goes. */
const saveStateShown = (): (() => string) => {
  const host = document.createElement("output");
  document.body.append(host);
  const root = createRoot(host);
  act(() => {
    root.render(createElement(SaveStateProbe));
  });
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    host.remove();
  });
  return () => host.textContent ?? "";
};

const savedBodySchema = z.object({
  version: z.number(),
  progress: z.unknown(),
  page: z.object({ id: z.string(), save: z.number() }),
});

/**
 * Core's interview route faked as `fetch`, keeping the copy as core does
 * (store.ts `goesOnFromKept`): a save goes on from the version it keeps,
 * or from what an earlier save of the same page kept, which nothing moved
 * since. Each request lands when the test says (`land`), in any order, or
 * never arrives (`lose`).
 */
const fakeCore = (version: number, progress: InterviewProgress) => {
  const core: {
    version: number;
    progress: unknown;
    page: string | null;
    save: number | null;
    savedVersion: number | null;
  } = { version, progress, page: null, save: null, savedVersion: null };
  const sent: (Sent & {
    land: (answer?: Response) => void;
    lose: () => void;
  })[] = [];
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const { promise, resolve, reject } = Promise.withResolvers<Response>();
    const body = bodyOf(init);
    sent.push({
      body,
      keepalive: init.keepalive === true,
      land: (answer) => {
        if (answer !== undefined) {
          resolve(answer);
          return;
        }
        const asked = savedBodySchema.parse(body);
        const goesOn =
          asked.version === core.version ||
          (asked.page.id === core.page &&
            core.save !== null &&
            asked.page.save > core.save &&
            core.savedVersion === core.version);
        if (!goesOn) {
          resolve(
            Response.json(
              { saved: false, version: core.version, progress: core.progress },
              { status: 409 }
            )
          );
          return;
        }
        core.version += 1;
        core.progress = asked.progress;
        core.page = asked.page.id;
        core.save = asked.page.save;
        core.savedVersion = core.version;
        resolve(Response.json({ saved: true, version: core.version }));
      },
      lose: () => {
        reject(new TypeError("Failed to fetch"));
      },
    });
    return await promise;
  });
  /** Another tab keeps its copy. */
  const otherTab = (theirs: InterviewProgress): void => {
    core.version += 1;
    core.progress = theirs;
    core.page = "another tab";
    core.save = 1;
    core.savedVersion = core.version;
  };
  return { core, sent, otherTab };
};

/** Hides the page, as a phone does when they switch apps; or shows it again. */
const shownAs = (state: DocumentVisibilityState): void => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
  document.dispatchEvent(new Event("visibilitychange"));
};

/** An interview with one line of theirs, to remove. */
const said: InterviewProgress = {
  ...freshProgress,
  person: "progress",
  told: true,
  mode: "type",
  lines: [
    { from: "stephen", text: "What starts one?" },
    { from: "person", text: "A ticket from Ria.", typed: true },
  ],
};

describe("what the interview page keeps", () => {
  afterEach(() => {
    releaseInterview();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("sends a change made while a save is on its way, as the page goes, on from that save", async () => {
    vi.useFakeTimers();
    const sent: Sent[] = [];
    // Core takes the first save, but its answer never reaches the page.
    const { promise: never } = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
      sent.push({ body: bodyOf(init), keepalive: init.keepalive === true });
      return await never;
    });
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: said,
    });

    update((now) => ({ ...now, phase: "readback" }));
    await vi.advanceTimersByTimeAsync(1000);
    // Their line removed while that save is on its way, kept at once.
    update((now) => withoutLine(now, 1));
    keepNow();
    window.dispatchEvent(new Event("pagehide"));

    const [first, last] = sent;
    expect({
      sent: sent.length,
      first: { version: first?.body.version, page: first?.body.page },
      last: {
        version: last?.body.version,
        page: last?.body.page,
        keepalive: last?.keepalive,
        removed: JSON.stringify(last?.body.progress).includes('"removed":true'),
      },
    }).toStrictEqual({
      sent: 2,
      first: { version: 3, page: { id: pageOf(first), save: 1 } },
      last: {
        version: 3,
        page: { id: pageOf(first), save: 2 },
        keepalive: true,
        removed: true,
      },
    });
  });

  it("saves at once, kept alive, when the page is hidden, before a phone can discard it", async () => {
    vi.useFakeTimers();
    const sent: Sent[] = [];
    const { promise: never } = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
      sent.push({ body: bodyOf(init), keepalive: init.keepalive === true });
      return await never;
    });
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: said,
    });
    update((now) => withoutLine(now, 1));
    const hidden = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    onTestFinished(() => {
      hidden.mockRestore();
    });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.map(({ keepalive }) => keepalive)).toStrictEqual([true]);
  });

  it("sends a change made while a save is on its way as the page is hidden, past that save", async () => {
    vi.useFakeTimers();
    const sent: Sent[] = [];
    // The first save's answer never reaches the page.
    const { promise: never } = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
      sent.push({ body: bodyOf(init), keepalive: init.keepalive === true });
      return await never;
    });
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: said,
    });
    update((now) => ({ ...now, phase: "readback" }));
    await vi.advanceTimersByTimeAsync(1000);
    // Their line removed while that save is on its way, then the tab goes to the background.
    update((now) => withoutLine(now, 1));
    const hidden = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    onTestFinished(() => {
      hidden.mockRestore();
    });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);

    const [first, last] = sent;
    expect({
      sent: sent.length,
      last: {
        page: last?.body.page,
        removed: JSON.stringify(last?.body.progress).includes('"removed":true'),
      },
    }).toStrictEqual({
      sent: 2,
      last: { page: { id: pageOf(first), save: 2 }, removed: true },
    });
  });

  it("sends what is kept alive once, though the page is hidden and then goes at once", async () => {
    vi.useFakeTimers();
    const sent: Sent[] = [];
    const { promise: never } = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
      sent.push({ body: bodyOf(init), keepalive: init.keepalive === true });
      return await never;
    });
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: said,
    });
    update((now) => ({ ...now, phase: "readback" }));
    await vi.advanceTimersByTimeAsync(1000);
    update((now) => withoutLine(now, 1));
    const hidden = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    onTestFinished(() => {
      hidden.mockRestore();
    });
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.map(({ keepalive }) => keepalive)).toStrictEqual([false, true]);
  });

  it("takes no answer while away, in whatever order they come, and saves once back as the farewell left it", async () => {
    vi.useFakeTimers();
    const { core, sent } = fakeCore(3, said);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: said,
    });
    let taken = 0;
    onTestFinished(
      onTaken(() => {
        taken += 1;
      })
    );
    update((now) => ({ ...now, phase: "readback" }));
    await vi.advanceTimersByTimeAsync(1000);
    update((now) => withoutLine(now, 1));
    // Hidden with a save on its way: one farewell, kept alive.
    shownAs("hidden");
    await vi.advanceTimersByTimeAsync(0);
    const [first, farewell] = sent;
    // The farewell lands first, then the save before it, refused.
    farewell?.land();
    first?.land();
    await vi.advanceTimersByTimeAsync(5000);
    const away = {
      sends: sent.map(({ keepalive }) => keepalive),
      taken,
      phase: progressNow().phase,
    };
    shownAs("visible");
    await vi.advanceTimersByTimeAsync(0);
    sent.at(2)?.land();
    await vi.advanceTimersByTimeAsync(0);
    expect({
      away,
      back: sent.at(2)?.body.version,
      kept: JSON.stringify(core.progress) === JSON.stringify(progressNow()),
      taken,
    }).toStrictEqual({
      away: { sends: [false, true], taken: 0, phase: "readback" },
      // From the version it knew: core takes it over its farewell.
      back: 3,
      kept: true,
      taken: 0,
    });
  });

  it("saves once back though the farewell never arrived", async () => {
    vi.useFakeTimers();
    const { core, sent } = fakeCore(3, said);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: said,
    });
    update((now) => withoutLine(now, 1));
    shownAs("hidden");
    await vi.advanceTimersByTimeAsync(0);
    sent.at(0)?.lose();
    await vi.advanceTimersByTimeAsync(0);
    shownAs("visible");
    await vi.advanceTimersByTimeAsync(0);
    sent.at(1)?.land();
    await vi.advanceTimersByTimeAsync(0);
    expect({
      sends: sent.length,
      kept: JSON.stringify(core.progress) === JSON.stringify(progressNow()),
    }).toStrictEqual({ sends: 2, kept: true });
  });

  it("takes the copy another tab kept while it was away, and never saves over it", async () => {
    vi.useFakeTimers();
    const { core, sent, otherTab } = fakeCore(3, said);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: said,
    });
    let taken = 0;
    onTestFinished(
      onTaken(() => {
        taken += 1;
      })
    );
    update((now) => withoutLine(now, 1));
    shownAs("hidden");
    await vi.advanceTimersByTimeAsync(0);
    // Another tab keeps its copy; this one's farewell arrives after, refused.
    const theirs: InterviewProgress = { ...said, phase: "steps" };
    otherTab(theirs);
    sent.at(0)?.land();
    shownAs("visible");
    await vi.advanceTimersByTimeAsync(0);
    sent.at(1)?.land();
    await vi.advanceTimersByTimeAsync(5000);
    expect({
      sends: sent.length,
      taken,
      shown: progressNow().phase,
      core: JSON.stringify(core.progress) === JSON.stringify(theirs),
    }).toStrictEqual({ sends: 2, taken: 1, shown: "steps", core: true });
  });

  it("sends nothing as it is hidden while they are to read what the interview says now", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, said);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: said,
    });
    update((now) => withoutLine(now, 1));
    await vi.advanceTimersByTimeAsync(1000);
    sent.at(0)?.land(
      Response.json(
        {
          error: "The notice changed.",
          status: 409,
          code: "interview.notice_changed",
        },
        { status: 409 }
      )
    );
    await vi.advanceTimersByTimeAsync(0);
    shownAs("hidden");
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toHaveLength(1);
  });

  it("stops when core refuses for good the save sent once back", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, said);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: said,
    });
    const stopped: string[] = [];
    onTestFinished(
      onRefusedForGood((message) => {
        stopped.push(message);
      })
    );
    update((now) => withoutLine(now, 1));
    shownAs("hidden");
    await vi.advanceTimersByTimeAsync(0);
    shownAs("visible");
    await vi.advanceTimersByTimeAsync(0);
    sent
      .at(1)
      ?.land(
        Response.json(
          { error: "This interview is closed.", status: 410 },
          { status: 410 }
        )
      );
    await vi.advanceTimersByTimeAsync(0);
    update((now) => ({ ...now, phase: "readback" }));
    await vi.advanceTimersByTimeAsync(5000);
    expect({ stopped: stopped.length, sends: sent.length }).toStrictEqual({
      stopped: 1,
      sends: 2,
    });
  });

  it("saves nothing while away, though they change something and its timer runs out, and sends only what changed as it goes", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, said);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: said,
    });
    const shown = saveStateShown();
    update((now) => withoutLine(now, 1));
    shownAs("hidden");
    await vi.advanceTimersByTimeAsync(0);
    // The conversation goes on in the hidden tab.
    update((now) => ({ ...now, phase: "readback" }));
    await vi.advanceTimersByTimeAsync(5000);
    const away = sent.length;
    // Gone: what changed since the farewell goes, once.
    window.dispatchEvent(new Event("pagehide"));
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(0);
    expect({
      away,
      shown: shown() === "retrying",
      sends: sent.map(({ keepalive }) => keepalive),
      last: JSON.stringify(sent.at(-1)?.body.progress).includes('"readback"'),
    }).toStrictEqual({
      away: 1,
      shown: false,
      sends: [true, true],
      last: true,
    });
  });

  it("sends a save too big to keep alive as a plain request as the page goes, as browsers refuse one past 64 KiB without a word", () => {
    vi.useFakeTimers();
    const sent: Sent[] = [];
    const { promise: never } = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
      sent.push({ body: bodyOf(init), keepalive: init.keepalive === true });
      return await never;
    });
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: said,
    });
    // A long interview: what was said runs past what a kept-alive request may carry.
    update((now) => ({
      ...now,
      lines: [
        ...now.lines,
        ...Array.from({ length: 200 }, () => ({
          from: "person" as const,
          text: "x".repeat(400),
          typed: true as const,
        })),
      ],
    }));
    window.dispatchEvent(new Event("pagehide"));
    expect(sent.map(({ keepalive }) => keepalive)).toStrictEqual([false]);
  });

  it("sends a change made after a save whose answer was lost, as the page goes, and its next save, on from that save", async () => {
    vi.useFakeTimers();
    const sent: Sent[] = [];
    // Core takes the first save, but its answer is lost on the way.
    let calls = 0;
    const { promise: never } = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
      sent.push({ body: bodyOf(init), keepalive: init.keepalive === true });
      calls += 1;
      if (calls === 1) {
        throw new TypeError("Failed to fetch");
      }
      return await never;
    });
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: said,
    });

    update((now) => ({ ...now, phase: "readback" }));
    await vi.advanceTimersByTimeAsync(1000);
    // Their line removed before it is tried again; then it is, and the
    // page goes while that one is on its way.
    update((now) => withoutLine(now, 1));
    await vi.advanceTimersByTimeAsync(5000);
    window.dispatchEvent(new Event("pagehide"));

    const [lost, again, closing] = sent;
    expect({
      sent: sent.length,
      again: { version: again?.body.version, page: again?.body.page },
      closing: {
        version: closing?.body.version,
        page: closing?.body.page,
        removed: JSON.stringify(closing?.body.progress).includes(
          '"removed":true'
        ),
      },
    }).toStrictEqual({
      sent: 3,
      again: { version: 3, page: { id: pageOf(lost), save: 2 } },
      closing: {
        version: 3,
        page: { id: pageOf(lost), save: 3 },
        removed: true,
      },
    });
  });

  it("goes on from the save it sent as it went, once the page is brought back from the back/forward cache", async () => {
    vi.useFakeTimers();
    const sent: Sent[] = [];
    // Nothing core answers reaches the page: the save it sends as it goes
    // lands, and the page never hears of it.
    const { promise: never } = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
      sent.push({ body: bodyOf(init), keepalive: init.keepalive === true });
      return await never;
    });
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: said,
    });

    update((now) => withoutLine(now, 1));
    window.dispatchEvent(new Event("pagehide"));
    // Back from the cache: what they change next is saved after it.
    window.dispatchEvent(new Event("pageshow"));
    update((now) => ({ ...now, phase: "readback" }));
    await vi.advanceTimersByTimeAsync(1000);

    const [went, next] = sent;
    expect({
      went: { keepalive: went?.keepalive, page: went?.body.page },
      next: { version: next?.body.version, page: next?.body.page },
    }).toStrictEqual({
      went: { keepalive: true, page: { id: pageOf(went), save: 1 } },
      next: { version: 3, page: { id: pageOf(went), save: 2 } },
    });
  });
});
