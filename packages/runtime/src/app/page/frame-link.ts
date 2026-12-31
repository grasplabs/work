import { fileLimits } from "@grasp-os/shared/app-file-limits";
import { deadline, whenAborted, withinTime } from "@grasp-os/shared/deadline";
import { isPlainObject } from "@grasp-os/shared/json";
import {
  appFunctionPath,
  frameSocketCloseCodes,
  frameSocketErrorCodes,
  pageBuildHeader,
  pageLivePath,
  pageLiveProtocol,
  pageProblemsPath,
  pageRenewPath,
} from "@grasp-os/shared/page-limits";
import type { PageFrameApi, PageProblem } from "@grasp-os/shared/pages";
import type { PreviewAt } from "@grasp-os/shared/previews";
import { newWebSocketRpcSession } from "capnweb";
import type { RpcStub } from "capnweb";

import { refusal, refusalIn } from "../client/client-shared.ts";
import type {
  ClientTransport,
  StreamLink,
} from "../client/client-transport.ts";
import type { FileTransport } from "../client/file-transport.ts";
import { channelFiles, fileChannel } from "./file-channel.ts";
import { codeOf } from "./file-requests.ts";
import type { CoreFetch } from "./file-requests.ts";
import type { FrameCall, PageBridge } from "./page-bridge.ts";

// A frame's own link to its App, at the App's own address (core's
// apps/pages/address-route.ts and apps/pages/frame-rpc.ts): its calls and
// live queries over one socket, its streams, files and problems as requests
// of its own, each with core's mark of the build the frame's document was
// handed, for the person the address's cookie names. The mark names a build,
// nothing else: it holds no person and no session, and the App's code may
// read it. Grasp's page around the frame is asked only for what is the page's
// alone (page-bridge.ts): a decision confirmed, a link opened, a file saved,
// a key that renews the cookie, core's refusals in the person's words, and
// hearing from core while a call waits (`PageBridge.keepAlive`).

/** Where the frame's socket to its App opens, on its own address. */
const liveAddress = (): string =>
  `${location.protocol === "http:" ? "ws:" : "wss:"}//${location.host}${pageLivePath}`;

/** The frame's socket to its App, as Cap'n Web holds it. */
type Live = RpcStub<PageFrameApi>;

/**
 * How a connection closed: the refusal core closed its socket for, or
 * that the frame closed it itself (`FrameLink.again`).
 */
interface Closing {
  why?: Error;
  again?: true;
}

/** The frame's link to its App (see the header). */
export interface FrameLink {
  /**
   * The socket's API, connected again once the last one closed; refused
   * for good once core refused the frame for good (`frameSocketCloseCodes`).
   */
  readonly live: () => Promise<Live>;
  /**
   * What a call on `live` that failed with `error` fails with: the
   * refusal core closed its socket for, when it did; else `error`.
   */
  readonly failure: (live: Live, error: unknown) => unknown;
  /**
   * Whether `live`'s socket closed through `again`: what was followed
   * over it is followed again at once, no loss of core's.
   */
  readonly closedAgain: (live: Live) => boolean;
  /**
   * Holds the page's heartbeat while a call waits on the socket
   * (`PageBridge.keepAlive`): once the page finds core no longer
   * answers, the socket is let go of, and every call on it fails as
   * lost, which the client sends again under its key. Returns what lets
   * go of it.
   */
  readonly hold: () => () => void;
  /**
   * Closes the socket, so everything followed over it is followed again
   * on the next: what a preview does once its draft's new code runs.
   */
  readonly again: () => void;
  /**
   * One request of the frame's own at its App's address, with the mark:
   * renewed and sent once more if the session its cookie named ended
   * (its wait on the renewal stopped by its `signal` too), unless its
   * body is a stream, which is sent once.
   */
  readonly fetch: CoreFetch;
  /**
   * Renews the cookie, once however many ask together: what Grasp's page
   * asks once core refused a save at its address, which the page's hidden
   * frame follows with the cookie (`PageBridge.renewal`).
   */
  readonly renew: () => Promise<void>;
  /** Reports a problem of the page at `path`, a draft's preview's at `at`. */
  readonly report: (problem: PageProblem, path: string, at?: PreviewAt) => void;
}

/** Runs `call` on the page, never failing the frame if the page can't. */
const quietly = async (call: () => Promise<unknown>): Promise<void> => {
  try {
    await call();
  } catch {
    // The page went away: nothing of the frame's waits on it.
  }
};

/** A lost answer: no code, which the client sends again. */
const lostError = (): Error => new Error("The call failed.");

/**
 * The frame's link to its App, naming `build` (core's mark of the build
 * its document runs; none for a build that calls nothing), with `page`,
 * Grasp's page around it.
 */
export const frameLink = (
  build: string | undefined,
  page: () => RpcStub<PageBridge>
): FrameLink => {
  /**
   * Whether the session the cookie named ended, which a socket's close
   * says: renewed before the next connection. Any renewal ends it.
   */
  let ended = false;
  /**
   * A new cookie for the person signed in on the page now: a key the
   * page asks core for, posted to the address's renewal (core's
   * apps/pages/address-route.ts `renewResponse`); none once `signal` gave up
   * on it, so an older key never takes the place of a newer cookie.
   */
  const renewOnce = async (signal: AbortSignal): Promise<void> => {
    const key = await page().renew();
    signal.throwIfAborted();
    const answer = await fetch(pageRenewPath, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key }),
      signal,
    });
    if (!answer.ok) {
      throw lostError();
    }
    ended = false;
  };
  /** A renewal under way, which every request that needs one waits on. */
  let renewing: Promise<void> | undefined;
  /**
   * `renewOnce`, given up on as lost after `fileLimits.chunkSendMs`, as a
   * request of the frame's own is: the page waits out its connection to
   * core for as long as it takes. Once it ended, however, the next asks
   * afresh.
   */
  const renewal = async (): Promise<void> => {
    const limit = deadline(fileLimits.chunkSendMs);
    try {
      await Promise.race([renewOnce(limit.signal), whenAborted(limit.signal)]);
    } catch (error) {
      throw limit.stopped() === "timeout" ? lostError() : error;
    } finally {
      limit.clear();
      renewing = undefined;
    }
  };
  /**
   * The renewal, once however many ask together: each stops waiting once
   * its own request is stopped (`signal`), the renewal going on for the
   * others.
   */
  const renew = async (signal?: AbortSignal): Promise<void> => {
    renewing ??= renewal();
    const current = renewing;
    await withinTime(
      async () => {
        await current;
      },
      fileLimits.chunkSendMs,
      signal
    );
  };
  const ownFetch: CoreFetch = async (path, init) => {
    const once = async (): Promise<Response> => {
      const headers = new Headers(init.headers);
      if (build !== undefined) {
        headers.set(pageBuildHeader, build);
      }
      return await fetch(path, { ...init, headers });
    };
    const response = await once();
    if (response.status !== 401 || init.body instanceof ReadableStream) {
      return response;
    }
    await response.body?.cancel();
    await renew(init.signal ?? undefined);
    return await once();
  };
  let current: Promise<Live> | undefined;
  /** Core's refusal for good, once it closed a socket with one. */
  let refused: Error | undefined;
  /**
   * How each connection closed: the refusal core closed its socket for,
   * or that the frame closed it itself (`again`).
   */
  const closedFor = new WeakMap<Live, Closing>();

  /** The sockets open now, the current one and one closing, each with how it closed. */
  const sockets = new Map<WebSocket, Closing>();
  /** Which connection is current: one that closed forgets only itself. */
  let generation = 0;

  /**
   * The socket to the App, connection `mine`: renewing first once the
   * session ended. `forget` lets the next call connect again: once it
   * closed, or failed to open. Refused for good while it renewed, it
   * fails with the refusal; superseded (`again`, a newer connection), it
   * opens none: its calls are lost, and sent again on the current one.
   */
  const connect = async (mine: number, forget: () => void): Promise<Live> => {
    try {
      if (ended) {
        await renew();
      }
    } catch {
      forget();
      throw refused ?? lostError();
    }
    if (refused !== undefined) {
      forget();
      throw refused;
    }
    if (generation !== mine) {
      throw lostError();
    }
    // Its mark offered beside core's own subprotocol, which alone core
    // answers with.
    const socket = new WebSocket(
      liveAddress(),
      build === undefined ? [pageLiveProtocol] : [pageLiveProtocol, build]
    );
    const closing: Closing = {};
    // Heard before Cap'n Web hears the close, and fails the calls on it:
    // each then finds what core refused it for (`failure`).
    socket.addEventListener("close", (event) => {
      ended ||=
        event.code === frameSocketCloseCodes.sessionEnded ||
        event.code === frameSocketCloseCodes.sessionExpired;
      const code = frameSocketErrorCodes[event.code];
      if (code !== undefined) {
        const why = refusal(code, event.reason);
        closing.why = why;
        // Past the person's requests, the next call connects again; any
        // other refusal stands for as long as the frame does.
        if (event.code !== frameSocketCloseCodes.rateLimited) {
          refused = why;
        }
      }
      sockets.delete(socket);
      // The next call connects again, renewing first once the session
      // ended.
      forget();
    });
    const session = newWebSocketRpcSession<PageFrameApi>(socket);
    closedFor.set(session, closing);
    sockets.set(socket, closing);
    return session;
  };

  const live = async (): Promise<Live> => {
    if (refused !== undefined) {
      throw refused;
    }
    if (current === undefined) {
      generation += 1;
      const mine = generation;
      current = connect(mine, () => {
        if (generation === mine) {
          current = undefined;
        }
      });
    }
    return await current;
  };

  const close = (forAgain: boolean): void => {
    // A connection still renewing opens no socket now (`connect`).
    generation += 1;
    current = undefined;
    for (const [socket, closing] of sockets) {
      if (forAgain) {
        closing.again = true;
      }
      socket.close();
    }
  };
  const dropped = (): void => {
    close(false);
  };
  const again = (): void => {
    close(true);
  };

  /** How many calls wait on the socket now (`hold`). */
  let waiting = 0;

  return {
    live,
    failure: (on, error) => closedFor.get(on)?.why ?? error,
    closedAgain: (on) => {
      const closed = closedFor.get(on);
      return closed?.again === true && closed.why === undefined;
    },
    hold: () => {
      waiting += 1;
      if (waiting === 1) {
        void quietly(async () => {
          await page().keepAlive(dropped);
        });
      }
      let held = true;
      return () => {
        if (!held) {
          return;
        }
        held = false;
        waiting -= 1;
        if (waiting === 0) {
          void quietly(async () => {
            await page().letGo();
          });
        }
      };
    },
    again,
    fetch: ownFetch,
    renew: async () => {
      await renew();
    },
    report: (problem, path, at) => {
      void quietly(async () => {
        await ownFetch(pageProblemsPath, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            path,
            problem,
            ...(at === undefined ? {} : { at }),
          }),
        });
      });
    },
  };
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

/** What a frame's transport tells its page of its calls (`PageBridge.called`). */
export interface FrameCalls {
  /**
   * How a call, live query or stream went: each call answered, refused or
   * lost; a live query's first answer, then each time it starts or stops
   * failing, and one let go of before it was answered; a stream refused,
   * or ended with its answer.
   */
  readonly called?: (call: FrameCall) => void;
  /**
   * A card picture's frame alone: what answers its calls and live queries
   * in place of its App (`PageBridge.sample`).
   */
  readonly sample?: (request: string) => Promise<unknown>;
}

/**
 * The code a call's answer, a live query's snapshot or a stream's last
 * frame failed with, or null.
 */
const failedWith = (answer: unknown): string | null => {
  if (typeof answer !== "object" || answer === null) {
    return null;
  }
  if ("type" in answer && answer.type === "refused" && "error" in answer) {
    const code = codeOf(answer.error);
    return typeof code === "string" ? code : null;
  }
  if (!("result" in answer)) {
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

/** The function `request` (a call's, as JSON text) asks, as far as it names one. */
const askedOf = (request: string): Pick<FrameCall, "name" | "kind"> => {
  try {
    const parsed: unknown = JSON.parse(request);
    const reference: unknown =
      typeof parsed === "object" && parsed !== null
        ? Reflect.get(parsed, "reference")
        : undefined;
    if (typeof reference !== "object" || reference === null) {
      return { name: null, kind: null };
    }
    const name: unknown = Reflect.get(reference, "name");
    const kind: unknown = Reflect.get(reference, "kind");
    return {
      name: typeof name === "string" ? name : null,
      kind: typeof kind === "string" ? kind : null,
    };
  } catch {
    return { name: null, kind: null };
  }
};

/** One call, live query or stream of a frame under way (`followCalls`). */
interface FollowedCall {
  /** It was answered: the code it failed with, or null. */
  answered: (code: string | null) => void;
  /** It ended with no answer, if it had none yet. */
  lost: () => void;
}

/**
 * Follows a frame's calls for `called`: begins each with its request, and
 * counts those that still wait for their first answer. A stream isn't
 * counted: it may run on long after the page has all it needs.
 */
const followCalls = (
  called: FrameCalls["called"]
): ((request: string, counted: boolean) => FollowedCall) => {
  if (called === undefined) {
    const ignored: FollowedCall = {
      answered: () => {
        // Nobody asked.
      },
      lost: () => {
        // Nobody asked.
      },
    };
    return () => ignored;
  }
  let waiting = 0;
  return (request, counted) => {
    const asked = askedOf(request);
    let pending = true;
    waiting += counted ? 1 : 0;
    const end = (outcome: FrameCall["outcome"], code: string | null): void => {
      if (pending) {
        pending = false;
        waiting -= counted ? 1 : 0;
      }
      called({ ...asked, outcome, code, waiting });
    };
    return {
      answered: (code) => {
        end(code === null ? "succeeded" : "failed", code);
      },
      lost: () => {
        if (pending) {
          end("lost", null);
        }
      },
    };
  };
};

/**
 * `ask`, what `call` follows: one core refuses (thrown, or its socket
 * closed for a refusal) was answered with its code, as a failure is. A
 * lost answer carries none.
 */
const told = async <T>(
  call: FollowedCall,
  ask: () => Promise<T>
): Promise<T> => {
  try {
    return await ask();
  } catch (error) {
    const code = codeOf(error);
    if (typeof code === "string") {
      call.answered(code);
    } else {
      call.lost();
    }
    throw error;
  }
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
  const follow = followCalls(called);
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
  // Once: what renews the frame's cookie, which the page asks once core
  // refused a save at its address, followed with that cookie.
  void quietly(async () => {
    await page().renewal(link.renew);
  });
  return {
    call: async (request) => {
      if (sample !== undefined) {
        return await sample(request);
      }
      let answer: unknown;
      const followed = follow(request, true);
      const held = link.hold();
      try {
        answer = await told(followed, async () => {
          const live = await link.live();
          try {
            return await live.call(request);
          } catch (error) {
            throw link.failure(live, error);
          }
        });
      } catch (error) {
        throw await inWords(page, error);
      } finally {
        held();
      }
      followed.answered(failedWith(answer));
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
      // The connection it is followed over, the subscription's stub once
      // core answered, and whether core let go of it first; its stub is
      // let go of once, whichever comes.
      const state: {
        on?: Live;
        held?: HeldSubscription;
        lost: boolean;
        gone: boolean;
      } = { lost: false, gone: false };
      const letGo = (): void => {
        if (state.held !== undefined && !state.gone) {
          state.gone = true;
          state.held[Symbol.dispose]();
        }
      };
      const followed = follow(request, true);
      // What the query last answered with: told once, until it changes.
      let last: string | null | undefined;
      const callback = Object.assign(
        async (snapshot: unknown): Promise<unknown> => {
          const failed = failedWith(snapshot);
          if (failed !== last) {
            last = failed;
            followed.answered(failed);
          }
          return onSnapshot(await answerInWords(page, snapshot));
        },
        {
          [Symbol.dispose]: (): void => {
            state.lost = true;
            followed.lost();
            letGo();
            onLost(state.on !== undefined && link.closedAgain(state.on));
          },
        }
      );
      try {
        await told(followed, async () => {
          const live = await link.live();
          state.on = live;
          try {
            state.held = await live.watchQuery(request, callback);
          } catch (error) {
            throw link.failure(live, error);
          }
        });
      } catch (error) {
        throw await inWords(page, error);
      }
      if (state.lost) {
        letGo();
      }
      return {
        release: () => {
          followed.lost();
          if (state.held !== undefined && !state.gone) {
            state.gone = true;
            void releaseQuietly(state.held);
          }
        },
      };
    },
    stream: async (what, request, onFrame): Promise<StreamLink> => {
      const stop = new AbortController();
      const followed = follow(request, false);
      const response = await told(
        followed,
        async () => await post(what, request, stop.signal)
      );
      if (response.body === null) {
        throw lostError();
      }
      void readFrames(
        response.body,
        async (frame) => {
          if (isTerminal(frame)) {
            followed.answered(failedWith(frame));
          }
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
      channelFiles(fileChannel(link.fetch), async (resource, file) => {
        await page().save(resource, file);
      })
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
