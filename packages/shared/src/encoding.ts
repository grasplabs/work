// Byte encodings core and connect both need, with nothing but Web APIs, so
// they run the same on workerd and in the browser.

/**
 * Base64 (RFC 4648 §4) as bytes; throws on text that isn't. A loop, because
 * `Uint8Array.from` with a callback takes some 30 times as long, a third of a
 * second for a 4 MiB file.
 */
export const fromBase64 = (text: string): Uint8Array<ArrayBuffer> => {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let at = 0; at < binary.length; at += 1) {
    bytes[at] = binary.codePointAt(at) ?? 0;
  }
  return bytes;
};

const base64UrlPattern = /^[A-Za-z0-9_-]*$/u;

/** Bytes as unpadded base64url (RFC 4648 §5). */
export const toBase64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCodePoint(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/[=]+$/u, "");

/** Unpadded base64url as bytes; throws a `TypeError` on anything else. */
export const fromBase64Url = (text: string): Uint8Array<ArrayBuffer> => {
  if (!base64UrlPattern.test(text)) {
    throw new TypeError("Not base64url");
  }
  return fromBase64(text.replaceAll("-", "+").replaceAll("_", "/"));
};

const encoder = new TextEncoder();

/** How many bytes `text` is in UTF-8. */
export const utf8Bytes = (text: string): number =>
  encoder.encode(text).byteLength;

/** Bytes as lowercase hex. */
export const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/** RFC 4648's base32 alphabet, in lower case. */
const base32Alphabet = "abcdefghijklmnopqrstuvwxyz234567";

/**
 * `bytes` as lowercase base32 (RFC 4648), without padding: 5 bits a
 * character, so 16 bytes are 26 characters. Case-insensitive to read, as
 * the part of a mail address before the `@` is to most mail servers.
 */
export const toBase32 = (bytes: Uint8Array): string => {
  const bits = Array.from(bytes, (byte) =>
    byte.toString(2).padStart(8, "0")
  ).join("");
  let text = "";
  for (let at = 0; at < bits.length; at += 5) {
    text +=
      base32Alphabet[
        Number.parseInt(bits.slice(at, at + 5).padEnd(5, "0"), 2)
      ] ?? "";
  }
  return text;
};

const HEX = /^(?:[0-9a-f]{2})*$/u;

/** The bytes lowercase hex `text` spells; undefined for anything else. */
export const fromHex = (text: string): Uint8Array<ArrayBuffer> | undefined => {
  if (!HEX.test(text)) {
    return undefined;
  }
  return Uint8Array.from({ length: text.length / 2 }, (_, index) =>
    Number.parseInt(text.slice(index * 2, index * 2 + 2), 16)
  );
};

/**
 * `bytes` as `digest` takes them, on an `ArrayBuffer`: where they lie,
 * copied only from shared memory, as a file may be tens of megabytes.
 */
const digestible = (
  bytes: ArrayBuffer | Uint8Array
): ArrayBuffer | Uint8Array<ArrayBuffer> => {
  if (bytes instanceof ArrayBuffer) {
    return bytes;
  }
  return bytes.buffer instanceof ArrayBuffer
    ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    : new Uint8Array(bytes);
};

/** SHA-256 of `bytes`, in lowercase hex. */
export const sha256HexOfBytes = async (
  bytes: ArrayBuffer | Uint8Array
): Promise<string> =>
  toHex(
    new Uint8Array(await crypto.subtle.digest("SHA-256", digestible(bytes)))
  );

/** A SHA-256 as lowercase hex, as `sha256Hex` makes it. */
export const sha256Pattern = /^[0-9a-f]{64}$/u;

/** SHA-256 of `text` (UTF-8), in lowercase hex. */
export const sha256Hex = async (text: string): Promise<string> =>
  toHex(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
    )
  );

/**
 * Bytes as standard, padded base64 (RFC 4648 §4), for any length: read in
 * parts, as one string built a byte at a time takes several times the
 * memory of a large file, and one call can't take all its bytes.
 */
export const toBase64 = (bytes: Uint8Array): string => {
  const part = 0x80_00;
  const parts: string[] = [];
  for (let start = 0; start < bytes.length; start += part) {
    parts.push(String.fromCodePoint(...bytes.subarray(start, start + part)));
  }
  return btoa(parts.join(""));
};

/** `bytes` random bytes from the platform's CSPRNG, as base64url. */
export const randomToken = (bytes = 32): string =>
  toBase64Url(crypto.getRandomValues(new Uint8Array(bytes)));
