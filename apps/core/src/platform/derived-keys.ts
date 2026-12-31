import { hkdfHmacKey } from "@grasp-os/shared/client-secrets";
import { fromBase64Url, toBase64Url } from "@grasp-os/shared/encoding";

/**
 * Keys derived in this isolate, so each is derived once rather than on
 * every call. Keyed by the secret too, as a test (or a rotation) can give
 * the same isolate another env.
 */
const derived = new Map<string, CryptoKey>();

/** An HMAC-SHA256 key for one `purpose`, derived (HKDF) from `secret`. */
export const hmacKeyFrom = async (
  secret: string,
  purpose: string,
  usages: ("sign" | "verify")[]
): Promise<CryptoKey> => {
  const cacheKey = JSON.stringify([secret, purpose, usages]);
  const cached = derived.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }
  const key = await hkdfHmacKey(secret, purpose, usages);
  derived.set(cacheKey, key);
  return key;
};

const encoder = new TextEncoder();

/** `text`'s HMAC-SHA256 under `key`: its 32 bytes. */
export const hmacOf = async (
  key: CryptoKey,
  text: string
): Promise<Uint8Array<ArrayBuffer>> =>
  new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(text)));

/**
 * An HMAC-SHA256 key of core's own for one `purpose`, derived (HKDF,
 * `hkdfHmacKey`) from the deployment's auth secret, which only core holds,
 * and the deployer that derives it from its client key. Each purpose gets
 * a key of its own, so a MAC made for one never passes for another, and
 * none needs a secret of its own. Rotating the auth secret changes every
 * one.
 */
const derivedHmacKey = async (
  env: Pick<Env, "BETTER_AUTH_SECRET">,
  purpose: string
): Promise<CryptoKey> =>
  await hmacKeyFrom(env.BETTER_AUTH_SECRET, purpose, ["sign", "verify"]);

/**
 * Core's own MAC of `text` for `purpose` (`derivedHmacKey`), as bytes: for
 * a keyed hash or a secret made again when needed. One that is handed out
 * and checked when it comes back is `macOf`'s.
 */
export const macBytesOf = async (
  env: Pick<Env, "BETTER_AUTH_SECRET">,
  purpose: string,
  text: string
): Promise<Uint8Array<ArrayBuffer>> =>
  await hmacOf(await derivedHmacKey(env, purpose), text);

/** Core's own MAC of `text` for `purpose`, in base64url: `macHolds` checks it. */
export const macOf = async (
  env: Pick<Env, "BETTER_AUTH_SECRET">,
  purpose: string,
  text: string
): Promise<string> => toBase64Url(await macBytesOf(env, purpose, text));

/**
 * Whether `mac` is core's own of `text` for `purpose`, spelled as `macOf`
 * spells it, checked in constant time. Never throws for what `mac` holds.
 * The last of a MAC's 43 characters carries 2 bits no byte holds, so 4
 * spellings decode to the same 32 bytes: only the one `macOf` writes
 * passes, so what a MAC names has one name.
 */
export const macHolds = async (
  env: Pick<Env, "BETTER_AUTH_SECRET">,
  purpose: string,
  text: string,
  mac: string | undefined
): Promise<boolean> => {
  if (mac?.length !== 43) {
    return false;
  }
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = fromBase64Url(mac);
  } catch {
    return false;
  }
  if (toBase64Url(bytes) !== mac) {
    return false;
  }
  return await crypto.subtle.verify(
    "HMAC",
    await derivedHmacKey(env, purpose),
    bytes,
    encoder.encode(text)
  );
};
