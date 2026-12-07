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

/**
 * Core faked as `fetch`, each request answered when the test says: what
 * the page sent, and the answers still to give, in the order asked.
 */
const answeredByTheTest = () => {
  const sent: Sent[] = [];
  const answers: ((response: Response) => void)[] = [];
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    sent.push({ body: bodyOf(init), keepalive: init.keepalive === true });
    const { promise, resolve } = Promise.withResolvers<Response>();
    answers.push(resolve);
    return await promise;
  });
  return { sent, answers };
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

  it("saves at once, as a plain request, when the page is hidden, before a phone can discard it", async () => {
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
    expect(sent.map(({ keepalive }) => keepalive)).toStrictEqual([false]);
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

  it("keeps the change sent as the page is hidden, though the save before it answers after, refused as gone on from", async () => {
    vi.useFakeTimers();
    const sent: Sent[] = [];
    const answers: ((response: Response) => void)[] = [];
    vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
      sent.push({ body: bodyOf(init), keepalive: init.keepalive === true });
      const { promise, resolve } = Promise.withResolvers<Response>();
      answers.push(resolve);
      return await promise;
    });
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: said,
    });
    let taken = 0;
    const stop = onTaken(() => {
      taken += 1;
    });
    onTestFinished(stop);
    update((now) => ({ ...now, phase: "readback" }));
    await vi.advanceTimersByTimeAsync(1000);
    // Their line removed while that save is on its way, then the tab is hidden.
    update((now) => withoutLine(now, 1));
    const hidden = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    onTestFinished(() => {
      hidden.mockRestore();
    });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    // Core kept the later save first; the earlier one, answered after,
    // went on from a version that had moved on.
    answers[1]?.(Response.json({ saved: true, version: 5 }));
    await vi.advanceTimersByTimeAsync(0);
    answers[0]?.(
      Response.json(
        { saved: false, version: 5, progress: said },
        { status: 409 }
      )
    );
    await vi.advanceTimersByTimeAsync(0);
    expect({
      sends: sent.length,
      taken,
      removed: progressNow().lines.some(({ removed }) => removed === true),
    }).toStrictEqual({ sends: 2, taken: 0, removed: true });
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

  it("sends the copy kept alive again as the page goes, when the one sent as it was hidden failed", async () => {
    vi.useFakeTimers();
    const sent: Sent[] = [];
    const { promise: never } = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
      sent.push({ body: bodyOf(init), keepalive: init.keepalive === true });
      // The save kept alive as the tab was hidden doesn't arrive; the rest
      // wait for an answer.
      return init.keepalive === true && sent.length === 2
        ? await Promise.resolve(new Response(null, { status: 503 }))
        : await never;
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
    const shown: { state: DocumentVisibilityState } = { state: "hidden" };
    const visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue(shown.state);
    onTestFinished(() => {
      visibility.mockRestore();
    });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    // Back on the tab, then it closes.
    shown.state = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(0);

    const [, hidden, closing] = sent;
    expect({
      sends: sent.length,
      closing: {
        keepalive: closing?.keepalive,
        same:
          JSON.stringify(closing?.body.progress) ===
          JSON.stringify(hidden?.body.progress),
      },
    }).toStrictEqual({ sends: 3, closing: { keepalive: true, same: true } });
  });

  it("takes a copy kept elsewhere though the save that met it first was overtaken by the page's own, and never saves over it", async () => {
    vi.useFakeTimers();
    const { sent, answers } = answeredByTheTest();
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 1,
      progress: said,
    });
    let taken = 0;
    const stop = onTaken(() => {
      taken += 1;
    });
    onTestFinished(stop);
    const theirs: InterviewProgress = { ...said, phase: "steps" };
    // Save A on its way; another tab keeps its copy (core at version 2).
    update((now) => ({ ...now, phase: "readback" }));
    await vi.advanceTimersByTimeAsync(1000);
    update((now) => withoutLine(now, 1));
    const hidden = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    onTestFinished(() => {
      hidden.mockRestore();
    });
    // Hidden: save B goes, kept alive, past A.
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    // A meets the other tab's copy; B never arrives.
    answers[0]?.(
      Response.json(
        { saved: false, version: 2, progress: theirs },
        { status: 409 }
      )
    );
    await vi.advanceTimersByTimeAsync(0);
    answers[1]?.(new Response(null, { status: 503 }));
    await vi.advanceTimersByTimeAsync(0);
    const overtaken = { taken, version: sent.length };
    // Tried again (save C): from the version the page knew, so core
    // refuses it as it refused A, and the other tab's copy is taken.
    await vi.advanceTimersByTimeAsync(2000);
    const again = sent.at(2);
    answers[2]?.(
      Response.json(
        { saved: false, version: 2, progress: theirs },
        { status: 409 }
      )
    );
    await vi.advanceTimersByTimeAsync(0);
    expect({
      overtaken,
      again: again?.body.version,
      taken,
      phase: progressNow().phase,
    }).toStrictEqual({
      overtaken: { taken: 0, version: 2 },
      again: 1,
      taken: 1,
      phase: "steps",
    });
  });

  it("says it tries again, and does, when what went kept alive as the page went never arrived and the page stayed", async () => {
    vi.useFakeTimers();
    const { sent, answers } = answeredByTheTest();
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: said,
    });
    const shown = saveStateShown();
    update((now) => withoutLine(now, 1));
    // Back, kept in the back/forward cache: what is not kept yet goes kept alive.
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(0);
    answers[0]?.(new Response(null, { status: 503 }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const meanwhile = shown();
    await vi.advanceTimersByTimeAsync(2000);
    expect({
      meanwhile,
      sent: sent.map(({ keepalive }) => keepalive),
    }).toStrictEqual({ meanwhile: "retrying", sent: [true, false] });
  });

  it("stops when core refuses for good what went kept alive as the page went", async () => {
    vi.useFakeTimers();
    const { sent, answers } = answeredByTheTest();
    holdInterview({
      secret: "s".repeat(43),
      kind: "own",
      version: 3,
      progress: said,
    });
    const stopped: string[] = [];
    const stop = onRefusedForGood((message) => {
      stopped.push(message);
    });
    onTestFinished(stop);
    update((now) => withoutLine(now, 1));
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(0);
    answers[0]?.(
      Response.json(
        { error: "This interview is closed.", status: 410 },
        { status: 410 }
      )
    );
    await vi.advanceTimersByTimeAsync(0);
    // Nothing more goes, though they change something.
    update((now) => ({ ...now, phase: "readback" }));
    await vi.advanceTimersByTimeAsync(5000);
    expect({ stopped: stopped.length, sent: sent.length }).toStrictEqual({
      stopped: 1,
      sent: 1,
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
