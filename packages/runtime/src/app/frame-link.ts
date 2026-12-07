import type { PreviewAt } from "@grasp-os/shared/chat";
import { isPlainObject } from "@grasp-os/shared/json";
import {
  appFunctionPath,
  frameSocketClosed,
  pageBuildHeader,
  pageBuildParameter,
  pageLivePath,
  pageProblemsPath,
  pageRenewPath,
} from "@grasp-os/shared/page-limits";
import type { PageFrameApi, PageProblem } from "@grasp-os/shared/pages";
import { newWebSocketRpcSession } from "capnweb";
import type { RpcStub } from "capnweb";

import { refusal } from "./client-shared.ts";
import type { ClientTransport, StreamLink } from "./client-transport.ts";
import { channelFiles, fileChannel } from "./file-channel.ts";
import type { FileTransport } from "./file-transport.ts";
import type { PageBridge } from "./page-bridge.ts";

// A frame's own link to its App, at the App's own address (core's
// app-hosts.ts and app-frame-rpc.ts): its calls and live queries over one
// socket, its streams, files and problems as requests of its own, each
// with core's mark of the build the frame's document was handed, for the
// person the address's cookie names. Grasp's page around the frame is
// asked only for what is the page's alone (page-bridge.ts): a renewal's
// key once the session the cookie named ended, a decision confirmed, a
// link opened, core's refusals in the person's words.

/** A save of the App's own file: the bytes at `address`, a URL of the frame's, as `name`. */
export type SaveFile = (address: string, name: string) => void;

/**
 * What the frame's start-up script (core's page-frame.ts) hands the
 * runtime alone, before any of the App's code runs: core's mark of the
 * build its document runs, and `saving`, one save for an act of the
 * person's in the frame (none without one, or once it was spent).
 */
export interface FrameOwn {
  readonly build: string | undefined;
  readonly saving: () => SaveFile | null;
}

/** The frame's socket to its App, as Cap'n Web holds it. */
type Live = RpcStub<PageFrameApi>;

/** The frame's link to its App (see the header). */
export interface FrameLink {
  /** The socket's API, connected again once the last one closed. */
  readonly live: () => Promise<Live>;
  /**
   * Closes the socket, so everything followed over it is followed again
   * on the next: what a preview does once its draft's new code runs.
   */
  readonly again: () => void;
  /** One request of the frame's own, renewed and sent again once if its session ended. */
  readonly fetch: (path: string, init: RequestInit) => Promise<Response>;
  /** Reports a problem of the page at `path`, a draft's preview's at `at`. */
  readonly report: (problem: PageProblem, path: string, at?: PreviewAt) => void;
  /** A save for the person's act in the frame (`FrameOwn`). */
  readonly saving: FrameOwn["saving"];
}

/** A lost answer: no code, which the client sends again. */
const lostError = (): Error => new Error("The call failed.");

/**
 * The frame's link to its App, with what its start-up script handed the
 * runtime (`FrameOwn`), and `page`, Grasp's page around it.
 */
export const frameLink = (
  { build, saving }: FrameOwn,
  page: () => RpcStub<PageBridge>
): FrameLink => {
  let current: Promise<Live> | undefined;
  let renewing: Promise<void> | undefined;
  /** Whether the session the cookie named ended: renewed before the next connection. */
  let ended = false;

  /**
   * Takes a new cookie for the person's session now, with a key Grasp's
   * page hands for this address (core's app-hosts.ts `renewResponse`),
   * once however many ask together.
   */
  const renew = async (): Promise<void> => {
    renewing ??= (async () => {
      try {
        const key = await page().renew();
        const response = await fetch(pageRenewPath, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ key }),
        });
        if (!response.ok) {
          throw lostError();
        }
        ended = false;
      } finally {
        renewing = undefined;
      }
    })();
    await renewing;
  };

  /** The sockets open now: the current one, and one closing. */
  const sockets = new Set<WebSocket>();
  /** Which connection is current: one that closed forgets only itself. */
  let generation = 0;

  /**
   * The socket to the App, with `build` named: renewing first once the
   * session ended. `forget` lets the next call connect again: once it
   * closed, or failed to open.
   */
  const connect = async (forget: () => void): Promise<Live> => {
    try {
      if (ended) {
        await renew();
      }
    } catch (error) {
      forget();
      throw error;
    }
    const url = new URL(pageLivePath, location.href);
    url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
    if (build !== undefined) {
      url.searchParams.set(pageBuildParameter, build);
    }
    const socket = new WebSocket(url);
    socket.addEventListener("close", (event) => {
      ended ||= event.code === frameSocketClosed.sessionEnded;
      // The next call connects again, renewing first once the session
      // ended; a refusal for good (`refused`, `noBuild`) is refused
      // again, and the page, following the App's version, says why.
      forget();
    });
    sockets.add(socket);
    socket.addEventListener("close", () => {
      sockets.delete(socket);
    });
    return newWebSocketRpcSession<PageFrameApi>(socket);
  };

  const live = async (): Promise<Live> => {
    if (current === undefined) {
      generation += 1;
      const mine = generation;
      current = connect(() => {
        if (generation === mine) {
          current = undefined;
        }
      });
    }
    return await current;
  };

  const ownFetch = async (
    path: string,
    init: RequestInit
  ): Promise<Response> => {
    const send = async (): Promise<Response> => {
      const headers = new Headers(init.headers);
      if (build !== undefined) {
        headers.set(pageBuildHeader, build);
      }
      return await fetch(path, { ...init, headers });
    };
    const response = await send();
    // The session the cookie named ended: renewed, and sent once more. A
    // body is sent again only when it can be (a string or bytes, never a
    // stream).
    if (response.status !== 401 || init.body instanceof ReadableStream) {
      return response;
    }
    await response.body?.cancel();
    await renew();
    return await send();
  };

  return {
    live,
    again: () => {
      current = undefined;
      for (const socket of sockets) {
        socket.close();
      }
    },
    fetch: ownFetch,
    report: (problem, path, at) => {
      void (async () => {
        try {
          await ownFetch(pageProblemsPath, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              path,
              problem,
              ...(at === undefined ? {} : { at }),
            }),
          });
        } catch {
          // Reporting must never fail the page, or report itself.
        }
      })();
    },
    saving,
  };
};

/** Core's refusal in `response`, with its code; a lost answer without. */
const refusalIn = async (response: Response): Promise<Error> => {
  let answer: unknown;
  try {
    answer = await response.json();
  } catch {
    return lostError();
  }
  return isPlainObject(answer) &&
    typeof answer.code === "string" &&
    typeof answer.message === "string"
    ? refusal(answer.code, answer.message)
    : lostError();
};

/** Whether `frame` ends a stream: its result, or a refusal. */
const isTerminal = (frame: unknown): boolean =>
  typeof frame === "object" &&
  frame !== null &&
  "type" in frame &&
  (frame.type === "result" || frame.type === "refused");

/**
 * Hands `body`'s frames, one JSON line each, to `onFrame`, until the
 * result, the end of the connection (then `{ type: "closed" }`) or `stop`.
 */
const readFrames = async (
  body: ReadableStream<Uint8Array>,
  onFrame: (frame: unknown) => Promise<void>,
  stop: AbortSignal
): Promise<void> => {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  let ended = false;
  try {
    while (!(ended || stop.aborted)) {
      // oxlint-disable-next-line no-await-in-loop -- one chunk after another
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      buffered += decoder.decode(value, { stream: true });
      const lines = buffered.split("\n");
      buffered = lines.pop() ?? "";
      for (const line of lines) {
        const frame: unknown = JSON.parse(line);
        // oxlint-disable-next-line no-await-in-loop -- in order, one at a time
        await onFrame(frame);
        ended ||= isTerminal(frame);
      }
    }
  } catch {
    // The connection broke, or a line wasn't one: closed, below.
  } finally {
    await reader.cancel().catch(() => null);
  }
  if (!(ended || stop.aborted)) {
    await onFrame({ type: "closed" });
  }
};

/**
 * What a frame's refusal from core reads as for the person: its message in
 * the page's words for its code (`PageBridge.words`), its code and shape
 * as they were; as it is when the page can't say.
 */
const inWords = async <T>(
  page: () => RpcStub<PageBridge>,
  error: T
): Promise<T> => {
  if (
    typeof error !== "object" ||
    error === null ||
    !("code" in error) ||
    typeof error.code !== "string"
  ) {
    return error;
  }
  const details =
    "details" in error && isPlainObject(error.details)
      ? error.details
      : undefined;
  try {
    const message = await page().words(
      error.code,
      "message" in error && typeof error.message === "string"
        ? error.message
        : "",
      ...(typeof details?.output === "string" ? [details.output] : [])
    );
    if (error instanceof Error) {
      error.message = message;
      return error;
    }
    return { ...error, message };
  } catch {
    return error;
  }
};

/** `files`, each refusal in the page's words (`inWords`). */
const filesInWords = (
  page: () => RpcStub<PageBridge>,
  files: FileTransport
): FileTransport => {
  const worded = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      throw await inWords(page, error);
    }
  };
  return {
    upload: async (...args) =>
      await worded(async () => await files.upload(...args)),
    read: async (...args) =>
      await worded(async () => await files.read(...args)),
    download: async (...args) => {
      await worded(async () => {
        await files.download(...args);
      });
    },
    delete: async (...args) => {
      await worded(async () => {
        await files.delete(...args);
      });
    },
  };
};

/**
 * `answer`, a call's or a push's `{ result }`, or a stream's `refused`
 * frame, its failure in the page's words (`inWords`).
 */
const answerInWords = async (
  page: () => RpcStub<PageBridge>,
  answer: unknown
): Promise<unknown> => {
  if (typeof answer !== "object" || answer === null) {
    return answer;
  }
  if ("type" in answer && answer.type === "refused" && "error" in answer) {
    return { ...answer, error: await inWords(page, answer.error) };
  }
  if (
    !("result" in answer) ||
    typeof answer.result !== "object" ||
    answer.result === null ||
    !("ok" in answer.result) ||
    answer.result.ok !== false ||
    !("error" in answer.result)
  ) {
    return answer;
  }
  return {
    ...answer,
    result: {
      ...answer.result,
      error: await inWords(page, answer.result.error),
    },
  };
};

/** A subscription core answered over the socket. */
type HeldSubscription = Awaited<ReturnType<Live["watchQuery"]>>;

/**
 * Releases `subscription` and lets go of its stub: Cap'n Web keeps what a
 * session was handed until its stub is disposed of, so a released
 * subscription must be both.
 */
const releaseQuietly = async (
  subscription: HeldSubscription
): Promise<void> => {
  try {
    await subscription.release();
  } catch {
    // Core lets go of it anyway once the socket closes.
  } finally {
    subscription[Symbol.dispose]();
  }
};

/** Runs `call` on the page, never failing the frame if the page can't. */
const quietly = async (call: () => Promise<unknown>): Promise<void> => {
  try {
    await call();
  } catch {
    // The page went away: nothing of the frame's waits on it.
  }
};

/** What a frame's transport tells its page of a preview's calls (`PageBridge.called`). */
export interface FrameCalls {
  /** A call was answered: the code it failed with, or null. */
  readonly called?: (code: string | null) => void;
  /**
   * A card picture's frame alone: what answers its calls and live queries
   * in place of its App (`PageBridge.sample`).
   */
  readonly sample?: (request: string) => Promise<unknown>;
}

/** The code a call's answer failed with, or null. */
const failedWith = (answer: unknown): string | null => {
  if (typeof answer !== "object" || answer === null || !("result" in answer)) {
    return null;
  }
  const { result } = answer;
  if (
    typeof result !== "object" ||
    result === null ||
    !("error" in result) ||
    typeof result.error !== "object" ||
    result.error === null ||
    !("code" in result.error) ||
    typeof result.error.code !== "string"
  ) {
    return null;
  }
  return result.error.code;
};

/**
 * The session client's transport of a frame over `link`, its own link to
 * its App, with what is the page's alone asked of `page`: calls and live
 * queries over the socket, streams, files and problems as requests of the
 * frame's own, links, decisions and the leave guard on the page. Core's
 * letting go of a query's callback reaches it as the callback's disposal
 * (Cap'n Web disposes of a callback once nothing can call it any more),
 * which the client reads as a lost subscription; a socket that closed
 * fails what waited on it with no code, as an answer lost.
 */
export const frameTransport = (
  link: FrameLink,
  page: () => RpcStub<PageBridge>,
  { called, sample }: FrameCalls = {}
): ClientTransport => {
  const post = async (
    what: "stream" | "attach" | "cancel",
    request: string,
    signal?: AbortSignal
  ): Promise<Response> => {
    let response: Response;
    try {
      response = await link.fetch(`${appFunctionPath}/${what}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: request,
        ...(signal === undefined ? {} : { signal }),
      });
    } catch {
      throw lostError();
    }
    if (!response.ok) {
      throw await inWords(page, await refusalIn(response));
    }
    return response;
  };
  return {
    call: async (request) => {
      if (sample !== undefined) {
        return await sample(request);
      }
      const live = await link.live();
      let answer: unknown;
      try {
        answer = await live.call(request);
      } catch (error) {
        throw await inWords(page, error);
      }
      called?.(failedWith(answer));
      return await answerInWords(page, answer);
    },
    watch: async (request, onSnapshot, onLost) => {
      if (sample !== undefined) {
        // One answer, which a picture never sees change.
        onSnapshot({ revision: 1, result: await sample(request) });
        return {
          release: () => {
            // Nothing is followed.
          },
        };
      }
      // The subscription's stub, once core answered, and whether core let
      // go of it first; its stub is let go of once, whichever comes.
      const state: { held?: HeldSubscription; lost: boolean; gone: boolean } = {
        lost: false,
        gone: false,
      };
      const letGo = (): void => {
        if (state.held !== undefined && !state.gone) {
          state.gone = true;
          state.held[Symbol.dispose]();
        }
      };
      const callback = Object.assign(
        async (snapshot: unknown): Promise<unknown> =>
          onSnapshot(await answerInWords(page, snapshot)),
        {
          [Symbol.dispose]: (): void => {
            state.lost = true;
            letGo();
            onLost();
          },
        }
      );
      const live = await link.live();
      try {
        state.held = await live.watchQuery(request, callback);
      } catch (error) {
        throw await inWords(page, error);
      }
      if (state.lost) {
        letGo();
      }
      return {
        release: () => {
          if (state.held !== undefined && !state.gone) {
            state.gone = true;
            void releaseQuietly(state.held);
          }
        },
      };
    },
    stream: async (what, request, onFrame): Promise<StreamLink> => {
      const stop = new AbortController();
      const response = await post(what, request, stop.signal);
      if (response.body === null) {
        throw lostError();
      }
      void readFrames(
        response.body,
        async (frame) => {
          onFrame(await answerInWords(page, frame));
        },
        stop.signal
      );
      return {
        release: () => {
          stop.abort();
        },
      };
    },
    cancelStream: async (request) => {
      const response = await post("cancel", request);
      try {
        const answer: unknown = await response.json();
        return answer;
      } catch {
        throw lostError();
      }
    },
    files: filesInWords(
      page,
      channelFiles(fileChannel(link.fetch), link.saving)
    ),
    links: {
      open: async (resource, url) => {
        try {
          await page().openLink(resource, url);
        } catch (error) {
          throw await inWords(page, error);
        }
      },
    },
    // The page asks the person to confirm in its own dialog, then answers
    // with the confirmation it minted (page-host.ts): the frame never
    // holds one.
    decisions: {
      respond: async (run, decision, answer) =>
        await page().decide(run, decision, answer),
    },
    leaveGuard: (guarded) => {
      void quietly(async () => {
        await page().leaveGuard(guarded);
      });
    },
  };
};
