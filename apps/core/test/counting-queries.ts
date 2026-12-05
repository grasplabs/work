import { env } from "cloudflare:workers";

/**
 * Core's database, counting the queries it runs as D1 counts them against
 * an invocation (`queriesPerInvocationMax`): each statement run, and a
 * `batch()` as one. Pass `{ ...env, DB: db }` to the code under test, then
 * read `queries()`. What a Durable Object it calls runs is its own
 * invocation's, and isn't counted.
 */
export const countingQueries = () => {
  let queries = 0;
  const real = new WeakMap<object, D1PreparedStatement>();
  const counted = (statement: D1PreparedStatement): D1PreparedStatement => {
    const proxy = new Proxy(statement, {
      get: (inner, key): unknown => {
        const value: unknown = Reflect.get(inner, key);
        if (typeof value !== "function") {
          return value;
        }
        if (key === "bind") {
          return (...values: unknown[]) => counted(inner.bind(...values));
        }
        if (
          key === "all" ||
          key === "run" ||
          key === "first" ||
          key === "raw"
        ) {
          return (...args: unknown[]) => {
            queries += 1;
            const result: unknown = Reflect.apply(value, inner, args);
            return result;
          };
        }
        return value.bind(inner);
      },
    });
    real.set(proxy, statement);
    return proxy;
  };
  const db = new Proxy(env.DB, {
    get: (target, name): unknown => {
      const member: unknown = Reflect.get(target, name);
      if (name === "prepare") {
        return (query: string) => counted(target.prepare(query));
      }
      if (name === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          queries += 1;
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
