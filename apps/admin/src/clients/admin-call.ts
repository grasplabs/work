/**
 * How the admin calls clients' cores: through the router, over its
 * service binding (`ROUTER`, `routedCore`), as everyone's request reaches
 * a core, signing with each client's admin call secret for one purpose.
 * The router finds the client's core by its hostname and adds the router
 * secret itself, so the admin holds none of what routes (the snapshot,
 * the summary, the reports, kickoff, commands, the deck, the grid's
 * health and onboarding).
 */
import "@tanstack/react-start/server-only";
import { eq } from "drizzle-orm";

import { clientDomain } from "../client-domain.ts";
import { adminDatabase } from "../db/act.ts";
import { clients } from "../db/schema.ts";
import { clientAdminCallSecret, liveGeneration } from "../deploy/secrets.ts";
import { ifStored, storeSecret } from "../secrets-store.ts";
import { routedCore } from "./core-address.ts";
import type { CoreAddress } from "./core-address.ts";

/** One client's core, and the secret to sign for it with. */
export interface ClientCore {
  address: CoreAddress;
  /** The client's admin call secret, the signing key's source. */
  callSecret: string;
}

/** Active client `clientId`'s core; null when it isn't active, or isn't known. */
export type AdminCaller = (clientId: string) => Promise<ClientCore | null>;

/**
 * The cores of the active clients one request calls, each signed for at
 * the generation it runs (`liveGeneration`): the client domain,
 * `ADMIN_KEY` and every client's generation read once, here, whatever
 * the number of calls. With `only`, that client alone. Null when no core
 * can be called: no client domain, or no `ADMIN_KEY` in Secrets Store.
 */
export const adminCaller = async (
  env: Env,
  only?: string
): Promise<AdminCaller | null> => {
  const domain = clientDomain(env);
  if (domain === null) {
    return null;
  }
  const adminKey = await ifStored(
    async () => await storeSecret(env, "ADMIN_KEY")
  );
  if (adminKey === null) {
    return null;
  }
  const rows = await adminDatabase(env.DB)
    .select({
      id: clients.id,
      status: clients.status,
      generation: clients.generation,
      rotationLiveAt: clients.rotationLiveAt,
    })
    .from(clients)
    .where(only === undefined ? undefined : eq(clients.id, only));
  const generations = new Map(
    rows
      .filter(({ status }) => status === "active")
      .map((row) => [row.id, liveGeneration(row)])
  );
  const coreOf: AdminCaller = async (clientId) => {
    const generation = generations.get(clientId);
    if (generation === undefined) {
      return null;
    }
    const callSecret = await clientAdminCallSecret(
      { adminKey },
      clientId,
      generation
    );
    return {
      address: routedCore(env.ROUTER, `${clientId}.${domain}`),
      callSecret,
    };
  };
  return coreOf;
};

/** Active client `clientId`'s core, for a request that calls it alone (`adminCaller`). */
export const adminCallOf = async (
  env: Env,
  clientId: string
): Promise<ClientCore | null> => {
  const caller = await adminCaller(env, clientId);
  return caller === null ? null : await caller(clientId);
};
