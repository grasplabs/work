import {
  exactVersionSchema,
  integritySchema,
  npmRegistryOrigin,
  packageNameSchema,
} from "@grasp-os/shared/dependencies";
import { log } from "@grasp-os/shared/log";
import {
  npmMetadataSchema,
  packageErrors,
  registryLimits,
} from "@grasp-os/shared/packages";
import type { NpmMetadata, NpmVersion } from "@grasp-os/shared/packages";
import { z } from "zod";

import { JsonMembers } from "../calls/json-members.ts";
import type { Members } from "../calls/json-members.ts";
import {
  cachedMetadata,
  cacheMetadata,
  cacheSecondsOf,
} from "./npm-metadata-cache.ts";
import {
  readEachCapped,
  requestTimeoutMs,
  reserveMetadata,
} from "./registry-answers.ts";
import type { Reservation } from "./registry-answers.ts";

// The npm registry, as core reaches it through connect (the
// PackageRegistry adapter for npmjs): every package Grasp resolves is read
// here, its metadata; its advisories (npm-advisories.ts) and malware
// reports (osv.ts) beside it. The package builder fetches the tarballs of
// an approved lock itself (packages/builder), each checked against the
// lock's integrity, which comes from the metadata read here. What could go
// wrong, and what stops it:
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
//   (calls/json-members.ts), each version pared to what is passed on as it is
//   read and the rest let go of, so what it holds is about what it keeps
//   (`maxMetadataBytes`), never the answer whole. Every read shares one
//   budget of this isolate's memory (`metadataBudgetBytes`), past which
//   it is refused as busy.
// - Credentials. None is sent: the public registry needs none, and a
//   private registry would get its own adapter with credentials held here,
//   never in core, an agent or App code.
// - Package text. A README, description or script body is never passed
//   on; licence and ranges are bounded strings, data only.

const registry = new URL(npmRegistryOrigin);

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

/**
 * Text the registry gives for something short, cut to `max`: a copy, as
 * V8 keeps a slice as a view of the text it was cut from, all of it.
 */
const shortText = (max: number) =>
  z.string().transform((text) => structuredClone(text.slice(0, max)));

/** Ranges by name: every name an npm name, every range a short string. */
const rangesSchema = z
  .record(packageNameSchema, z.string().max(registryLimits.textLength))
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
  name: packageNameSchema,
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
  integrity: integritySchema.safeParse(entry.dist.integrity).data ?? null,
  license:
    entry.license === undefined || entry.license === "" ? null : entry.license,
  dependencies: entry.dependencies ?? {},
  optionalDependencies: entry.optionalDependencies ?? {},
  peerDependencies: entry.peerDependencies ?? {},
  optionalPeers: Object.entries(entry.peerDependenciesMeta ?? {})
    .filter(
      ([peer, meta]) =>
        meta.optional === true && packageNameSchema.safeParse(peer).success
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

/** The `registryLimits.versions` keys ranked highest by `rank` (newest first). */
const newestKeys = (
  keys: readonly string[],
  rank: (key: string) => number
): Set<string> =>
  new Set(
    keys
      .map((key) => ({ key, at: rank(key) }))
      .toSorted((a, b) => b.at - a.at)
      .slice(0, registryLimits.versions)
      .map(({ key }) => key)
  );

/**
 * The most characters of one version's metadata taken whole: a version
 * past it is left out. Next.js's longest is 10 KB, Storybook's 20, as
 * every version's README went to the package's own.
 */
const maxVersionChars = 512 * 1024;

/** What is taken of a package's metadata, each at most so many characters. */
const packumentMembers: Members = {
  whole: new Map([["name", 1024]]),
  each: new Map([
    ["dist-tags", 256],
    ["versions", maxVersionChars],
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
 * and as text, and the one version being taken (`maxVersionChars`, two
 * bytes a character at most), as text and parsed.
 */
export const metadataReadBytes = 4 * 1024 * 1024;

/**
 * The most one package's metadata keeps to pass on, as `versionBytes`
 * counts it: Next.js's 4,081 versions (32 MB sent) count about 14 MiB,
 * which V8 held in 7; TypeScript's 3,910 (16 MB) about 5, held in 3.
 * Past it, the package is too large.
 */
export const maxMetadataBytes = 24 * 1024 * 1024;

/**
 * About what a version kept holds in this isolate, at least: its text at
 * two bytes a character, and its objects. Measured in V8 on the metadata
 * of Next.js, TypeScript, Storybook and the AWS SDK, it counted 1.5 to 2
 * times what each held.
 */
const versionBytes = (version: NpmVersion): number =>
  2 * JSON.stringify(version).length + 256;

/** A publication time kept, its version's key and its time, as `versionBytes` counts. */
const timeEntryBytes = (key: string, at: string): number =>
  2 * (key.length + at.length) + 64;

/**
 * `name`'s metadata from `response`, within `reservation`: read as it
 * arrives (`JsonMembers`), each version pared to what is passed on as it
 * is read and the rest let go of, so what is held is what is kept, never
 * the answer, its text or what that would parse to. Versions are kept by
 * key as JSON.parse reads repeats, the last sent counting; one that can't
 * be read as npm's is counted and let go of, never held. With what it
 * kept, as `versionBytes` counted it (`kept`).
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
    if (kept > maxMetadataBytes) {
      log.warn("npm.too_large", { package: name });
      throw packageErrors.create("package.too_large", {
        limit: maxMetadataBytes,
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
    keep(versionBytes(version));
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
    keep(timeEntryBytes(member, at));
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
    return at === undefined ? -Number.MAX_VALUE : Date.parse(at);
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
 * `name`'s metadata, as kept (`cachedMetadata`), or else read and parsed
 * down to what is passed on, and kept.
 */
const readMetadata = async (name: string): Promise<NpmMetadata> => {
  const cached = await cachedMetadata(name);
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
    await cacheMetadata(metadata, kept, cacheSecondsOf(response));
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
  const name = packageErrors.parse("package.invalid", packageNameSchema, input);
  return await readMetadata(name);
};
