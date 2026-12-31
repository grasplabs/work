/**
 * Rotating the sign-in broker's `RELAY_SIGNING_KEY`
 * (`relaySigningKeySetSchema` in @grasp-os/shared/sign-in-broker says
 * what it holds). scripts/deploy/relay-signing-key.ts runs a step; the router's
 * tests rotate with it too, so it runs on Node and workerd alike.
 */
import type { RelaySigningKeySet } from "@grasp-os/shared/sign-in-broker";
import { calculateJwkThumbprint, exportJWK, generateKeyPair } from "jose";

type SigningKey = RelaySigningKeySet["keys"][number];

/** A new P-256 key, named by its RFC 7638 thumbprint. */
export const newSigningKey = async (): Promise<SigningKey> => {
  const { privateKey } = await generateKeyPair("ES256", { extractable: true });
  const { x, y, d } = await exportJWK(privateKey);
  if (x === undefined || y === undefined || d === undefined) {
    throw new Error("A P-256 private key has x, y and d");
  }
  const kid = await calculateJwkThumbprint({ kty: "EC", crv: "P-256", x, y });
  return { kty: "EC", crv: "P-256", alg: "ES256", kid, x, y, d };
};

/**
 * One step of a rotation, on the set as it is now:
 * - `new`: a set of one new key, for a stage that has none.
 * - `add`: a new key appended, published and signing nothing yet.
 *   Secrets Store's new value reaches the router's isolates one by one,
 *   so the key is published everywhere before anything is signed with it.
 * - `promote`: the last key moved first, so it signs and seals; the
 *   others stay published and still open what they sealed.
 * - `drop`: every key but the first gone, once nothing the others signed
 *   or sealed can still be in use: ten minutes after `promote`.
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
  current?: RelaySigningKeySet
): Promise<RelaySigningKeySet> => {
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
