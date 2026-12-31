import { fileLimits } from "@grasp-os/shared/app-file-limits";
import {
  frameSocketCloseCodes,
  pageLiveProtocol,
  pageRenewPath,
} from "@grasp-os/shared/page-limits";
import type { PageFrameApi } from "@grasp-os/shared/pages";
import type { RpcStub } from "capnweb";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { frameLink, frameTransport } from "../src/app/page/frame-link.ts";
import type { FrameCalls, FrameLink } from "../src/app/page/frame-link.ts";
import type { PageBridge } from "../src/app/page/page-bridge.ts";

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
 * with the code `codes` names for it in turn, or keeps it open (`held`,
 * in `open`) until the test closes it; and what was asked: each socket
 * and request, and each socket's protocols.
 */
const core: {
  codes: readonly number[];
  asked: string[];
  offered: string[][];
  open: ClosedAtOnce[];
} = { codes: [], asked: [], offered: [], open: [] };

/** A code in `core.codes` for a socket core keeps open until the test closes it. */
const held = 0;

/**
 * A socket core closes as it opens (`core`): what a browser sees of a
 * refused upgrade (core's apps/pages/frame-rpc.ts); or one it keeps open.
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
      if (code === held) {
        core.open.push(this);
        return;
      }
      this.closeWith(code);
    });
  }

  /** Core closes it, with `code`. */
  closeWith(code: number): void {
    this.readyState = CLOSED;
    this.dispatchEvent(new CloseEvent("close", { code, reason: "Closed." }));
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
 * posted with it, and each save the page was asked for, which core refuses
 * at its address: the page has the frame renew through what it registered.
 */
const closingSockets = (
  codes: readonly number[],
  key?: () => Promise<string>,
  calls?: FrameCalls
) => {
  const asked: string[] = [];
  const offered: string[][] = [];
  core.codes = codes;
  core.asked = asked;
  core.offered = offered;
  core.open = [];
  vi.stubGlobal("WebSocket", ClosedAtOnce);
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    asked.push(`${path} ${typeof init.body === "string" ? init.body : ""}`);
    return await Promise.resolve(Response.json({}));
  });
  let keys = 0;
  let registered: (() => Promise<void>) | undefined;
  let onDropped: (() => void) | undefined;
  const bridge: Pick<
    PageBridge,
    "words" | "keepAlive" | "letGo" | "renew" | "save" | "renewal"
  > = {
    words: async (_code, message) => await Promise.resolve(message),
    keepAlive: (dropped) => {
      onDropped = dropped;
    },
    letGo: () => {
      onDropped = undefined;
    },
    renew: async () => {
      keys += 1;
      asked.push("key");
      return await (key?.() ?? Promise.resolve(`key-${keys}`));
    },
    save: async () => {
      asked.push("save");
      await registered?.();
    },
    renewal: (renew) => {
      registered = renew;
    },
  };
  // SAFETY: the link asks the page for these six methods alone.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const page = (): RpcStub<PageBridge> => bridge as RpcStub<PageBridge>;
  const link = frameLink(mark, page);
  return {
    link,
    transport: frameTransport(link, page, calls),
    asked,
    offered,
    drop: () => {
      onDropped?.();
    },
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

/** The page's words for a refusal: core's own, and nothing renews. */
const wordingBridge: Pick<PageBridge, "words" | "renewal"> = {
  words: async (_code, message) => await Promise.resolve(message),
  renewal: () => {
    // Nothing renews here.
  },
};

const wordingPage = (): RpcStub<PageBridge> =>
  // SAFETY: the transport asks the page for these two methods alone here.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  wordingBridge as RpcStub<PageBridge>;

describe("a frame's own link to its App", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([
    [frameSocketCloseCodes.noBuild, "app.preview_outdated"],
    [frameSocketCloseCodes.refused, "request.forbidden"],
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
      frameSocketCloseCodes.rateLimited,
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
    ["ended", frameSocketCloseCodes.sessionEnded],
    ["expired", frameSocketCloseCodes.sessionExpired],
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
      [frameSocketCloseCodes.sessionEnded],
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

  it("renews the cookie once the page finds a save refused at its address, though no socket of the frame's saw its session end", async () => {
    const { transport, asked } = closingSockets([]);

    await transport.files?.download("files", "file-1");

    expect(asked).toStrictEqual([
      "save",
      "key",
      `${pageRenewPath} ${JSON.stringify({ key: "key-1" })}`,
    ]);
  });

  it("connects at once after a save's renewal, though a socket saw the session end before it", async () => {
    const { transport, asked } = closingSockets([
      frameSocketCloseCodes.sessionEnded,
    ]);
    await failure(transport.call("{}"));

    await transport.files?.download("files", "file-1");
    await failure(transport.call("{}"));

    expect(asked).toStrictEqual([
      "socket",
      "save",
      "key",
      `${pageRenewPath} ${JSON.stringify({ key: "key-1" })}`,
      "socket",
    ]);
  });

  it("fails a call with the refusal for good that came while its connection's renewal failed, connecting no more", async () => {
    const key = Promise.withResolvers<string>();
    const { link, transport, asked } = closingSockets(
      [held, frameSocketCloseCodes.sessionEnded],
      async () => await key.promise
    );
    await link.live();
    link.again();
    await failure(transport.call("{}"));
    const renewing = failure(transport.call("{}"));
    await vi.waitFor(() => {
      expect(asked).toContain("key");
    });

    core.open[0]?.closeWith(frameSocketCloseCodes.refused);
    key.reject(new Error("The page is gone."));
    const call = await renewing;
    const next = await failure(transport.call("{}"));

    expect({
      call,
      next,
      sockets: asked.filter((one) => one === "socket"),
    }).toStrictEqual({
      call: "request.forbidden",
      next: "request.forbidden",
      sockets: ["socket", "socket"],
    });
  });

  it("fails a call with the refusal for good that came while its connection renewed, connecting no more", async () => {
    const key = Promise.withResolvers<string>();
    const { link, transport, asked } = closingSockets(
      [held, frameSocketCloseCodes.sessionEnded],
      async () => await key.promise
    );
    // A socket still open as the frame moves on (a preview's new code),
    // then one whose session ended: the next call renews first.
    await link.live();
    link.again();
    await failure(transport.call("{}"));
    const renewing = failure(transport.call("{}"));
    await vi.waitFor(() => {
      expect(asked).toContain("key");
    });

    core.open[0]?.closeWith(frameSocketCloseCodes.refused);
    key.resolve("key-1");
    const call = await renewing;
    const next = await failure(transport.call("{}"));

    expect({
      call,
      next,
      sockets: asked.filter((one) => one === "socket"),
    }).toStrictEqual({
      call: "request.forbidden",
      next: "request.forbidden",
      sockets: ["socket", "socket"],
    });
  });

  it("tells a query to follow again at once only when the frame closed its socket to take new code, not on a heartbeat drop, a rate limit or a core close", async () => {
    const { link, transport, drop } = closingSockets([held, held, held, held]);
    const told: (boolean | undefined)[] = [];
    const follow = (): void => {
      void failure(
        transport.watch(
          "{}",
          () => null,
          (again) => {
            told.push(again);
          }
        )
      );
    };
    follow();
    await vi.waitFor(() => {
      expect(core.open).toHaveLength(1);
    });

    // A preview's new code: the frame lets go of its socket, which closes.
    link.again();
    core.open[0]?.closeWith(1000);
    await vi.waitFor(() => {
      expect(told).toHaveLength(1);
    });

    // Heartbeat finds core unreachable while a call holds it: real loss.
    const release = link.hold();
    follow();
    await vi.waitFor(() => {
      expect(core.open).toHaveLength(2);
    });
    drop();
    core.open[1]?.closeWith(1000);
    await vi.waitFor(() => {
      expect(told).toHaveLength(2);
    });
    release();

    // `again` races with core's 4429 close: the refusal wins.
    follow();
    await vi.waitFor(() => {
      expect(core.open).toHaveLength(3);
    });
    link.again();
    core.open[2]?.closeWith(frameSocketCloseCodes.rateLimited);
    await vi.waitFor(() => {
      expect(told).toHaveLength(3);
    });

    // Core goes away under the next.
    follow();
    await vi.waitFor(() => {
      expect(core.open).toHaveLength(4);
    });
    core.open[3]?.closeWith(1006);
    await vi.waitFor(() => {
      expect(told).toHaveLength(4);
    });

    expect(told).toStrictEqual([true, false, false, false]);
  });

  it("tells the page of a call on a socket core closed for a refusal (4403), as of a call answered with a failure", async () => {
    const told: (string | null)[] = [];
    const { transport } = closingSockets(
      [frameSocketCloseCodes.refused],
      undefined,
      {
        called: ({ code }) => {
          told.push(code);
        },
      }
    );

    const refused = await failure(transport.call("{}"));

    expect({ refused, told }).toStrictEqual({
      refused: "request.forbidden",
      told: ["request.forbidden"],
    });
  });

  it.each(["call", "live query", "stream"] as const)(
    "tells the page of a %s core refused with role.forbidden, as of a call answered with a failure, and that one was lost",
    async (what) => {
      const told: unknown[] = [];
      let lost = false;
      /** Core's refusal of the builder removed from the App; a lost answer, with no code, once `lost`. */
      const refuse = (): Error =>
        lost
          ? new Error("The call failed.")
          : Object.assign(new Error("Refused."), { code: "role.forbidden" });
      vi.stubGlobal(
        "fetch",
        async () =>
          await Promise.resolve(
            lost
              ? new Response(null, { status: 502 })
              : Response.json(
                  { code: "role.forbidden", message: "Refused." },
                  { status: 403 }
                )
          )
      );
      const socket: Pick<PageFrameApi, "call" | "watchQuery"> = {
        call: async () => {
          await Promise.resolve();
          throw refuse();
        },
        watchQuery: async () => {
          await Promise.resolve();
          throw refuse();
        },
      };
      const link: FrameLink = {
        ...frameLink(mark, wordingPage),
        live: async () =>
          // SAFETY: the transport asks the socket for these two methods alone.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
          await Promise.resolve(socket as RpcStub<PageFrameApi>),
      };
      const transport = frameTransport(link, wordingPage, {
        called: (call) => {
          told.push(call);
        },
      });
      const request = JSON.stringify({
        reference: { name: "emails.top", kind: "action" },
        args: { secret: "never told" },
      });
      const asks = {
        call: async () => await transport.call(request),
        "live query": async () =>
          await transport.watch(
            request,
            () => null,
            () => {
              // Never followed.
            }
          ),
        stream: async () =>
          await transport.stream?.("stream", request, () => {
            // Never answered.
          }),
      };

      const refused = await failure(asks[what]());
      lost = true;
      await failure(asks[what]());

      expect({ refused, told }).toStrictEqual({
        refused: "role.forbidden",
        told: [
          {
            name: "emails.top",
            kind: "action",
            outcome: "failed",
            code: "role.forbidden",
            waiting: 0,
          },
          {
            name: "emails.top",
            kind: "action",
            outcome: "lost",
            code: null,
            waiting: 0,
          },
        ],
      });
    }
  );

  it("tells the page of a live query's first answer, then each time it starts or stops failing, and how many still wait", async () => {
    const told: unknown[] = [];
    const seen: unknown[] = [];
    const socket: Pick<PageFrameApi, "call" | "watchQuery"> = {
      call: async () => await Promise.resolve({}),
      watchQuery: async (_request, onSnapshot) => {
        await onSnapshot({ revision: 1, result: { ok: true, value: ["a"] } });
        await onSnapshot({ revision: 2, result: { ok: true, value: ["b"] } });
        await onSnapshot({
          revision: 3,
          result: {
            ok: false,
            error: {
              code: "app.preview_outdated",
              message: "Outdated.",
              category: "operational",
              retryable: false,
              requestId: "req-1",
            },
          },
        });
        return {
          release: async () => {
            await Promise.resolve();
          },
          endedBy: async () => await Promise.resolve(null),
          [Symbol.dispose]: () => {
            // Disposed.
          },
        };
      },
    };
    const link: FrameLink = {
      ...frameLink(mark, wordingPage),
      live: async () =>
        // SAFETY: the transport asks the socket for these two methods alone.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        await Promise.resolve(socket as RpcStub<PageFrameApi>),
    };
    const transport = frameTransport(link, wordingPage, {
      called: ({ outcome: went, code, waiting }) => {
        told.push({ outcome: went, code, waiting });
      },
    });
    const slow = Promise.withResolvers<unknown>();
    socket.call = async () => await slow.promise;
    const calling = transport.call("{}");

    const subscription = await transport.watch(
      "{}",
      (snapshot) => {
        seen.push(snapshot);
      },
      () => {
        // Not lost.
      }
    );
    subscription.release();
    slow.resolve({ result: { ok: true, value: null } });
    await calling;

    expect({ told, snapshots: seen.length }).toStrictEqual({
      told: [
        { outcome: "succeeded", code: null, waiting: 1 },
        { outcome: "failed", code: "app.preview_outdated", waiting: 1 },
        { outcome: "succeeded", code: null, waiting: 0 },
      ],
      snapshots: 3,
    });
  });
});
