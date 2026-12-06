import {
  pageFrameMounted,
  pageFramePong,
  pageFrameReady,
} from "@grasp-os/shared/pages";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import {
  isMounted,
  isPong,
  isReady,
  readyOf,
  stage,
  StageTimeoutError,
} from "./frame-stages.ts";
import type { FrameMessage } from "./frame-stages.ts";

// The page's side of a page's start, attacked: every message here but
// the frame's own, for this very start, must count for nothing, and a
// stage nobody answers must end on time and leave nothing behind.

/** The App's own address, where its frame's document is. */
const appOrigin = "https://k3j9x2mq7avn4qz8-acme.graspusercontent.com";

/** A window, as far as the page compares them. */
const frameWindow = { name: "the page's frame" };
const otherWindow = { name: "another frame" };
const frame = (): unknown => frameWindow;

const expected = {
  load: "load-1",
  artifact: "a".repeat(64),
  generation: "generation-1",
};

const ready = (changes: Partial<FrameMessage> = {}): FrameMessage => ({
  source: frameWindow,
  origin: appOrigin,
  data: { type: pageFrameReady, load: expected.load, supported: true },
  ...changes,
});

const mounted = (changes: Partial<FrameMessage> = {}): FrameMessage => ({
  source: frameWindow,
  origin: appOrigin,
  data: { type: pageFrameMounted, ...expected },
  ...changes,
});

/** A message as the page's window hears it. */
const heard = (message: FrameMessage): Event =>
  Object.assign(new Event("message"), message);

/** A window that says how many are listening to it. */
const listenedTo = () => {
  const target = new EventTarget();
  let listening = 0;
  return {
    listening: () => listening,
    dispatch: (message: FrameMessage) => target.dispatchEvent(heard(message)),
    messages: {
      addEventListener: (
        type: string,
        listener: EventListener,
        options?: AddEventListenerOptions
      ): void => {
        listening += 1;
        options?.signal?.addEventListener("abort", () => {
          listening -= 1;
        });
        target.addEventListener(type, listener, options);
      },
    },
  };
};

/** How a stage ended, once it has. */
const ending = async (waiting: Promise<void>): Promise<string> => {
  try {
    await waiting;
    return "reached";
  } catch (error) {
    return error instanceof StageTimeoutError
      ? `timed out waiting for ${error.stage}`
      : "stopped";
  }
};

describe("ready", () => {
  it("counts from the frame's own window, for this load", () => {
    expect(isReady(ready(), frame, appOrigin, expected.load)).toBeTruthy();
  });

  it("counts for nothing from anywhere else, or for another load", () => {
    const forged = {
      anotherFrame: ready({ source: otherWindow }),
      noSource: ready({ source: null }),
      // Where a frame that navigated away, or the page itself, speaks from.
      anOriginOfItsOwn: ready({ origin: "https://attacker.example" }),
      anotherApp: ready({
        origin: "https://a2b3c4d5e6f7g2h3-acme.graspusercontent.com",
      }),
      anOpaqueOrigin: ready({ origin: "null" }),
      thePagesOrigin: ready({ origin: "https://grasp.example" }),
      anEarlierLoad: ready({
        data: { type: pageFrameReady, load: "load-0", supported: true },
      }),
      noLoad: ready({ data: { type: pageFrameReady, supported: true } }),
      aLoadThatIsNoText: ready({
        data: {
          type: pageFrameReady,
          load: { toString: () => "load-1" },
          supported: true,
        },
      }),
      noWordOnTheBrowser: ready({
        data: { type: pageFrameReady, load: expected.load },
      }),
      mountedInstead: ready({ data: mounted().data }),
      moreThanReady: ready({
        data: {
          type: pageFrameReady,
          load: expected.load,
          supported: true,
          trusted: true,
        },
      }),
      notAnObject: ready({ data: `${pageFrameReady}:${expected.load}` }),
      nothing: ready({ data: null }),
    };
    expect(
      Object.entries(forged)
        .filter(([, message]) =>
          isReady(message, frame, appOrigin, expected.load)
        )
        .map(([name]) => name)
    ).toStrictEqual([]);
  });

  it("says when the frame's browser can't run a page", () => {
    expect(
      readyOf(
        ready({
          data: {
            type: pageFrameReady,
            load: expected.load,
            supported: false,
          },
        }),
        frame,
        appOrigin,
        expected.load
      )
    ).toStrictEqual({
      type: pageFrameReady,
      load: expected.load,
      supported: false,
    });
  });

  it("counts for nothing once the frame is off the page", () => {
    expect(
      [null, undefined].map((gone) =>
        isReady(ready({ source: null }), () => gone, appOrigin, expected.load)
      )
    ).toStrictEqual([false, false]);
  });
});

describe("mounted", () => {
  it("counts from the frame's own window, for this very start", () => {
    expect(isMounted(mounted(), frame, appOrigin, expected)).toBeTruthy();
  });

  it("counts for nothing forged, replayed or about other code", () => {
    const data = { type: pageFrameMounted, ...expected };
    const forged = {
      anotherFrame: mounted({ source: otherWindow }),
      anOriginOfItsOwn: mounted({ origin: "https://attacker.example" }),
      // Another page's frame, or this one's last start, saying its own.
      anotherLoad: mounted({ data: { ...data, load: "load-0" } }),
      anotherStart: mounted({ data: { ...data, generation: "generation-0" } }),
      otherCode: mounted({ data: { ...data, artifact: "b".repeat(64) } }),
      noArtifact: mounted({
        data: {
          type: pageFrameMounted,
          load: expected.load,
          generation: expected.generation,
        },
      }),
      readyInstead: mounted({ data: ready().data }),
      aTrustFlag: mounted({ data: { ...data, approved: true } }),
      anArtifactThatIsNoText: mounted({
        data: { ...data, artifact: [expected.artifact] },
      }),
      nothing: mounted({ data: undefined }),
    };
    expect(
      Object.entries(forged)
        .filter(([, message]) => isMounted(message, frame, appOrigin, expected))
        .map(([name]) => name)
    ).toStrictEqual([]);
  });
});

/** The frame's answer that it is still the document the page started, with `changes`. */
const pong = (changes: Partial<FrameMessage> = {}): FrameMessage => ({
  source: frameWindow,
  origin: appOrigin,
  data: { type: pageFramePong, load: expected.load },
  ...changes,
});

describe("the frame's answer whether it is still the document the page started", () => {
  it("counts from the frame's own window, at its App's address, for this load", () => {
    expect(isPong(pong(), frame, appOrigin, expected.load)).toBeTruthy();
  });

  it("counts for nothing from another window or address, for another load, or of another kind", () => {
    const forged = {
      anotherFrame: pong({ source: otherWindow }),
      // A document the frame was sent to: another App's, or none's.
      anotherApp: pong({
        origin: "https://a2b3c4d5e6f7g2h3-acme.graspusercontent.com",
      }),
      anOpaqueOrigin: pong({ origin: "null" }),
      anEarlierLoad: pong({ data: { type: pageFramePong, load: "load-0" } }),
      readyInstead: pong({ data: ready().data }),
      nothing: pong({ data: null }),
    };
    expect(
      Object.entries(forged)
        .filter(([, message]) =>
          isPong(message, frame, appOrigin, expected.load)
        )
        .map(([name]) => name)
    ).toStrictEqual([]);
  });
});

describe("a stage", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("is reached by the frame's message, and listens no more after", async () => {
    const page = listenedTo();
    const waiting = stage(
      "ready",
      (message) => isReady(message, frame, appOrigin, expected.load),
      page.messages,
      new AbortController().signal
    );
    page.dispatch(ready({ source: otherWindow }));
    page.dispatch(ready());

    expect({
      ended: await ending(waiting),
      listening: page.listening(),
      timers: vi.getTimerCount(),
    }).toStrictEqual({ ended: "reached", listening: 0, timers: 0 });
  });

  it("times out after ten seconds of forged messages, and not a moment before", async () => {
    const page = listenedTo();
    const waiting = ending(
      stage(
        "mounted",
        (message) => isMounted(message, frame, appOrigin, expected),
        page.messages,
        new AbortController().signal
      )
    );
    page.dispatch(mounted({ source: otherWindow }));
    page.dispatch(mounted({ data: { ...expected, type: pageFrameReady } }));

    await vi.advanceTimersByTimeAsync(9999);
    const before = { listening: page.listening(), timers: vi.getTimerCount() };
    await vi.advanceTimersByTimeAsync(1);

    expect({
      before,
      ended: await waiting,
      listening: page.listening(),
      timers: vi.getTimerCount(),
    }).toStrictEqual({
      before: { listening: 1, timers: 1 },
      ended: "timed out waiting for mounted",
      listening: 0,
      timers: 0,
    });
  });

  it("stays timed out when the answer comes late", async () => {
    const page = listenedTo();
    const waiting = ending(
      stage(
        "ready",
        (message) => isReady(message, frame, appOrigin, expected.load),
        page.messages,
        new AbortController().signal
      )
    );
    await vi.advanceTimersByTimeAsync(10_000);
    page.dispatch(ready());

    await expect(waiting).resolves.toBe("timed out waiting for ready");
  });

  it("ends at once, with nothing left, when the page is stopped", async () => {
    const page = listenedTo();
    const stopped = new AbortController();
    const waiting = ending(
      stage(
        "mounted",
        (message) => isMounted(message, frame, appOrigin, expected),
        page.messages,
        stopped.signal
      )
    );
    stopped.abort();

    expect({
      ended: await waiting,
      listening: page.listening(),
      timers: vi.getTimerCount(),
    }).toStrictEqual({ ended: "stopped", listening: 0, timers: 0 });
  });

  it("never starts for a page stopped already", async () => {
    const page = listenedTo();
    const stopped = new AbortController();
    stopped.abort();
    const waiting = ending(
      stage("ready", () => true, page.messages, stopped.signal)
    );

    expect({
      ended: await waiting,
      listening: page.listening(),
      timers: vi.getTimerCount(),
    }).toStrictEqual({ ended: "stopped", listening: 0, timers: 0 });
  });
});
