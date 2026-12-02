/**
 * How the admin calls one client's core: through the router, over its
 * service binding (`ROUTER`, `routedCore`), as everyone's request reaches
 * a core, signing with that client's admin call secret for one purpose.
 * The router finds the client's core by its hostname and adds the router
 * secret itself, so the admin holds none of what routes (the snapshot,
 * the summary, the reports, kickoff, commands, the grid's health).
 */
import "@tanstack/react-start/server-only";
import { eq } from "drizzle-orm";

import { adminDatabase } from "../db/act.ts";
import { clients } from "../db/schema.ts";
import { clientDomain, ifStored, storeSecret } from "../deploy/context.ts";
import { clientAdminCallSecret, liveGeneration } from "../deploy/secrets.ts";
import { routedCore } from "./core-address.ts";
import type { CoreAddress } from "./core-address.ts";

/** One client's core, and the secret to sign for it with. */
export interface ClientCore {
  address: CoreAddress;
  /** The client's admin call secret, the signing key's source. */
  callSecret: string;
}

/**
 * Client `clientId`'s core as the admin calls it, signing with its admin
 * call secret at the generation its core runs (`liveGeneration`); null
 * when it can't be: no client domain, no `ADMIN_KEY` in Secrets Store, or
 * no such client.
 */
export const adminCallOf = async (
  env: Env,
  clientId: string
): Promise<ClientCore | null> => {
  const domain = clientDomain(env);
  const adminKey = await ifStored(
    async () => await storeSecret(env, "ADMIN_KEY")
  );
  if (domain === null || adminKey === null) {
    return null;
  }
  const client = await adminDatabase(env.DB)
    .select({
      generation: clients.generation,
      rotationLiveAt: clients.rotationLiveAt,
    })
    .from(clients)
    .where(eq(clients.id, clientId))
    .get();
  if (client === undefined) {
    return null;
  }
  return {
    address: routedCore(env.ROUTER, `${clientId}.${domain}`),
    callSecret: await clientAdminCallSecret(
      { adminKey },
      clientId,
      liveGeneration(client)
    ),
  };
};
