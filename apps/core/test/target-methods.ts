import { env } from "cloudflare:workers";

import { CoreRpcTarget } from "../src/rpc/rpc-target.ts";
import type { SessionCheck } from "../src/rpc/session-check.ts";
import { sessionAreas, SessionRpc } from "../src/session-rpc.ts";

// What a browser can call on a connection, walked by tests that hold every
// method to something (staff-audit.test.ts, call-checks.test.ts).

/** How long the walk waits for one call before it goes on. */
export const callWaitMs = 3000;

/** A method a browser can call, by its path, with how many parameters it declares. */
export interface TargetMethod {
  name: string;
  call: (...args: unknown[]) => unknown;
  arity: number;
}

/**
 * What the getter `name` of a target hands out, as the walk looks into
 * it. A session's area (one of `areas`, `sessionAreas`) as that list
 * builds it: its getter is made from the same list (session-rpc.ts), so it
 * hands out nothing else, and the walk doesn't read it (it would start
 * loading the area for nothing). Any other getter's value as it is, which
 * must be a target: anything else, a promise among it, throws, as the
 * walk can't see what a browser reaches through it.
 */
const handedOut = async (
  at: string,
  name: string,
  read: () => unknown,
  areas: Readonly<Record<string, () => Promise<unknown>>> | undefined
): Promise<object> => {
  const load =
    areas !== undefined && Object.hasOwn(areas, name) ? areas[name] : undefined;
  const value: unknown = load === undefined ? read() : await load();
  if (!(value instanceof CoreRpcTarget)) {
    throw new TypeError(
      `${at} ${load === undefined ? "hands out" : "is an area that loads"} ${Object.prototype.toString.call(value)}, not a CoreRpcTarget: the walk can't see what a browser reaches through it`
    );
  }
  return value;
};

/**
 * Every method of `target` and of every target its getters hand out, by
 * path, with how many parameters it declares: what a browser can call.
 * `areas`, for a session (`sessionAreas`), builds what `target`'s getters
 * hand out as promises; each must have its getter, as each such getter
 * must have its area, or the walk throws.
 */
export const targetMethods = async (
  target: object,
  path: string,
  areas?: Readonly<Record<string, () => Promise<unknown>>>,
  seen = new Set<object>()
): Promise<TargetMethod[]> => {
  if (seen.has(target)) {
    return [];
  }
  seen.add(target);
  const found: TargetMethod[] = [];
  const walked = new Set<string>();
  for (
    let prototype: object | null = Reflect.getPrototypeOf(target);
    prototype !== null && prototype !== CoreRpcTarget.prototype;
    prototype = Reflect.getPrototypeOf(prototype)
  ) {
    for (const key of Reflect.ownKeys(prototype)) {
      const property = Reflect.getOwnPropertyDescriptor(prototype, key);
      if (typeof key !== "string" || key === "constructor" || !property) {
        continue;
      }
      const name = `${path}.${key}`;
      const { get } = property;
      if (get !== undefined) {
        walked.add(key);
        // oxlint-disable-next-line no-await-in-loop -- one getter, then what it hands out
        const inner = await handedOut(
          name,
          key,
          () => Reflect.apply(get, target, []),
          areas
        );
        // oxlint-disable-next-line no-await-in-loop -- one target at a time
        found.push(...(await targetMethods(inner, name, undefined, seen)));
      } else if (typeof property.value === "function") {
        const method: unknown = property.value;
        found.push({
          name,
          arity: typeof method === "function" ? Math.max(method.length, 1) : 0,
          call: (...args: unknown[]): unknown => {
            if (typeof method !== "function") {
              return undefined;
            }
            const answer: unknown = Reflect.apply(method, target, args);
            return answer;
          },
        });
      }
    }
  }
  const unreached = Object.keys(areas ?? {}).filter(
    (area) => !walked.has(area)
  );
  if (unreached.length > 0) {
    throw new TypeError(
      `${path} has no getter for the areas ${unreached.join(", ")} of sessionAreas (session-rpc.ts): the walk would check what no browser reaches`
    );
  }
  return found;
};

/**
 * Every method a connection's session reaches, as rpc.ts builds one with
 * `check`: its own and every area's, each area built from the one list of
 * them (`sessionAreas`), as its getter builds it.
 */
export const sessionMethods = async (
  check: SessionCheck,
  path = "session"
): Promise<TargetMethod[]> => {
  const sessionId = crypto.randomUUID();
  const { signal } = new AbortController();
  return await targetMethods(
    new SessionRpc(env, check, sessionId, signal),
    path,
    sessionAreas(env, check, sessionId, signal).areas
  );
};
