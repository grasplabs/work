import { fileLimits } from "@grasp-os/shared/app-file-limits";
import {
  frameSocketClosed,
  pageLiveProtocol,
  pageRenewPath,
} from "@grasp-os/shared/page-limits";
import type { RpcStub } from "capnweb";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { frameLink, frameTransport } from "../src/app/frame-link.ts";
import type { PageBridge } from "../src/app/page-bridge.ts";

// A frame's own link to its App (frame-link.ts), over a socket core
// closes as it opens: a refusal for good is the call's own coded failure
// and is never asked again; a session that ended, before its time or at
// it, renews the cookie with the page's key before the next connection.
// The build's mark goes with the socket, as a label. Core's side is
// app-host-calls.test.ts's.

/** The browser's own socket's states, kept while it stands in for it. */
const { CONNECTING, OPEN, CLOSING, CLOSED } = WebSocket;

/**
 * What core does with each socket the frame opens: closes it as it opens,
 * with the code `codes` names for it in turn; and what was asked: each
 * socket and request, and each socket's protocols.
 */
const core: {
  codes: readonly number[];
  asked: string[];
  offered: string[][];
} = { codes: [], asked: [], offered: [] };

/**
 * A socket core closes as it opens (`core`): what a browser sees of a
 * refused upgrade (core's app-frame-rpc.ts).
 */
class ClosedAtOnce extends EventTarget {
  static readonly CONNECTING = CONNECTING;
  static readonly OPEN = OPEN;
  static readonly CLOSING = CLOSING;
  static readonly CLOSED = CLOSED;
  readyState: number = CONNECTING;
  binaryType: BinaryType = "blob";

  constructor(_address: string, protocols: string[]) {
    super();
    const code = core.codes[core.offered.length] ?? 1000;
    core.offered.push(protocols);
    core.asked.push("socket");
    queueMicrotask(() => {
      this.readyState = OPEN;
      this.dispatchEvent(new Event("open"));
      this.readyState = CLOSED;
      this.dispatchEvent(new CloseEvent("close", { code, reason: "Closed." }));
    });
  }

  // oxlint-disable-next-line class-methods-use-this -- a socket's own method
  send(): void {
    // Nobody hears it.
  }

  // oxlint-disable-next-line class-methods-use-this -- a socket's own method
  close(): void {
    // Closed already.
  }
}

/** The mark of the build the frame's document runs, as core hands it out. */
const mark = "artifact.1.mac";

/**
 * The browser's socket and requests, and the page's renewal key, as
 * `frameLink` meets them, core closing each socket as `codes` says, one
 * code for each socket opened in turn: what was opened, offering what,
 * each key the page handed (`key`, at once unless given), each renewal
 * posted with it, and each save the page was asked for.
 */
const closingSockets = (
  codes: readonly number[],
  key?: () => Promise<string>
) => {
  const asked: string[] = [];
  const offered: string[][] = [];
  core.codes = codes;
  core.asked = asked;
  core.offered = offered;
  vi.stubGlobal("WebSocket", ClosedAtOnce);
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    asked.push(`${path} ${typeof init.body === "string" ? init.body : ""}`);
    return await Promise.resolve(Response.json({}));
  });
  let keys = 0;
  const bridge: Pick<
    PageBridge,
    "words" | "keepAlive" | "letGo" | "renew" | "save"
  > = {
    words: async (_code, message) => await Promise.resolve(message),
    keepAlive: () => {
      // Nothing to keep: no call here waits on a socket that stays open.
    },
    letGo: () => {
      // As above.
    },
    renew: async () => {
      keys += 1;
      asked.push("key");
      return await (key?.() ?? Promise.resolve(`key-${keys}`));
    },
    save: async () => {
      asked.push("save");
      await Promise.resolve();
    },
  };
  // SAFETY: the link asks the page for these five methods alone.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const page = (): RpcStub<PageBridge> => bridge as RpcStub<PageBridge>;
  const link = frameLink(mark, page);
  return {
    link,
    transport: frameTransport(link, page),
    asked,
    offered,
  };
};

/**
 * A frame's link whose cookie's session ended: each of its requests is
 * refused (401) until a renewal is posted, then answered (`sent` counts
 * them). Each renewal
 * waits on the page's key (`keys`, one held answer for each time the page
 * is asked), which the test hands over or never does.
 */
const endedSession = () => {
  let renewed = false;
  const sent = { files: 0, renewals: 0 };
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    init.signal?.throwIfAborted();
    if (path === pageRenewPath) {
      sent.renewals += 1;
      renewed = true;
      return await Promise.resolve(Response.json({}));
    }
    sent.files += 1;
    return await Promise.resolve(
      renewed ? new Response("bytes") : new Response(null, { status: 401 })
    );
  });
  const keys: PromiseWithResolvers<string>[] = [];
  const bridge: Pick<PageBridge, "renew"> = {
    renew: async () => {
      const key = Promise.withResolvers<string>();
      keys.push(key);
      return await key.promise;
    },
  };
  // SAFETY: a request's renewal asks the page for this method alone.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const page = (): RpcStub<PageBridge> => bridge as RpcStub<PageBridge>;
  return { link: frameLink(mark, page), keys, sent };
};

/** What `promise` came to so far: a status, a failure's code or "lost", or "waiting". */
const outcome = (promise: Promise<Response>): { current: string } => {
  const seen = { current: "waiting" };
  void (async () => {
    try {
      const response = await promise;
      seen.current = String(response.status);
    } catch (error) {
      if (error instanceof DOMException) {
        seen.current = error.name;
        return;
      }
      seen.current =
        typeof error === "object" && error !== null && "code" in error
          ? String(error.code)
          : "lost";
    }
  })();
  return seen;
};

/** How `promise` failed: its code, or "lost" for none. */
const failure = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
    return "answered";
  } catch (error) {
    return typeof error === "object" && error !== null && "code" in error
      ? String(error.code)
      : "lost";
  }
};

describe("a frame's own link to its App", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([
    [frameSocketClosed.noBuild, "app.preview_outdated"],
    [frameSocketClosed.refused, "request.forbidden"],
  ])(
    "fails a call core refused the frame for good (%s) with the refusal, and never connects again",
    async (code, refused) => {
      const { transport, asked } = closingSockets([code]);

      const first = await failure(transport.call("{}"));
      const second = await failure(transport.call("{}"));

      expect({ first, second, asked }).toStrictEqual({
        first: refused,
        second: refused,
        asked: ["socket"],
      });
    }
  );

  it("fails a call past the person's requests as such, and connects again for the next", async () => {
    const { transport, asked } = closingSockets([
      frameSocketClosed.rateLimited,
    ]);

    const first = await failure(transport.call("{}"));
    const second = await failure(transport.call("{}"));

    expect({ first, second, asked }).toStrictEqual({
      first: "page.rate_limited",
      second: "lost",
      asked: ["socket", "socket"],
    });
  });

  it.each([
    ["ended", frameSocketClosed.sessionEnded],
    ["expired", frameSocketClosed.sessionExpired],
  ])(
    "renews the cookie with the page's key before connecting again once the session %s, offering the build's mark each time",
    async (_why, code) => {
      const { transport, asked, offered } = closingSockets([code]);

      await failure(transport.call("{}"));
      await failure(transport.call("{}"));

      expect({ asked, offered }).toStrictEqual({
        asked: [
          "socket",
          "key",
          `${pageRenewPath} ${JSON.stringify({ key: "key-1" })}`,
          "socket",
        ],
        offered: [
          [pageLiveProtocol, mark],
          [pageLiveProtocol, mark],
        ],
      });
    }
  );

  it("stops a request's wait on a renewal once the request is cancelled, the renewal going on for the others", async () => {
    const { link, keys, sent } = endedSession();
    const waiting = outcome(link.fetch("/file", {}));
    await vi.waitFor(() => {
      expect(keys).toHaveLength(1);
    });
    const cancel = new AbortController();
    const cancelled = outcome(link.fetch("/file", { signal: cancel.signal }));
    // Sent, and refused: from here it waits on the renewal under way.
    await vi.waitFor(() => {
      expect(sent.files).toBe(2);
    });
    cancel.abort(new DOMException("Stopped.", "AbortError"));

    await vi.waitFor(() => {
      expect(cancelled.current).toBe("AbortError");
    });
    const whileHanging = waiting.current;
    keys[0]?.resolve("key-1");
    await vi.waitFor(() => {
      expect(waiting.current).not.toBe("waiting");
    });

    expect({
      whileHanging,
      cancelled: cancelled.current,
      waiting: waiting.current,
      renewals: keys.length,
    }).toStrictEqual({
      whileHanging: "waiting",
      cancelled: "AbortError",
      waiting: "200",
      renewals: 1,
    });
  });

  it("fails the requests waiting on a renewal the page never answers as lost, in a request's time, and renews afresh for the next", async () => {
    vi.useFakeTimers();
    const { link, keys, sent } = endedSession();
    const first = outcome(link.fetch("/file", {}));
    const second = outcome(link.fetch("/file", {}));

    await vi.advanceTimersByTimeAsync(fileLimits.chunkSendMs - 1);
    const before = { first: first.current, second: second.current };
    await vi.advanceTimersByTimeAsync(1);
    const lapsed = { first: first.current, second: second.current };
    const next = outcome(link.fetch("/file", {}));
    await vi.advanceTimersByTimeAsync(0);
    keys[1]?.resolve("key-2");
    await vi.advanceTimersByTimeAsync(0);
    // The page's first key, late, is never posted: it would take the
    // place of the newer cookie.
    keys[0]?.resolve("key-1");
    await vi.advanceTimersByTimeAsync(0);

    expect({
      before,
      lapsed,
      next: next.current,
      renewals: keys.length,
      posted: sent.renewals,
    }).toStrictEqual({
      before: { first: "waiting", second: "waiting" },
      lapsed: { first: "lost", second: "lost" },
      next: "200",
      renewals: 2,
      posted: 1,
    });
  });

  it("opens no socket for a connection superseded while it renewed, and connects afresh for the next call", async () => {
    const key = Promise.withResolvers<string>();
    const { link, transport, asked } = closingSockets(
      [frameSocketClosed.sessionEnded],
      async () => await key.promise
    );
    // The session ends: the next call renews before it connects.
    await failure(transport.call("{}"));
    const superseded = failure(transport.call("{}"));
    await vi.waitFor(() => {
      expect(asked).toContain("key");
    });

    link.again();
    key.resolve("key-1");
    const call = await superseded;
    const superseding = [...asked];
    await failure(transport.call("{}"));

    expect({
      call,
      superseding,
      after: asked.slice(superseding.length),
    }).toStrictEqual({
      call: "lost",
      superseding: [
        "socket",
        "key",
        `${pageRenewPath} ${JSON.stringify({ key: "key-1" })}`,
      ],
      after: ["socket"],
    });
  });

  it("starts renewing the cookie as a save is asked once its session ended, so the next save presents a live one", async () => {
    const { transport, asked } = closingSockets([
      frameSocketClosed.sessionEnded,
    ]);
    // The session ends, and no call follows.
    await failure(transport.call("{}"));

    await transport.files?.download("files", "file-1");
    await vi.waitFor(() => {
      expect(asked).toHaveLength(4);
    });

    expect(asked).toStrictEqual([
      "socket",
      "save",
      "key",
      `${pageRenewPath} ${JSON.stringify({ key: "key-1" })}`,
    ]);
  });
});
