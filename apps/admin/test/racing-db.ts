import { env } from "cloudflare:workers";

/**
 * The admin's database, with `first` run just before each batch lands:
 * a change made by someone else between a check and the write it allowed.
 */
export const racingDb = (first: (db: D1Database) => unknown): D1Database =>
  new Proxy(env.DB, {
    get: (target, property) => {
      if (property === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          await Promise.resolve(first(target));
          return await target.batch(statements);
        };
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });

/** A prepared statement whose results wait for `before` first. */
const waitingStatement = (
  statement: D1PreparedStatement,
  before: () => Promise<unknown>
): D1PreparedStatement =>
  new Proxy(statement, {
    get: (target, property) => {
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") {
        return value;
      }
      if (property === "bind") {
        return (...args: unknown[]): D1PreparedStatement =>
          waitingStatement(target.bind(...args), before);
      }
      if (["all", "raw", "first", "run"].includes(String(property))) {
        return async (...args: unknown[]): Promise<unknown> => {
          await before();
          return await Reflect.apply(value, target, args);
        };
      }
      return (...args: unknown[]): unknown =>
        Reflect.apply(value, target, args);
    },
  });

/**
 * The admin's database, with `first` run once, just before the first read
 * whose SQL `matches` runs; every read it matches waits for it: a change
 * made by someone else between two reads.
 */
export const racingRead = (
  matches: (query: string) => boolean,
  first: () => unknown
): D1Database => {
  let raced: Promise<unknown> | undefined;
  const before = async (): Promise<unknown> => {
    raced ??= Promise.resolve(first());
    return await raced;
  };
  return new Proxy(env.DB, {
    get: (target, property) => {
      if (property === "prepare") {
        return (query: string): D1PreparedStatement => {
          const statement = target.prepare(query);
          return matches(query)
            ? waitingStatement(statement, before)
            : statement;
        };
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });
};
