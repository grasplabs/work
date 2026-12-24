/**
 * The secrets a deploy gives each of a release's Workers.
 *
 * A client's own secrets are derived, never stored: each is
 * `HMAC(masterKey, "<purpose>:<clientId>:<generation>")`
 * (`deriveClientSecret`), the router secret under `ROUTER_KEY`, the
 * secret the admin's calls are signed from under `ADMIN_KEY`, and the
 * rest under `CLIENT_KEY`, all from Secrets Store. Everything else a
 * Worker needs is shared by every client (the OAuth apps' secrets, the
 * logo.dev key), and the caller passes it.
 *
 * A client's own secrets that can't be derived, such as its Teams bot's,
 * are sealed in the deployer's database instead (src/deploy/sealed-secrets.ts),
 * and the caller passes them opened.
 *
 * Raising the client's generation (`rotateClientSecrets`) rotates all of
 * them at once. Until the new generation is live (a deploy has made it
 * so, `clients.rotation_live_at`) and for `rotationWindowMs` after, the
 * keys that support rotation also get the previous generation's value: core accepts the
 * previous router secret while every router isolate moves to the new one,
 * and the admin's calls signed from the previous admin call secret,
 * connect checks capabilities signed with the previous key, and its clock
 * seals what it keeps again under the new vault key. Connect's previous vault
 * key stays after the window (`keptAfterWindow`). Rotating also changes
 * `BETTER_AUTH_SECRET`, which has no previous value: everyone is signed
 * out and signs in again. Core's `ERASURE_KEY` alone never rotates
 * (`rotates: false`).
 */
import { deriveClientSecret } from "@grasp-os/shared/client-secrets";
import type { SecretEncoding } from "@grasp-os/shared/client-secrets";
import {
  adminCallEncoding,
  adminCallPurpose,
} from "@grasp-os/shared/deployer/admin-call";
import type { WorkerEntry } from "@grasp-os/shared/release";

import type { Secret } from "../cloudflare/workers.ts";
import { DeployError } from "./errors.ts";
import { sealedSecretNames } from "./sealed-secrets.ts";
import { secretsFingerprint } from "./upload.ts";

/**
 * How long after a rotation went live a Worker still gets the previous
 * generation's keys: long enough for connect's clock to seal all it
 * keeps again.
 */
export const rotationWindowMs = 7 * 24 * 60 * 60 * 1000;

/** The secrets a deploy gives the Workers, from Secrets Store. */
export interface DeploySecrets {
  /** `ROUTER_KEY`: each client's router secret is derived from it. */
  routerKey: string;
  /** `CLIENT_KEY`: each client's other secrets are derived from it. */
  clientKey: string;
  /** `ADMIN_KEY`: each client's admin call secret is derived from it. */
  adminKey: string;
  /** Explicit approval for the stage's Linkup account. Never inferred from a key. */
  linkupEuZdrApproved?: boolean;
  /**
   * The secrets shared by every client, by app (`connect`; core has
   * none), then by name. Never a reserved name (`reservedSecretNames`).
   */
  shared: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

/** One of a client's secrets, derived for it. */
type DerivedSecret = {
  name: string;
  /** The label it's derived under. */
  purpose: string;
  master: "routerKey" | "clientKey" | "adminKey";
  /** As the Worker parses it. */
  encoding: SecretEncoding;
} & (
  | {
      /** Where the previous generation's value goes, for a key its Worker rotates. */
      previous?: string;
      /**
       * Whether the previous value stays once the rotation's window closes,
       * for as long as the client has rotated at all.
       */
      keptAfterWindow?: boolean;
      rotates?: never;
    }
  | {
      /**
       * A key a rotation must never change: derived at the first
       * generation, whatever the client's is, so it has no previous value.
       */
      rotates: false;
      previous?: never;
      keptAfterWindow?: never;
    }
);

/** Core's router secret (core's src/router-secret.ts): 64 hex characters. */
const routerSecret: DerivedSecret = {
  name: "ROUTER_SECRET",
  purpose: "router",
  master: "routerKey",
  encoding: "hex",
  previous: "ROUTER_SECRET_PREVIOUS",
};

/**
 * What the admin's calls to core are signed from (core's
 * src/console-signed.ts, `adminSigned`), and nothing else: 64 hex
 * characters. Under `ADMIN_KEY`, so the admin signs its calls without
 * `CLIENT_KEY`, which every other secret of core's derives from.
 */
const adminCallSecret: DerivedSecret = {
  name: "ADMIN_CALL_SECRET",
  purpose: adminCallPurpose,
  master: "adminKey",
  encoding: adminCallEncoding,
  previous: "ADMIN_CALL_SECRET_PREVIOUS",
};

/** Core's auth secret (core's src/auth/auth.ts): 64 hex characters. */
const authSecret: DerivedSecret = {
  name: "BETTER_AUTH_SECRET",
  purpose: "better-auth",
  master: "clientKey",
  encoding: "hex",
};

/**
 * What core keys the hashes that keep erased people out with (core's
 * src/erased-people.ts): 64 hex characters. A hash of an address the
 * erasure deleted can't be made again under a new key, so a rotation that
 * changed it would let every erased person in again: it never rotates.
 */
const erasureKey: DerivedSecret = {
  name: "ERASURE_KEY",
  purpose: "person-erasure",
  master: "clientKey",
  encoding: "hex",
  rotates: false,
};

/**
 * Core signs capabilities with it, connect checks them (at least 32
 * characters); only connect checks with the previous one.
 */
const capabilityKey = (previous?: string): DerivedSecret => ({
  name: "CAPABILITY_SIGNING_KEY",
  purpose: "capability",
  master: "clientKey",
  encoding: "hex",
  ...(previous === undefined ? {} : { previous }),
});

/**
 * Connect's vault key (connect's src/vault.ts): 32 bytes, base64. Its
 * previous value stays after the rotation's window: what its header names
 * may still be sealed under it if connect's clock fell behind sealing it
 * again, and dropping it would leave that unreadable for good. It goes once
 * connect can confirm nothing is sealed under it.
 */
const tokenEncryptionKey: DerivedSecret = {
  name: "TOKEN_ENCRYPTION_KEY",
  purpose: "token-encryption",
  master: "clientKey",
  encoding: "base64",
  previous: "TOKEN_ENCRYPTION_KEY_PREVIOUS",
  keptAfterWindow: true,
};

/** Each app's derived secrets. */
const derivedSecrets: Readonly<Record<string, readonly DerivedSecret[]>> = {
  core: [
    routerSecret,
    authSecret,
    capabilityKey(),
    adminCallSecret,
    erasureKey,
  ],
  connect: [
    capabilityKey("CAPABILITY_SIGNING_KEY_PREVIOUS"),
    tokenEncryptionKey,
  ],
};

/**
 * The generation `client`'s core and the router's map are at: the one
 * before a raised generation, until the deploy that publishes it makes it
 * live (`rotationLiveAt`, set as the map takes the new one); during that
 * deploy core holds both (`previous`).
 */
export const liveGeneration = ({
  generation,
  rotationLiveAt,
}: Pick<ClientGeneration, "generation" | "rotationLiveAt">): number =>
  generation > 1 && rotationLiveAt === null ? generation - 1 : generation;

/**
 * Client `clientId`'s core auth secret at `generation`, as its core has
 * it: what the deployer signs its probes with keys derived from
 * (src/hosting/probe.ts).
 */
export const clientAuthSecret = async (
  secrets: Pick<DeploySecrets, "clientKey">,
  clientId: string,
  generation: number
): Promise<string> =>
  await deriveClientSecret(
    secrets.clientKey,
    authSecret.purpose,
    clientId,
    generation,
    authSecret.encoding
  );

/**
 * Every name a derived secret or its previous value takes, or a sealed
 * one, on any Worker: none can be given as a shared secret, so a client's
 * own is never replaced by what every client shares.
 */
export const reservedSecretNames: ReadonlySet<string> = new Set([
  ...Object.values(derivedSecrets).flatMap((secrets) =>
    secrets.flatMap(({ name, previous }) =>
      previous === undefined ? [name] : [name, previous]
    )
  ),
  ...sealedSecretNames,
]);

/** Everything the rollout compares between Secrets Store and a deployed version. */
export type SharedSecretSource = Pick<
  DeploySecrets,
  "clientKey" | "shared" | "linkupEuZdrApproved"
>;

/** One fingerprint per shared secret, the same for every client in a stage. */
export const sharedSecretPrints = async (
  secrets: SharedSecretSource,
  app: string
): Promise<Record<string, string>> =>
  Object.fromEntries(
    await Promise.all(
      Object.entries(secrets.shared[app] ?? {}).map(
        async ([name, value]): Promise<[string, string]> => [
          name,
          // Granting or withdrawing EU approval must roll out even when
          // the key stays the same. Only the derived policy reaches Connect.
          await secretsFingerprint(secrets.clientKey, [
            { name, value },
            ...(name === "LINKUP_API_KEY" &&
            secrets.linkupEuZdrApproved === true
              ? [{ name: "LINKUP_EU_ZDR_APPROVED", value: "true" }]
              : []),
          ]),
        ]
      )
    )
  );

/** The client whose secrets are derived, and its rotation. */
export interface ClientGeneration {
  id: string;
  /** Its generation, from 1. */
  generation: number;
  /** When a deploy made this generation live; null until one has. */
  rotationLiveAt: Date | null;
}

/**
 * The secrets derived for `client` that the Worker `app` runs with: each
 * at the client's generation (the first, for one that never rotates), and
 * at the previous one where the Worker
 * takes it, until `rotationWindowMs` after the generation went live, or
 * for good where it's kept after the window. Only the client's own: never
 * a master key, never a shared secret.
 */
export const derivedWorkerSecrets = async (
  app: string,
  keys: Pick<DeploySecrets, "routerKey" | "clientKey" | "adminKey">,
  client: ClientGeneration,
  now: Date
): Promise<Map<string, string>> => {
  const values = new Map<string, string>();
  const rotating =
    client.generation > 1 &&
    (client.rotationLiveAt === null ||
      now.getTime() - client.rotationLiveAt.getTime() < rotationWindowMs);
  const derive = async (secret: DerivedSecret, generation: number) =>
    await deriveClientSecret(
      keys[secret.master],
      secret.purpose,
      client.id,
      generation,
      secret.encoding
    );
  for (const secret of derivedSecrets[app] ?? []) {
    const generation = secret.rotates === false ? 1 : client.generation;
    // oxlint-disable-next-line no-await-in-loop -- a few per Worker
    values.set(secret.name, await derive(secret, generation));
    const kept = secret.keptAfterWindow === true && client.generation > 1;
    if (secret.previous !== undefined && (rotating || kept)) {
      // oxlint-disable-next-line no-await-in-loop -- a few per Worker
      values.set(secret.previous, await derive(secret, client.generation - 1));
    }
  }
  return values;
};

/** The apps each client has derived secrets for. */
export const derivedSecretApps: readonly string[] = Object.keys(derivedSecrets);

/**
 * Every secret the Worker `app` runs with: its derived ones for the client
 * (`derivedWorkerSecrets`), the client's sealed ones for it, opened
 * (`sealedWorkerSecrets`, src/deploy/sealed-secrets.ts), and the shared
 * ones given for it. Throws
 * `reserved_secret_name` for a shared secret under a reserved name, and
 * `missing_secret` for a required one it has no value for, so nothing is
 * uploaded without it.
 */
export const workerSecrets = async (
  app: string,
  worker: WorkerEntry,
  secrets: DeploySecrets,
  client: ClientGeneration,
  now: Date,
  sealed: ReadonlyMap<string, string>
): Promise<Secret[]> => {
  const values = new Map(Object.entries(secrets.shared[app] ?? {}));
  const reserved = [...values.keys()].find((name) =>
    reservedSecretNames.has(name)
  );
  if (reserved !== undefined) {
    throw new DeployError(
      "reserved_secret_name",
      `${worker.name}'s ${reserved} is derived, never given`
    );
  }
  for (const [name, value] of await derivedWorkerSecrets(
    app,
    secrets,
    client,
    now
  )) {
    values.set(name, value);
  }
  for (const [name, value] of sealed) {
    values.set(name, value);
  }
  const missing = worker.requiredSecrets.find((name) => !values.has(name));
  if (missing !== undefined) {
    throw new DeployError(
      "missing_secret",
      `No value for ${worker.name}'s secret ${missing}`
    );
  }
  return [...values].map(([name, value]) => ({ name, value }));
};
