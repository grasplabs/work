import type { ChatId, WorkspaceId } from "@grasp-os/shared/ids";
/**
 * A chat's turn with what it meets of core's objects and connect changed
 * for a test: an object's method answered otherwise (`answering`), the
 * chat's env set for a while (`withEnv`), and connect's answer of who owns
 * a connection put first, late or never (`connectOwnersAnswering`).
 */
import { env } from "cloudflare:workers";

import { usableConnections } from "../src/agent-connections.ts";
import { turnScopeOf } from "../src/chat-turn.ts";
import { turnRecallDeadlineMs } from "../src/turn-recall.ts";
import { setObjectEnv } from "./agent-chat.ts";

export type Call = (...args: unknown[]) => Promise<unknown>;

/**
 * `namespace` (a Durable Object binding) with each object's `method`
 * answered by `instead`, given the object's own: a fault where the chat
 * meets one of core's objects, as `failingAuditLog` puts one.
 */
export const answering = (
  namespace: object,
  method: string,
  instead: (own: Call, ...args: unknown[]) => Promise<unknown>
): object =>
  new Proxy(namespace, {
    get: (target, name): unknown => {
      const value: unknown = Reflect.get(target, name);
      if (typeof value !== "function") {
        return value;
      }
      if (name === "jurisdiction") {
        return (...args: unknown[]): object =>
          answering(
            // SAFETY: a namespace's `jurisdiction` answers a namespace.
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
            Reflect.apply(value, target, args) as object,
            method,
            instead
          );
      }
      if (name !== "getByName" && name !== "get") {
        return (...args: unknown[]): unknown =>
          Reflect.apply(value, target, args);
      }
      return (...args: unknown[]): object => {
        // SAFETY: a namespace's `getByName` and `get` answer an object's stub.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        const stub = Reflect.apply(value, target, args) as object;
        return new Proxy(stub, {
          get: (object, property): unknown => {
            const own: unknown = Reflect.get(object, property);
            if (property !== method || typeof own !== "function") {
              return own;
            }
            return async (...called: unknown[]) =>
              await instead(
                async (...again: unknown[]): Promise<unknown> =>
                  await Reflect.apply(own, object, again),
                ...called
              );
          },
        });
      };
    },
  });

/** Runs `work` with the shared env's `vars` set, then puts them back. */
export const withEnv = async <T>(
  chat: { stub: Parameters<typeof setObjectEnv>[0] },
  vars: Record<string, unknown>,
  work: () => Promise<T>
): Promise<T> => {
  const restore = await setObjectEnv(chat.stub, vars);
  try {
    return await work();
  } finally {
    await restore();
  }
};

type Stub = Parameters<typeof setObjectEnv>[0];

/** `connect` with its `connectionOwners` answered by `owners`. */
const connectWithOwners = (
  connect: Env["CONNECT"],
  owners: (ids: string[]) => Promise<unknown>
): Env["CONNECT"] =>
  new Proxy(connect, {
    get: (target, property) => {
      if (property === "connectionOwners") {
        return owners;
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });

/** A chat in Grasp, as `chatOf` makes it: a turn of it is its person's alone. */
interface ChatInGrasp {
  stub: Stub;
  /** Its workspace. */
  id: WorkspaceId;
  chat: { id: ChatId };
  personId: string;
}

/**
 * The calls of connect's `connectionOwners` that the recall's lookup of
 * where else to look (turn-recall.ts `lookElsewhere`) makes in a turn of
 * `chat` now, each by the IDs it asks about, in order: those of
 * `usableConnections`, which the lookup runs, for the turn's scope
 * (`turnScopeOf`). Asked here, before the turn.
 */
export const lookupCalls = async (chat: ChatInGrasp): Promise<string[][]> => {
  const calls: string[][] = [];
  const connect = env.CONNECT;
  await usableConnections(
    {
      ...env,
      CONNECT: connectWithOwners(connect, async (ids) => {
        calls.push(ids);
        return await connect.connectionOwners(ids);
      }),
    },
    turnScopeOf({
      ref: { workspaceId: chat.id, chatId: chat.chat.id },
      personId: chat.personId,
      via: "web",
      thread: null,
    })
  );
  return calls;
};

/**
 * Runs `work` with connect's `connectionOwners`, in the Workspace object
 * of `chat`, answering as `answer` says: `first`, as connect does, with
 * the shared store's `find` held until connect has answered each call
 * the recall's lookup of where else to look makes (`lookupCalls` of
 * `chat`, or the `calls` given for a turn that makes its own chat), so
 * the lookup has ended before the recall hands over; `fails`, refusing,
 * with `find` held until the lookup's first call is refused, which ends
 * it; `never`, not until `work` has ended. Other calls the turn makes,
 * asking about other IDs, hold nothing. Whether connect was asked, and
 * whether it had answered by then.
 *
 * A lookup that asks other than that fails it, once the recall's deadline
 * (`turnRecallDeadlineMs`) has passed from the first `find` held: by
 * then the recall has gone on without it all the same.
 */
export const connectOwnersAnswering = async (
  chat: ChatInGrasp | { stub: Stub; calls: string[][] },
  answer: "first" | "fails" | "never",
  work: () => Promise<unknown>
): Promise<{ asked: boolean; answered: boolean }> => {
  const callsOf = async (): Promise<string[][]> => {
    if (answer === "never") {
      return [];
    }
    return "calls" in chat ? chat.calls : await lookupCalls(chat);
  };
  const calls = await callsOf();
  const awaited = answer === "fails" ? calls.slice(0, 1) : calls;
  if (answer !== "never" && awaited.length === 0) {
    throw new Error(
      "The recall's lookup asks connect nothing here: nothing to hold the recall for"
    );
  }
  // Each awaited call not yet asked, by the IDs it asks about.
  const unasked = awaited.map((ids) => JSON.stringify(ids));
  const connect = env.CONNECT;
  const settled = Promise.withResolvers<boolean>();
  const released = Promise.withResolvers<boolean>();
  let asked = false;
  let answered = false;
  let done = 0;
  const owners = async (ids: string[]) => {
    asked = true;
    const at = unasked.indexOf(JSON.stringify(ids));
    if (at !== -1) {
      unasked.splice(at, 1);
    }
    try {
      if (answer === "fails") {
        throw new Error("Connect isn't answering");
      }
      if (answer === "never") {
        await released.promise;
      }
      return await connect.connectionOwners(ids);
    } finally {
      answered = true;
      done += at === -1 ? 0 : 1;
      if (done === awaited.length) {
        settled.resolve(true);
      }
    }
  };
  let wrong: Error | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const held =
    answer === "never"
      ? {}
      : {
          BRAIN_STORE: answering(
            env.BRAIN_STORE,
            "find",
            async (own, ...args) => {
              deadline ??= setTimeout(() => {
                if (done < awaited.length) {
                  wrong = new Error(
                    `By the recall's deadline connect had answered ${String(done)} of the ${String(awaited.length)} calls its lookup makes here; never asked: ${unasked.join(", ")}`
                  );
                  settled.resolve(false);
                }
              }, turnRecallDeadlineMs);
              await settled.promise;
              return await own(...args);
            }
          ),
        };
  try {
    await withEnv(
      chat,
      { CONNECT: connectWithOwners(connect, owners), ...held },
      work
    );
    if (wrong !== undefined) {
      throw wrong;
    }
    return { asked, answered };
  } finally {
    clearTimeout(deadline);
    released.resolve(true);
  }
};
