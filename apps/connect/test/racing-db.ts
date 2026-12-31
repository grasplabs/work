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

/**
 * Connect's database, with `first` run once just before the first batch
 * holding a statement `query` matches lands: someone else's write between
 * a request's checks and the one batch they allowed.
 */
export const racingBatch = (
  query: RegExp,
  first: () => Promise<unknown>
): D1Database => {
  let raced = false;
  return new Proxy(env.DB, {
    get: (target, property) => {
      if (property === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          if (
            !raced &&
            statements.some((statement) =>
              query.test(String(Reflect.get(statement, "statement")))
            )
          ) {
            raced = true;
            await first();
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
};

/** `statement`, and what binding it makes, each read of it made by `around`. */
const statementRead = (
  statement: D1PreparedStatement,
  around: (read: () => Promise<unknown>) => Promise<unknown>
): D1PreparedStatement =>
  new Proxy(statement, {
    get: (target, property) => {
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") {
        return value;
      }
      if (property === "bind") {
        return (...values: unknown[]) =>
          statementRead(target.bind(...values), around);
      }
      return async (...args: unknown[]): Promise<unknown> =>
        await around(async (): Promise<unknown> => {
          const answer: unknown = await Reflect.apply(value, target, args);
          return answer;
        });
    },
  });

/** `statement`, and what binding it makes, read only after `race`. */
const racingStatement = (
  statement: D1PreparedStatement,
  race: () => Promise<void>
): D1PreparedStatement =>
  statementRead(statement, async (read) => {
    await race();
    return await read();
  });

/**
 * Connect's database, with `each` run just before every read of a query
 * matching `query`, given the query: changes made by someone else between
 * several steps of one request.
 */
export const everyRead = (
  query: RegExp,
  each: (sql: string) => Promise<unknown>
): D1Database =>
  new Proxy(env.DB, {
    get: (target, property) => {
      if (property === "prepare") {
        return (sql: string) =>
          query.test(sql)
            ? racingStatement(target.prepare(sql), async () => {
                await each(sql);
              })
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
  return everyRead(query, async () => {
    reads += 1;
    if (reads === skip + 1) {
      await first();
    }
  });
};

/**
 * Connect's database, with `first` run once just before trip `step` to it,
 * counted from 0, a batch being one, or the first trip reading a query that
 * matches `step`: a change made by someone else at that moment of one
 * request. The trip is the slowest of those made with it: the others are
 * answered before `first` runs, so a change that lands between two reads
 * made at once is raced too. `trips` says how many trips were made.
 */
export const racingStep = (
  step: number | RegExp,
  first: () => Promise<unknown>
): { db: D1Database; trips: () => number } => {
  let trips = 0;
  const others = { unanswered: 0 };
  let raced = false;
  const trip = async <T>(
    queries: string[],
    make: () => Promise<T>
  ): Promise<T> => {
    trips += 1;
    const here =
      typeof step === "number"
        ? trips === step + 1
        : queries.some((query) => step.test(query));
    if (here && !raced) {
      raced = true;
      do {
        // oxlint-disable-next-line no-await-in-loop -- until they are answered
        await scheduler.wait(1);
      } while (others.unanswered > 0);
      await first();
    }
    others.unanswered += 1;
    try {
      return await make();
    } finally {
      others.unanswered -= 1;
    }
  };
  const db = new Proxy(env.DB, {
    get: (target, property) => {
      if (property === "prepare") {
        return (sql: string) =>
          statementRead(
            target.prepare(sql),
            async (read) => await trip([sql], read)
          );
      }
      if (property === "batch") {
        return async (statements: D1PreparedStatement[]) =>
          await trip(
            statements.map((statement) =>
              String(Reflect.get(statement, "statement"))
            ),
            async () => await target.batch(statements)
          );
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });
  return { db, trips: () => trips };
};

/**
 * How a call ends as a change lands just before each trip to the database
 * it makes until it goes out, each time on what `setUp` makes anew: its
 * `call` through the raced database, the `change`, and how many calls went
 * out so far (`sent`). What each refused call said, and how many went out
 * all the same: the trips made after the last look at what changed.
 */
export const racedAtEachStep = async (
  setUp: () => Promise<{
    call: (db: D1Database) => Promise<string>;
    change: () => Promise<unknown>;
    sent: () => number;
  }>
): Promise<{ refusals: string[]; went: number }> => {
  const refusals = new Set<string>();
  let went = 0;
  for (let step = 0; ; step += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one race at a time
    const { call, change, sent } = await setUp();
    const before = sent();
    let unsent = false;
    const { db } = racingStep(step, async () => {
      unsent = sent() === before;
      await change();
    });
    // oxlint-disable-next-line no-await-in-loop -- one race at a time
    const said = await call(db);
    if (!unsent) {
      return { refusals: [...refusals].toSorted(), went };
    }
    if (sent() > before) {
      went += 1;
    } else {
      refusals.add(said);
    }
  }
};
