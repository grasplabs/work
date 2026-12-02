/**
 * The sign-in broker's `RELAY_SIGNING_KEY` (apps/router/src/sign-in-broker.ts):
 * a JSON Web Key Set of P-256 private keys, each named by its RFC 7638
 * thumbprint. The first signs ID tokens and seals flows and codes; the
 * router publishes every key's public half and opens what any of them
 * sealed. scripts/relay-signing-key.ts makes and rotates it; the router's
 * tests rotate with it too, so it runs on Node and workerd alike.
 */
import { toBase64Url } from "@grasp-os/shared/encoding";

/** A P-256 private key as the set keeps it. */
export interface SigningKey {
  kty: "EC";
  crv: "P-256";
  alg: "ES256";
  kid: string;
  x: string;
  y: string;
  d: string;
}

export interface SigningKeySet {
  keys: SigningKey[];
}

/** A new key, named by its thumbprint (RFC 7638: SHA-256 of its required members, in order). */
export const newSigningKey = async (): Promise<SigningKey> => {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"]
  );
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const { x, y, d } = jwk;
  if (x === undefined || y === undefined || d === undefined) {
    throw new Error("A P-256 private key has x, y and d");
  }
  const thumbprint = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify({ crv: "P-256", kty: "EC", x, y }))
  );
  return {
    kty: "EC",
    crv: "P-256",
    alg: "ES256",
    kid: toBase64Url(new Uint8Array(thumbprint)),
    x,
    y,
    d,
  };
};

/**
 * One step of a rotation, on the set as it is now:
 * - `new`: a set of one new key, for a stage that has none.
 * - `add`: a new key appended. It is published, and signs nothing yet, so
 *   every deployment can learn it before it signs (wait out the JWKS's
 *   five minutes of caching).
 * - `promote`: the last key moved first, so it signs; the others stay
 *   published and still open what they sealed.
 * - `drop`: every key but the first gone. Do it once nothing the others
 *   signed or sealed can still be in use: ten minutes after `promote`.
 */
export type RotationStep = "new" | "add" | "promote" | "drop";

export const rotationSteps: readonly RotationStep[] = [
  "new",
  "add",
  "promote",
  "drop",
];

export const rotate = async (
  step: RotationStep,
  current?: SigningKeySet
): Promise<SigningKeySet> => {
  if (step === "new") {
    return { keys: [await newSigningKey()] };
  }
  const keys = current?.keys ?? [];
  const [first, ...rest] = keys;
  if (first === undefined) {
    throw new Error(`There is no set to ${step}: start with "new"`);
  }
  switch (step) {
    case "add": {
      return { keys: [...keys, await newSigningKey()] };
    }
    case "promote": {
      const last = rest.at(-1);
      if (last === undefined) {
        throw new Error('The set has one key: "add" one first');
      }
      return { keys: [last, first, ...rest.slice(0, -1)] };
    }
    case "drop": {
      return { keys: [first] };
    }
    default: {
      throw new Error(`Not a rotation step: ${String(step)}`);
    }
  }
};
