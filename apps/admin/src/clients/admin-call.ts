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
import { hkdfHmacKey } from "@grasp-os/shared/client-secrets";
import type { DirectoryEntry } from "@grasp-os/shared/deployer";
import { adminCallSecretOf } from "@grasp-os/shared/deployer/admin-call";
import { configuredClientDomain } from "@grasp-os/shared/deployer/client-domain";
import type { CoreAddress } from "@grasp-os/shared/deployer/core-address";
import { ifStored, storeSecret } from "@grasp-os/shared/deployer/secrets-store";
import { toHex } from "@grasp-os/shared/encoding";
import { platformUpdateSignatureHeader } from "@grasp-os/shared/platform-change";
import { z } from "zod";

import { routedCore } from "./core-address.ts";
import { directoryEntryOf } from "./directory.ts";

/** One client's core, and the secret to sign for it with. */
export interface ClientCore {
  address: CoreAddress;
  /** The client's admin call secret, the signing key's source. */
  callSecret: string;
}

/** Active client `clientId`'s core; null when it isn't active, or isn't known. */
export type AdminCaller = (clientId: string) => Promise<ClientCore | null>;

/**
 * The cores of `organizations` (as the deployer lists them, src/clients/
 * directory.ts) one request calls, each active one signed for at the
 * generation it runs: the client domain and `ADMIN_KEY` read once, here,
 * whatever the number of calls. Null when no core can be called: no
 * client domain, or no `ADMIN_KEY` in Secrets Store.
 */
export const adminCaller = async (
  env: Env,
  organizations: readonly DirectoryEntry[]
): Promise<AdminCaller | null> => {
  const domain = configuredClientDomain(env);
  if (domain === null) {
    return null;
  }
  const adminKey = await ifStored(
    async () => await storeSecret(env, "ADMIN_KEY")
  );
  if (adminKey === null) {
    return null;
  }
  const generations = new Map(
    organizations
      .filter(({ status }) => status === "active")
      .map(({ id, generation }) => [id, generation])
  );
  const coreOf: AdminCaller = async (clientId) => {
    const generation = generations.get(clientId);
    if (generation === undefined) {
      return null;
    }
    const callSecret = await adminCallSecretOf(adminKey, clientId, generation);
    return {
      address: routedCore(env.ROUTER, `${clientId}.${domain}`),
      callSecret,
    };
  };
  return coreOf;
};

/** The caller of client `clientId`'s core alone, for a request that calls it alone (`adminCaller`). */
export const adminCallerOf = async (
  env: Env,
  clientId: string
): Promise<AdminCaller | null> => {
  const organization = await directoryEntryOf(env, clientId);
  return await adminCaller(env, organization === null ? [] : [organization]);
};

/** Active client `clientId`'s core, for a request that calls it alone (`adminCaller`). */
export const adminCallOf = async (
  env: Env,
  clientId: string
): Promise<ClientCore | null> => {
  const caller = await adminCallerOf(env, clientId);
  return caller === null ? null : await caller(clientId);
};

const encoder = new TextEncoder();

/**
 * Posts `request` to `core` at `path`, signed for `purpose` alone, with
 * the key both derive from the client's admin call secret. Throws when it
 * fails without an answer.
 */
export const signedCoreFetch = async (
  { address, callSecret }: ClientCore,
  {
    path,
    purpose,
    request,
    signal,
  }: { path: string; purpose: string; request: unknown; signal: AbortSignal }
): Promise<Response> => {
  const body = JSON.stringify(request);
  const key = await hkdfHmacKey(callSecret, purpose, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(body));
  return await address.fetch(`${address.origin}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [platformUpdateSignatureHeader]: toHex(new Uint8Array(signature)),
    },
    body,
    // Never followed: a redirect would send the signed request wherever it
    // points, and take what answers there for the core's answer. A 3xx
    // isn't ok, so it reads as no answer from core.
    redirect: "manual",
    signal,
  });
};

/** Core's error code in an answer that isn't OK, if it gave one. */
export const errorCodeOf = async (
  response: Response
): Promise<string | null> => {
  const body: unknown = await response.json().catch(() => null);
  return z.object({ code: z.string() }).safeParse(body).data?.code ?? null;
};
