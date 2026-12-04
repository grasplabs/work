import type { Page } from "@playwright/test";

type Message = string | Buffer;

/**
 * The messages that make a call, which Cap'n Web numbers in the order
 * they're sent on a connection, from 1: core answers each by its number.
 */
const makesCall = /^\["(?:push|stream)",/u;

/** The number of the call `message` resolves, if it's core's answer to one. */
const resolved = (message: Message): number | undefined => {
  const parsed: unknown = JSON.parse(String(message));
  if (!Array.isArray(parsed)) {
    return undefined;
  }
  const fields: unknown[] = parsed;
  const [kind, id] = fields;
  return kind === "resolve" && typeof id === "number" ? id : undefined;
};

/** A plain value as Cap'n Web writes it: an array wrapped in one more. */
const encoded = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    const items: unknown[] = value;
    return [items.map(encoded)];
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, each]) => [key, encoded(each)])
    );
  }
  return value;
};

/**
 * Answers the page's calls that name a method (as Cap'n Web writes its
 * path, such as `["onboarding","view"]`) with `answers`' value for
 * it, in place of core's. The calls still reach core, which checks who
 * makes them; only a call core answered gets the seeded answer, so one
 * core refuses stays refused. For what the local stack can't come to
 * hold: interviews need a link only an email carries, and AI use a model
 * it can't reach.
 */
export const seededCalls = async (
  page: Page,
  answers: Record<string, unknown>
): Promise<void> => {
  await page.routeWebSocket("**/rpc", (socket) => {
    const server = socket.connectToServer();
    const seeded = new Map<number, unknown>();
    let calls = 0;
    socket.onMessage((message) => {
      const text = String(message);
      if (makesCall.test(text)) {
        calls += 1;
        const call = Object.keys(answers).find((each) => text.includes(each));
        if (call !== undefined) {
          seeded.set(calls, answers[call]);
        }
      }
      server.send(message);
    });
    server.onMessage((message) => {
      const id = resolved(message);
      if (id !== undefined && seeded.has(id)) {
        socket.send(JSON.stringify(["resolve", id, encoded(seeded.get(id))]));
        return;
      }
      socket.send(message);
    });
  });
};

/**
 * The path of the method `message` calls, as Cap'n Web sends a call
 * (`["push", ["pipeline", import, path, args]]`), such as
 * `["chats", "history"]`; none for any other message.
 */
const calledPath = (message: string): string[] | undefined => {
  const parsed: unknown = JSON.parse(message);
  if (!Array.isArray(parsed)) {
    return undefined;
  }
  const sent: unknown[] = parsed;
  const [kind, expression] = sent;
  if (kind !== "push" || !Array.isArray(expression)) {
    return undefined;
  }
  const call: unknown[] = expression;
  const [form, , path] = call;
  return form === "pipeline" &&
    Array.isArray(path) &&
    path.every((part) => typeof part === "string")
    ? path
    : undefined;
};

/**
 * Holds core's answers to the page's calls of the method at `path` (such
 * as `["chats", "history"]`) until the test lets them in with `release`;
 * every other message passes as it comes. `held` says how many have come
 * from core and wait.
 */
export const heldCalls = async (page: Page, path: readonly string[]) => {
  const waiting: (() => void)[] = [];
  await page.routeWebSocket("**/rpc", (socket) => {
    const server = socket.connectToServer();
    const holding = new Set<number>();
    let calls = 0;
    socket.onMessage((message) => {
      const text = String(message);
      if (makesCall.test(text)) {
        calls += 1;
        if (calledPath(text)?.join("/") === path.join("/")) {
          holding.add(calls);
        }
      }
      server.send(message);
    });
    server.onMessage((message) => {
      const id = resolved(message);
      if (id !== undefined && holding.delete(id)) {
        waiting.push(() => {
          socket.send(message);
        });
        return;
      }
      socket.send(message);
    });
  });
  return {
    held: (): number => waiting.length,
    release: (): void => {
      for (const send of waiting.splice(0)) {
        send();
      }
    },
  };
};
