import type { Page, WebSocketRoute } from "@playwright/test";

type Message = string | Buffer;

/** A page's connection to core, through Playwright. */
interface Connection {
  page: WebSocketRoute;
  /** The calls held back, as Cap'n Web numbers them on this connection. */
  held: Set<number>;
  /**
   * What core sent that waits to be let through, in the order it came:
   * its answers to the calls held back and, with `pushes` held, what it
   * pushed from the first of them on.
   */
  waiting: { message: Message; answer: boolean }[];
}

/** What a gate holds besides core's answers to the calls it holds. */
interface Holding {
  /**
   * Also what core pushes to the page (live query results among it) from
   * the first call held back on, in order, while core's answers to the
   * page's other calls go on: core runs the call meanwhile, so only the
   * page itself can show what it changes until `release`. Cap'n Web
   * numbers the calls a page makes by the order core reads them, so a
   * call can't be held back from core alone: everything sent after it
   * would wait too, the connection's heartbeat with it.
   */
  pushes?: boolean;
  /**
   * The connection whose calls it holds: the page's own to core unless
   * this names another, such as an App frame's to its App.
   */
  on?: string | RegExp;
}

/**
 * The messages that make a call, which Cap'n Web numbers in the order
 * they're sent on a connection, from 1: core answers each by its number.
 */
export const makesCall = /^\["(?:push|stream)",/u;

/** The number of the call `message` answers, if it's an answer of core's. */
export const answered = (message: Message): number | undefined => {
  const parsed: unknown = JSON.parse(String(message));
  if (!Array.isArray(parsed)) {
    return undefined;
  }
  const fields: unknown[] = parsed;
  const [kind, id] = fields;
  const answers = kind === "resolve" || kind === "reject";
  return answers && typeof id === "number" ? id : undefined;
};

/** Whether `value` is a page's call of its App's function `name`, as its text. */
const isCallOf = (value: string, name: string): boolean => {
  try {
    const call: unknown = JSON.parse(value);
    return (
      typeof call === "object" &&
      call !== null &&
      JSON.stringify(Reflect.get(call, "reference")).includes(`"${name}"`)
    );
  } catch {
    return false;
  }
};

/**
 * `value`, a message Cap'n Web sent, with each string in it that is a
 * page's call of its App's function `name` (`frame.call(request)`, the
 * request as JSON text) replaced by what `change` makes of the call.
 */
const changedCalls = (
  value: unknown,
  name: string,
  change: (call: Record<string, unknown>) => Record<string, unknown>
): unknown => {
  if (typeof value === "string") {
    if (!isCallOf(value, name)) {
      return value;
    }
    const call: unknown = JSON.parse(value);
    return typeof call === "object" && call !== null && !Array.isArray(call)
      ? JSON.stringify(change(Object.fromEntries(Object.entries(call))))
      : value;
  }
  if (Array.isArray(value)) {
    const items: unknown[] = value;
    return items.map((item) => changedCalls(item, name, change));
  }
  return value;
};

/**
 * The page's message `message` with its call of the App's function
 * `name`, if it makes one, changed as `change` says: for a test that has
 * core refuse a call for real, as nothing a call carries is held back.
 */
export const withCall = (
  message: Message,
  name: string,
  change: (call: Record<string, unknown>) => Record<string, unknown>
): string =>
  JSON.stringify(changedCalls(JSON.parse(String(message)), name, change));

/**
 * The request of the page's call of the App's function `name` that
 * `message` makes, as the page's client wrote it; none for any other
 * message.
 */
export const requestIn = (
  message: Message,
  name: string
): string | undefined => {
  const find = (value: unknown): string | undefined => {
    if (typeof value === "string") {
      return isCallOf(value, name) ? value : undefined;
    }
    if (!Array.isArray(value)) {
      return undefined;
    }
    const items: unknown[] = value;
    for (const item of items) {
      const found = find(item);
      if (found !== undefined) {
        return found;
      }
    }
    return undefined;
  };
  return find(JSON.parse(String(message)));
};

/**
 * Holds back core's answers to the page's calls that name `call` (as Cap'n
 * Web writes a method's path, such as `["members","list"]`), from `hold`
 * until `release`. The calls themselves reach core, and everything else on
 * the connection goes on, unless `pushes` holds what core pushes too: the
 * page has one connection for all it asks.
 */
export const callGate = async (
  page: Page,
  call: string,
  { pushes = false, on = "**/rpc" }: Holding = {}
) => {
  let holding = false;
  let stalled = 0;
  let made = 0;
  const connections: Connection[] = [];
  await page.routeWebSocket(on, (socket) => {
    const server = socket.connectToServer();
    const connection: Connection = {
      page: socket,
      held: new Set(),
      waiting: [],
    };
    connections.push(connection);
    let calls = 0;
    socket.onMessage((message) => {
      const text = String(message);
      if (makesCall.test(text)) {
        calls += 1;
        if (text.includes(call)) {
          made += 1;
        }
        if (holding && text.includes(call)) {
          connection.held.add(calls);
          stalled += 1;
        }
      }
      server.send(message);
    });
    server.onMessage((message) => {
      const id = answered(message);
      if (id !== undefined && connection.held.has(id)) {
        connection.waiting.push({ message, answer: true });
      } else if (pushes && id === undefined && connection.held.size > 0) {
        connection.waiting.push({ message, answer: false });
      } else {
        socket.send(message);
      }
    });
  });
  return {
    hold: () => {
      holding = true;
    },
    /** How many calls have been held back so far. */
    stalled: () => stalled,
    /** How many of core's answers to them are held now: what it did. */
    answersHeld: () =>
      connections.reduce(
        (sum, { waiting }) =>
          sum + waiting.filter(({ answer }) => answer).length,
        0
      ),
    /** How many calls naming `call` the page has made, on every connection. */
    made: () => made,
    /** How many connections the page has opened to core. */
    connections: () => connections.length,
    /**
     * Closes each connection with answers held back, those answers never
     * sent, as Cloudflare ends the invocation holding a socket under a
     * call: the page connects again, and nothing is held from then on.
     */
    drop: async () => {
      holding = false;
      for (const connection of connections) {
        if (connection.held.size > 0) {
          connection.held.clear();
          connection.waiting.length = 0;
          // oxlint-disable-next-line no-await-in-loop -- one socket at a time
          await connection.page.close();
        }
      }
    },
    /**
     * Stops holding answers, and lets go of those held without sending
     * them: for a page that left meanwhile, whose connection is gone.
     */
    forget: () => {
      holding = false;
      for (const connection of connections) {
        connection.held.clear();
        connection.waiting.length = 0;
      }
    },
    release: () => {
      holding = false;
      for (const connection of connections) {
        connection.held.clear();
        for (const { message } of connection.waiting.splice(0)) {
          connection.page.send(message);
        }
      }
    },
  };
};
