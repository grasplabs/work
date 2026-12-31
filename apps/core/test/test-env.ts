/**
 * The bindings vite.config.ts adds to core's test env, which the Worker's
 * own types don't name.
 */
import { env } from "cloudflare:workers";

/** A binding of the test env, by name. */
export const testBinding = (name: string): unknown => Reflect.get(env, name);

const isDatabase = (value: unknown): value is D1Database =>
  typeof value === "object" &&
  value !== null &&
  "prepare" in value &&
  "batch" in value;

/**
 * Connect's database, as CONNECT_DB: core's tests call the real connect
 * Worker, which keeps its connection registry and tokens there.
 */
export const connectDb = (): D1Database => {
  const db = testBinding("CONNECT_DB");
  if (!isDatabase(db)) {
    throw new TypeError("Expected connect's database as CONNECT_DB");
  }
  return db;
};

/** Connect becomes unavailable after this many successful owner checks. */
export const connectionOwnerOutage = (allowed = 0): Env => {
  let checked = 0;
  return {
    ...env,
    CONNECT: new Proxy(env.CONNECT, {
      get: (target, name): unknown => {
        if (name !== "connectionOwners") {
          return Reflect.get(target, name);
        }
        return async (ids: string[]) => {
          if (checked >= allowed) {
            throw new Error("Connect unavailable");
          }
          checked += 1;
          return await target.connectionOwners(ids);
        };
      },
    }),
  };
};

/**
 * Deletes connection `connectionId` from connect's registry with
 * everything connect keeps of it, as a release deletes every connection of
 * a kind it removes: core's grants and bindings that name it stay.
 */
export const goneFromConnect = async (connectionId: string): Promise<void> => {
  const children = [
    "pending_actions",
    "idempotent_calls",
    "call_changes",
    "connector_events",
    "event_sources",
    "connection_tools",
    "connection_tool_choices",
    "sync_picks",
    "token_revocations",
    "given_up_revocations",
    "connection_tokens",
  ];
  await connectDb().batch([
    ...children.map((table) =>
      connectDb()
        .prepare(`DELETE FROM ${table} WHERE connection_id = ?`)
        .bind(connectionId)
    ),
    connectDb()
      .prepare("DELETE FROM connections WHERE id = ?")
      .bind(connectionId),
  ]);
};

/**
 * The secret the admin's calls are signed from, as vite.config.ts gives
 * core's test env (src/http/console-signed.ts, `adminAsked`).
 */
export const adminCallSecret = (): string => {
  const secret = env.ADMIN_CALL_SECRET;
  if (secret === undefined) {
    throw new TypeError("Expected the admin call secret as ADMIN_CALL_SECRET");
  }
  return secret;
};
