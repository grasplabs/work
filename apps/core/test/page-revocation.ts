import { frameSocketCloseCodes } from "@grasp-os/shared/page-limits";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { retryAccessRevocations } from "../src/permissions/access-revocations.ts";
import { appObject } from "../src/platform/durable-objects.ts";
import { sessionRecheckMs } from "../src/rpc/session-check.ts";
import { writes } from "./d1-faults.ts";
import { apiOf } from "./notes-client-app.ts";
import type { Opened } from "./page-client.ts";
import {
  clientFor,
  eventually,
  requestOf,
  storeObjectOf,
  pageFollower,
  titlesOf,
} from "./page-client.ts";
import { frameSocket } from "./page-frames.ts";
import type { AppFrame } from "./page-frames.ts";

// Revocation's tests' helpers (page-client-revocation*.test.ts): how a
// page is followed and let go of, and the databases, hosts and clocks
// that fail or wait on cue.

/**
 * How long a page may take to be cleared once access is gone: shorter
 * than the window a connection's session reading holds, so what clears it
 * is the event, never that reading running out.
 */
export const deliveryWait = { timeout: sessionRecheckMs - 1000, interval: 50 };

/**
 * A raw subscription to the notes list over a socket of `frame`'s own,
 * answered by core as `coreEnv` has it, once its first result arrived;
 * with the code core closed that socket with, once it did (`closed`).
 */
export const followedList = async (
  opened: Opened,
  frame: AppFrame,
  coreEnv: Env = env
) => {
  const follower = pageFollower();
  const { api, closed } = await frameSocket(frame, { coreEnv });
  await api.watchQuery(
    requestOf(apiOf(opened.release).list, { pagination: {} }),
    follower.callback
  );
  await eventually(() => {
    expect(follower.received.at(-1)?.result.ok).toBeTruthy();
  });
  return { ...follower, closed };
};

export type Follower = Awaited<ReturnType<typeof followedList>>;

/** Statements that read whom an App is shared with. */
export const sharedWithQueries = /from "app_members"/u;

/** The look at an App by its ID (apps/apps.ts `findApp`). */
export const appLookup = /^select "id", "name", "description"/u;

/**
 * Core's database for a connection of its own, which fails the
 * statements `failing` matches once `fail` is called, as D1 does when it
 * is away for a moment.
 */
export const flakyDb = (failing: RegExp) => {
  const state = { failing: false };
  const db = new Proxy(env.DB, {
    get: (target, property): unknown => {
      if (property === "prepare") {
        return (query: string) => {
          if (state.failing && failing.test(query)) {
            throw new Error("D1 is away for a moment.");
          }
          return target.prepare(query);
        };
      }
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") {
        return value;
      }
      const bound: unknown = value.bind(target);
      return bound;
    },
  });
  return {
    env: { ...env, DB: db },
    fail: () => {
      state.failing = true;
    },
  };
};

/** Fails as D1 does while it is away. */
export const refuse = (): never => {
  throw new Error("D1 is away.");
};

/**
 * Core's database for a connection of its own that goes away right after
 * the first batch it commits (one that writes: a check reads in a batch
 * too), as D1 can: every statement after it fails.
 */
export const awayAfterTheChange = (): D1Database => {
  const state = { away: false };
  return new Proxy(env.DB, {
    get: (target, property): unknown => {
      if (property === "prepare") {
        return (query: string) =>
          state.away ? refuse() : target.prepare(query);
      }
      if (property === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          if (state.away) {
            refuse();
          }
          const results = await target.batch(statements);
          state.away ||= writes(statements);
          return results;
        };
      }
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") {
        return value;
      }
      const bound: unknown = value.bind(target);
      return bound;
    },
  });
};

/**
 * Core's database for a connection of its own on which `userId` is made
 * an admin just before its first batch that writes, as a promotion
 * landing between a change's reads and its batch would.
 */
export const promotedBeforeTheChange = (userId: string): D1Database => {
  const state = { promoted: false };
  return new Proxy(env.DB, {
    get: (target, property): unknown => {
      if (property === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          if (!state.promoted && writes(statements)) {
            state.promoted = true;
            await target
              .prepare("update members set role = 'admin' where user_id = ?")
              .bind(userId)
              .run();
          }
          return await target.batch(statements);
        };
      }
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") {
        return value;
      }
      const bound: unknown = value.bind(target);
      return bound;
    },
  });
};

/**
 * The people's objects behind `namespace`, none of which can be told that
 * someone's session or role changed (rpc/identity-changes.ts): what is left to
 * clear a page is the App's own revocation, as when that telling is lost.
 */
export const untoldPeople = (namespace: Env["WORKSPACES"]): Env["WORKSPACES"] =>
  new Proxy(namespace, {
    get: (target, property): unknown => {
      if (property === "getByName") {
        return (name: string) =>
          new Proxy(target.getByName(name), {
            get: (stub, method): unknown => {
              if (method === "identityChanged") {
                return async () => {
                  await Promise.resolve();
                  throw new Error("The person's object can't be reached.");
                };
              }
              const value: unknown = Reflect.get(stub, method);
              if (typeof value !== "function") {
                return value;
              }
              // As `unreachableRevocations`: called through, never bound.
              return (...args: unknown[]): unknown =>
                Reflect.apply(value, stub, args);
            },
          });
      }
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") {
        return value;
      }
      const bound: unknown = value.bind(target);
      return bound;
    },
  });

/**
 * The App hosts' namespace, noting each App whose host is told of a
 * revocation (`told`, by the App's ID) and telling it.
 */
export const tellingOf = (
  namespace: Env["APPS"]
): { namespace: Env["APPS"]; told: Set<string> } => {
  const told = new Set<string>();
  return {
    told,
    namespace: new Proxy(namespace, {
      get: (target, property): unknown => {
        if (property === "getByName") {
          return (name: string) =>
            new Proxy(target.getByName(name), {
              get: (stub, method): unknown => {
                if (method === "accessRevoked") {
                  told.add(name);
                }
                const value: unknown = Reflect.get(stub, method);
                if (typeof value !== "function") {
                  return value;
                }
                // As `unreachableRevocations`: called through, never bound.
                return (...args: unknown[]): unknown =>
                  Reflect.apply(value, stub, args);
              },
            });
        }
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== "function") {
          return value;
        }
        const bound: unknown = value.bind(target);
        return bound;
      },
    }),
  };
};

/**
 * The App hosts' namespace as a connection that can't reach them to tell
 * of a revocation sees it: every `accessRevoked` fails, anything else
 * goes through.
 */
export const unreachableRevocations = (namespace: Env["APPS"]): Env["APPS"] =>
  new Proxy(namespace, {
    get: (target, property): unknown => {
      if (property === "getByName") {
        return (name: string) =>
          new Proxy(target.getByName(name), {
            get: (stub, method): unknown => {
              if (method === "accessRevoked") {
                return async () => {
                  await Promise.resolve();
                  throw new Error("The App's host can't be reached.");
                };
              }
              const value: unknown = Reflect.get(stub, method);
              if (typeof value !== "function") {
                return value;
              }
              // A stub's method answers any property as another method,
              // `bind` included: called through, never bound.
              return (...args: unknown[]): unknown =>
                Reflect.apply(value, stub, args);
            },
          });
      }
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") {
        return value;
      }
      const bound: unknown = value.bind(target);
      return bound;
    },
  });

/**
 * Adds `count` Apps owned by `ownerId`, with nothing in them, at once, each
 * ID after `prefix`; once the test finishes, removes them, with their rows,
 * and every revocation of `people`, every-App or of an App made earlier in
 * the file, so no later test's clock runs expand or retry them, and
 * nothing of any other test's.
 */
export const manyApps = async (
  ownerId: string,
  count: number,
  people: readonly string[],
  prefix = ""
): Promise<void> => {
  const ids = JSON.stringify(
    Array.from({ length: count }, () => `${prefix}${crypto.randomUUID()}`)
  );
  await env.DB.prepare(
    "insert into apps (id, name, description, owner_id, created_at) select value, 'Many', '', ?, ? from json_each(?)"
  )
    .bind(ownerId, Date.now(), ids)
    .run();
  onTestFinished(async () => {
    await env.DB.batch([
      env.DB.prepare(
        "delete from apps where id in (select value from json_each(?))"
      ).bind(ids),
      env.DB.prepare(
        "delete from access_revocations where user_ids in (select value from json_each(?))"
      ).bind(JSON.stringify(people.map((userId) => JSON.stringify([userId])))),
    ]);
  });
};

/** Every revocation kept for `userId` alone. */
export const keptForPerson = async (userId: string) => {
  const { results } = await env.DB.prepare(
    "select app_id as appId, user_ids as userIds, after_app_id as afterAppId from access_revocations where user_ids = ?"
  )
    .bind(JSON.stringify([userId]))
    .all();
  return results;
};

/** How many every-App and per-App revocations are kept for `userId` alone. */
export const everyAppKeptFor = async (userId: string) =>
  await env.DB.prepare(
    "select count(*) - count(app_id) as everyApp, count(app_id) as apps from access_revocations where user_ids = ?"
  )
    .bind(JSON.stringify([userId]))
    .first<{ everyApp: number; apps: number }>();

/** `userId`'s role in the organization, if they are a member. */
export const organizationRoleOf = async (userId: string) =>
  await env.DB.prepare("select role from members where user_id = ?")
    .bind(userId)
    .first<string>("role");

/**
 * The App hosts' namespace as a connection sees it that tells only
 * `app`'s host of a revocation: every other `accessRevoked` is taken at
 * once, without waking the host, and counted in `told`.
 */
export const quickRevocations = (
  namespace: Env["APPS"],
  app: string,
  told: { others: number }
): Env["APPS"] =>
  new Proxy(namespace, {
    get: (target, property): unknown => {
      if (property === "getByName") {
        return (name: string) => {
          const stub = target.getByName(name);
          if (name === app) {
            return stub;
          }
          return new Proxy(stub, {
            get: (inner, method): unknown => {
              if (method === "accessRevoked") {
                return async () => {
                  await Promise.resolve();
                  told.others += 1;
                };
              }
              const value: unknown = Reflect.get(inner, method);
              if (typeof value !== "function") {
                return value;
              }
              // A stub's method answers any property as another method,
              // `bind` included: called through, never bound.
              return (...args: unknown[]): unknown =>
                Reflect.apply(value, inner, args);
            },
          });
        };
      }
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") {
        return value;
      }
      const bound: unknown = value.bind(target);
      return bound;
    },
  });

/**
 * The clock's revocation step alone (`retryAccessRevocations`), on an env
 * with `changes`: the rest of the clock touches many objects, and these
 * tests run it often. Answers how many it couldn't tell or expand.
 */
export const revocationsClock = async (
  changes: Partial<Env>
): Promise<number> => await retryAccessRevocations({ ...env, ...changes });

/** A cleared page: its last push a refusal, and core let go of it. */
export const refusedAndLetGo = { last: "app.not_found", released: true };

/**
 * What `follower` was last sent once core let go of it, which it must
 * within `deliveryWait`.
 */
export const whenLetGo = async (
  follower: Pick<Follower, "received" | "state">
) => {
  await vi.waitFor(() => {
    expect(follower.state.released).toBeTruthy();
  }, deliveryWait);
  return {
    last: titlesOf(follower.received.at(-1)),
    released: follower.state.released,
  };
};

/**
 * What `follower` was last sent once core let go of it, under a held
 * clock (held-clock.ts): what let go of it was told, never a session
 * reading running out.
 */
export const whenCleared = async (
  follower: Pick<Follower, "received" | "state">
) => {
  await eventually(() => {
    expect(follower.state.released).toBeTruthy();
  });
  return {
    last: titlesOf(follower.received.at(-1)),
    released: follower.state.released,
  };
};

/**
 * The App hosts' namespace as a connection sees it that counts in `told`
 * every revocation it tells a host of, each told as it is.
 */
export const countedRevocations = (
  namespace: Env["APPS"],
  told: { count: number }
): Env["APPS"] =>
  new Proxy(namespace, {
    get: (target, property): unknown => {
      if (property === "getByName") {
        return (name: string) =>
          new Proxy(target.getByName(name), {
            get: (stub, method): unknown => {
              const value: unknown = Reflect.get(stub, method);
              if (typeof value !== "function") {
                return value;
              }
              // As `unreachableRevocations`: called through, never bound.
              return (...args: unknown[]): unknown => {
                if (method === "accessRevoked") {
                  told.count += 1;
                }
                return Reflect.apply(value, stub, args);
              };
            },
          });
      }
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") {
        return value;
      }
      const bound: unknown = value.bind(target);
      return bound;
    },
  });

/**
 * What a removed person's frame is left with: its query refused as signed
 * out, or its socket closed as its session ended, which its runtime
 * answers by renewing its cookie before it connects again (frame-link.ts),
 * whichever came first.
 */
export const whenSignedOut = async (
  follower: Follower,
  /** How many pushes the page had when the person was removed. */
  before: number
) => {
  const letGo = await whenLetGo(follower);
  // Nothing of the App reached the page after the removal.
  const dataAfter = follower.received
    .slice(before)
    .filter(({ result }) => result.ok).length;
  if (letGo.last === "auth.unauthenticated") {
    return { ...letGo, dataAfter };
  }
  const code = await Promise.race([
    follower.closed,
    scheduler.wait(deliveryWait.timeout).then(() => 0),
  ]);
  return code === frameSocketCloseCodes.sessionEnded
    ? { ...letGo, last: "auth.unauthenticated", dataAfter }
    : { ...letGo, dataAfter };
};

/** How long `slowToFollow` holds each connection the App's host takes on. */
export const followDelayMs = 2000;

/** Undoes nothing. */
export const nothingToUndo = (): void => {
  // Nothing done yet.
};

/**
 * Has the opened App's host take each connection's socket on as a
 * follower of its revocations (apps/followers.ts) only `followDelayMs`
 * late, as a busy host would. Answers how to undo it.
 */
export const slowToFollow = async (opened: Opened) => {
  let undo = nothingToUndo;
  await runInDurableObject(appObject(env, opened.app), (instance) => {
    // SAFETY: an App's object's prototype holds its methods.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const methods = Object.getPrototypeOf(instance) as Record<
      string,
      (...args: unknown[]) => unknown
    >;
    const original = methods.fetch;
    if (original === undefined) {
      throw new Error("An App's object takes followers' sockets");
    }
    methods.fetch = async function fetch(this: unknown, ...args) {
      await scheduler.wait(followDelayMs);
      return original.apply(this, args);
    };
    undo = () => {
      methods.fetch = original;
    };
  });
  return undo;
};

/**
 * Has the opened App's host close the first follower's socket it takes on
 * right away, as a host that restarted would, and take the next one on
 * only `followDelayMs` late. Answers how to undo it.
 */
export const lettingGoEarly = async (opened: Opened) => {
  let undo = nothingToUndo;
  await runInDurableObject(appObject(env, opened.app), (instance, state) => {
    // SAFETY: an App's object's prototype holds its methods.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const methods = Object.getPrototypeOf(instance) as Record<
      string,
      (...args: unknown[]) => unknown
    >;
    const original = methods.fetch;
    if (original === undefined) {
      throw new Error("An App's object takes followers' sockets");
    }
    let calls = 0;
    methods.fetch = async function fetch(this: unknown, ...args) {
      calls += 1;
      if (calls > 1) {
        await scheduler.wait(followDelayMs);
        return original.apply(this, args);
      }
      const answer = original.apply(this, args);
      for (const socket of state.getWebSockets()) {
        socket.close(1012, "Restarted");
      }
      return await Promise.resolve(answer);
    };
    undo = () => {
      methods.fetch = original;
    };
  });
  return undo;
};

/**
 * Has the opened App's host stay away: its followers' sockets closed, as
 * its reset closes them, and every new one refused as unreachable, its
 * tellings of revocations lost too if `losesTellings`. Answers how to
 * undo it.
 */
export const hostAway = async (opened: Opened, losesTellings = false) => {
  let undo = nothingToUndo;
  /** Whether `self` is the opened App's host: others answer as ever. */
  const isAway = (self: unknown): boolean =>
    // SAFETY: an App's object holds its state as `ctx`.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    (self as { ctx: DurableObjectState }).ctx.id.name === opened.app;

  await runInDurableObject(appObject(env, opened.app), (instance) => {
    // SAFETY: an App's object's prototype holds its methods.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const methods = Object.getPrototypeOf(instance) as Record<
      string,
      (...args: unknown[]) => unknown
    >;
    const { fetch: original, accessRevoked: tells } = methods;
    if (original === undefined || tells === undefined) {
      throw new Error("An App's object takes followers and tells them");
    }
    methods.fetch = function fetch(this: unknown, ...args) {
      if (isAway(this)) {
        throw new Error("The App's host can't be reached.");
      }
      return original.apply(this, args);
    };
    if (losesTellings) {
      methods.accessRevoked = function accessRevoked(this: unknown, ...args) {
        return isAway(this) ? 0 : tells.apply(this, args);
      };
    }
    undo = () => {
      methods.fetch = original;
      methods.accessRevoked = tells;
    };
  });
  return {
    undo: () => {
      undo();
    },
    /** Closes the host's followers' sockets, as its reset does. */
    reset: async () => {
      await runInDurableObject(appObject(env, opened.app), (_app, state) => {
        for (const socket of state.getWebSockets()) {
          socket.close(1012, "Restarted");
        }
      });
    },
  };
};

/**
 * Holds the next socket `object` (named `name`) takes on until `release`,
 * as a slow object would: `held` says once one is held. The objects of
 * one class share their methods, so only `name`'s is held. Answers how to
 * undo it.
 */
export const holdNextSocket = async (
  object: DurableObjectStub,
  name: string
) => {
  const gate = { armed: true, held: false, released: false, answered: false };
  let undo = nothingToUndo;
  await runInDurableObject(object, (instance) => {
    // SAFETY: an object's prototype holds its methods.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const methods = Object.getPrototypeOf(instance) as Record<
      string,
      (...args: unknown[]) => unknown
    >;
    const original = methods.fetch;
    if (original === undefined) {
      throw new Error("The object takes sockets");
    }
    methods.fetch = async function fetch(this: unknown, ...args) {
      // SAFETY: an object holds its state as `ctx`.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      const self = this as { ctx: DurableObjectState };
      if (gate.armed && self.ctx.id.name === name) {
        gate.armed = false;
        gate.held = true;
        // A flag, not a promise: one settled in the test can't be awaited
        // in the object.
        while (!gate.released) {
          // oxlint-disable-next-line no-await-in-loop -- until the test lets it
          await scheduler.wait(20);
        }
        try {
          return await Promise.resolve(original.apply(this, args));
        } finally {
          gate.answered = true;
        }
      }
      return await Promise.resolve(original.apply(this, args));
    };
    undo = () => {
      methods.fetch = original;
    };
  });
  return {
    held: () => gate.held,
    /** Whether the socket held was answered, once let go. */
    answered: () => gate.answered,
    release: () => {
      gate.released = true;
    },
    undo: () => {
      gate.released = true;
      undo();
    },
  };
};

/** A watcher's place in the order its object took watchers on. */
const orderOf = (socket: WebSocket): number =>
  z.object({ order: z.int() }).parse(socket.deserializeAttachment()).order;

/** Closes the oldest socket `object` holds: the first watcher it took on. */
export const closeOldestSocket = async (object: DurableObjectStub) => {
  await runInDurableObject(object, (_instance, state) => {
    const [oldest] = state
      .getWebSockets()
      .toSorted((a, b) => orderOf(a) - orderOf(b));
    oldest?.close(1012, "Restarted");
  });
};

/**
 * Counts the opened App's store's reads of a page of `pageSize` records
 * from now on, holding the first until `release`: before it reads, or
 * (`"answer"`) its answer once it read, so a write made while it is held
 * lands after the state it read.
 */
export const holdPageReads = async (
  opened: Opened,
  pageSize: number,
  holds: "read" | "answer" = "read"
) => {
  const storeId = opened.release.store?.storeId;
  const counted = { reads: 0 };
  const held = Promise.withResolvers<null>();
  let undo = nothingToUndo;
  const pageOfSize = z.object({
    kind: z.literal("query"),
    query: z.object({
      terminal: z.object({
        kind: z.literal("paginate"),
        pageSize: z.literal(pageSize),
      }),
    }),
  });
  await runInDurableObject(storeObjectOf(opened), (instance) => {
    // SAFETY: a store's object's prototype holds its methods.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const methods = Object.getPrototypeOf(instance) as {
      read: (...args: unknown[]) => Promise<string>;
    };
    const original: unknown = Reflect.get(methods, "read");
    if (typeof original !== "function") {
      throw new TypeError("A store's object reads");
    }
    methods.read = async function read(
      this: unknown,
      ...args: unknown[]
    ): Promise<string> {
      let first = false;
      if (args[0] === storeId && pageOfSize.safeParse(args[2]).success) {
        counted.reads += 1;
        first = counted.reads === 1;
      }
      if (first && holds === "read") {
        await held.promise;
      }
      const answer: unknown = await Reflect.apply(original, this, args);
      if (first && holds === "answer") {
        await held.promise;
      }
      return String(answer);
    };
    undo = () => {
      Reflect.set(methods, "read", original);
    };
  });
  return {
    count: () => counted.reads,
    release: () => {
      held.resolve(null);
    },
    restore: () => {
      held.resolve(null);
      undo();
    },
  };
};

/** What reaches `follower` once someone commits to what it read. */
export const afterACommit = async (opened: Opened, follower: Follower) => {
  const before = follower.received.length;
  await clientFor(opened.frame).client.mutation(apiOf(opened.release).create, {
    title: "Committed after",
  });
  await scheduler.wait(1500);
  return follower.received.slice(before);
};
