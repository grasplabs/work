import { frameSocketClosed } from "@grasp-os/shared/page-limits";
import type { RpcStub } from "capnweb";
import { describe, expect, it } from "vite-plus/test";

import { frameLink, frameTransport } from "../src/app/frame-link.ts";
import type { FrameOwn } from "../src/app/frame-link.ts";
import type { PageBridge } from "../src/app/page-bridge.ts";

// A frame's own link to its App (frame-link.ts), over the socket its
// start-up script opens (`FrameOwn.socket`), as core closes it: a refusal
// for good is the call's own coded failure and is never asked again; a
// session that ended, before its time or at it, renews the cookie before
// the next connection. Core's side is app-host-calls.test.ts's.

/**
 * A socket core closes as it opens, with `code` and `reason`: what a
 * browser sees of a refused upgrade (core's app-frame-rpc.ts).
 */
class ClosedAtOnce extends EventTarget {
  readyState: WebSocket["readyState"] = WebSocket.CONNECTING;
  binaryType: BinaryType = "blob";

  constructor(code: number, reason: string) {
    super();
    queueMicrotask(() => {
      this.readyState = WebSocket.OPEN;
      this.dispatchEvent(new Event("open"));
      this.readyState = WebSocket.CLOSED;
      this.dispatchEvent(new CloseEvent("close", { code, reason }));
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

/** The stand-in as the socket Cap'n Web takes. */
const closedAtOnce = (code: number, reason: string): WebSocket => {
  const socket: EventTarget &
    Pick<WebSocket, "readyState" | "binaryType" | "send" | "close"> =
    new ClosedAtOnce(code, reason);
  // SAFETY: Cap'n Web reads a socket's state, binary type, sending,
  // closing and events alone, all of which the stand-in has.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return socket as WebSocket;
};

/**
 * The start-up script's capabilities with sockets core closes as `codes`
 * says, one code for each socket opened in turn: what was opened, and
 * each renewal asked.
 */
const ownClosing = (codes: readonly number[]) => {
  const asked: string[] = [];
  const own: FrameOwn = {
    fetch: async () => await Promise.resolve(new Response(null)),
    socket: () => {
      const code = codes[asked.filter((what) => what === "socket").length];
      asked.push("socket");
      return closedAtOnce(code ?? 1000, "Closed.");
    },
    renew: async () => {
      asked.push("renew");
      await Promise.resolve();
    },
    save: async () => {
      await Promise.resolve();
    },
  };
  return { own, asked };
};

/** The bridge's methods the link asks of the page. */
const bridge: Pick<PageBridge, "words" | "keepAlive" | "letGo"> = {
  words: async (_code, message) => await Promise.resolve(message),
  keepAlive: () => {
    // Nothing to keep: no call here waits on a socket that stays open.
  },
  letGo: () => {
    // As above.
  },
};

/** A page that says core's refusals as they came. */
// SAFETY: the link asks the page for these three methods alone.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
const page = (): RpcStub<PageBridge> => bridge as RpcStub<PageBridge>;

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
  it.each([
    [frameSocketClosed.noBuild, "app.preview_outdated"],
    [frameSocketClosed.refused, "request.forbidden"],
  ])(
    "fails a call core refused the frame for good (%s) with the refusal, and never connects again",
    async (code, refused) => {
      const { own, asked } = ownClosing([code]);
      const transport = frameTransport(frameLink(own, page), page);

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
    const { own, asked } = ownClosing([frameSocketClosed.rateLimited]);
    const transport = frameTransport(frameLink(own, page), page);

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
    "renews the cookie before connecting again once the session %s",
    async (_why, code) => {
      const { own, asked } = ownClosing([code]);
      const transport = frameTransport(frameLink(own, page), page);

      await failure(transport.call("{}"));
      await failure(transport.call("{}"));

      expect(asked).toStrictEqual(["socket", "renew", "socket"]);
    }
  );
});
