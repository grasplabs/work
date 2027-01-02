import { env } from "cloudflare:workers";

// What core's databases are asked, and how SQLite plans it: tests that
// check a query reads an index, not a whole table, on a database without
// statistics, as a fresh D1 is.

/** `target`'s `key`, a method bound to it, as a proxy passes it through. */
const through = (target: object, key: PropertyKey): unknown => {
  const value: unknown = Reflect.get(target, key);
  if (typeof value !== "function") {
    return value;
  }
  const bound: unknown = value.bind(target);
  return bound;
};

/**
 * A plan's step that reads a table whole: a scan by no index, of neither
 * a list of values (`json_each`, or the statement's own `VALUES`, which is
 * a constant row or some rows) nor a subquery (the run view's is named
 * `run`, workflows/run-view.ts).
 */
export const fullScan =
  /^SCAN (?!\(|run$|CONSTANT ROW$|\d+-ROW VALUES CLAUSE$|.* (?:USING|VIRTUAL TABLE))/u;

/** Core's database. */
type Database = "DB";

/** A statement sent to a database, and the values bound to it. */
export interface Recorded {
  query: string;
  values: unknown[];
  database: Database;
}

/**
 * The statements sent to `database` (core's own, `env.DB`, by default)
 * while `run` runs, as drizzle binds them; every one goes through as ever.
 */
export const recordedQueries = async (
  run: () => Promise<unknown>,
  database: Database = "DB"
): Promise<Recorded[]> => {
  const db = env[database];
  const recorded: Recorded[] = [];
  env[database] = new Proxy(db, {
    get: (target, key) => {
      if (key !== "prepare") {
        return through(target, key);
      }
      return (query: string) => {
        const statement = target.prepare(query);
        return new Proxy(statement, {
          get: (inner, innerKey) => {
            if (innerKey === "bind") {
              return (...values: unknown[]) => {
                recorded.push({ query, values, database });
                return inner.bind(...values);
              };
            }
            return through(inner, innerKey);
          },
        });
      };
    },
  });
  try {
    await run();
  } finally {
    env[database] = db;
  }
  return recorded;
};

/** How SQLite plans `recorded`, a step a line, as `EXPLAIN QUERY PLAN` says. */
export const planOf = async ({
  query,
  values,
  database,
}: Recorded): Promise<string[]> => {
  const { results } = await env[database]
    .prepare(`EXPLAIN QUERY PLAN ${query}`)
    .bind(...values)
    .all<{ detail: string }>();
  return results.map(({ detail }) => detail);
};

/**
 * The rows D1 reads for the statements sent to it while `run` runs, as it
 * counts them: each is asked again on its own, as drizzle's reads drop the
 * count. So `run` leaves nothing that asking again would change, and tables
 * filled well past what it needs show a statement that reads them whole.
 * `only` narrows which statements are counted.
 */
export const rowsReadBy = async (
  run: () => Promise<unknown>,
  only = /./u
): Promise<number> => {
  const recorded = await recordedQueries(run);
  const asked = recorded.filter(({ query }) => only.test(query));
  if (asked.length === 0) {
    throw new Error("No such statement was sent");
  }
  const answers = await env.DB.batch(
    asked.map(({ query, values }) => env.DB.prepare(query).bind(...values))
  );
  return answers.reduce((sum, { meta }) => sum + meta.rows_read, 0);
};
