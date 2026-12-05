import { env } from "cloudflare:workers";

/**
 * A statement of the audit drain a write starts in the background
 * (audit-outbox.ts `drainSoon`): its take and settle of core's outbox and
 * its notes of what is handed over. A write's own event goes into the
 * outbox by an insert, in the write's batch, which counts.
 */
const isDrains = (query: string): boolean =>
  /^\s*(?:select|delete)\b[\s\S]*\baudit_outbox\b/iu.test(query) ||
  /\b(?:audit_outbox_rejected|brain_hand_overs)\b/iu.test(query);

/**
 * Core's database, counting the queries it runs as D1 counts them against
 * an invocation (`queriesPerInvocationMax`): each statement run, and a
 * `batch()` as one. Pass `{ ...env, DB: db }` to the code under test, then
 * read `queries()`. What a Durable Object it calls runs is its own
 * invocation's, and isn't counted. Nor is the audit drain a write starts
 * in the background (`isDrains`), which may run while the code is measured
 * or after: its three queries at most are counted apart, by the code that
 * charges them (event-waits.ts `drainQueries`).
 */
export const countingQueries = () => {
  let queries = 0;
  const real = new WeakMap<object, D1PreparedStatement>();
  const textOf = new WeakMap<object, string>();
  const counted = (
    statement: D1PreparedStatement,
    query: string
  ): D1PreparedStatement => {
    const proxy = new Proxy(statement, {
      get: (inner, key): unknown => {
        const value: unknown = Reflect.get(inner, key);
        if (typeof value !== "function") {
          return value;
        }
        if (key === "bind") {
          return (...values: unknown[]) =>
            counted(inner.bind(...values), query);
        }
        if (
          key === "all" ||
          key === "run" ||
          key === "first" ||
          key === "raw"
        ) {
          return (...args: unknown[]) => {
            if (!isDrains(query)) {
              queries += 1;
            }
            const result: unknown = Reflect.apply(value, inner, args);
            return result;
          };
        }
        return value.bind(inner);
      },
    });
    real.set(proxy, statement);
    textOf.set(proxy, query);
    return proxy;
  };
  const db = new Proxy(env.DB, {
    get: (target, name): unknown => {
      const member: unknown = Reflect.get(target, name);
      if (name === "prepare") {
        return (query: string) => counted(target.prepare(query), query);
      }
      if (name === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          if (
            !statements.every((statement) =>
              isDrains(textOf.get(statement) ?? "")
            )
          ) {
            queries += 1;
          }
          return await target.batch(
            statements.map((statement) => real.get(statement) ?? statement)
          );
        };
      }
      if (name === "exec") {
        return async (query: string) => {
          queries += 1;
          return await target.exec(query);
        };
      }
      return typeof member === "function" ? member.bind(target) : member;
    },
  });
  return { db, queries: () => queries };
};
