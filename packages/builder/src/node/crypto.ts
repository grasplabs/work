/**
 * Node.js's `crypto`, as the package builder bundles it into an App's
 * page or server code whose package imports it (`safeNodeModules` of
 * `@grasp-os/shared/packages`): the platform's Web Crypto for randomness
 * and `webcrypto`, and the common digests and their HMACs (MD5, SHA-1,
 * SHA-2) from @noble/hashes, as Node.js computes them, synchronously.
 * Ciphers, keys and signatures are Web Crypto's (`subtle`).
 */
import { Buffer } from "node:buffer";

import { hmac } from "@noble/hashes/hmac.js";
import { md5, sha1 } from "@noble/hashes/legacy.js";
import { sha224, sha256, sha384, sha512 } from "@noble/hashes/sha2.js";

export const webcrypto = globalThis.crypto;
export const { subtle } = globalThis.crypto;

export const getRandomValues = <T extends ArrayBufferView<ArrayBuffer>>(
  array: T
): T => globalThis.crypto.getRandomValues(array);

export const randomUUID = (): string => globalThis.crypto.randomUUID();

/** Most bytes `getRandomValues` fills at once. */
const randomChunk = 65_536;

/** `size` random bytes; given `callback`, passed to it rather than returned. */
export function randomBytes(size: number): Buffer;
export function randomBytes(
  size: number,
  // oxlint-disable-next-line promise/prefer-await-to-callbacks -- Node.js's own signature
  callback: (error: Error | null, bytes: Buffer) => void
): void;
export function randomBytes(
  size: number,
  // oxlint-disable-next-line promise/prefer-await-to-callbacks -- Node.js's own signature
  callback?: (error: Error | null, bytes: Buffer) => void
): Buffer | undefined {
  if (!Number.isSafeInteger(size) || size < 0 || size > 0x7f_ff_ff_ff) {
    throw new RangeError(
      'The value of "size" is out of range. It must be >= 0 && <= 2147483647.'
    );
  }
  const bytes = Buffer.alloc(size);
  for (let at = 0; at < size; at += randomChunk) {
    globalThis.crypto.getRandomValues(
      bytes.subarray(at, Math.min(at + randomChunk, size))
    );
  }
  if (callback === undefined) {
    return bytes;
  }
  queueMicrotask(() => {
    // oxlint-disable-next-line promise/prefer-await-to-callbacks -- Node.js's own signature
    callback(null, bytes);
  });
  return undefined;
}

/** Whether `a` and `b` hold the same bytes, in a time that doesn't tell where they differ. */
export const timingSafeEqual = (
  a: ArrayBufferView,
  b: ArrayBufferView
): boolean => {
  if (a.byteLength !== b.byteLength) {
    throw new RangeError("Input buffers must have the same byte length");
  }
  const left = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const right = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  let differ = 0;
  for (let at = 0; at < left.length; at += 1) {
    // oxlint-disable-next-line no-bitwise -- in constant time
    differ |= (left[at] ?? 0) ^ (right[at] ?? 0);
  }
  return differ === 0;
};

/** The digests by the names Node.js takes for them (`SHA256`, `sha-256` and `sha256` alike). */
const digests = { md5, sha1, sha224, sha256, sha384, sha512 };

type Digest = (typeof digests)[keyof typeof digests];

const digestOf = (algorithm: string): Digest => {
  const name = algorithm.toLowerCase().replace("-", "");
  if (!Object.hasOwn(digests, name)) {
    throw new Error("Digest method not supported");
  }
  // SAFETY: an own key of `digests`, checked above.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return digests[name as keyof typeof digests];
};

type InputEncoding =
  | "utf-8"
  | "hex"
  | "base64"
  | "base64url"
  | "latin1"
  | "binary"
  | "ascii";

type OutputEncoding = InputEncoding | "buffer";

const fromBase64Url = (text: string): Buffer => {
  const normalized = text.replaceAll("-", "+").replaceAll("_", "/");
  const pad = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(`${normalized}${"=".repeat(pad)}`, "base64");
};

const toBase64Url = (bytes: Buffer): string =>
  bytes
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/[=]+$/u, "");

/** `data` as bytes: a string in `encoding` (UTF-8 unless said), or a view's bytes. */
const bytesOf = (
  data: string | ArrayBufferView,
  encoding?: InputEncoding
): Uint8Array => {
  if (typeof data !== "string") {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return encoding === "base64url"
    ? fromBase64Url(data)
    : Buffer.from(data, encoding);
};

/** What a digest or an HMAC is under way, as @noble/hashes keeps it. */
interface State {
  update: (bytes: Uint8Array) => unknown;
  digest: () => Uint8Array;
  clone: () => State;
}

/** A digest or an HMAC, fed with `update` and read once with `digest`, as Node.js's `Hash` and `Hmac`. */
export class Hash {
  readonly #state: State;

  constructor(state: State) {
    this.#state = state;
  }

  update(data: string | ArrayBufferView, encoding?: InputEncoding): this {
    this.#state.update(bytesOf(data, encoding));
    return this;
  }

  digest(encoding?: "buffer"): Buffer;
  digest(encoding: InputEncoding): string;
  digest(encoding?: OutputEncoding): Buffer | string {
    const bytes = Buffer.from(this.#state.digest());
    if (encoding === undefined || encoding === "buffer") {
      return bytes;
    }
    return encoding === "base64url"
      ? toBase64Url(bytes)
      : bytes.toString(encoding);
  }

  copy(): Hash {
    return new Hash(this.#state.clone());
  }
}

export const createHash = (algorithm: string): Hash =>
  new Hash(digestOf(algorithm).create());

export const createHmac = (
  algorithm: string,
  key: string | ArrayBufferView
): Hash => new Hash(hmac.create(digestOf(algorithm), bytesOf(key)));

/** `data`'s digest at once, in `encoding` (hex unless said). */
export function hash(
  algorithm: string,
  data: string | ArrayBufferView,
  encoding: "buffer"
): Buffer;
export function hash(
  algorithm: string,
  data: string | ArrayBufferView,
  encoding?: InputEncoding
): string;
export function hash(
  algorithm: string,
  data: string | ArrayBufferView,
  encoding: OutputEncoding = "hex"
): Buffer | string {
  const digest = createHash(algorithm).update(data);
  return encoding === "buffer"
    ? digest.digest("buffer")
    : digest.digest(encoding);
}

export const getHashes = (): string[] => Object.keys(digests);

export default {
  webcrypto,
  subtle,
  getRandomValues,
  randomUUID,
  randomBytes,
  timingSafeEqual,
  Hash,
  createHash,
  createHmac,
  hash,
  getHashes,
};
