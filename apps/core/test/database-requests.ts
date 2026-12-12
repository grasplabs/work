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
 * `order`: each of those as it was sent (`sent …`) and as it was answered
 * (`answered …`), in the order that happened, to tell a request that
 * waited for another from one sent beside it.
 * `beforeBatch`, if given, runs before each batch is sent, told the text
 * of its statements, and `beforeRun` before each statement run on its own,
 * told its text. `afterBatch` can interrupt the reply after D1 commits.
 */
export const countingRequests = (
  beforeBatch?: (statements: readonly string[]) => Promise<void>,
  beforeRun?: (statement: string) => Promise<void>,
  afterBatch?: (statements: readonly string[]) => void
) => {
  const asked: string[] = [];
  const order: string[] = [];
  const sent = async <T>(said: string, send: () => Promise<T>): Promise<T> => {
    asked.push(said);
    order.push(`sent ${said}`);
    try {
      return await send();
    } finally {
      order.push(`answered ${said}`);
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
            return await sent(
              said,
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
          const queries = statements.map(
            (statement) => texts.get(statement) ?? ""
          );
          await beforeBatch?.(queries);
          const results = await sent(
            `a batch of ${statements.length}`,
            async () =>
              await target.batch(
                statements.map((statement) => own.get(statement) ?? statement)
              )
          );
          afterBatch?.(queries);
          return results;
        };
      }
      const member: unknown = Reflect.get(target, name);
      return typeof member === "function" ? member.bind(target) : member;
    },
  });
  return { db, asked, order };
};

/** D1 commits the ask, but the caller never receives its reply. */
export const losingAskReply = () => {
  const { db } = countingRequests(undefined, undefined, ([first = ""]) => {
    if (first.startsWith('update "workflow_decisions"')) {
      throw new Error("Lost ask reply");
    }
  });
  return { ...env, DB: db };
};
