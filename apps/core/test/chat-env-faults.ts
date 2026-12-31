/**
 * A chat's turn with what it meets of core's objects and connect changed
 * for a test: an object's method answered otherwise (`answering`), the
 * chat's env set for a while (`withEnv`), and connect's listing failed or delayed.
 */
import type { ConnectionSummary } from "@grasp-os/shared/connections";
import { env } from "cloudflare:workers";

import { setObjectEnv } from "./agent-chat.ts";

export type Call = (...args: unknown[]) => Promise<unknown>;

/**
 * `namespace` (a Durable Object binding) with each object's `method`
 * answered by `instead`, given the object's own: a fault where the chat
 * meets one of core's objects, as `failingAuditLog` puts one.
 */
export const answering = <T extends object>(
  namespace: T,
  method: string,
  instead: (own: Call, ...args: unknown[]) => Promise<unknown>
): T =>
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

/** Change what the listing returns, delay it until the turn ends or fail it.
 * Other calls, including history checks, still run against Connect. */
export const withListing = async (
  chat: Parameters<typeof withEnv>[0],
  answer:
    | "fails"
    | "never"
    | "normal"
    | ((connection: ConnectionSummary) => ConnectionSummary),
  work: () => Promise<unknown>
): Promise<number> => {
  const released = Promise.withResolvers<boolean>();
  let calls = 0;
  const connect = new Proxy(env.CONNECT, {
    get: (target, property) => {
      if (property === "listConnections") {
        return async (
          ...args: Parameters<Env["CONNECT"]["listConnections"]>
        ) => {
          calls += 1;
          if (answer === "fails") {
            throw new Error("Connect isn't answering");
          }
          if (answer === "never") {
            await released.promise;
            return [];
          }
          const listed = await target.listConnections(...args);
          return answer === "normal" ? listed : listed.map(answer);
        };
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });
  try {
    await withEnv(chat, { CONNECT: connect }, work);
    return calls;
  } finally {
    released.resolve(true);
  }
};
