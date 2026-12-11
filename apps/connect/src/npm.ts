import {
  exactVersionSchema,
  npmRegistryOrigin,
  packageNameSchema,
} from "@grasp-os/shared/dependencies";
import { log } from "@grasp-os/shared/log";
import {
  advisorySeverities,
  npmAdvisoriesRequestSchema,
  npmMalwareReportsSchema,
  npmMetadataSchema,
  packageErrors,
  registryLimits,
} from "@grasp-os/shared/packages";
import type {
  NpmAdvisories,
  NpmAdvisory,
  NpmMalwareReports,
  NpmMetadata,
  NpmVersion,
} from "@grasp-os/shared/packages";
import { z } from "zod";

import { JsonMembers } from "./json-members.ts";
import type { Members } from "./json-members.ts";

// The npm registry, as core reaches it through connect (the
// PackageRegistry adapter for npmjs): every package Grasp resolves is
// read here, its metadata, with its advisories and malware reports. The
// package builder fetches the tarballs of an approved lock itself
// (packages/builder), each checked against the lock's integrity, which
// comes from the metadata read here. What could go wrong, and what stops
// it:
//
// - Being sent elsewhere. Only https://registry.npmjs.org is asked, at a
//   path built here from a checked name, never from a URL in the metadata
//   or anything core sends. Redirects aren't
//   followed by fetch: one is followed here only to the registry's own
//   origin, over HTTPS, without credentials in the URL, a few times at
//   most; any other is refused. A public name that resolves to a private
//   address stays unreachable through connect's outbound network:
//   Cloudflare's egress hosted, connect's public-only workerd network
//   on-prem.
// - Other bytes than the metadata names. A version's integrity is passed
//   on only as a SHA-512; one with only a SHA-1 has no integrity Grasp
//   takes.
// - Too much. Bodies are counted as they arrive (decompressed), never by
//   what Content-Length says, and cut off at the limits; a slow registry
//   is cut off by a timeout. A package's metadata can be tens of MiB,
//   nearly all of it its versions' text: it is read as it arrives
//   (json-members.ts), each version pared to what is passed on as it is
//   read and the rest let go of, so what it holds is about what it keeps
//   (`metadataKeptBytes`), never the answer whole. Every read shares one
//   budget of this isolate's memory (`metadataBudgetBytes`), past which
//   it is refused as busy.
// - Credentials. None is sent: the public registry needs none, and a
//   private registry would get its own adapter with credentials held here,
//   never in core, an agent or App code.
// - Package text. A README, description or script body is never passed
//   on; licence and ranges are bounded strings, data only.
// - Advisories (GRA-699): asked of the registry's own bulk endpoint, the
//   one `npm audit` asks, at a fixed path on the same origin, by POST with
//   a body built here from checked names and versions; a redirect is
//   refused outright. The answer is counted and capped as it arrives,
//   kept only for the packages asked about, each advisory read strictly
//   (an unknown severity or a malformed one fails the answer, never
//   passes as no advisory), and an answer that can't be read is
//   `package.registry_unavailable`, never an empty one. An advisory
//   classified CWE-506 (Embedded Malicious Code) is passed on as malware,
//   which core refuses: the bulk answer carries no other malware marker.
// - Malware reports (GRA-749): GitHub's malware advisories and the OpenSSF
//   malicious-packages data never reach the bulk answer, so OSV.dev is
//   asked too, a second origin, fixed here (https://api.osv.dev), at one
//   path, by POST with a body built here from the same checked names and
//   versions, without credentials (it takes none), a redirect refused
//   outright, in batches of at most 1000 queries, the most OSV takes: a
//   graph's versions (`dependencyMaxPackages`) fit one. Each answer is counted
//   and capped as it arrives and read strictly: one result for each
//   query, in order, each a list of entries with IDs. A query whose
//   entries go on to another page is asked again by its page token alone,
//   a few rounds and so many entries at most. Only `MAL-` entries
//   are passed on, by ID alone; core refuses them as it does CWE-506.
//   An answer that can't be read, or no answer, is
//   `package.malware_unchecked`, never an empty one: core then refuses
//   to propose the graph, as it does when advisories can't be read.

const registry = new URL(npmRegistryOrigin);

/** How long one request to the registry may take. */
const requestTimeoutMs = 30_000;

const redirectStatuses: ReadonlySet<number> = new Set([
  301, 302, 303, 307, 308,
]);

/** Where a package's metadata is: a scope's slash encoded, as npm asks. */
const metadataUrl = (name: string): URL =>
  new URL(`/${name.replace("/", "%2f")}`, registry);

/** Whether a redirect leads back to the registry itself, as it was asked. */
const withinRegistry = (url: URL): boolean =>
  url.protocol === registry.protocol &&
  url.host === registry.host &&
  url.username === "" &&
  url.password === "";

/** Where a redirect leads, if it says so readably. */
const locationOf = (response: Response, from: URL): URL | undefined => {
  const location = response.headers.get("location");
  if (location === null) {
    return undefined;
  }
  try {
    return new URL(location, from);
  } catch {
    return undefined;
  }
};

/**
 * Each chunk of the body, read up to `maxBytes` and handed to `take` as it
 * arrives: past that, the read is cancelled and the package refused as too
 * large. Counted as it arrives, never by what Content-Length says.
 */
const readEachCapped = async (
  response: Response,
  maxBytes: number,
  take: (chunk: Uint8Array) => void
): Promise<number> => {
  const { body } = response;
  if (body === null) {
    return 0;
  }
  const reader = body.getReader();
  let total = 0;
  for (;;) {
    let chunk: ReadableStreamReadResult<unknown>;
    try {
      // Each chunk is read in turn: the count decides whether to read on.
      // oxlint-disable-next-line no-await-in-loop
      chunk = await reader.read();
    } catch {
      // The timeout, or the connection reset, mid-body.
      throw packageErrors.create("package.registry_unavailable");
    }
    if (chunk.done) {
      break;
    }
    const value: unknown = chunk.value;
    if (!(value instanceof Uint8Array)) {
      // oxlint-disable-next-line no-await-in-loop
      await reader.cancel();
      throw packageErrors.create("package.registry_unavailable");
    }
    total += value.byteLength;
    if (total > maxBytes) {
      // oxlint-disable-next-line no-await-in-loop
      await reader.cancel();
      throw packageErrors.create("package.too_large", { limit: maxBytes });
    }
    try {
      take(value);
    } catch (error) {
      // oxlint-disable-next-line no-await-in-loop
      await reader.cancel();
      throw error;
    }
  }
  return total;
};

/**
 * The most bytes the registry's answers hold in this isolate at once,
 * across every request it serves. Connect's isolate has 128 MB and also
 * serves the connectors' calls, so these reads together take at most 40
 * MiB: a package's metadata takes what it reads with
 * (`metadataReadBytes`) and what it keeps as it keeps it, an advisories
 * or OSV answer the buffer its text is read into as it grows. A read past
 * that is refused as busy, never waited for (`package.registry_busy`,
 * which core retries after a pause), and gives all its share back when it
 * ends, however it ends. Nothing here waits on another request: workerd
 * doesn't let one request's promise settle another's.
 */
export const metadataBudgetBytes = 40 * 1024 * 1024;

/** Bytes of metadata reserved in this isolate now (`reserveMetadata`). */
let reservedMetadataBytes = 0;

/** One read's share of {@link metadataBudgetBytes}. */
interface Reservation {
  /** Grows the share to `bytes`, or refuses as busy. */
  grow: (bytes: number) => void;
  /** Gives the share back; once is enough, twice is harmless. */
  release: () => void;
}

/** A share of the budget of `bytes` to start with, or `package.registry_busy`. */
const reserveMetadata = (bytes: number, what: string): Reservation => {
  let held = 0;
  const grow = (wanted: number): void => {
    if (wanted <= held) {
      return;
    }
    if (reservedMetadataBytes - held + wanted > metadataBudgetBytes) {
      log.warn("npm.busy", {
        package: what,
        reserved: reservedMetadataBytes,
        wanted,
      });
      throw packageErrors.create("package.registry_busy");
    }
    reservedMetadataBytes += wanted - held;
    held = wanted;
  };
  grow(bytes);
  return {
    grow,
    release: () => {
      reservedMetadataBytes -= held;
      held = 0;
    },
  };
};

/** The first buffer a body of text is read into; it doubles as it fills. */
const firstTextBufferBytes = 1024 * 1024;

/**
 * The body as UTF-8 text, read up to `maxBytes`: an answer of advisories
 * or OSV's, parsed whole. Each chunk is copied into
 * one buffer as it arrives and let go, the buffer doubling when full, and
 * the buffer is let go once decoded, so the text is parsed with no bytes
 * of the body held. Measured on @types/node's metadata (10.7 MiB), this
 * holds about two thirds of what keeping every chunk, joining them and
 * decoding the whole did; decoding each chunk as it arrives held more, as
 * its pieces of text and their join are both held at the end. Text that
 * isn't UTF-8 is unreadable (`package.registry_unavailable`).
 */
const readTextCapped = async (
  response: Response,
  maxBytes: number,
  what: string,
  reservation: Reservation
): Promise<string> => {
  const first = Math.min(firstTextBufferBytes, maxBytes);
  reservation.grow(first);
  let buffer = new Uint8Array(first);
  let used = 0;
  await readEachCapped(response, maxBytes, (chunk) => {
    if (used + chunk.byteLength > buffer.byteLength) {
      const size = Math.min(
        Math.max(buffer.byteLength * 2, used + chunk.byteLength),
        maxBytes
      );
      // The old buffer and the new are both held as one is copied over.
      reservation.grow(buffer.byteLength + size);
      const grown = new Uint8Array(size);
      grown.set(buffer.subarray(0, used));
      buffer = grown;
    }
    buffer.set(chunk, used);
    used += chunk.byteLength;
  });
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
      buffer.subarray(0, used)
    );
  } catch {
    log.warn("npm.unreadable", { package: what });
    throw packageErrors.create("package.registry_unavailable");
  }
};

/**
 * One answer of the registry's at `start`, following redirects within the
 * registry only: a successful one, its body not yet read. `what` names it
 * in the logs: a package name, which is public.
 */
const fetchFromRegistry = async (
  start: URL,
  accept: string,
  what: string
): Promise<Response> => {
  let url = start;
  for (let hop = 0; ; hop += 1) {
    let response: Response;
    try {
      // One request at a time: each redirect decides the next.
      // oxlint-disable-next-line no-await-in-loop
      response = await fetch(url, {
        redirect: "manual",
        headers: { accept },
        signal: AbortSignal.timeout(requestTimeoutMs),
      });
    } catch {
      log.warn("npm.unreachable", { package: what });
      throw packageErrors.create("package.registry_unavailable");
    }
    if (redirectStatuses.has(response.status)) {
      // oxlint-disable-next-line no-await-in-loop
      await response.body?.cancel();
      const next = locationOf(response, url);
      if (
        next === undefined ||
        !withinRegistry(next) ||
        hop >= registryLimits.redirects
      ) {
        // The target isn't logged: a host the registry made up could be
        // anything.
        log.warn("npm.redirect_refused", { package: what, hop });
        throw packageErrors.create("package.redirect_refused");
      }
      url = next;
      continue;
    }
    if (response.status === 404) {
      // oxlint-disable-next-line no-await-in-loop
      await response.body?.cancel();
      throw packageErrors.create("package.not_found");
    }
    if (!response.ok) {
      // oxlint-disable-next-line no-await-in-loop
      await response.body?.cancel();
      log.warn("npm.failed", { package: what, status: response.status });
      throw packageErrors.create("package.registry_unavailable");
    }
    return response;
  }
};

/** A name as the registry gives it, or a reason to drop what has it. */
const nameSchema = packageNameSchema;

/** Text the registry gives for something short, cut to `max`. */
const shortText = (max: number) =>
  z.string().transform((text) => text.slice(0, max));

/** Ranges by name: every name an npm name, every range a short string. */
const rangesSchema = z
  .record(nameSchema, z.string().max(registryLimits.textLength))
  .refine((ranges) => Object.keys(ranges).length <= registryLimits.edges);

/**
 * `schema`'s value, or undefined for anything else: for fields a version
 * may have written in shapes npm itself ignores, which shouldn't cost the
 * whole version.
 */
const lenient = <Schema extends z.ZodType>(schema: Schema) =>
  z
    .unknown()
    .transform((value): z.output<Schema> | undefined => {
      const parsed = schema.safeParse(value);
      return parsed.success ? parsed.data : undefined;
    })
    .optional();

/** A licence in any of the shapes packages have written it. */
const licenseSchema = z.union([
  shortText(128),
  z.looseObject({ type: shortText(128) }).transform(({ type }) => type),
]);

/**
 * One version as the registry's metadata has it: only the fields kept are
 * read, and the rest (README, scripts' bodies, maintainers) is ignored.
 */
const registryVersionSchema = z.looseObject({
  name: nameSchema,
  version: exactVersionSchema,
  license: lenient(licenseSchema),
  dependencies: rangesSchema.optional(),
  optionalDependencies: rangesSchema.optional(),
  peerDependencies: rangesSchema.optional(),
  peerDependenciesMeta: lenient(
    z.record(z.string(), z.looseObject({ optional: z.boolean().optional() }))
  ),
  deprecated: z.unknown().optional(),
  types: z.unknown().optional(),
  typings: z.unknown().optional(),
  exports: z.unknown().optional(),
  dist: z.looseObject({ integrity: z.string().optional() }),
});

const integrityPattern = /^sha512-[A-Za-z0-9+/]{86}==$/u;

/** Whether `exports` names types anywhere in it: a `types` condition. */
const exportsTypes = (value: unknown, depth = 0): boolean =>
  typeof value === "object" &&
  value !== null &&
  depth < 8 &&
  Object.entries(value).some(
    ([condition, target]) =>
      condition === "types" || exportsTypes(target, depth + 1)
  );

/**
 * A version's publication time as the registry's `time` gives it: an ISO
 * 8601 time, or null for anything else (missing, or not a time). The one
 * check both passing a time on and ranking versions by it use.
 */
const publicationTime = (value: unknown): string | null =>
  typeof value === "string" && z.iso.datetime().safeParse(value).success
    ? value
    : null;

/** `entry` as passed on, its publication time set once the registry's times are read. */
const toVersion = (
  entry: z.infer<typeof registryVersionSchema>
): NpmVersion => ({
  version: entry.version,
  publishedAt: null,
  integrity:
    entry.dist.integrity !== undefined &&
    integrityPattern.test(entry.dist.integrity)
      ? entry.dist.integrity
      : null,
  license:
    entry.license === undefined || entry.license === "" ? null : entry.license,
  dependencies: entry.dependencies ?? {},
  optionalDependencies: entry.optionalDependencies ?? {},
  peerDependencies: entry.peerDependencies ?? {},
  optionalPeers: Object.entries(entry.peerDependenciesMeta ?? {})
    .filter(
      ([peer, meta]) =>
        meta.optional === true && nameSchema.safeParse(peer).success
    )
    .map(([peer]) => peer)
    .slice(0, registryLimits.edges),
  deprecated:
    typeof entry.deprecated === "string" && entry.deprecated.length > 0,
  typed:
    (typeof entry.types === "string" && entry.types !== "") ||
    (typeof entry.typings === "string" && entry.typings !== "") ||
    exportsTypes(entry.exports),
});

/**
 * The `registryLimits.versions` keys ranked highest by `rank` (newest
 * first), chosen in one pass with a min-heap of at most that many: never
 * the whole list sorted.
 */
const newestKeys = (
  keys: readonly string[],
  rank: (key: string) => number
): Set<string> => {
  const limit = registryLimits.versions;
  if (keys.length <= limit) {
    return new Set(keys);
  }
  const heap: { key: string; at: number }[] = [];
  const less = (a: number, b: number): boolean =>
    (heap[a]?.at ?? 0) < (heap[b]?.at ?? 0);
  const swap = (a: number, b: number): void => {
    const first = heap[a];
    const second = heap[b];
    if (first !== undefined && second !== undefined) {
      heap[a] = second;
      heap[b] = first;
    }
  };
  const down = (from: number): void => {
    let at = from;
    for (;;) {
      const left = at * 2 + 1;
      const right = left + 1;
      let smallest = at;
      if (left < heap.length && less(left, smallest)) {
        smallest = left;
      }
      if (right < heap.length && less(right, smallest)) {
        smallest = right;
      }
      if (smallest === at) {
        return;
      }
      swap(at, smallest);
      at = smallest;
    }
  };
  for (const key of keys) {
    const at = rank(key);
    if (heap.length < limit) {
      heap.push({ key, at });
      for (let child = heap.length - 1; child > 0;) {
        const parent = Math.floor((child - 1) / 2);
        if (!less(child, parent)) {
          break;
        }
        swap(child, parent);
        child = parent;
      }
    } else if (at > (heap[0]?.at ?? Number.NEGATIVE_INFINITY)) {
      heap[0] = { key, at };
      down(0);
    }
  }
  return new Set(heap.map(({ key }) => key));
};

/**
 * The most characters of one version's metadata taken whole: a version
 * past it is left out. Next.js's longest is 10 KB, Storybook's 20, as
 * every version's README went to the package's own.
 */
const versionCharacters = 512 * 1024;

/** What is taken of a package's metadata, each at most so many characters. */
const packumentMembers: Members = {
  whole: new Map([["name", 1024]]),
  each: new Map([
    ["dist-tags", 256],
    ["versions", versionCharacters],
    ["time", 64],
  ]),
};

/**
 * Most taken/started packument members processed across `name`,
 * `dist-tags`, `versions`, and `time` in one packument: bounds
 * worst-case CPU on hostile 128 MiB responses packed with millions of
 * invalid entries (~24x Next.js's ~4,100 versions).
 */
const maxMemberEntries = 100_000;

/**
 * What reading one package's metadata takes of this isolate's budget
 * before it keeps anything: a piece of the answer as it arrives, as bytes
 * and as text, and the one version being taken (`versionCharacters`, two
 * bytes a character at most), as text and parsed.
 */
export const metadataReadBytes = 4 * 1024 * 1024;

/**
 * The most one package's metadata keeps to pass on, as `keptBytes`
 * counts it: Next.js's 4,081 versions (32 MB sent) count about 14 MiB,
 * which V8 held in 7; TypeScript's 3,910 (16 MB) about 5, held in 3.
 * Past it, the package is too large.
 */
export const metadataKeptBytes = 24 * 1024 * 1024;

/**
 * About what a version kept holds in this isolate, at least: its text at
 * two bytes a character, and its objects. Measured in V8 on the metadata
 * of Next.js, TypeScript, Storybook and the AWS SDK, it counted 1.5 to 2
 * times what each held.
 */
const keptBytes = (version: NpmVersion): number =>
  2 * JSON.stringify(version).length + 256;

/** A publication time kept, its version's key and its time, as `keptBytes` counts. */
const keptTimeBytes = (key: string, at: string): number =>
  2 * (key.length + at.length) + 64;

/**
 * `name`'s metadata from `response`, within `reservation`: read as it
 * arrives (`JsonMembers`), each version pared to what is passed on as it
 * is read and the rest let go of, so what is held is what is kept, never
 * the answer, its text or what that would parse to. Versions are kept by
 * key as JSON.parse reads repeats, the last sent counting; one that can't
 * be read as npm's is counted and let go of, never held. With what it
 * kept, as `keptBytes` counted it (`kept`).
 */
const parsedMetadata = async (
  name: string,
  response: Response,
  reservation: Reservation
): Promise<{ metadata: NpmMetadata; kept: number }> => {
  let named: unknown;
  let latest: string | null = null;
  let listed = false;
  const versions = new Map<string, NpmVersion>();
  let dropped = 0;
  let seenEntries = 0;
  const times = new Map<string, string>();
  let kept = 0;
  const keep = (bytes: number): void => {
    kept += bytes;
    if (kept > metadataKeptBytes) {
      log.warn("npm.too_large", { package: name });
      throw packageErrors.create("package.too_large", {
        limit: metadataKeptBytes,
      });
    }
    reservation.grow(metadataReadBytes + kept);
  };
  const countEntry = (): void => {
    seenEntries += 1;
    if (seenEntries > maxMemberEntries) {
      log.warn("npm.too_large", { package: name });
      throw packageErrors.create("package.too_large", {
        limit: maxMemberEntries,
      });
    }
  };
  const takeVersion = (member: string, text: string | undefined): void => {
    if (text === undefined || !text.startsWith("{")) {
      versions.delete(member);
      dropped += 1;
      return;
    }
    const entry = registryVersionSchema.safeParse(JSON.parse(text));
    const version =
      entry.success && entry.data.name === name && entry.data.version === member
        ? toVersion(entry.data)
        : null;
    if (version === null) {
      versions.delete(member);
      dropped += 1;
      return;
    }
    versions.set(member, version);
    keep(keptBytes(version));
  };
  const takeTime = (member: string, text: string | undefined): void => {
    const at =
      text !== undefined && text.startsWith('"')
        ? publicationTime(JSON.parse(text))
        : null;
    if (at === null) {
      times.delete(member);
      return;
    }
    times.set(member, at);
    keep(keptTimeBytes(member, at));
  };
  const taken = (
    top: string,
    member: string | undefined,
    text: string | undefined
  ): void => {
    countEntry();
    if (top === "name") {
      named =
        text !== undefined && text.startsWith('"')
          ? JSON.parse(text)
          : undefined;
    } else if (top === "dist-tags" && member === "latest") {
      const parsed =
        text !== undefined && text.startsWith('"')
          ? exactVersionSchema.safeParse(JSON.parse(text))
          : undefined;
      latest = parsed?.success === true ? parsed.data : null;
    } else if (top === "versions" && member !== undefined) {
      takeVersion(member, text);
    } else if (top === "time" && member !== undefined) {
      takeTime(member, text);
    }
  };
  const started = (top: string, object: boolean): void => {
    countEntry();
    if (top === "versions") {
      listed = object;
      versions.clear();
      dropped = 0;
    } else if (top === "time") {
      times.clear();
    } else if (top === "dist-tags") {
      latest = null;
    }
  };
  const members = new JsonMembers(packumentMembers, taken, started);
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  try {
    await readEachCapped(response, registryLimits.metadataBytes, (chunk) => {
      members.write(decoder.decode(chunk, { stream: true }));
    });
    members.write(decoder.decode());
    members.end();
  } catch (error) {
    if (packageErrors.codeOf(error) !== undefined) {
      throw error;
    }
    // Not UTF-8, not JSON, or cut short.
    log.warn("npm.unreadable", { package: name });
    throw packageErrors.create("package.registry_unavailable");
  }
  if (named !== name || !listed) {
    log.warn("npm.unreadable", { package: name });
    throw packageErrors.create("package.registry_unavailable");
  }
  // Ranked by the instant a valid time names; a version without one ranks
  // last, so it never takes the place of one the registry dates. The
  // registry's order is kept for those passed on.
  const rank = (key: string): number => {
    const at = times.get(key);
    return at === undefined ? Number.NEGATIVE_INFINITY : Date.parse(at);
  };
  const chosen = newestKeys([...versions.keys()], rank);
  const passed: NpmVersion[] = [];
  for (const [key, version] of versions) {
    if (chosen.has(key)) {
      passed.push({ ...version, publishedAt: times.get(key) ?? null });
    }
  }
  if (dropped > 0) {
    log.info("npm.versions_dropped", { package: name, dropped });
  }
  return {
    metadata: npmMetadataSchema.parse({ name, versions: passed, latest }),
    kept,
  };
};

/**
 * The cache metadata read here is kept in, for as long as the registry's
 * answer says a shared cache may keep it and at most `metadataKeepSeconds`
 * (`keepSecondsOf`), so a package asked for again (the next resolution of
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
const metadataKeepSeconds = 300;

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
const deltaSecondsMost = 2_147_483_648;

/** Delta-seconds (RFC 9111 §1.2.2), or undefined for anything else. */
const deltaSeconds = (text: string | null | undefined): number | undefined => {
  if (text === null || text === undefined || !/^\d+$/u.test(text)) {
    return undefined;
  }
  // One past what a cache represents is 2^31 (RFC 9111 §1.2.2), so no
  // number of digits makes it Infinity, nor what it is taken from NaN.
  const seconds = Number(text);
  return Number.isSafeInteger(seconds)
    ? Math.min(seconds, deltaSecondsMost)
    : deltaSecondsMost;
};

/**
 * How long `response`, the registry's answer, may be kept here, as a
 * shared cache (RFC 9111 §4.2): its `s-maxage`, or else its `max-age`,
 * less its `Age`, at most `metadataKeepSeconds`; none where it says it
 * may not be (`no-store`, `no-cache`, `private`), says neither, or says
 * it, or its age, in no way the grammar reads.
 */
const keepSecondsOf = (response: Response): number => {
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
    : Math.max(0, Math.min(fresh - age, metadataKeepSeconds));
};

/**
 * The most kept metadata is, as `keptBytes` counts it (twice its text
 * and a little): its text then is at most about 1 MiB, which the read's
 * own share of the budget, counted the same way, already holds as it is
 * written; a hit is read within a share of its own. Larger metadata
 * (Next.js's, TypeScript's) is read from the registry every time.
 */
const cachedMetadataMostBytes = 2 * 1024 * 1024;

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
 * past `cachedMetadataMostBytes`, another shape, another package's).
 */
const keptMetadata = async (name: string): Promise<NpmMetadata | undefined> => {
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
      cachedMetadataMostBytes,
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
 * most `cachedMetadataMostBytes` as `kept` counts it. Only ever metadata
 * read whole and checked: never a refusal, a failure or an answer cut
 * short. A cache that fails keeps nothing, logged.
 */
const keepMetadata = async (
  metadata: NpmMetadata,
  kept: number,
  seconds: number
): Promise<void> => {
  if (!(seconds > 0) || kept > cachedMetadataMostBytes) {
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

/**
 * `name`'s metadata, as kept (`keptMetadata`), or else read and parsed
 * down to what is passed on, and kept.
 */
const readMetadata = async (name: string): Promise<NpmMetadata> => {
  const cached = await keptMetadata(name);
  if (cached !== undefined) {
    return cached;
  }
  const response = await fetchFromRegistry(
    metadataUrl(name),
    "application/json",
    name
  );
  let reservation: Reservation | undefined;
  try {
    reservation = reserveMetadata(metadataReadBytes, name);
    const { metadata, kept } = await parsedMetadata(
      name,
      response,
      reservation
    );
    // Within the read's share, which counts its text twice over.
    await keepMetadata(metadata, kept, keepSecondsOf(response));
    return metadata;
  } catch (error) {
    // Refused before its body was read (busy as its share is reserved,
    // say): the registry's read is let go, not left open. A body being
    // read was cancelled by its reader (`readEachCapped`).
    if (response.body !== null && !response.body.locked) {
      await response.body.cancel();
    }
    throw error;
  } finally {
    reservation?.release();
  }
};

/**
 * A package's metadata, from the registry, as core resolves with it. A
 * version whose metadata can't be read as npm's (a name or range that
 * isn't one, another package's name, a key that isn't its version) is
 * left out: it can't be resolved to.
 */
export const npmMetadata = async (input: unknown): Promise<NpmMetadata> => {
  const name = packageErrors.parse("package.invalid", nameSchema, input);
  return await readMetadata(name);
};

/** The registry's bulk advisory endpoint, as `npm audit` asks it. */
const advisoriesUrl = new URL("/-/npm/v1/security/advisories/bulk", registry);

/** An advisory as the registry sends it, read for what is passed on. */
const sentAdvisorySchema = z.object({
  id: z.union([z.int(), z.string().min(1).max(128)]),
  url: z.string().max(2048).optional(),
  title: z
    .string()
    .min(1)
    .transform((title) => title.slice(0, 300)),
  severity: z.enum(advisorySeverities),
  vulnerable_versions: z.string().min(1).max(registryLimits.textLength),
  /** The weaknesses it is classified as (`CWE-506`), when it says. */
  cwe: z.array(z.string().max(32)).max(64).optional(),
});

/** Embedded Malicious Code: what marks an advisory as malware. */
const malwareCwe = "CWE-506";

/** A GitHub advisory's ID, as its URL names it. */
const githubAdvisory = /\/advisories\/(?<id>GHSA(?:-[0-9a-z]{4}){3})$/u;

/** `sent` as passed on: its GitHub ID where its URL has one. */
const advisoryOf = (sent: z.infer<typeof sentAdvisorySchema>): NpmAdvisory => ({
  id:
    githubAdvisory.exec(sent.url ?? "")?.groups?.id ?? `npm:${String(sent.id)}`,
  severity: sent.severity,
  title: sent.title,
  vulnerableVersions: sent.vulnerable_versions,
  malware: sent.cwe?.includes(malwareCwe) ?? false,
});

/** OSV.dev's batch query, the one endpoint asked there (GRA-749). */
const osvQueryUrl = new URL("https://api.osv.dev/v1/querybatch");

/** The most queries OSV.dev takes in one batch. */
const osvBatchQueries = 1000;

/** An OpenSSF malicious-packages report, as OSV names its entries. */
const malwareReportPrefix = "MAL-";

/** OSV.dev's answer to a batch query, read for what is passed on. */
const osvAnswerSchema = z.object({
  results: z.array(
    z.object({
      vulns: z
        .array(z.object({ id: z.string().min(1).max(128) }))
        .max(registryLimits.osvEntriesPerVersion)
        .optional(),
      // More of this query's entries are on another page (more than OSV
      // sends at once, or its time ran out): asked for next.
      next_page_token: z.string().min(1).max(1024).optional(),
    })
  ),
});

/** One query of a batch: a version, and the page of its entries asked. */
interface OsvQuery {
  readonly name: string;
  readonly version: string;
  readonly pageToken?: string;
}

/**
 * OSV.dev's answer to one batch of `queries`: one result for each, in
 * order, read strictly, or `package.malware_unchecked`.
 */
const askOsv = async (
  queries: readonly OsvQuery[]
): Promise<z.infer<typeof osvAnswerSchema>["results"]> => {
  let response: Response;
  try {
    response = await fetch(osvQueryUrl, {
      method: "POST",
      redirect: "manual",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        queries: queries.map(({ name, version, pageToken }) => ({
          package: { ecosystem: "npm", name },
          version,
          ...(pageToken === undefined ? {} : { page_token: pageToken }),
        })),
      }),
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
  } catch {
    log.warn("osv.unreachable", {});
    throw packageErrors.create("package.malware_unchecked");
  }
  if (!response.ok) {
    await response.body?.cancel();
    log.warn("osv.failed", { status: response.status });
    throw packageErrors.create("package.malware_unchecked");
  }
  let reservation: Reservation | undefined;
  let text: string;
  try {
    reservation = reserveMetadata(0, "osv");
    text = await readTextCapped(
      response,
      registryLimits.osvBytes,
      "osv",
      reservation
    );
  } catch (error) {
    if (response.body !== null && !response.body.locked) {
      await response.body.cancel();
    }
    const code = packageErrors.codeOf(error);
    if (code === "package.registry_busy") {
      throw error;
    }
    log.warn(
      code === "package.too_large" ? "osv.too_large" : "osv.unreadable",
      {}
    );
    throw packageErrors.create("package.malware_unchecked");
  } finally {
    reservation?.release();
  }
  let sent: unknown;
  try {
    sent = JSON.parse(text);
  } catch {
    log.warn("osv.unreadable", {});
    throw packageErrors.create("package.malware_unchecked");
  }
  const answer = osvAnswerSchema.safeParse(sent);
  if (!answer.success || answer.data.results.length !== queries.length) {
    log.warn("osv.unreadable", {});
    throw packageErrors.create("package.malware_unchecked");
  }
  return answer.data.results;
};

/**
 * The versions `input` names that OSV.dev reports as malware: each with
 * its `MAL-` report. Fails, never answering none, when OSV's answer
 * can't be read, or needs more pages or entries than are read.
 */
export const npmMalwareReports = async (
  input: unknown
): Promise<NpmMalwareReports> => {
  const asked = packageErrors.parse(
    "package.invalid",
    npmAdvisoriesRequestSchema,
    input
  );
  let pending: OsvQuery[] = Object.entries(asked).flatMap(([name, versions]) =>
    versions.map((version) => ({ name, version }))
  );
  const reports: NpmMalwareReports = [];
  let entries = 0;
  // Each round asks again, by its page token, only for the queries whose
  // entries went on: a few rounds, so many entries, at most.
  for (let page = 0; pending.length > 0; page += 1) {
    if (page >= registryLimits.osvPages) {
      log.warn("osv.too_many_pages", {});
      throw packageErrors.create("package.malware_unchecked");
    }
    const results: Awaited<ReturnType<typeof askOsv>> = [];
    for (let at = 0; at < pending.length; at += osvBatchQueries) {
      // Each batch after the last, and each page after the one before:
      // one answer held at a time.
      // oxlint-disable-next-line no-await-in-loop
      results.push(...(await askOsv(pending.slice(at, at + osvBatchQueries))));
    }
    const next: OsvQuery[] = [];
    for (const [at, { name, version }] of pending.entries()) {
      const result = results[at];
      const found = result?.vulns ?? [];
      entries += found.length;
      for (const { id } of found) {
        if (id.startsWith(malwareReportPrefix)) {
          reports.push({ name, version, id });
        }
      }
      if (result?.next_page_token !== undefined) {
        next.push({ name, version, pageToken: result.next_page_token });
      }
    }
    if (entries > registryLimits.osvEntries) {
      log.warn("osv.too_many_entries", {});
      throw packageErrors.create("package.malware_unchecked");
    }
    pending = next;
  }
  // An ID that names a report but isn't one OSV gives: unreadable.
  const read = npmMalwareReportsSchema.safeParse(reports);
  if (!read.success) {
    log.warn("osv.unreadable", {});
    throw packageErrors.create("package.malware_unchecked");
  }
  return read.data;
};

/**
 * The advisories the registry knows for the packages `input` names, by
 * name, only those: for core to hold each exact version to. Fails, never
 * answering none, when the registry's answer can't be read.
 */
export const npmAdvisories = async (input: unknown): Promise<NpmAdvisories> => {
  const asked = packageErrors.parse(
    "package.invalid",
    npmAdvisoriesRequestSchema,
    input
  );
  let response: Response;
  try {
    response = await fetch(advisoriesUrl, {
      method: "POST",
      redirect: "manual",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify(asked),
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
  } catch {
    log.warn("npm.advisories_unreachable", {});
    throw packageErrors.create("package.registry_unavailable");
  }
  if (!response.ok) {
    await response.body?.cancel();
    log.warn("npm.advisories_failed", { status: response.status });
    // The registry answers 503 to any body naming `constructor` (seen
    // live, 2026-10-19): no retry ever reads it, so say so rather than
    // that the registry couldn't be reached.
    throw packageErrors.create(
      Object.hasOwn(asked, "constructor")
        ? "package.advisories_unchecked"
        : "package.registry_unavailable"
    );
  }
  let reservation: Reservation | undefined;
  let text: string;
  try {
    reservation = reserveMetadata(0, "advisories");
    text = await readTextCapped(
      response,
      registryLimits.advisoryBytes,
      "advisories",
      reservation
    );
  } catch (error) {
    if (response.body !== null && !response.body.locked) {
      await response.body.cancel();
    }
    // No package is too large here: an answer past the cap is one that
    // can't be read, as the call's contract says.
    if (packageErrors.codeOf(error) === "package.too_large") {
      log.warn("npm.advisories_too_large", {});
      throw packageErrors.create("package.registry_unavailable");
    }
    throw error;
  } finally {
    reservation?.release();
  }
  let sent: unknown;
  try {
    sent = JSON.parse(text);
  } catch {
    log.warn("npm.advisories_unreadable", {});
    throw packageErrors.create("package.registry_unavailable");
  }
  const byName = z.record(z.string(), z.array(z.unknown())).safeParse(sent);
  if (!byName.success) {
    log.warn("npm.advisories_unreadable", {});
    throw packageErrors.create("package.registry_unavailable");
  }
  const found: NpmAdvisories = {};
  for (const name of Object.keys(asked)) {
    const advisories = Object.hasOwn(byName.data, name)
      ? (byName.data[name] ?? [])
      : [];
    if (advisories.length > registryLimits.advisoriesPerPackage) {
      log.warn("npm.advisories_too_many", { package: name });
      throw packageErrors.create("package.registry_unavailable");
    }
    const read = advisories.map((advisory) =>
      sentAdvisorySchema.safeParse(advisory)
    );
    if (read.some(({ success }) => !success)) {
      log.warn("npm.advisories_unreadable", { package: name });
      throw packageErrors.create("package.registry_unavailable");
    }
    if (advisories.length > 0) {
      found[name] = read.flatMap((parsed) =>
        parsed.success ? [advisoryOf(parsed.data)] : []
      );
    }
  }
  return found;
};
