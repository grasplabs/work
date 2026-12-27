import { env } from "cloudflare:workers";

import { isDrainQuery } from "../src/audit/outbox.ts";

// Core's database with something happening at a chosen moment between the
// code's own statements: another request's change landing, D1 refusing, its
// answer lost. For the races a test can't time: no sleeps, what happens
// runs at that await. Every statement still runs on the real database, in
// the order the code under test sends it. All of it is `aroundD1`, so each
// that looks for a statement finds it run alone and in a batch alike.

/** What the code sends D1 at once: one statement, or a batch. */
type Sent = readonly D1PreparedStatement[];

/** Sends what it was given to D1 when it chooses (`send`), and answers for it. */
type Around = (
  sent: Sent,
  send: () => Promise<unknown>,
  how: { batched: boolean }
) => Promise<unknown>;

const sends = new Set<PropertyKey>(["run", "all", "raw", "first"]);

/** `database`, with everything the code sends it going through `around`. */
const aroundD1 = (database: D1Database, around: Around): D1Database => {
  // D1 takes its own statements in a batch, not what stands for them here.
  const own = new WeakMap<object, D1PreparedStatement>();
  const watched = (statement: D1PreparedStatement): D1PreparedStatement => {
    const wrapped = new Proxy(statement, {
      get: (target, key): unknown => {
        if (key === "bind") {
          return (...values: unknown[]) => watched(target.bind(...values));
        }
        const value: unknown = Reflect.get(target, key);
        if (typeof value !== "function") {
          return value;
        }
        const call = (...args: unknown[]): unknown =>
          Reflect.apply(value, target, args);
        return sends.has(key)
          ? async (...args: unknown[]): Promise<unknown> =>
              await around([target], async () => await call(...args), {
                batched: false,
              })
          : call;
      },
    });
    own.set(wrapped, statement);
    return wrapped;
  };
  return new Proxy(database, {
    get: (target, key): unknown => {
      if (key === "prepare") {
        return (query: string) => watched(target.prepare(query));
      }
      if (key === "batch") {
        return async (statements: D1PreparedStatement[]): Promise<unknown> => {
          const sent = statements.map((each) => own.get(each) ?? each);
          return await around(sent, async () => await target.batch(sent), {
            batched: true,
          });
        };
      }
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });
};

/** The SQL of `statement`, as D1's own keeps it. */
const queryOf = (statement: D1PreparedStatement): string => {
  const query: unknown = Reflect.get(statement, "statement");
  if (typeof query !== "string") {
    throw new TypeError("D1's statement keeps its SQL no longer");
  }
  return query;
};

/** The values bound to `statement`, as D1's own keeps them. */
const boundTo = (statement: D1PreparedStatement): readonly unknown[] => {
  const values: unknown = Reflect.get(statement, "params");
  if (!Array.isArray(values)) {
    throw new TypeError("D1's statement keeps its values no longer");
  }
  return values;
};

/**
 * `env` with `land` running once, around the first statement, or batch
 * holding one, whose SQL `matches`: just before it runs, or just after.
 * `landed` says whether it came at all.
 */
export const landingAt = (
  matches: RegExp,
  when: "before" | "after",
  land: () => Promise<unknown>
): { coreEnv: Env; landed: () => boolean } => {
  let landed = false;
  const DB = aroundD1(env.DB, async (sent, send) => {
    if (landed || !sent.some((each) => matches.test(queryOf(each)))) {
      return await send();
    }
    if (when === "before") {
      landed = true;
      await land();
      return await send();
    }
    const answered = await send();
    // Another it matches may have landed it meanwhile.
    if (!landed) {
      landed = true;
      await land();
    }
    return answered;
  });
  return { coreEnv: { ...env, DB }, landed: () => landed };
};

/**
 * `env` with `during` running once, just before the first statement or
 * batch whose SQL matches `pattern` and that binds `bound` (a test's own
 * connection, so other tests' work in the same run never sets it off):
 * another run's work landing between what this run read and what it
 * writes. `after`, if given, runs once that statement or batch has run,
 * whether it wrote or failed, before the writer goes on: another run's work
 * landing between this write and the next. Both use the plain `env`, so
 * neither is caught again.
 */
export const interleaving = (
  { pattern, bound }: { pattern: RegExp; bound: string },
  during: () => Promise<void>,
  after?: () => Promise<void> | void
): Env => {
  let ran = false;
  const DB = aroundD1(env.DB, async (sent, send) => {
    const caught = sent.some(
      (each) => pattern.test(queryOf(each)) && boundTo(each).includes(bound)
    );
    if (ran || !caught) {
      return await send();
    }
    ran = true;
    await during();
    try {
      return await send();
    } finally {
      await after?.();
    }
  });
  return { ...env, DB };
};

/**
 * `database`, but `between` runs right after the first statement whose
 * query starts with `start` (as drizzle writes it, in lower case) answered,
 * before its reader gets the answer: another person's change landing
 * between one change's read and its write.
 */
export const afterFirstRead = (
  database: D1Database,
  start: string,
  between: () => Promise<void>
): D1Database => {
  let ran = false;
  return aroundD1(database, async (sent, send) => {
    const answered = await send();
    if (!ran && sent.some((each) => queryOf(each).startsWith(start))) {
      ran = true;
      await between();
    }
    return answered;
  });
};

/** Runs a statement, or the batch it is in, when it chooses, knowing the values bound to it. */
type Step = (
  run: () => Promise<unknown>,
  bound: readonly unknown[]
) => Promise<unknown>;

/**
 * Core's database, each statement whose SQL one of `steps` matches run
 * through that step's function: what happens at the database between a
 * check and the write it allowed.
 */
export const steppedDb = (steps: [RegExp, Step][]): D1Database =>
  aroundD1(env.DB, async (sent, send) => {
    for (const [matches, step] of steps) {
      const statement = sent.find((each) => matches.test(queryOf(each)));
      if (statement !== undefined) {
        // oxlint-disable-next-line no-await-in-loop -- the first that matches, alone
        return await step(send, boundTo(statement));
      }
    }
    return await send();
  });

/** The read of whether someone is a member, as signing in asks it (joining.ts `membershipIdOf`). */
export const membershipRead = /^select "id" from "members" where/iu;

/** A membership being written. */
export const membershipWritten = /^insert into "members"/iu;

/** SQL that only reads. */
const readsOnly = /^\s*select\b/iu;

/**
 * Whether `sent` writes: holds any statement but a `select`. A check reads
 * in a batch too (apps/access.ts `appRoleReads`): only the write races. Nor
 * is the drain an earlier write started in the background one
 * (`isDrainQuery`), which lands whenever it does.
 */
export const writes = (sent: Sent): boolean =>
  sent.some((each) => {
    const query = queryOf(each);
    return !(readsOnly.test(query) || isDrainQuery(query));
  });

/**
 * Core's database, with `first` run just before each batch that writes: a
 * change made by someone else between a check and the write it allowed.
 * `after` runs once it landed. A write sent alone goes through: only a batch
 * holds what must land together.
 */
export const racingDb = (
  first: (db: D1Database) => unknown,
  after?: () => unknown
): D1Database =>
  aroundD1(env.DB, async (sent, send, { batched }) => {
    if (!(batched && writes(sent))) {
      return await send();
    }
    await Promise.resolve(first(env.DB));
    const answered = await send();
    await Promise.resolve(after?.());
    return answered;
  });

/**
 * What the audit log does in the background: core's drain, and its own look at
 * who was erased (audit/log.ts).
 */
const isAudits = (query: string): boolean =>
  isDrainQuery(query) || query.startsWith("SELECT user_id AS userId FROM");

/**
 * Core's database, `before` awaited ahead of each trip to it: a statement run
 * alone, or a batch. What the audit log does in the background, once a call
 * wrote its event, is no trip of the code under test.
 */
export const interruptedDb = (before: () => Promise<unknown>): D1Database =>
  aroundD1(env.DB, async (sent, send) => {
    if (!sent.every((each) => isAudits(queryOf(each)))) {
      await before();
    }
    return await send();
  });

/**
 * Core's database, losing D1's answer once to the first statement or batch
 * each of `losing` matches: it lands, and its caller is told D1 failed for
 * a moment. `lost` counts the answers lost.
 */
export const losingDb = (
  ...losing: RegExp[]
): { db: D1Database; lost: () => number } => {
  const left = new Set(losing);
  const db = aroundD1(env.DB, async (sent, send) => {
    const answered = await send();
    const matched = [...left].find((matches) =>
      sent.some((each) => matches.test(queryOf(each)))
    );
    if (matched !== undefined) {
      left.delete(matched);
      throw new Error("Network connection lost.");
    }
    return answered;
  });
  return { db, lost: () => losing.length - left.size };
};

/**
 * Core's database refusing every write whose query starts with `start`, as
 * one out of reach for that write.
 */
export const refusingWrites = (start: string): D1Database =>
  aroundD1(env.DB, async (sent, send) => {
    if (sent.some((each) => queryOf(each).startsWith(start))) {
      throw new Error("Refused, for the test");
    }
    return await send();
  });

/**
 * Core's database refusing every batch, as it would one past its
 * limits.
 */
export const refusingBatches = (): D1Database =>
  aroundD1(env.DB, async (_sent, send, { batched }) => {
    if (batched) {
      throw new Error("D1_ERROR: refused");
    }
    return await send();
  });

/** The most D1 takes in one value, as its limits page states it. */
const d1ValueBytes = 2_000_000;

/**
 * Core's database refusing a statement that binds a value over D1's limit
 * of 2 MB, as D1 does in production; the local one takes any size.
 */
export const withD1ValueLimit = (): D1Database =>
  aroundD1(env.DB, async (sent, send) => {
    const over = sent
      .flatMap(boundTo)
      .some(
        (value) =>
          typeof value === "string" &&
          new TextEncoder().encode(value).length > d1ValueBytes
      );
    if (over) {
      throw new Error("D1_ERROR: string or blob too big");
    }
    return await send();
  });
