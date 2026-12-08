import { compilerVersion } from "@grasp-os/compiler";
import {
  fromBase64Url,
  sha256Hex,
  sha256HexOfBytes,
  toBase64Url,
} from "@grasp-os/shared/encoding";
import { errorFields, log } from "@grasp-os/shared/log";
import { mapConcurrently } from "@grasp-os/shared/release";
import { waitUntil } from "cloudflare:workers";

import { derivedHmacKey } from "./derived-keys.ts";

// What the toolchain makes of App code, kept in R2 (in the EU) under the
// hash of what it was made from and the toolchain's version: a whole
// build, an inspected manifest or a JSON workflow's expression check. A
// draft's own module transforms and lint are its App's gate's, kept in
// the App's object (app-gate.ts).
// The same input makes the same output, so whichever isolate makes an
// entry first keeps it, and any other making it meanwhile writes the same.
// A release with a new toolchain (`compilerVersion`: its kit, SDKs and
// policy) misses every entry, and each is made again the first time it
// is asked for. What the package builder makes of an App's approved
// packages is kept under the builder's version instead
// (packages/builder.ts), so it outlives a release and goes with a new
// builder.
//
// Cache poisoning (a stray or forged object, bytes cut short or rotted):
// each entry carries an HMAC of its key and text under a key derived from
// core's secret, so whoever can write to the bucket but doesn't hold that
// secret can't have core take text of theirs as its own work, nor move
// an entry to another key. One that fails its check is logged and taken
// for a miss: it is made again, and the new entry replaces it. Cached
// bytes grant nothing: an App's approved packages are kept here by their
// graph's hash, but every build checks the App's approval and its last
// clean scan's age first, and is audited (packages/build.ts
// `buildPackages`).
//
// What a build made is answered at once and kept in the background
// (`keepInCache`): a put takes 175 to 425 ms, and nothing waits on it.
// No answer rests on its own write being there: a read of an entry still
// being written (a check's next build, another isolate's) misses and
// makes it again, the same, so a write that is late or lost costs a later
// build its time, never a wrong answer. Only a sealed draft's entry is
// written before its seal answers (draft-seals.ts): every call of the
// draft reads it back, and its App's removal must find it.

/** Where every entry is kept: swept by age (pages.ts `sweepBuilds`), but what is held. */
export const buildCachePrefix = "build-cache/";

/**
 * A kept object's `held` metadata for one a build of an App's preview
 * names (app-preview.ts): its frame's manifest and modules
 * (page-frame.ts) and its sealed server code (draft-seals.ts `holdSeal`).
 * The App's object deletes it once no build it keeps names it, never a
 * sweep, and no age makes it stale.
 */
export const heldMark = "preview";

/** Whether a kept object is marked held (`heldMark`). */
export const isHeld = (kept: {
  customMetadata?: Record<string, string>;
}): boolean => kept.customMetadata?.held === heldMark;

/** The purpose its MACs are derived for (derived-keys.ts). */
const macPurpose = "build-cache";

/** What the cache reads and writes from core's env. */
export interface CacheEnv {
  BETTER_AUTH_SECRET: string;
  FILES: Pick<R2Bucket, "get" | "put">;
}

/**
 * The key of what `parts` make (its input, files as `inOrder` has them),
 * by the kind of entry it is (a `page-build`, a `lint`), under the
 * version of what makes it: the toolchain's unless said.
 */
export const cacheKeyOf = async (
  kind: string,
  parts: readonly unknown[],
  version: string = compilerVersion
): Promise<string> =>
  `${buildCachePrefix}${version}/${kind}/${await sha256Hex(JSON.stringify(parts))}.json`;

/** `files` by path, in order: the same files are the same part of a key. */
export const inOrder = (
  files: Readonly<Record<string, string>>
): [string, string][] =>
  Object.entries(files).toSorted(([a], [b]) => (a < b ? -1 : 1));

const encoder = new TextEncoder();

/** What an entry's MAC covers: its text under its key, never one alone. */
const signed = (key: string, text: string) =>
  encoder.encode(JSON.stringify([key, text]));

/**
 * What an entry kept as bytes (`writeCacheBytes`) is signed by: its key,
 * the status it was answered with and its bytes' SHA-256, so its MAC is
 * made and checked without a second copy of them.
 */
const signedBytes = async (key: string, status: string, bytes: Uint8Array) =>
  encoder.encode(JSON.stringify([key, status, await sha256HexOfBytes(bytes)]));

const macOf = async (env: CacheEnv, covered: Uint8Array): Promise<string> =>
  toBase64Url(
    new Uint8Array(
      await crypto.subtle.sign(
        "HMAC",
        await derivedHmacKey(env, macPurpose, ["sign", "verify"]),
        covered
      )
    )
  );

const macHolds = async (
  env: CacheEnv,
  covered: Uint8Array,
  stated: string | undefined
): Promise<boolean> => {
  if (stated === undefined) {
    return false;
  }
  let mac: Uint8Array<ArrayBuffer>;
  try {
    mac = fromBase64Url(stated);
  } catch {
    return false;
  }
  return await crypto.subtle.verify(
    "HMAC",
    await derivedHmacKey(env, macPurpose, ["sign", "verify"]),
    mac,
    covered
  );
};

/**
 * Keeps `text` under `key`, with its MAC, and `held` marked so
 * (`heldMark`), and waits until it is kept; logged, never thrown, when it
 * can't. Only for what must be kept before
 * its maker answers: everything else is kept in the background
 * ({@link keepInCache}).
 */
export const writeCache = async (
  env: CacheEnv,
  key: string,
  text: string,
  { held = false }: { held?: boolean } = {}
): Promise<void> => {
  try {
    const mac = await macOf(env, signed(key, text));
    await env.FILES.put(key, text, {
      customMetadata: held ? { mac, held: heldMark } : { mac },
    });
  } catch (error) {
    // What it made stands: it is made again at its next use.
    log.warn("build.cache_write_failed", { key, ...errorFields(error) });
  }
};

/**
 * Keeps `bytes` under `key` as they are, answered with `status` (a
 * package builder's 200 or 422), with the MAC of the three
 * (`signedBytes`), and waits until they are kept; logged, never thrown,
 * when they can't be. For what is large and kept as it came: never
 * written out again, so it is held once.
 */
export const writeCacheBytes = async (
  env: CacheEnv,
  key: string,
  bytes: Uint8Array,
  status: 200 | 422
): Promise<void> => {
  try {
    const mac = await macOf(env, await signedBytes(key, String(status), bytes));
    await env.FILES.put(key, bytes, {
      customMetadata: { mac, status: String(status) },
    });
  } catch (error) {
    log.warn("build.cache_write_failed", { key, ...errorFields(error) });
  }
};

/** Deletes the entry under `key`: one read and found not whole. Logged, never thrown. */
export const forgetCache = async (
  env: { FILES: Pick<R2Bucket, "delete"> },
  key: string
): Promise<void> => {
  try {
    await env.FILES.delete(key);
  } catch (error) {
    log.warn("build.cache_delete_failed", { key, ...errorFields(error) });
  }
};

/**
 * Most entries read or kept at once. More would gain nothing: a Worker's
 * invocation has at most six calls to R2 (and fetches, KV and the cache)
 * waiting for their answer's headers at once, and the rest wait in the
 * platform's queue ("Simultaneous open connections" at
 * developers.cloudflare.com/workers/platform/limits/, read 29 Nov 2026).
 * Two over it keep the next reads queued as each answers.
 */
const concurrency = 8;

/**
 * Keeps each of `entries` (key and text) as `writeCache` does, in the
 * background (`waitUntil`), a few at a time: what made them answers
 * without waiting, and a write that fails fails nothing but the next
 * build's hit.
 */
const keepInCache = (
  env: CacheEnv,
  entries: readonly (readonly [key: string, text: string])[]
): void => {
  if (entries.length === 0) {
    return;
  }
  waitUntil(
    mapConcurrently(entries, concurrency, async ([key, text]) => {
      await writeCache(env, key, text);
    })
  );
};

/**
 * How old an entry may be when it is read before it is written again, so
 * one in use never ages into the sweep (pages.ts `buildKeepMs`): once a
 * week at most, whatever reads it.
 */
const refreshAfterMs = 7 * 24 * 60 * 60 * 1000;

/**
 * The text kept under `key`, if core kept it: undefined for a miss, for
 * one of more than `maxBytes` (its body never read), for an entry whose
 * MAC doesn't hold (logged), and when R2 can't be read. An entry read
 * past {@link refreshAfterMs} is written again, its age reset, unless
 * `refresh` is false: for an entry that only its maker may write (a
 * sealed draft, which its App's removal must leave none of), or one that
 * lives its age and is made again (a package build's).
 */
export const readCache = async (
  env: CacheEnv,
  key: string,
  {
    refresh = true,
    maxBytes = Number.POSITIVE_INFINITY,
  }: { refresh?: boolean; maxBytes?: number } = {}
): Promise<string | undefined> => {
  let object: R2ObjectBody | null;
  let text: string;
  try {
    object = await env.FILES.get(key);
    if (object === null) {
      return undefined;
    }
    if (object.size > maxBytes) {
      await object.body.cancel();
      log.error("build.cache_too_large", { key, bytes: object.size });
      return undefined;
    }
    text = await object.text();
  } catch (error) {
    log.warn("build.cache_read_failed", { key, ...errorFields(error) });
    return undefined;
  }
  if (!(await macHolds(env, signed(key, text), object.customMetadata?.mac))) {
    // The alert: nothing but core writes there.
    log.error("build.cache_untrusted", { key });
    return undefined;
  }
  if (refresh && Date.now() - object.uploaded.getTime() > refreshAfterMs) {
    keepInCache(env, [[key, text]]);
  }
  return text;
};

/**
 * The bytes kept under `key` by `writeCacheBytes` and the status they
 * were answered with, if core kept them, as `readCache` reads text: none
 * past `maxBytes`, their body never read. Never written again: such an
 * entry lives its age (pages.ts `buildKeepMs`) and is made again.
 */
export const readCacheBytes = async (
  env: CacheEnv,
  key: string,
  maxBytes: number
): Promise<{ bytes: Uint8Array; status: 200 | 422 } | undefined> => {
  let object: R2ObjectBody | null;
  let bytes: Uint8Array;
  try {
    object = await env.FILES.get(key);
    if (object === null) {
      return undefined;
    }
    if (object.size > maxBytes) {
      await object.body.cancel();
      log.error("build.cache_too_large", { key, bytes: object.size });
      return undefined;
    }
    bytes = new Uint8Array(await object.arrayBuffer());
  } catch (error) {
    log.warn("build.cache_read_failed", { key, ...errorFields(error) });
    return undefined;
  }
  const status = object.customMetadata?.status;
  if (
    (status !== "200" && status !== "422") ||
    !(await macHolds(
      env,
      await signedBytes(key, status, bytes),
      object.customMetadata?.mac
    ))
  ) {
    log.error("build.cache_untrusted", { key });
    return undefined;
  }
  return { bytes, status: status === "200" ? 200 : 422 };
};

/** How an entry came about, for its metrics. */
export type CacheOutcome = "hit" | "built";

/**
 * The entry under `key`: kept, or made by `make` and kept when it may be
 * (`cache`: false for what the load, not the input, decided).
 */
export const throughCache = async (
  env: CacheEnv,
  key: string,
  make: () => Promise<{ text: string; cache: boolean }>
): Promise<{ text: string; outcome: CacheOutcome }> => {
  const kept = await readCache(env, key);
  if (kept !== undefined) {
    return { text: kept, outcome: "hit" };
  }
  const made = await make();
  if (made.cache) {
    keepInCache(env, [[key, made.text]]);
  }
  return { text: made.text, outcome: "built" };
};
