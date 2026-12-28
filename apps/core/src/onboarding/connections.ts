import type {
  ConnectWithKey,
  StartConnection,
} from "@grasp-os/shared/connections";
import { connectionErrors } from "@grasp-os/shared/connections-api";
import { requireAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";

import { signInConfig } from "../auth/config.ts";
import { onOrigin } from "../connections/callback.ts";
import { personOf } from "../connections/person.ts";
import { tenantOf } from "../connections/provider-tenant.ts";
import {
  classesOnIn,
  consentAsked,
  readToolClasses,
  withdrawReadsChangedSince,
} from "../connections/tool-classes.ts";
import { startOAuthConnection } from "../http/oauth-relay.ts";

// What the onboarding connects, from one of its steps: the admin starts a
// flow at connect, consents at the provider, and the browser comes back
// to the step it left, with the new connection's ID in its address
// (`?connection=`). Every such connection is the organization's (shared),
// connected by its admin: what it reads is the client's. That is the
// directory alone (directory.ts). The HR platform (hr.ts) signs in with
// API credentials the admin made there instead: no flow, the same rules
// (`connectOnboardingWithKey`).

/**
 * The order the onboarding takes its connections in: a working one before
 * one that needs connecting again, the newest first.
 */
export const workingFirst = (
  one: { status: string; connectedAt: string },
  other: { status: string; connectedAt: string }
): number =>
  Number(one.status !== "active") - Number(other.status !== "active") ||
  other.connectedAt.localeCompare(one.connectedAt);

/**
 * Starts connecting `provider` for the onboarding: where to send the
 * browser. A suite's connection, or one of a suite's read-only admin
 * connections, is pinned to the organization's own tenant there, `suite`;
 * an app has none.
 */
export const startOnboardingConnection = async (
  env: Env,
  identity: Identity,
  {
    provider,
    suite,
    returnTo,
    otherTenant,
  }: {
    provider: StartConnection["provider"];
    suite: string | null;
    returnTo: unknown;
    /** Another of the company's tenants at `suite`, for its directory only: pinned to it instead. */
    otherTenant?: string;
  }
): Promise<{ url: string }> => {
  requireAdmin(identity);
  const config = signInConfig(env);
  const tenant =
    config === undefined || suite === null
      ? undefined
      : (otherTenant ?? tenantOf(config, suite));
  if (config === undefined || (suite !== null && tenant === undefined)) {
    throw connectionErrors.create("connection.provider_unavailable");
  }
  const back =
    typeof returnTo === "string"
      ? onOrigin(config.origin, returnTo)
      : undefined;
  if (back === undefined) {
    throw connectionErrors.create("connection.invalid");
  }
  return await startOAuthConnection(env, config, {
    person: await personOf(env, identity),
    provider,
    scope: "shared",
    ...(tenant === undefined ? {} : { tenant }),
    returnTo: `${back.pathname}${back.search}`,
    ...(await consentAsked(env)),
  });
};

/**
 * Connects `provider` for the onboarding with an API key the admin made
 * there: the connection's ID, once the provider took the key. The key
 * goes to connect, and is never kept, logged or answered here.
 */
export const connectOnboardingWithKey = async (
  env: Env,
  identity: Identity,
  { provider, key }: Pick<ConnectWithKey, "provider"> & { key: string }
): Promise<{ connectionId: string }> => {
  requireAdmin(identity);
  // As the connections page connects with a key (connections/connections.ts).
  const before = await readToolClasses(env);
  const classes = classesOnIn(before);
  const connected = await env.CONNECT.connectWithKey({
    person: await personOf(env, identity),
    provider,
    scope: "shared",
    key,
    classes,
  });
  await withdrawReadsChangedSince(env, connected, before, classes);
  return { connectionId: connected.connectionId };
};
