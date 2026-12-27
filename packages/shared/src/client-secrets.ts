import { toHex } from "./encoding.ts";

/**
 * A client's secrets, derived rather than stored: each is
 * `HMAC-SHA256(masterKey, "<purpose>:<clientId>:<generation>")`, so
 * nothing per client is kept anywhere. The deployer derives them to set
 * on a client's Workers; the router derives the router secret on every
 * forward, and the admin the admin call secret to sign its calls. Raising the client's generation rotates them.
 *
 * The master keys live in Secrets Store (Grasp's account): `ROUTER_KEY` for
 * the router secret, which the router holds too; `ADMIN_KEY` for the admin
 * call secret, which the admin holds too; and `CLIENT_KEY` for the rest,
 * which only the deployer holds.
 */

/** A client's id as the admin gives it: no `:`, so the derivation stays unambiguous. */
export const clientIdPattern = /^[A-Za-z0-9_-]{1,64}$/u;

/** A purpose, such as `router`: no `:` either. */
const purposePattern = /^[a-z][a-z0-9-]{0,31}$/u;

/**
 * How a secret is written for the Worker that reads it: lowercase hex, or
 * standard base64 (connect's `TOKEN_ENCRYPTION_KEY`: 32 bytes of it).
 */
export type SecretEncoding = "hex" | "base64";

const encoder = new TextEncoder();

/** Bytes as standard base64, with padding. */
const toBase64 = (bytes: Uint8Array): string =>
  btoa(String.fromCodePoint(...bytes));

/**
 * Client `clientId`'s secret for `purpose` at `generation`:
 * `HMAC-SHA256(masterKey, "<purpose>:<clientId>:<generation>")`, 32 bytes,
 * in `encoding`. Throws a `TypeError` for an empty key, or a purpose,
 * client id or generation that could make two derivations collide.
 */
export const deriveClientSecret = async (
  masterKey: string,
  purpose: string,
  clientId: string,
  generation: number,
  encoding: SecretEncoding = "hex"
): Promise<string> => {
  if (masterKey === "") {
    throw new TypeError("No master key");
  }
  if (!purposePattern.test(purpose)) {
    throw new TypeError("Not a secret purpose");
  }
  if (!clientIdPattern.test(clientId)) {
    throw new TypeError("Not a client id");
  }
  if (!Number.isSafeInteger(generation) || generation < 0) {
    throw new TypeError("Not a secret generation");
  }
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(masterKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const mac = new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      key,
      encoder.encode(`${purpose}:${clientId}:${generation}`)
    )
  );
  return encoding === "hex" ? toHex(mac) : toBase64(mac);
};

/**
 * `bits` bits for one `purpose`, derived from `secret` (a string, as
 * UTF-8, or bytes) with HKDF (SHA-256, no salt, the purpose as info):
 * each purpose gets bits of its own, so what is derived for one never
 * passes for another.
 */
export const hkdfBytes = async (
  secret: string | Uint8Array<ArrayBuffer>,
  purpose: string,
  bits = 256
): Promise<Uint8Array<ArrayBuffer>> => {
  const material = await crypto.subtle.importKey(
    "raw",
    typeof secret === "string" ? encoder.encode(secret) : secret,
    "HKDF",
    false,
    ["deriveBits"]
  );
  return new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: new Uint8Array(),
        info: encoder.encode(purpose),
      },
      material,
      bits
    )
  );
};

/** An HMAC-SHA256 key's length when it is derived: SHA-256's block, as WebCrypto derives one. */
const hmacKeyBits = 512;

/**
 * An HMAC-SHA256 key for one `purpose`, derived from `secret` with HKDF
 * (`hkdfBytes`, a block's worth). Core derives its own keys this way
 * from its auth secret (core's src/platform/derived-keys.ts); the admin signs
 * what it tells core with one from the client's admin call secret, and
 * the deployer its probes with one from that auth secret (core's
 * src/http/console-signed.ts).
 */
export const hkdfHmacKey = async (
  secret: string,
  purpose: string,
  usages: ("sign" | "verify")[]
): Promise<CryptoKey> =>
  await crypto.subtle.importKey(
    "raw",
    await hkdfBytes(secret, purpose, hmacKeyBits),
    { name: "HMAC", hash: "SHA-256" },
    false,
    usages
  );
