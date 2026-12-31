import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { connectCore, sessionEndOf } from "./core.ts";

// The tab's connection to core opens in the page's head (theme.js), while
// the page's code is still on its way, and the app's first connection
// (`connectCore`) is that same socket: one connection, never two. How it
// could go wrong, each tried below: a second socket beside the first; a
// socket that closed, was refused or was ended by core (signed out, the
// session over) before the app ran, handed to the app as if open; what
// core said before the app listened, lost; the head's socket handed out
// twice, on a reconnect; one opened where the app opens none. In each,
// the app must end up as it did when it opened its own socket as it ran.

const headScript = readFileSync(
  new URL("../theme.js", import.meta.url),
  "utf-8"
);

const origin = "https://acme.grasp.test";

/** A browser's WebSocket, as far as the page and Cap'n Web use it. */
class FakeSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static opened: FakeSocket[] = [];
  readonly url: string;
  readyState = FakeSocket.CONNECTING;
  binaryType = "blob";
  readonly sent: string[] = [];
  closedWith: number | undefined;

  constructor(url: string) {
    super();
    this.url = url;
    FakeSocket.opened.push(this);
  }

  send(message: string): void {
    if (this.readyState !== FakeSocket.OPEN) {
      throw new Error("Not open");
    }
    this.sent.push(message);
  }

  close(code = 1005): void {
    this.closedBy(code);
  }

  /** Core accepts it. */
  accept(): void {
    this.readyState = FakeSocket.OPEN;
    this.dispatchEvent(new Event("open"));
  }

  /** Core says something on it. */
  say(data: string): void {
    this.dispatchEvent(Object.assign(new Event("message"), { data }));
  }

  /** It closes, with `code`: core's, or the browser's for a failure. */
  closedBy(code: number): void {
    if (this.readyState === FakeSocket.CLOSED) {
      return;
    }
    this.readyState = FakeSocket.CLOSED;
    this.closedWith = code;
    this.dispatchEvent(Object.assign(new Event("close"), { code, reason: "" }));
  }
}

/** The page's head runs, at `pathname`, in the tab's window. */
const headRuns = (pathname: string): Record<string, unknown> => {
  const window = {
    localStorage: { getItem: () => null },
    location: { pathname, href: `${origin}${pathname}` },
    matchMedia: () => Object.assign(new EventTarget(), { matches: false }),
    document: Object.assign(new EventTarget(), {
      documentElement: { dataset: {}, classList: { toggle: () => true } },
    }),
    addEventListener: () => {},
    WebSocket: FakeSocket,
    URL,
    AbortController,
    // The tab's clock, as the test has it (faked where a test fakes it).
    setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
    clearTimeout: (timer: ReturnType<typeof setTimeout>) => {
      clearTimeout(timer);
    },
  };
  const before = new Set(Object.keys(window));
  runInNewContext(headScript, window);
  // What the head left on its window, the app finds on its own.
  for (const [key, value] of Object.entries(window)) {
    if (!before.has(key)) {
      vi.stubGlobal(key, value);
    }
  }
  return window;
};

/** The page's code ran and asks core who is signed in. */
const appAsks = () => {
  const api = connectCore();
  void api.authenticate().catch(() => {});
  return api;
};

/** The socket the app's calls go over: the one that got them. */
const carrying = (): FakeSocket[] =>
  FakeSocket.opened.filter((socket) => socket.sent.length > 0);

describe("the tab's connection to core, opened in the page's head", () => {
  beforeEach(() => {
    FakeSocket.opened = [];
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.stubGlobal("window", { location: { href: `${origin}/` } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("opens before the page's code runs, and the app's calls go over that one socket", async () => {
    headRuns("/");
    const [head] = FakeSocket.opened;
    head?.accept();

    appAsks();
    await Promise.resolve();

    expect(FakeSocket.opened).toHaveLength(1);
    expect(head?.url).toBe("wss://acme.grasp.test/rpc");
    expect(carrying()).toStrictEqual([head]);
  });

  it("holds the app's calls until core accepts it, when it is still connecting as the app runs", async () => {
    headRuns("/chats/abc");
    const [head] = FakeSocket.opened;

    appAsks();
    await Promise.resolve();
    const before = head?.sent.length;
    head?.accept();

    expect({ before, opened: FakeSocket.opened.length }).toStrictEqual({
      before: 0,
      opened: 1,
    });
    expect(carrying()).toStrictEqual([head]);
  });

  it.each([
    ["refused or failed", 1006],
    ["ended by core as signed out", 4401],
    ["ended by core as the session ran out", 4410],
    ["closed by core", 1000],
  ])(
    "is let go of when it %s before the app ran, and the app opens its own as it always has",
    async (_how, code) => {
      headRuns("/");
      const [head] = FakeSocket.opened;
      head?.closedBy(code);

      const api = appAsks();
      const [, own] = FakeSocket.opened;
      own?.accept();
      await Promise.resolve();

      expect(FakeSocket.opened).toHaveLength(2);
      expect(carrying()).toStrictEqual([own]);
      // How the head's socket closed says nothing of the app's.
      expect(sessionEndOf(api)).toBeUndefined();
    }
  );

  it("is let go of, and closed, when core said something before the app listened, and the app opens its own", async () => {
    headRuns("/");
    const [head] = FakeSocket.opened;
    head?.accept();
    head?.say('["abort", "unheard"]');

    appAsks();
    const [, own] = FakeSocket.opened;
    own?.accept();
    await Promise.resolve();

    expect(head?.readyState).toBe(FakeSocket.CLOSED);
    expect(carrying()).toStrictEqual([own]);
  });

  it("is let go of when it is closing as the app runs, and the app opens its own", async () => {
    headRuns("/");
    const [head] = FakeSocket.opened;
    head?.accept();
    if (head !== undefined) {
      head.readyState = FakeSocket.CLOSING;
    }

    appAsks();
    const [, own] = FakeSocket.opened;
    own?.accept();
    await Promise.resolve();

    expect(carrying()).toStrictEqual([own]);
  });

  it("is closed after half a minute when the app's code never came to take it over, and the app then opens its own", () => {
    vi.useFakeTimers();
    const window = headRuns("/");
    const [head] = FakeSocket.opened;
    head?.accept();

    vi.advanceTimersByTime(30_000);
    const closed = head?.readyState;
    const dropped = !("__graspCoreSocket" in window);
    vi.unstubAllGlobals();
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.stubGlobal("window", { location: { href: `${origin}/` } });
    connectCore();
    vi.useRealTimers();

    expect({ closed, dropped, opened: FakeSocket.opened.length }).toStrictEqual(
      {
        closed: FakeSocket.CLOSED,
        dropped: true,
        opened: 2,
      }
    );
  });

  it("stays open past half a minute once the app took it over", () => {
    vi.useFakeTimers();
    headRuns("/");
    const [head] = FakeSocket.opened;
    head?.accept();

    connectCore();
    const timers = vi.getTimerCount();
    vi.advanceTimersByTime(60_000);
    vi.useRealTimers();

    expect({ timers, state: head?.readyState }).toStrictEqual({
      timers: 0,
      state: FakeSocket.OPEN,
    });
  });

  it.each([
    ["signed out", 4401, "signed-out"],
    ["run out", 4410, "expired"],
  ])(
    "says the session ended, %s, when core ends it after the app took it over",
    (_how, code, end) => {
      headRuns("/");
      const [head] = FakeSocket.opened;
      head?.accept();

      const api = appAsks();
      head?.closedBy(code);

      expect(sessionEndOf(api)).toBe(end);
    }
  );

  it("is handed over once: connecting again opens a new socket", () => {
    headRuns("/");
    FakeSocket.opened[0]?.accept();

    connectCore();
    connectCore();

    expect(FakeSocket.opened).toHaveLength(2);
  });

  it("is opened at the interviews' page too, whose interview reaches core over it", () => {
    headRuns("/Interviews/");

    expect(FakeSocket.opened).toHaveLength(1);
  });
});
