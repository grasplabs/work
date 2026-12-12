import { env } from "cloudflare:workers";

/**
 * Connect's database, with `first` run just before each batch lands: a
 * change made by someone else between a check and the write it allowed.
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

/** `statement`, and what binding it makes, each run as `steer` runs it. */
const steeredStatement = (
  statement: D1PreparedStatement,
  steer: (run: () => Promise<unknown>) => Promise<unknown>
): D1PreparedStatement =>
  new Proxy(statement, {
    get: (target, property) => {
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") {
        return value;
      }
      if (property === "bind") {
        return (...values: unknown[]) =>
          steeredStatement(target.bind(...values), steer);
      }
      return async (...args: unknown[]): Promise<unknown> =>
        await steer(async () => {
          const answer: unknown = await Reflect.apply(value, target, args);
          return answer;
        });
    },
  });

/** A call taking its connection's lease, to renew it or ask about its key. */
export const leaseTaken =
  /^update "connection_tokens" set "refresh_until" = \?.* returning /su;

/**
 * Connect's database, each statement matching `query` run as `steer`
 * runs it: held until others arrive, say, or followed by a change.
 */
export const steeredDb = (
  query: RegExp,
  steer: (run: () => Promise<unknown>) => Promise<unknown>
): D1Database =>
  new Proxy(env.DB, {
    get: (target, property) => {
      if (property === "prepare") {
        return (sql: string) =>
          query.test(sql)
            ? steeredStatement(target.prepare(sql), steer)
            : target.prepare(sql);
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });

/**
 * Connect's database, with `first` run once just before the first query
 * matching `query` is read, or the one after `skip` such reads: a change
 * made by someone else between two steps of one request.
 */
export const racingRead = (
  query: RegExp,
  first: () => Promise<unknown>,
  { skip = 0 }: { skip?: number } = {}
): D1Database => {
  let reads = 0;
  return steeredDb(query, async (run) => {
    reads += 1;
    if (reads === skip + 1) {
      await first();
    }
    return await run();
  });
};
