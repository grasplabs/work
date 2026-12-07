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
  approveWhenKept,
  beforeLeave,
  forgetInterview,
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
        if (body.action === "approve") {
          resolve(
            Response.json({ approved: true, receipt: "receipt", at: "now" })
          );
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

/** The same, with two facts they agreed to, to approve. */
const agreed: InterviewProgress = {
  ...said,
  phase: "readback",
  facts: [
    {
      id: "f1",
      tag: "step",
      text: "You check the ticket.",
      record: "Check the ticket.",
    },
    {
      id: "f2",
      tag: "system",
      text: "It lands in Zendesk.",
      record: "Tickets land in Zendesk.",
    },
  ],
};

/** Until the page sent `count` requests: an approval hashes its facts first, on the platform's own time. */
const sentCount = async (
  sent: readonly unknown[],
  count: number
): Promise<void> => {
  await vi.waitFor(() => {
    if (sent.length < count) {
      throw new Error(`${sent.length} of ${count} sent`);
    }
  });
};

/**
 * The browser's hashing (`crypto.subtle.digest`, what an approval hashes
 * its facts with) held until the test lets it go: then every hash it
 * holds answers at once, in the test's own time. Undone with the test's
 * spies.
 */
const hashingHeld = () => {
  const gate = Promise.withResolvers<boolean>();
  vi.spyOn(crypto.subtle, "digest").mockImplementation(async () => {
    await gate.promise;
    return new ArrayBuffer(32);
  });
  return {
    goes: async (): Promise<void> => {
      gate.resolve(true);
      await vi.advanceTimersByTimeAsync(0);
    },
  };
};

/** The browser's hashing answering at once, in the test's own time. */
const hashingAtOnce = (): void => {
  vi.spyOn(crypto.subtle, "digest").mockResolvedValue(new ArrayBuffer(32));
};

/** What the page asked core to do, in order. */
const actions = (sent: readonly Sent[]): unknown[] =>
  sent.map(({ body }) => body.action);

/** The page goes (closed, reloaded, or kept for Back), or is brought back. */
const pageHides = (): void => {
  window.dispatchEvent(new Event("pagehide"));
};
const pageShows = (): void => {
  window.dispatchEvent(new Event("pageshow"));
};

describe("what the interview page keeps", () => {
  afterEach(() => {
    releaseInterview();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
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

  it("saves at once when the page is hidden, the normal way, and takes the answer", async () => {
    vi.useFakeTimers();
    const { core, sent } = fakeCore(3, said);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: said,
    });
    const shown = saveStateShown();
    update((now) => withoutLine(now, 1));
    // Hidden before the change is due: a phone may discard it any moment.
    shownAs("hidden");
    await vi.advanceTimersByTimeAsync(0);
    sent.at(0)?.land();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect({
      sends: sent.map(({ keepalive }) => keepalive),
      kept: JSON.stringify(core.progress) === JSON.stringify(progressNow()),
      shown: shown(),
    }).toStrictEqual({ sends: [false], kept: true, shown: "saved" });
  });

  it("sends a change made while a save is on its way after that save, as the page is hidden", async () => {
    vi.useFakeTimers();
    const { core, sent } = fakeCore(3, said);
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
    shownAs("hidden");
    await vi.advanceTimersByTimeAsync(0);
    const whileOnItsWay = sent.length;
    sent.at(0)?.land();
    await vi.advanceTimersByTimeAsync(1000);
    sent.at(1)?.land();
    await vi.advanceTimersByTimeAsync(0);
    expect({
      whileOnItsWay,
      sends: sent.map(({ keepalive }) => keepalive),
      kept: JSON.stringify(core.progress) === JSON.stringify(progressNow()),
    }).toStrictEqual({ whileOnItsWay: 1, sends: [false, false], kept: true });
  });

  it("keeps saving what is said in a hidden tab, as a voice interview goes on there", async () => {
    vi.useFakeTimers();
    const { core, sent } = fakeCore(3, said);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: said,
    });
    shownAs("hidden");
    for (const phase of ["steps", "readback"] as const) {
      update((now) => ({ ...now, phase }));
      // oxlint-disable-next-line no-await-in-loop -- one line after another
      await vi.advanceTimersByTimeAsync(1000);
      sent.at(-1)?.land();
      // oxlint-disable-next-line no-await-in-loop -- one line after another
      await vi.advanceTimersByTimeAsync(0);
    }
    expect({
      sends: sent.map(({ keepalive }) => keepalive),
      kept: JSON.stringify(core.progress) === JSON.stringify(progressNow()),
    }).toStrictEqual({ sends: [false, false], kept: true });
  });

  it("sends what is kept alive once, though the page is hidden and then goes at once", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, said);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: said,
    });
    update((now) => withoutLine(now, 1));
    shownAs("hidden");
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.map(({ keepalive }) => keepalive)).toStrictEqual([false, true]);
  });

  it("sends one farewell as the page goes, then acts on no answer and saves nothing, whatever comes", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, said);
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
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(0);
    // The farewell lands first, then the save before it, refused.
    sent.at(1)?.land();
    sent.at(0)?.land();
    update((now) => ({ ...now, phase: "steps" }));
    await vi.advanceTimersByTimeAsync(5000);
    expect({
      sends: sent.map(({ keepalive }) => keepalive),
      taken,
      phase: progressNow().phase,
    }).toStrictEqual({ sends: [false, true], taken: 0, phase: "steps" });
  });

  it("saves once brought back from the back/forward cache, over the farewell core kept", async () => {
    vi.useFakeTimers();
    const { core, sent } = fakeCore(3, said);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: said,
    });
    update((now) => withoutLine(now, 1));
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(0);
    sent.at(0)?.land();
    update((now) => ({ ...now, phase: "readback" }));
    window.dispatchEvent(new Event("pageshow"));
    await vi.advanceTimersByTimeAsync(0);
    sent.at(1)?.land();
    await vi.advanceTimersByTimeAsync(0);
    expect({
      sends: sent.map(({ keepalive }) => keepalive),
      // From the version it knew: core takes it over its farewell.
      back: sent.at(1)?.body.version,
      kept: JSON.stringify(core.progress) === JSON.stringify(progressNow()),
    }).toStrictEqual({ sends: [true, false], back: 3, kept: true });
  });

  it("saves once brought back, though the farewell never arrived", async () => {
    vi.useFakeTimers();
    const { core, sent } = fakeCore(3, said);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: said,
    });
    update((now) => withoutLine(now, 1));
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(0);
    sent.at(0)?.lose();
    await vi.advanceTimersByTimeAsync(0);
    window.dispatchEvent(new Event("pageshow"));
    await vi.advanceTimersByTimeAsync(0);
    sent.at(1)?.land();
    await vi.advanceTimersByTimeAsync(0);
    expect({
      sends: sent.length,
      kept: JSON.stringify(core.progress) === JSON.stringify(progressNow()),
    }).toStrictEqual({ sends: 2, kept: true });
  });

  it("takes the copy another tab kept while it was gone, once brought back, and never saves over it", async () => {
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
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(0);
    // Another tab keeps its copy; this one's farewell arrives after, refused.
    const theirs: InterviewProgress = { ...said, phase: "steps" };
    otherTab(theirs);
    sent.at(0)?.land();
    window.dispatchEvent(new Event("pageshow"));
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

  it("sends nothing as the page goes while they are to read what the interview says now", async () => {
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
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toHaveLength(1);
  });

  it("stops when core refuses for good the save sent once brought back", async () => {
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
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(0);
    window.dispatchEvent(new Event("pageshow"));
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

  it("sends no approval for a page that went while its facts were hashed", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, agreed);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: agreed,
    });
    const hashing = hashingHeld();
    approveWhenKept();
    // Gone before the hashing ended: what waits goes in the farewell.
    pageHides();
    await hashing.goes();
    await vi.advanceTimersByTimeAsync(5000);
    expect(actions(sent)).toStrictEqual(["save"]);
  });

  it("sends no approval for an interview deleted while its facts were hashed", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, agreed);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: agreed,
    });
    const hashing = hashingHeld();
    approveWhenKept();
    forgetInterview();
    await hashing.goes();
    await vi.advanceTimersByTimeAsync(5000);
    expect(actions(sent)).toStrictEqual([]);
  });

  it("saves at once when brought back, though a save from before it went is still on its way", async () => {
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
    pageHides();
    pageShows();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.map(({ keepalive }) => keepalive)).toStrictEqual([
      false,
      true,
      false,
    ]);
  });

  it("tries a failed approval again only after its back-off, though a change came meanwhile", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, agreed);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: agreed,
    });
    hashingAtOnce();
    approveWhenKept();
    await sentCount(sent, 1);
    update((now) => ({ ...now, phase: "result" }));
    sent.at(0)?.land(new Response(null, { status: 503 }));
    await vi.advanceTimersByTimeAsync(1500);
    const beforeBackOff = sent.length;
    await vi.advanceTimersByTimeAsync(1000);
    await sentCount(sent, 2);
    expect({ beforeBackOff, after: actions(sent) }).toStrictEqual({
      beforeBackOff: 1,
      after: ["approve", "save"],
    });
  });

  it("sends nothing once the interview is let go, though a retry and a change were both waiting", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, agreed);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: agreed,
    });
    hashingAtOnce();
    approveWhenKept();
    await sentCount(sent, 1);
    update((now) => ({ ...now, phase: "result" }));
    sent.at(0)?.land(new Response(null, { status: 503 }));
    await vi.advanceTimersByTimeAsync(0);
    releaseInterview();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(actions(sent)).toStrictEqual(["approve"]);
  });

  it("approves nothing once another tab's copy took this one's place, and shows it so", async () => {
    vi.useFakeTimers();
    const { sent, otherTab } = fakeCore(3, agreed);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: agreed,
    });
    const shown = saveStateShown();
    update((now) => ({ ...now, phase: "result" }));
    hashingAtOnce();
    approveWhenKept();
    await sentCount(sent, 1);
    otherTab({ ...agreed, phase: "steps" });
    sent.at(0)?.land();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect({ actions: actions(sent), shown: shown() }).toStrictEqual({
      actions: ["save"],
      shown: "elsewhere",
    });
  });

  it("tries a failed approval again after its back-off, saying so meanwhile, and then shows it kept", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, agreed);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: agreed,
    });
    const shown = saveStateShown();
    hashingAtOnce();
    approveWhenKept();
    await sentCount(sent, 1);
    sent.at(0)?.land(new Response(null, { status: 503 }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const meanwhile = shown();
    await vi.advanceTimersByTimeAsync(2000);
    await sentCount(sent, 2);
    sent.at(1)?.land();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect({ meanwhile, actions: actions(sent), shown: shown() }).toStrictEqual(
      {
        meanwhile: "retrying",
        actions: ["approve", "approve"],
        shown: "saved",
      }
    );
  });

  it("takes no approval's answer once the page went during it, and approves again once brought back", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, agreed);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: agreed,
    });
    hashingAtOnce();
    approveWhenKept();
    await sentCount(sent, 1);
    // Gone while core is asked: the farewell goes, the approval's answer is not taken.
    pageHides();
    sent.at(0)?.land();
    sent.at(1)?.land();
    await vi.advanceTimersByTimeAsync(5000);
    const away = actions(sent);
    pageShows();
    await sentCount(sent, 3);
    sent.at(2)?.land();
    await sentCount(sent, 4);
    expect({ away, back: actions(sent).slice(2) }).toStrictEqual({
      away: ["approve", "save"],
      back: ["save", "approve"],
    });
  });

  it("saves at once as it is hidden while a retry waits, and only once", async () => {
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
    sent.at(0)?.land(new Response(null, { status: 503 }));
    await vi.advanceTimersByTimeAsync(0);
    shownAs("hidden");
    await vi.advanceTimersByTimeAsync(0);
    const atOnce = sent.length;
    sent.at(1)?.land();
    await vi.advanceTimersByTimeAsync(5000);
    expect({ atOnce, sends: sent.length }).toStrictEqual({
      atOnce: 2,
      sends: 2,
    });
  });

  it("sends one farewell as the page goes twice", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, said);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: said,
    });
    update((now) => withoutLine(now, 1));
    pageHides();
    pageHides();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toHaveLength(1);
  });

  it("sends nothing as the page goes when nothing waits, or saving stopped for good", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, said);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: said,
    });
    pageHides();
    await vi.advanceTimersByTimeAsync(0);
    const clean = sent.length;
    pageShows();
    update((now) => withoutLine(now, 1));
    await vi.advanceTimersByTimeAsync(1000);
    sent
      .at(0)
      ?.land(
        Response.json(
          { error: "This interview is closed.", status: 410 },
          { status: 410 }
        )
      );
    await vi.advanceTimersByTimeAsync(0);
    update((now) => ({ ...now, phase: "readback" }));
    pageHides();
    await vi.advanceTimersByTimeAsync(0);
    expect({ clean, stopped: sent.length }).toStrictEqual({
      clean: 0,
      stopped: 1,
    });
  });

  it("does nothing as the page first shows", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, said);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: said,
    });
    pageShows();
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent).toHaveLength(0);
  });

  it("sends nothing as the page goes while they take part in no notice, and saves once they agree to it", async () => {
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
          error: "Not taking part.",
          status: 403,
          code: "interview.not_participating",
        },
        { status: 403 }
      )
    );
    await vi.advanceTimersByTimeAsync(0);
    pageHides();
    pageShows();
    await vi.advanceTimersByTimeAsync(5000);
    const held = sent.length;
    // They read what the interview is for, and agree again.
    update((now) => ({ ...now, told: true }));
    await vi.advanceTimersByTimeAsync(1000);
    expect({ held, sends: sent.length }).toStrictEqual({ held: 1, sends: 2 });
  });

  it("shows no save under way on a page that went", async () => {
    vi.useFakeTimers();
    fakeCore(3, said);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: said,
    });
    const shown = saveStateShown();
    update((now) => withoutLine(now, 1));
    pageHides();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(shown()).toBe("saved");
  });

  it("approves nothing once another tab's copy took this one's place as core answered an approval, though another was asked for meanwhile", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, agreed);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: agreed,
    });
    const shown = saveStateShown();
    hashingAtOnce();
    approveWhenKept();
    await sentCount(sent, 1);
    // A second agreement while core is asked: it waits for the first.
    approveWhenKept();
    sent.at(0)?.land(
      Response.json(
        {
          approved: false,
          version: 4,
          progress: { ...agreed, phase: "steps" },
        },
        { status: 409 }
      )
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect({
      actions: actions(sent),
      shown: shown(),
      phase: progressNow().phase,
    }).toStrictEqual({
      actions: ["approve"],
      shown: "elsewhere",
      phase: "steps",
    });
  });

  it("saves nothing over another tab's copy that took this one's place as core answered an approval, though something changed meanwhile", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, agreed);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: agreed,
    });
    const shown = saveStateShown();
    hashingAtOnce();
    approveWhenKept();
    await sentCount(sent, 1);
    update((now) => ({ ...now, phase: "result" }));
    sent.at(0)?.land(
      Response.json(
        {
          approved: false,
          version: 4,
          progress: { ...agreed, phase: "steps" },
        },
        { status: 409 }
      )
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect({ actions: actions(sent), shown: shown() }).toStrictEqual({
      actions: ["approve"],
      shown: "elsewhere",
    });
  });

  it("asks again at once for an approval that waits for its retry, as the page is hidden", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, agreed);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: agreed,
    });
    hashingAtOnce();
    approveWhenKept();
    await sentCount(sent, 1);
    sent.at(0)?.land(new Response(null, { status: 503 }));
    await vi.advanceTimersByTimeAsync(0);
    shownAs("hidden");
    await vi.advanceTimersByTimeAsync(0);
    expect(actions(sent)).toStrictEqual(["approve", "approve"]);
  });

  it("approves right after the save on its way, though the page was hidden meanwhile", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, agreed);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: agreed,
    });
    hashingAtOnce();
    update((now) => ({ ...now, phase: "result" }));
    approveWhenKept();
    await sentCount(sent, 1);
    shownAs("hidden");
    sent.at(0)?.land();
    // Well within the wait between two saves: the approval waits for
    // nothing once that save is kept.
    await vi.advanceTimersByTimeAsync(100);
    expect(actions(sent)).toStrictEqual(["save", "approve"]);
  });

  it("sends its farewell as the page goes and asks what else holds something, though one of those fails, and reports the failure", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, said);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: said,
    });
    onTestFinished(
      beforeLeave(() => {
        throw new Error("The conversation could not end.");
      })
    );
    let asked = 0;
    onTestFinished(
      beforeLeave(() => {
        asked += 1;
      })
    );
    update((now) => withoutLine(now, 1));
    pageHides();
    await vi.advanceTimersByTimeAsync(0);
    expect({
      asked,
      farewell: sent
        .filter(({ body }) => body.action === "save")
        .map(({ keepalive }) => keepalive),
      reported: sent
        .filter(({ body }) => body.kind === "uncaught")
        .map(({ body }) => body.message),
    }).toStrictEqual({
      asked: 1,
      farewell: [true],
      reported: ["The conversation could not end."],
    });
  });

  it("shows no save under way for a change made after the page went", async () => {
    vi.useFakeTimers();
    fakeCore(3, said);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: said,
    });
    const shown = saveStateShown();
    update((now) => withoutLine(now, 1));
    pageHides();
    update((now) => ({ ...now, phase: "readback" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(shown()).toBe("saved");
  });

  it("keeps its copy on top when core kept nothing to go on from", async () => {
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
    sent
      .at(0)
      ?.land(
        Response.json(
          { saved: false, version: 7, progress: null },
          { status: 409 }
        )
      );
    await vi.advanceTimersByTimeAsync(1000);
    expect({
      sends: sent.length,
      again: sent.at(1)?.body.version,
      removed: JSON.stringify(sent.at(1)?.body.progress).includes(
        '"removed":true'
      ),
    }).toStrictEqual({ sends: 2, again: 7, removed: true });
  });

  it("tries again after the first back-off once brought back, however often it failed before it went", async () => {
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
    sent.at(0)?.land(new Response(null, { status: 503 }));
    await vi.advanceTimersByTimeAsync(2000);
    sent.at(1)?.land(new Response(null, { status: 503 }));
    await vi.advanceTimersByTimeAsync(0);
    pageHides();
    pageShows();
    await vi.advanceTimersByTimeAsync(0);
    // The save once back fails too: tried again after a second, not four.
    sent.at(3)?.land(new Response(null, { status: 503 }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(sent.map(({ keepalive }) => keepalive)).toStrictEqual([
      false,
      false,
      true,
      false,
      false,
    ]);
  });

  it("keeps saving one at a time once back, though the answer to a save from before it went comes meanwhile", async () => {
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
    pageHides();
    pageShows();
    await vi.advanceTimersByTimeAsync(0);
    // The save from before it went answers while the one once back is on its way.
    sent.at(0)?.land();
    await vi.advanceTimersByTimeAsync(0);
    update((now) => ({ ...now, phase: "readback" }));
    await vi.advanceTimersByTimeAsync(1000);
    const whileOnItsWay = sent.length;
    sent.at(2)?.land();
    await vi.advanceTimersByTimeAsync(1000);
    expect({ whileOnItsWay, after: sent.length }).toStrictEqual({
      whileOnItsWay: 3,
      after: 4,
    });
  });

  it("sends a farewell each time the page goes, after each time it is brought back", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, said);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: said,
    });
    update((now) => withoutLine(now, 1));
    pageHides();
    pageShows();
    await vi.advanceTimersByTimeAsync(0);
    update((now) => ({ ...now, phase: "readback" }));
    pageHides();
    await vi.advanceTimersByTimeAsync(0);
    expect(
      sent.map(({ keepalive, body }) => ({ keepalive, page: body.page }))
    ).toStrictEqual([
      { keepalive: true, page: { id: pageOf(sent.at(0)), save: 1 } },
      { keepalive: false, page: { id: pageOf(sent.at(0)), save: 2 } },
      { keepalive: true, page: { id: pageOf(sent.at(0)), save: 3 } },
    ]);
  });

  it("holds an approval core refused for a changed notice across the page going and coming back, and approves once they agree again", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, agreed);
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: agreed,
    });
    hashingAtOnce();
    approveWhenKept();
    await sentCount(sent, 1);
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
    pageHides();
    pageShows();
    await vi.advanceTimersByTimeAsync(5000);
    const held = actions(sent);
    update((now) => ({ ...now, told: true }));
    await vi.advanceTimersByTimeAsync(1000);
    sent.at(1)?.land();
    await sentCount(sent, 3);
    expect({ held, after: actions(sent) }).toStrictEqual({
      held: ["approve"],
      after: ["approve", "save", "approve"],
    });
  });
});
