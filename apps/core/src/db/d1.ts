import { sql } from "drizzle-orm";
import type { SQL, SQLWrapper } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

/** Whether `condition` (SQL) holds now, read in core's database. */
export const conditionHolds = async (
  env: Pick<Env, "DB">,
  condition: SQL
): Promise<boolean> => {
  const { held } = await drizzle(env.DB).get<{ held: number }>(
    sql`SELECT ${condition} AS held`
  );
  return held === 1;
};

/** Whether D1 refused a write for a unique index, however it was wrapped. */
export const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Error &&
  (error.message.includes("UNIQUE constraint failed") ||
    isUniqueViolation(error.cause));

/**
 * Whether D1 refused a write for touching a removed App: the triggers of
 * migration 0170 (apps/removal.ts) abort any write that gives a removed
 * App something new, or changes it.
 */
export const isRemovedAppRefusal = (error: unknown): boolean =>
  error instanceof Error &&
  (/for a removed App|a removed App stays/u.test(error.message) ||
    isRemovedAppRefusal(error.cause));

/**
 * Whether D1 refused a write for leaving the organization without an
 * admin who may act: the triggers of migration 0322 abort any demotion,
 * ban or removal of the last one, whoever writes it.
 */
export const isLastAdminRefusal = (error: unknown): boolean =>
  error instanceof Error &&
  (error.message.includes("the organization keeps an admin") ||
    isLastAdminRefusal(error.cause));

/**
 * Whether D1 refused a membership for someone banned: the trigger of
 * migration 0322 aborts it, whoever writes it and whenever it read them.
 */
export const isBannedRefusal = (error: unknown): boolean =>
  error instanceof Error &&
  (error.message.includes("someone banned stays out") ||
    isBannedRefusal(error.cause));

/**
 * What D1 says when it couldn't be reached for a moment or reset under
 * the call (Cloudflare's own list of errors worth retrying), never a
 * refusal of what was asked: a constraint, a syntax error, a limit.
 */
const transientD1Error =
  /Network connection lost|storage caused object to be reset|reset because its code was updated|D1 DB is overloaded|transient issue on remote node/u;

/**
 * Whether a D1 call failed for a moment, however it was wrapped, so the
 * same call may be tried again: whether the failed try committed is
 * unknown.
 */
const isTransientD1Error = (error: unknown): boolean =>
  error instanceof Error &&
  (transientD1Error.test(error.message) || isTransientD1Error(error.cause));

/** Most tries of a batch that D1 failed for a moment. */
const batchTries = 3;

/**
 * `batch`, tried again when D1 fails for a moment (`isTransientD1Error`),
 * up to {@link batchTries}; any other failure is thrown at once. Only for a
 * batch that is safe to run twice: a try that committed though its answer
 * was lost runs again (making a version current compares and sets, and a
 * model response's record inserts by ID).
 */
export const retriedBatch = async <Result>(
  batch: () => Promise<Result>
): Promise<Result> => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      // One try after the other.
      // oxlint-disable-next-line no-await-in-loop -- see above
      return await batch();
    } catch (error) {
      if (attempt >= batchTries || !isTransientD1Error(error)) {
        throw error;
      }
    }
  }
};

/**
 * Whether D1 refused a write because `column` (`table.column`) would be
 * NULL, however it was wrapped: the guard of an insert that selects its
 * value only where a condition holds.
 */
export const notNullFailed = (error: unknown, column: string): boolean =>
  error instanceof Error &&
  (error.message.includes(`NOT NULL constraint failed: ${column}`) ||
    notNullFailed(error.cause, column));

/**
 * `value IN (...values)`, bound as one parameter however many values there
 * are: D1 binds at most 100 to one statement.
 */
export const inList = (
  value: SQLWrapper,
  values: readonly (string | number)[]
): SQL =>
  sql`${value} IN (SELECT value FROM json_each(${JSON.stringify(values)}))`;

/**
 * Splits `items` into runs of `size`: rows into inserts within D1's bound
 * parameters, statements into batches within its limits.
 */
export const chunks = <T>(items: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size)
  );

/** The most parameters D1 binds to one statement. */
export const boundParametersMax = 100;

/**
 * The most queries the code that counts its own lets one Worker invocation
 * make, a `batch()` counted as one. Past D1's own limit every later query
 * of the invocation fails, whichever part of it makes the query. That
 * limit is the Worker's subrequest limit: 10,000 by default on Workers
 * Paid, and what the deployer sets on a client's (its deploy/upload.ts
 * `workerLimits`). This is a tenth of the default, as the clock's tasks
 * share one invocation.
 */
export const queriesPerInvocationMax = 1000;

/**
 * `rows` written as statements `statementOf` makes, each as many rows as
 * D1 binds (`boundParametersMax`): each statement's own parameters are
 * counted, and one over the limit is made again with fewer rows, so rows
 * of any shape fit (a row without an optional column binds less than one
 * with it), and so does what a statement binds once (a conflict clause).
 * Throws when one row alone binds more than D1 takes.
 */
export const statementsWithin = <Row, Statement>(
  rows: readonly Row[],
  statementOf: (part: Row[]) => Statement & {
    toSQL: () => { params: unknown[] };
  }
): Statement[] => {
  const statements: Statement[] = [];
  let at = 0;
  // Each chunk starts at the size the last one was taken at: rows of one
  // shape are built about once each.
  let size = rows.length;
  while (at < rows.length) {
    size = Math.min(size, rows.length - at);
    let statement = statementOf(rows.slice(at, at + size));
    let bound = statement.toSQL().params.length;
    while (bound > boundParametersMax) {
      if (size === 1) {
        throw new Error("One row binds more parameters than D1 takes");
      }
      // Fewer rows by the share over the limit: always fewer, at least one.
      size = Math.max(1, Math.floor((size * boundParametersMax) / bound));
      statement = statementOf(rows.slice(at, at + size));
      bound = statement.toSQL().params.length;
    }
    statements.push(statement);
    at += size;
  }
  return statements;
};

/** A random version 4 UUID, as SQL, for each row it is read in. */
export const uuidSql = sql`lower(
  hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' ||
  substr(hex(randomblob(2)), 2) || '-' ||
  substr('89ab', 1 + (abs(random()) % 4), 1) || substr(hex(randomblob(2)), 2) ||
  '-' || hex(randomblob(6))
)`;

/**
 * `db`, counting the queries made through it as D1 counts them against
 * an invocation (`queriesPerInvocationMax`): each statement run, and a
 * `batch()` as one, of those `counts` (by their SQL) counts, a batch if
 * any of its statements counts. For a task that spends a share of its
 * invocation's queries by what each piece of its work actually made.
 */
export const countingQueries = (
  db: D1Database,
  counts: (query: string) => boolean = () => true
): { db: D1Database; queries: () => number } => {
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
            if (counts(query)) {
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
  const proxy = new Proxy(db, {
    get: (target, name): unknown => {
      const member: unknown = Reflect.get(target, name);
      if (name === "prepare") {
        return (query: string) => counted(target.prepare(query), query);
      }
      if (name === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          if (
            statements.some((statement) => counts(textOf.get(statement) ?? ""))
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
  return { db: proxy, queries: () => queries };
};
