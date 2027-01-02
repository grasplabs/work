/**
 * A Durable Object's database, as a test steers it: pointed elsewhere, or
 * with its reads of a person's membership held or failed.
 */
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";

import { objectIn } from "./loaded-object.ts";

/** Points the object's database at `db` (objects may share their env). */
export const setObjectDb = async <O extends Rpc.DurableObjectBranded>(
  stub: DurableObjectStub<O>,
  db: D1Database
) => {
  await runInDurableObject(stub, (instance) => {
    const objectEnv: unknown = Reflect.get(objectIn(instance), "env");
    if (typeof objectEnv === "object" && objectEnv !== null) {
      Reflect.set(objectEnv, "DB", db);
    }
  });
};

/**
 * Runs `during` with each read of a person's membership the object makes
 * on its own (auth/identity.ts `memberRole`: a turn's checks of its
 * person, never the batches its context reads theirs in) first going
 * through `before`, told how many there were from the first: a hold, or a
 * throw, as D1 out of reach does. The rest of its database is untouched.
 * Each read of the member with their teams, in a batch, is only told to
 * `batched`, as it is made. Set back however it ends.
 */
export const withMembershipReads = async <O extends Rpc.DurableObjectBranded>(
  stub: DurableObjectStub<O>,
  before: (read: number) => Promise<void>,
  during: () => Promise<void>,
  batched?: () => void
): Promise<void> => {
  const real = env.DB;
  let reads = 0;
  const db = new Proxy(real, {
    get: (target, property) => {
      const value: unknown = Reflect.get(target, property);
      if (property === "prepare") {
        return (query: string) => {
          const statement = target.prepare(query);
          // `memberReads`' first read: the membership's role, or staff's.
          if (!query.startsWith("select role, staff from (")) {
            return statement;
          }
          if ((new Error("A read's caller").stack ?? "").includes(".batch")) {
            batched?.();
            return statement;
          }
          reads += 1;
          const read = reads;
          return new Proxy(statement, {
            get: (prepared, member) => {
              const got: unknown = Reflect.get(prepared, member);
              if (typeof got !== "function") {
                return got;
              }
              if (member === "bind") {
                return (...args: unknown[]): unknown => {
                  const bound = prepared.bind(...args);
                  return new Proxy(bound, {
                    get: (each, name) => {
                      const run: unknown = Reflect.get(each, name);
                      return typeof run === "function"
                        ? async (...runArgs: unknown[]): Promise<unknown> => {
                            await before(read);
                            return await Reflect.apply(run, each, runArgs);
                          }
                        : run;
                    },
                  });
                };
              }
              return (...args: unknown[]): unknown =>
                Reflect.apply(got, prepared, args);
            },
          });
        };
      }
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });
  await setObjectDb(stub, db);
  try {
    await during();
  } finally {
    await setObjectDb(stub, real);
  }
};

/**
 * Runs `during` with each read the object makes on its own by a query that
 * starts with `query` first going through `before`. Set back however it ends.
 */
export const withReadsOf = async <O extends Rpc.DurableObjectBranded>(
  stub: DurableObjectStub<O>,
  query: string,
  before: () => Promise<void>,
  during: () => Promise<void>
): Promise<void> => {
  const real = env.DB;
  const held = (statement: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(statement, {
      get: (target, name) => {
        const value: unknown = Reflect.get(target, name);
        if (typeof value !== "function") {
          return value;
        }
        return name === "bind"
          ? (...args: unknown[]) => held(target.bind(...args))
          : async (...args: unknown[]): Promise<unknown> => {
              await before();
              return await Reflect.apply(value, target, args);
            };
      },
    });
  const db = new Proxy(real, {
    get: (target, name): unknown => {
      if (name === "prepare") {
        return (text: string) =>
          text.startsWith(query)
            ? held(target.prepare(text))
            : target.prepare(text);
      }
      const value: unknown = Reflect.get(target, name);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  await setObjectDb(stub, db);
  try {
    await during();
  } finally {
    await setObjectDb(stub, real);
  }
};
