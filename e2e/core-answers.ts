/**
 * Waits on core's answer to the call a step's action makes, as the page's
 * own connection to core carries it: watched beside it (Playwright's
 * `websocket` events, as speech.ts watches it), never routed, so it sees
 * the same frames whatever else routes or holds them (call-gate.ts).
 *
 * Cap'n Web gives each `push`, `stream` and `pipe` the page sends the next
 * import ID on that connection, from 1. A method call is a `push` (or a
 * `stream`) of `["pipeline", target, path, args]`, and core answers it with
 * `resolve` or `reject` under that ID.
 */

/** How long a step waits for core's answer to its action's call, once the action is done. */
const answerWaitMs = 30_000;

/** A frame on the page's connection to core. */
interface Frame {
  payload: string | Buffer;
}

/** The page's connection to core, as Playwright watches it. */
export interface WatchedSocket {
  url: () => string;
  on: ((event: "framesent", listener: (frame: Frame) => void) => unknown) &
    ((event: "framereceived", listener: (frame: Frame) => void) => unknown) &
    ((event: "close", listener: () => void) => unknown);
}

/** A page whose connections to core are watched. */
export interface WatchedPage {
  url: () => string;
  on: (
    event: "websocket",
    listener: (socket: WatchedSocket) => void
  ) => unknown;
}

/** The messages of the page's that take the next import ID. */
const takesAnId = new Set(["push", "stream", "pipe"]);

/** The messages of the page's that call a method. */
const calls = new Set(["push", "stream"]);

/** A frame's message, if it is one of Cap'n Web's. */
const messageOf = (frame: Frame): unknown[] | undefined => {
  try {
    const message: unknown = JSON.parse(String(frame.payload));
    return Array.isArray(message) ? message : undefined;
  } catch {
    return undefined;
  }
};

/** The method a call names, as its path written as JSON. */
const methodOf = (expression: unknown): string | undefined => {
  if (!Array.isArray(expression) || expression[0] !== "pipeline") {
    return undefined;
  }
  const path: unknown = expression[2];
  return Array.isArray(path) && path.every((part) => typeof part === "string")
    ? JSON.stringify(path)
    : undefined;
};

/**
 * The code of the error core refused a call with, as Cap'n Web writes an
 * error (`["error", name, message, stack, props]`, its `code` in `props`);
 * otherwise what it sent, as JSON.
 */
const refusalOf = (value: unknown): string => {
  if (Array.isArray(value) && value[0] === "error") {
    const props: unknown = value[4];
    const code: unknown =
      typeof props === "object" && props !== null
        ? Reflect.get(props, "code")
        : undefined;
    if (typeof code === "string") {
      return code;
    }
  }
  return JSON.stringify(value) ?? "undefined";
};

/** How a call a step waits on ended. */
type Ended =
  | { kind: "answered" }
  | { kind: "refused"; error: string }
  | { kind: "closed" }
  | { kind: "time" };

/** A call a step waits on. */
interface Waiter {
  method: string;
  sent?: { socket: WatchedSocket; id: number };
  end: (ended: Ended) => void;
}

/**
 * Watches `page`'s connections to core from now on: before it opens.
 * `answerTo(method, action)` runs `action`, then waits, at most `waitMs`,
 * until core answered the first call of `method` (its path, such as
 * `["drafts", "publish"]`) the page made since `action` began. It throws,
 * naming the call, when core refuses it, when the connection it went on
 * closes or is aborted first, or when the wait runs out: saying whether
 * the call was never made or never answered. A step that means core to
 * refuse the call names the error it expects (`refused`, its code): then
 * an answer fails it, and so does a refusal with another error.
 */
export const coreAnswers = (page: WatchedPage, waitMs = answerWaitMs) => {
  if (page.url() !== "about:blank") {
    throw new Error(
      `coreAnswers sees only connections a page opens after it is attached: attach it before ${page.url()} opened`
    );
  }
  const waiting = new Set<Waiter>();
  page.on("websocket", (socket) => {
    if (!new URL(socket.url()).pathname.endsWith("/rpc")) {
      return;
    }
    let nextId = 1;
    const endOn = (ended: Ended, id?: number): void => {
      for (const waiter of waiting) {
        if (
          waiter.sent?.socket === socket &&
          (id === undefined || waiter.sent.id === id)
        ) {
          waiter.end(ended);
        }
      }
    };
    socket.on("framesent", (frame) => {
      const message = messageOf(frame);
      const [kind, expression] = message ?? [];
      if (message === undefined || !takesAnId.has(String(kind))) {
        if (kind === "abort") {
          endOn({ kind: "closed" });
        }
        return;
      }
      const id = nextId;
      nextId += 1;
      const method = calls.has(String(kind)) ? methodOf(expression) : undefined;
      for (const waiter of waiting) {
        if (waiter.sent === undefined && waiter.method === method) {
          waiter.sent = { socket, id };
          return;
        }
      }
    });
    socket.on("framereceived", (frame) => {
      const [kind, id, value] = messageOf(frame) ?? [];
      if (kind === "abort") {
        endOn({ kind: "closed" });
      } else if (typeof id === "number" && kind === "resolve") {
        endOn({ kind: "answered" }, id);
      } else if (typeof id === "number" && kind === "reject") {
        endOn({ kind: "refused", error: refusalOf(value) }, id);
      }
    });
    socket.on("close", () => {
      endOn({ kind: "closed" });
    });
  });
  return {
    answerTo: async (
      method: readonly string[],
      action: () => Promise<void>,
      { refused }: { refused?: string } = {}
    ): Promise<void> => {
      const named = method.join(".");
      const { promise, resolve } = Promise.withResolvers<Ended>();
      const waiter: Waiter = { method: JSON.stringify(method), end: resolve };
      waiting.add(waiter);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await action();
        timer = setTimeout(() => {
          resolve({ kind: "time" });
        }, waitMs);
        const ended = await promise;
        if (ended.kind === "refused" && ended.error !== refused) {
          throw new Error(
            refused === undefined
              ? `Core refused ${named}: ${ended.error}`
              : `Core refused ${named} with ${ended.error}, where the step expects ${refused}`
          );
        }
        if (ended.kind === "answered" && refused !== undefined) {
          throw new Error(
            `Core answered ${named}, which the step expects it to refuse`
          );
        }
        if (ended.kind === "closed") {
          throw new Error(
            `${named} was sent, and the page's connection to core ended before core answered it`
          );
        }
        if (ended.kind === "time") {
          throw new Error(
            waiter.sent === undefined
              ? `The page never called ${named} within ${String(waitMs)} ms of the step`
              : `Core didn't answer ${named} within ${String(waitMs)} ms`
          );
        }
      } finally {
        clearTimeout(timer);
        waiting.delete(waiter);
      }
    },
  };
};
