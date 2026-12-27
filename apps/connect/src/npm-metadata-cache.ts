import { log } from "@grasp-os/shared/log";
import { npmMetadataSchema, packageErrors } from "@grasp-os/shared/packages";
import type { NpmMetadata } from "@grasp-os/shared/packages";

import { readTextCapped, reserveMetadata } from "./registry-answers.ts";
import type { Reservation } from "./registry-answers.ts";

/**
 * The cache metadata read here is kept in, for as long as the registry's
 * answer says a shared cache may keep it and at most `metadataCacheSeconds`
 * (`cacheSecondsOf`), so a package asked for again (the next resolution of
 * the same App, a shared dependency of another) isn't read from the
 * registry again: this Worker's own cache, as a Worker of a namespace has
 * no `caches.default` and shares no cache with another. Where the runtime
 * has none, or one that keeps nothing (plain workerd on-prem), every read
 * asks the registry.
 */
export const metadataCacheName = "npm-metadata";

/**
 * The longest metadata is kept (`metadataCacheName`), what the registry
 * says of its own: a version published since is passed on at most this
 * much later, well within the three days core waits before it takes one.
 */
const metadataCacheSeconds = 300;

/** A token (RFC 9110 §5.6.2), at the start of what is matched. */
const tokenPattern = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+/u;

/**
 * The directives of a Cache-Control field's value (RFC 9111 §5.2), each
 * by its name in lower case with its argument, a token or a quoted
 * string's content, or none; undefined for a value that isn't of that
 * grammar, or that names a directive twice.
 */
const cacheDirectivesOf = (
  value: string
): Map<string, string | undefined> | undefined => {
  const directives = new Map<string, string | undefined>();
  let at = 0;
  const skipSpace = (): void => {
    while (value[at] === " " || value[at] === "\t") {
      at += 1;
    }
  };
  while (at < value.length) {
    skipSpace();
    // A list may have empty elements (RFC 9110 §5.6.1).
    if (at === value.length || value[at] === ",") {
      at += 1;
      continue;
    }
    const name = tokenPattern.exec(value.slice(at))?.[0];
    if (name === undefined) {
      return undefined;
    }
    at += name.length;
    let argument: string | undefined;
    if (value[at] === "=") {
      at += 1;
      if (value[at] === '"') {
        at += 1;
        argument = "";
        for (;;) {
          const char = value[at];
          at += 1;
          if (char === undefined) {
            return undefined;
          }
          if (char === '"') {
            break;
          }
          if (char === "\\") {
            const quoted = value[at];
            at += 1;
            if (quoted === undefined) {
              return undefined;
            }
            argument += quoted;
          } else {
            argument += char;
          }
        }
      } else {
        argument = tokenPattern.exec(value.slice(at))?.[0];
        if (argument === undefined) {
          return undefined;
        }
        at += argument.length;
      }
    }
    const key = name.toLowerCase();
    if (directives.has(key)) {
      return undefined;
    }
    directives.set(key, argument);
    skipSpace();
    if (at < value.length && value[at] !== ",") {
      return undefined;
    }
  }
  return directives;
};

/** The most delta-seconds a cache counts (RFC 9111 §1.2.2): 2^31. */
const maxDeltaSeconds = 2_147_483_648;

/** Delta-seconds (RFC 9111 §1.2.2), or undefined for anything else. */
const deltaSeconds = (text: string | null | undefined): number | undefined => {
  if (text === null || text === undefined || !/^\d+$/u.test(text)) {
    return undefined;
  }
  // One past what a cache represents is 2^31 (RFC 9111 §1.2.2), so no
  // number of digits makes it Infinity, nor what it is taken from NaN.
  const seconds = Number(text);
  return Number.isSafeInteger(seconds)
    ? Math.min(seconds, maxDeltaSeconds)
    : maxDeltaSeconds;
};

/**
 * How long `response`, the registry's answer, may be kept here, as a
 * shared cache (RFC 9111 §4.2): its `s-maxage`, or else its `max-age`,
 * less its `Age`, at most `metadataCacheSeconds`; none where it says it
 * may not be (`no-store`, `no-cache`, `private`), says neither, or says
 * it, or its age, in no way the grammar reads.
 */
export const cacheSecondsOf = (response: Response): number => {
  const field = response.headers.get("cache-control");
  const directives = field === null ? undefined : cacheDirectivesOf(field);
  if (
    directives === undefined ||
    ["no-store", "no-cache", "private"].some((name) => directives.has(name))
  ) {
    return 0;
  }
  const fresh = deltaSeconds(
    directives.get("s-maxage") ?? directives.get("max-age")
  );
  const ageField = response.headers.get("age");
  const age = ageField === null ? 0 : deltaSeconds(ageField);
  return fresh === undefined || age === undefined
    ? 0
    : Math.max(0, Math.min(fresh - age, metadataCacheSeconds));
};

/**
 * The most kept metadata is, as `versionBytes` counts it (twice its text
 * and a little): its text then is at most about 1 MiB, which the read's
 * own share of the budget, counted the same way, already holds as it is
 * written; a hit is read within a share of its own. Larger metadata
 * (Next.js's, TypeScript's) is read from the registry every time.
 */
const maxCachedMetadataBytes = 2 * 1024 * 1024;

/**
 * What `name`'s metadata is kept under (`metadataCacheName`): a URL of
 * no host anyone has, its first segment the format of what is kept, so
 * metadata kept in another shape is never read as this one. Bump it with
 * `npmMetadataSchema`; what doesn't parse as it is read as a miss.
 */
export const metadataCacheKey = (name: string): string =>
  `https://npm-metadata.invalid/v1/${encodeURIComponent(name)}`;

/** This Worker's cache of metadata, or none where the runtime has none, or it can't be opened now. */
const metadataCache = async (): Promise<Cache | undefined> => {
  if (typeof caches === "undefined") {
    return undefined;
  }
  try {
    return await caches.open(metadataCacheName);
  } catch (error) {
    log.warn("npm.cache_unavailable", { error: String(error) });
    return undefined;
  }
};

/**
 * `name`'s metadata as kept (`metadataCacheName`), read within a share of
 * the budget as the registry's answer is, and checked as connect passes
 * it on: none where none is kept, or what is can't be read as it (cut,
 * past `maxCachedMetadataBytes`, another shape, another package's).
 */
export const cachedMetadata = async (
  name: string
): Promise<NpmMetadata | undefined> => {
  const cache = await metadataCache();
  if (cache === undefined) {
    return undefined;
  }
  let reservation: Reservation | undefined;
  let kept: Response | undefined;
  try {
    kept = await cache.match(metadataCacheKey(name));
    if (kept === undefined) {
      return undefined;
    }
    // Grown as the text is read, as the registry's answer's share is.
    reservation = reserveMetadata(0, name);
    const text = await readTextCapped(
      kept,
      maxCachedMetadataBytes,
      name,
      reservation
    );
    const metadata = npmMetadataSchema.safeParse(JSON.parse(text));
    return metadata.success && metadata.data.name === name
      ? metadata.data
      : undefined;
  } catch (error) {
    if (kept?.body !== null && kept?.body.locked === false) {
      await kept.body.cancel();
    }
    // Busy: the registry's answer would be refused too, so core waits
    // and asks again (`package.registry_busy`) rather than read it now.
    if (packageErrors.codeOf(error) === "package.registry_busy") {
      throw error;
    }
    // Read from the registry instead, whatever else stopped this one.
    return undefined;
  } finally {
    reservation?.release();
  }
};

/**
 * `metadata` kept for `seconds` (`metadataCacheName`), where it is at
 * most `maxCachedMetadataBytes` as `kept` counts it. Only ever metadata
 * read whole and checked: never a refusal, a failure or an answer cut
 * short. A cache that fails keeps nothing, logged.
 */
export const cacheMetadata = async (
  metadata: NpmMetadata,
  kept: number,
  seconds: number
): Promise<void> => {
  if (!(seconds > 0) || kept > maxCachedMetadataBytes) {
    return;
  }
  const cache = await metadataCache();
  if (cache === undefined) {
    return;
  }
  try {
    await cache.put(
      metadataCacheKey(metadata.name),
      Response.json(metadata, {
        headers: { "cache-control": `max-age=${seconds}` },
      })
    );
  } catch (error) {
    log.warn("npm.cache_failed", {
      package: metadata.name,
      error: String(error),
    });
  }
};
