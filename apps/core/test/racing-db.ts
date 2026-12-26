import { env } from "cloudflare:workers";

import { isDrainQuery } from "../src/audit/outbox.ts";

/** SQL that only reads. */
const readsOnly = /^\s*select\b/iu;

/**
 * Whether a batch of `statements` writes: holds any statement but a
 * `select`, by the SQL D1's statement keeps (`statement`). A check reads
 * in a batch too (app-access.ts `appRoleReads`): only the write races. Nor
 * is the drain an earlier write started in the background one
 * (`isDrainQuery`), which lands whenever it does.
 */
export const writes = (statements: readonly D1PreparedStatement[]): boolean =>
  statements.some((statement) => {
    const query: unknown = Reflect.get(statement, "statement");
    return (
      typeof query !== "string" ||
      !(readsOnly.test(query) || isDrainQuery(query))
    );
  });

/**
 * Core's database, with `first` run just before each batch that writes
 * lands: a change made by someone else between a check and the write it
 * allowed. `after` runs once it landed.
 */
export const racingDb = (
  first: (db: D1Database) => unknown,
  after?: () => unknown
): D1Database =>
  new Proxy(env.DB, {
    get: (target, property) => {
      if (property === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          if (writes(statements)) {
            await Promise.resolve(first(target));
          }
          const results = await target.batch(statements);
          if (writes(statements)) {
            await Promise.resolve(after?.());
          }
          return results;
        };
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });

/**
 * Core's database, losing D1's answer once to the first batch holding a
 * statement each of `losing` matches: the batch lands, and its caller is
 * told D1 failed for a moment. `lost` counts the answers lost.
 */
export const losingDb = (
  ...losing: RegExp[]
): { db: D1Database; lost: () => number } => {
  const left = new Set(losing);
  const db = new Proxy(env.DB, {
    get: (target, property) => {
      if (property === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          const results = await target.batch(statements);
          const matched = [...left].find((matches) =>
            statements.some((statement) =>
              matches.test(String(Reflect.get(statement, "statement")))
            )
          );
          if (matched !== undefined) {
            left.delete(matched);
            throw new Error("Network connection lost.");
          }
          return results;
        };
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });
  return { db, lost: () => losing.length - left.size };
};

/** The read of whether someone is a member, as signing in asks it (auth.ts `membershipIdOf`). */
export const membershipRead = /^select "id" from "members" where/iu;

/** A membership being written. */
export const membershipWritten = /^insert into "members"/iu;

/** Runs a statement when it chooses, knowing the values bound to it. */
type Step = (
  run: () => Promise<unknown>,
  bound: readonly unknown[]
) => Promise<unknown>;

/** `statement`, `bound` to its values, run through `step` (`steppedDb`). */
const stepped = (
  statement: D1PreparedStatement,
  step: Step,
  bound: readonly unknown[] = []
): D1PreparedStatement =>
  new Proxy(statement, {
    get: (target, name): unknown => {
      const member: unknown = Reflect.get(target, name);
      if (typeof member !== "function") {
        return member;
      }
      if (name === "bind") {
        return (...given: unknown[]) =>
          stepped(target.bind(...given), step, given);
      }
      return async (...given: unknown[]): Promise<unknown> =>
        await step(async () => {
          const result: unknown = await Reflect.apply(member, target, given);
          return result;
        }, bound);
    },
  });

/**
 * Core's database, each statement whose SQL one of `steps` matches run
 * through that step's function, which runs it (`run`) when it chooses:
 * what happens at the database between a check and the write it allowed.
 */
export const steppedDb = (steps: [RegExp, Step][]): D1Database =>
  new Proxy(env.DB, {
    get: (target, name): unknown => {
      const member: unknown = Reflect.get(target, name);
      if (name === "prepare") {
        return (query: string): D1PreparedStatement => {
          const prepared = target.prepare(query);
          const step = steps.find(([matches]) => matches.test(query))?.[1];
          return step === undefined ? prepared : stepped(prepared, step);
        };
      }
      return typeof member === "function"
        ? (...given: unknown[]): unknown => Reflect.apply(member, target, given)
        : member;
    },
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
export const interruptedDb = (before: () => Promise<unknown>): D1Database => {
  const { DB: database } = env;
  return new Proxy(database, {
    get: (target, name): unknown => {
      if (name === "prepare") {
        return (query: string): D1PreparedStatement => {
          const prepared = target.prepare(query);
          return isAudits(query)
            ? prepared
            : stepped(prepared, async (run) => {
                await before();
                return await run();
              });
        };
      }
      if (name === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          const queries = statements.map((statement) =>
            String(Reflect.get(statement, "statement"))
          );
          if (!queries.every(isAudits)) {
            await before();
          }
          return await target.batch(statements);
        };
      }
      const member: unknown = Reflect.get(target, name);
      return typeof member === "function"
        ? (...given: unknown[]): unknown => Reflect.apply(member, target, given)
        : member;
    },
  });
};
