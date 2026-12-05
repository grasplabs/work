import { env } from "cloudflare:workers";

/** What runs a statement on its own: one request to the database each. */
const runs: ReadonlySet<PropertyKey> = new Set(["all", "first", "raw", "run"]);

/**
 * Core's database, noting each request made of it: a statement run on its
 * own, or a batch, which D1 answers in one request however many it holds.
 * On Cloudflare each costs a round trip to wherever the database is, so
 * how many a call makes is how long it waits on the database. Pass
 * `{ ...env, DB: db }` to the code under test, then read `asked`: the
 * text of each statement run alone, or the size of each batch; and
 * `inTurn.longest()`: the most requests made one after another, each
 * sent once the one before it was answered, which is how many round trips
 * the code waited on (those sent side by side count once).
 * `inTurn.restart()` counts both anew.
 * `beforeBatch`, if given, runs before each batch is sent, told the text
 * of its statements, and `beforeRun` before each statement run on its own,
 * told its text: for a test that makes something happen at that step.
 */
export const countingRequests = (
  beforeBatch?: (statements: readonly string[]) => Promise<void>,
  beforeRun?: (statement: string) => Promise<void>
) => {
  const asked: string[] = [];
  /** The longest run since the restart, and the longest of those answered. */
  let chain = { longest: 0, answered: 0 };
  const inTurn = async <T>(send: () => Promise<T>): Promise<T> => {
    const counted = chain;
    const length = counted.answered + 1;
    counted.longest = Math.max(counted.longest, length);
    try {
      return await send();
    } finally {
      counted.answered = Math.max(counted.answered, length);
    }
  };
  /** The database's own statement behind each one handed out here. */
  const own = new WeakMap<object, D1PreparedStatement>();
  /** The text of each statement handed out here. */
  const texts = new WeakMap<object, string>();
  const noted = (
    statement: D1PreparedStatement,
    text: string
  ): D1PreparedStatement => {
    const handed = new Proxy(statement, {
      get: (inner, key): unknown => {
        const value: unknown = Reflect.get(inner, key);
        if (typeof value !== "function") {
          return value;
        }
        if (key === "bind") {
          return (...values: unknown[]) => noted(inner.bind(...values), text);
        }
        if (runs.has(key)) {
          return async (...args: unknown[]): Promise<unknown> => {
            const said = text.replaceAll(/\s+/gu, " ").trim();
            await beforeRun?.(said);
            asked.push(said);
            return await inTurn(
              async (): Promise<unknown> =>
                await Reflect.apply(value, inner, args)
            );
          };
        }
        return value.bind(inner);
      },
    });
    own.set(handed, statement);
    texts.set(handed, text.replaceAll(/\s+/gu, " ").trim());
    return handed;
  };
  const db = new Proxy(env.DB, {
    get: (target, name): unknown => {
      if (name === "prepare") {
        return (query: string) => noted(target.prepare(query), query);
      }
      if (name === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          await beforeBatch?.(
            statements.map((statement) => texts.get(statement) ?? "")
          );
          asked.push(`a batch of ${statements.length}`);
          return await inTurn(
            async () =>
              await target.batch(
                statements.map((statement) => own.get(statement) ?? statement)
              )
          );
        };
      }
      const member: unknown = Reflect.get(target, name);
      return typeof member === "function" ? member.bind(target) : member;
    },
  });
  return {
    db,
    asked,
    inTurn: {
      longest: (): number => chain.longest,
      restart: (): void => {
        asked.length = 0;
        chain = { longest: 0, answered: 0 };
      },
    },
  };
};
