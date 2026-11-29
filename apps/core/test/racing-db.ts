import { env } from "cloudflare:workers";

/** SQL that only reads. */
const readsOnly = /^\s*select\b/iu;

/**
 * Whether a batch of `statements` writes: holds any statement but a
 * `select`, by the SQL D1's statement keeps (`statement`). A check reads
 * in a batch too (app-access.ts `appRoleReads`): only the write races.
 */
export const writes = (statements: readonly D1PreparedStatement[]): boolean =>
  statements.some((statement) => {
    const query: unknown = Reflect.get(statement, "statement");
    return typeof query !== "string" || !readsOnly.test(query);
  });

/**
 * Core's database, with `first` run just before each batch that writes
 * lands: a change made by someone else between a check and the write it
 * allowed.
 */
export const racingDb = (first: (db: D1Database) => unknown): D1Database =>
  new Proxy(env.DB, {
    get: (target, property) => {
      if (property === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          if (writes(statements)) {
            await Promise.resolve(first(target));
          }
          return await target.batch(statements);
        };
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });
