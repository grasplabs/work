import type { StoreId } from "@grasp-os/shared/ids";

import { createApp } from "../src/apps/apps.ts";
import type { Acting } from "../src/auth/identity.ts";
import { appStoreFor } from "../src/data-stores/data-stores.ts";

/** Stores `by` as a member in their role, unless they are one already. */
const memberFor = async (env: Env, by: Acting): Promise<void> => {
  await env.DB.batch([
    env.DB.prepare(
      "INSERT OR IGNORE INTO users (id, name, email, email_verified, created_at, updated_at) VALUES (?1, ?1, ?1 || '@acme.test', 1, ?2, ?2)"
    ).bind(by.userId, Date.now()),
    env.DB.prepare(
      "INSERT OR IGNORE INTO members (id, organization_id, user_id, role, created_at) VALUES (?, 'organization', ?, ?, ?)"
    ).bind(crypto.randomUUID(), by.userId, by.role, Date.now()),
  ]);
};

/**
 * The store of a new App `by` builds, made as its first seal makes it
 * (data-stores/data-stores.ts, `appStoreFor`): for tests of the store itself.
 */
export const storeOfNewApp = async (env: Env, by: Acting): Promise<StoreId> => {
  await memberFor(env, by);
  const { id } = await createApp(env, by, { name: "Store" });
  return await appStoreFor(env, by, id);
};
