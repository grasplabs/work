import {
  compilerVersion,
  lintKey,
  lintRecordOf,
  moduleRecordOf,
} from "@grasp-os/compiler";
import type {
  Diagnostic,
  Increments,
  pageIncrementKeys,
} from "@grasp-os/compiler";
import {
  fromBase64Url,
  sha256Hex,
  toBase64Url,
} from "@grasp-os/shared/encoding";
import { errorFields, log } from "@grasp-os/shared/log";
import { mapConcurrently } from "@grasp-os/shared/release";
import { waitUntil } from "cloudflare:workers";

import { derivedHmacKey } from "./derived-keys.ts";

// What the toolchain makes of App code, kept in R2 (in the EU) under the
// hash of what it was made from and the toolchain's version: a whole
// build, an inspected manifest, a JSON workflow's expression check, one
// module's transform (the compiler's increments.ts) or one file's lint.
// The same input makes the same output, so whichever isolate makes an
// entry first keeps it, and any other making it meanwhile writes the same.
// A release with a new toolchain (`compilerVersion`: its kit, SDKs and
// policy) misses every entry, and each is made again the first time it
// is asked for.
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

/** Where every entry is kept: swept by age (pages.ts `sweepBuilds`). */
export const buildCachePrefix = "build-cache/";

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
 * toolchain's version.
 */
export const cacheKeyOf = async (
  kind: string,
  parts: readonly unknown[]
): Promise<string> =>
  `${buildCachePrefix}${compilerVersion}/${kind}/${await sha256Hex(JSON.stringify(parts))}.json`;

/** `files` by path, in order: the same files are the same part of a key. */
export const inOrder = (
  files: Readonly<Record<string, string>>
): [string, string][] =>
  Object.entries(files).toSorted(([a], [b]) => (a < b ? -1 : 1));

const encoder = new TextEncoder();

/** What an entry's MAC covers: its text under its key, never one alone. */
const signed = (key: string, text: string) =>
  encoder.encode(JSON.stringify([key, text]));

const macOf = async (
  env: CacheEnv,
  key: string,
  text: string
): Promise<string> =>
  toBase64Url(
    new Uint8Array(
      await crypto.subtle.sign(
        "HMAC",
        await derivedHmacKey(env, macPurpose, ["sign", "verify"]),
        signed(key, text)
      )
    )
  );

const macHolds = async (
  env: CacheEnv,
  key: string,
  text: string,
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
    signed(key, text)
  );
};

/**
 * Keeps `text` under `key`, with its MAC, and waits until it is kept;
 * logged, never thrown, when it can't. Only for what must be kept before
 * its maker answers: everything else is kept in the background
 * ({@link keepInCache}).
 */
export const writeCache = async (
  env: CacheEnv,
  key: string,
  text: string
): Promise<void> => {
  try {
    await env.FILES.put(key, text, {
      customMetadata: { mac: await macOf(env, key, text) },
    });
  } catch (error) {
    // What it made stands: it is made again at its next use.
    log.warn("build.cache_write_failed", { key, ...errorFields(error) });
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
 * an entry whose MAC doesn't hold (logged), and when R2 can't be read. An
 * entry read past {@link refreshAfterMs} is written again, its age reset,
 * unless `refresh` is false: for an entry that only its maker may write
 * (a sealed draft, which its App's removal must leave none of).
 */
export const readCache = async (
  env: CacheEnv,
  key: string,
  { refresh = true }: { refresh?: boolean } = {}
): Promise<string | undefined> => {
  let object: R2ObjectBody | null;
  let text: string;
  try {
    object = await env.FILES.get(key);
    if (object === null) {
      return undefined;
    }
    text = await object.text();
  } catch (error) {
    log.warn("build.cache_read_failed", { key, ...errorFields(error) });
    return undefined;
  }
  if (!(await macHolds(env, key, text, object.customMetadata?.mac))) {
    // The alert: nothing but core writes there.
    log.error("build.cache_untrusted", { key });
    return undefined;
  }
  if (refresh && Date.now() - object.uploaded.getTime() > refreshAfterMs) {
    keepInCache(env, [[key, text]]);
  }
  return text;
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

/**
 * How long one record's read (a module's, a file's lint) may take before
 * it is taken for a miss. A build reads one per module, and the slowest
 * read sets its time: on staging cold reads took a median of 270 to 320 ms
 * and at most 2.8 s, but one took 39.8 s and held its build past the build
 * wait (pages.ts, `buildWaitMs`). A miss costs only that record's work
 * again, a module's transform or a file's lint, in the same call as the
 * rest. The read itself isn't cancelled: R2's `get` takes no signal, so it
 * answers into nothing.
 */
const recordReadMs = 2000;

/** The parsed entry under `key`, or nothing, once `recordReadMs` passed. */
const readJson = async (env: CacheEnv, key: string): Promise<unknown> => {
  const text = await Promise.race([
    readCache(env, key),
    scheduler.wait(recordReadMs).then(() => null),
  ]);
  if (typeof text !== "string") {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    return undefined;
  }
};

/**
 * The keys of what a pages build of some files may reuse and keep, by
 * path (`pageIncrementKeys`): the compiler's, which it checks again on
 * reuse.
 */
export type IncrementKeys = Awaited<ReturnType<typeof pageIncrementKeys>>;

/** Where the transform the compiler keys `key` is kept. */
const moduleCacheKey = async (key: string): Promise<string> =>
  await cacheKeyOf("module", [key]);

/**
 * What earlier builds kept of a pages build whose modules have `keys`:
 * each module's transform, by its key, shaped as a record of its own file.
 */
export const readModules = async (
  env: CacheEnv,
  keys: IncrementKeys
): Promise<Increments> => {
  const found: Increments = { modules: {} };
  await mapConcurrently(
    Object.entries(keys.modules),
    concurrency,
    async ([path, key]) => {
      const record = moduleRecordOf(
        await readJson(env, await moduleCacheKey(key)),
        path
      );
      if (record !== undefined) {
        found.modules[key] = record;
      }
    }
  );
  return found;
};

/**
 * Keeps what a pages build whose modules have `keys` transformed now
 * (`fresh`): only a record of one of its own files under the key `keys`
 * gives it, so nothing is kept under a key it doesn't stand for.
 */
export const keepModules = async (
  env: CacheEnv,
  keys: IncrementKeys,
  fresh: Increments
): Promise<number> => {
  const kept = Object.entries(fresh.modules).filter(
    ([key, record]) =>
      keys.modules[record.path] === key &&
      moduleRecordOf(record, record.path) !== undefined
  );
  keepInCache(
    env,
    await Promise.all(
      kept.map(
        async ([key, record]) =>
          [await moduleCacheKey(key), JSON.stringify(record)] as const
      )
    )
  );
  return kept.length;
};

/** Where the lint of `path` (`source`) is kept (`lintKey`). */
const lintCacheKey = async (path: string, source: string): Promise<string> =>
  await cacheKeyOf("lint", [await lintKey(path, source)]);

/**
 * What earlier lints found in each of `files` (by path) whose result is
 * kept under the key of its content: the rest are linted again.
 */
export const readLints = async (
  env: CacheEnv,
  files: Readonly<Record<string, string>>
): Promise<Record<string, Diagnostic[]>> => {
  const found: Record<string, Diagnostic[]> = {};
  await mapConcurrently(
    Object.entries(files),
    concurrency,
    async ([path, source]) => {
      const record = lintRecordOf(
        await readJson(env, await lintCacheKey(path, source)),
        path
      );
      if (record !== undefined) {
        found[path] = record.diagnostics;
      }
    }
  );
  return found;
};

/** Keeps what the lint found in each of `files` (`linted`, by path). */
export const keepLints = async (
  env: CacheEnv,
  files: Readonly<Record<string, string>>,
  linted: Readonly<Record<string, Diagnostic[]>>
): Promise<void> => {
  keepInCache(
    env,
    await Promise.all(
      Object.entries(linted).flatMap(([path, diagnostics]) => {
        const source = files[path];
        return source === undefined
          ? []
          : [
              (async () =>
                [
                  await lintCacheKey(path, source),
                  JSON.stringify({ path, diagnostics }),
                ] as const)(),
            ];
      })
    )
  );
};
