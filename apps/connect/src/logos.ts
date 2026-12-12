import {
  catalogLogoRequestSchema,
  connectErrors,
  urlConnectorIdSchema,
} from "@grasp-os/shared/connect";
import type { CatalogLogo, CatalogLogoType } from "@grasp-os/shared/connect";
import { errorFields, log } from "@grasp-os/shared/log";
import { z } from "zod";

import { lastListedToolkits } from "./catalog.ts";
import { ComposioError, composioKey, readCappedBytes } from "./composio.ts";
import { manifestOf } from "./connector-providers.ts";
import { logoDevKey, logoDomainOf } from "./logo-dev.ts";

// Catalog entries' logos. The Integrations page shows each toolkit's logo
// from the deployment's own origin: core asks connect, and connect fetches
// it from Composio's logo host, so the browser never calls Composio (an
// external call outside connect, which would tell Composio who looks, and
// which the page's policy refuses anyway). A connector made from a URL
// has its logo from logo.dev, by its server's domain, the same way
// (src/logo-dev.ts says why each step is as it is).
//
// Each safeguard, and why:
// - Only the address Composio's toolkit list gives, and only on its logo
//   host over https (`composioLogoHost`, src/catalog.ts): a toolkit's
//   logo is fetched for a toolkit the catalog lists, never for a URL a
//   caller names. No key goes with it, and a redirect is never followed.
// - What comes back is untrusted. It is read up to `maxLogoBytes` as it
//   arrives, and served only if its bytes are one of `catalogLogoTypes`,
//   as the bytes themselves say: Composio's `content-type` isn't relied on,
//   and the type core sends is ours. An SVG can carry script, so core
//   serves logos under a policy that runs none (security-headers.ts).
// - logo.dev's: only through its API, for the domain of a connector the
//   deployment holds, with Grasp's secret key, and downloaded only from
//   logo.dev's image host over https, with no key and no redirect.
// - A logo that is no image, too big, or answered with an error is none:
//   the page draws the entry's first letter. That answer is kept as a logo
//   is; one that didn't come (no answer in time, a 5xx, a 429) is asked
//   again next time.

/** Largest logo connect serves, in bytes. */
export const maxLogoBytes = 256 * 1024;

/** How long one request for a logo may take. */
const logoTimeoutMs = 10_000;

/**
 * How long a logo is kept: toolkits rarely change theirs, and logo.dev
 * bills a domain once a day however often it is asked.
 */
const logoTtlMs = 24 * 60 * 60 * 1000;

/** Most logo bytes kept per isolate: a few hundred logos. */
const maxCachedBytes = 8 * 1024 * 1024;

/** A logo connect fetched, or `null` for one it refused. */
interface CachedLogo {
  expiresAt: number;
  logo: CatalogLogo | null;
}

// Per isolate, by the logo's address (no key goes with it), or by the
// domain logo.dev is asked for. A load under way is never kept for another
// request, as the catalog's isn't (src/catalog.ts).
const logos = new Map<string, CachedLogo>();

/** Forgets every logo kept, so the next is fetched afresh. */
export const forgetCatalogLogos = (): void => {
  logos.clear();
};

const sizeOf = (cached: CachedLogo | undefined): number =>
  cached?.logo?.bytes.byteLength ?? 0;

/** Keeps `logo` under `source`, dropping expired logos, then the oldest. */
const keep = (source: string, logo: CatalogLogo | null): void => {
  const now = Date.now();
  for (const [each, { expiresAt }] of logos) {
    if (expiresAt <= now) {
      logos.delete(each);
    }
  }
  logos.delete(source);
  const kept = { expiresAt: now + logoTtlMs, logo };
  let bytes = sizeOf(kept);
  for (const each of logos.values()) {
    bytes += sizeOf(each);
  }
  for (const [oldest, each] of logos) {
    if (bytes <= maxCachedBytes) {
      break;
    }
    logos.delete(oldest);
    bytes -= sizeOf(each);
  }
  logos.set(source, kept);
};

const startsWith = (bytes: Uint8Array, prefix: readonly number[]): boolean =>
  prefix.every((byte, index) => bytes[index] === byte);

/** The bytes of ASCII `text`. */
const ascii = (text: string): number[] => [...new TextEncoder().encode(text)];

/**
 * What may come before an SVG's root element, each by how it starts and
 * ends: an XML declaration, comments, a doctype.
 */
const svgPrologue = [
  ["<?xml", "?>"],
  ["<!--", "-->"],
  ["<!DOCTYPE", ">"],
] as const;

const svgRoot = /^<svg[\s>]/u;

/** The part of an SVG's prologue `text` has at `at`, if any. */
const prologuePartAt = (
  text: string,
  at: number
): (typeof svgPrologue)[number] | undefined =>
  svgPrologue.find(([start]) => text.startsWith(start, at));

/**
 * Whether `bytes` are an SVG document: UTF-8 (the decoder drops a
 * byte-order mark) whose root element is `svg`. Read part by part, not by
 * one pattern, so a crafted prologue costs no more than its length.
 */
const isSvg = (bytes: Uint8Array): boolean => {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
      bytes
    );
  } catch {
    return false;
  }
  let at = 0;
  for (;;) {
    while (at < text.length && /\s/u.test(text.charAt(at))) {
      at += 1;
    }
    const part = prologuePartAt(text, at);
    if (part === undefined) {
      return svgRoot.test(text.slice(at, at + 5));
    }
    const [start, end] = part;
    const ends = text.indexOf(end, at + start.length);
    if (ends === -1) {
      return false;
    }
    at = ends + end.length;
  }
};

/** The image type `bytes` are, as their own signature says, if one we serve. */
export const logoTypeOf = (bytes: Uint8Array): CatalogLogoType | undefined => {
  if (startsWith(bytes, [0x89, ...ascii("PNG\r\n\u001A\n")])) {
    return "image/png";
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    return "image/jpeg";
  }
  if (
    startsWith(bytes, ascii("GIF87a")) ||
    startsWith(bytes, ascii("GIF89a"))
  ) {
    return "image/gif";
  }
  if (
    startsWith(bytes, ascii("RIFF")) &&
    startsWith(bytes.subarray(8), ascii("WEBP"))
  ) {
    return "image/webp";
  }
  return isSvg(bytes) ? "image/svg+xml" : undefined;
};

/** A logo that didn't come: asked again next time, never kept. */
class LogoUnavailableError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = "LogoUnavailableError";
  }
}

/** Statuses that say nothing of the logo, only that it didn't come now. */
const isPassing = (status: number): boolean => status === 429 || status >= 500;

/**
 * Cancels the body of an answer connect doesn't read: never in place of
 * the answer it gave.
 */
const cancelBody = async (response: Response): Promise<void> => {
  await response.body?.cancel().catch((error: unknown) => {
    log.warn("catalog.logo_cancel_failed", errorFields(error));
  });
};

/**
 * The logo at `source`, or `null` when what its host answers isn't one
 * connect serves. Throws {@link LogoUnavailableError} when it doesn't come.
 */
const fetchLogo = async (source: URL): Promise<CatalogLogo | null> => {
  let response: Response;
  try {
    response = await fetch(source, {
      headers: { accept: "image/*" },
      // A redirect could lead anywhere: never follow.
      redirect: "manual",
      signal: AbortSignal.timeout(logoTimeoutMs),
    });
  } catch (error) {
    throw new LogoUnavailableError("The logo host didn't answer", error);
  }
  log.info("catalog.logo_fetched", { status: response.status });
  if (!response.ok) {
    await cancelBody(response);
    if (isPassing(response.status)) {
      throw new LogoUnavailableError(
        `The logo host answered ${response.status}`
      );
    }
    return null;
  }
  let bytes: Uint8Array;
  try {
    bytes = await readCappedBytes(response, maxLogoBytes);
  } catch (error) {
    // Too big, or no bytes: refused. The answer breaking off: it didn't come.
    if (!(error instanceof ComposioError) || error.unanswered) {
      throw new LogoUnavailableError("The logo broke off", error);
    }
    log.warn("catalog.logo_refused", errorFields(error));
    return null;
  }
  const contentType = logoTypeOf(bytes);
  if (contentType === undefined) {
    log.warn("catalog.logo_refused", { reason: "not_an_image" });
    return null;
  }
  return { contentType, bytes };
};

/** The logo kept as `id` while it is fresh, else `load`'s, then kept. */
const cachedLogo = async (
  id: string,
  load: () => Promise<CatalogLogo | null>
): Promise<CatalogLogo | null> => {
  const hit = logos.get(id);
  if (hit !== undefined && hit.expiresAt > Date.now()) {
    return hit.logo;
  }
  const logo = await load();
  keep(id, logo);
  return logo;
};

/** logo.dev's API for a brand's logo, the only address the key goes to. */
const logoDevLookup = "https://api.logo.dev/v2/brands/logo";

/** The only host connect downloads logo.dev's logos from. */
const logoDevImageHost = "img.logo.dev";

/**
 * The side of the square logo.dev draws a logo on, in pixels: crisp on a
 * high-density screen at the largest tile the page draws.
 */
const logoDevSize = "256";

/** Largest answer of logo.dev's lookup read: a few small fields. */
const maxLookupBytes = 64 * 1024;

const logoDevAnswerSchema = z.object({
  data: z.object({ url: z.string() }),
});

/**
 * Where logo.dev's answer says the logo is, as a PNG of
 * {@link logoDevSize}, if that is on its image host over https: any other
 * address is none.
 */
const logoDevImageOf = (address: string): URL | undefined => {
  const url = URL.parse(address);
  if (
    url === null ||
    url.protocol !== "https:" ||
    url.host !== logoDevImageHost ||
    url.username !== "" ||
    url.password !== ""
  ) {
    return undefined;
  }
  url.searchParams.set("size", logoDevSize);
  url.searchParams.set("format", "png");
  return url;
};

/**
 * The logo logo.dev has for `domain`, or `null` when it has none, or what
 * it answers isn't one connect serves. Throws {@link LogoUnavailableError}
 * when it doesn't come now: no answer in time, a 5xx, a 429, or a brand
 * it is still indexing (202), each asked again next time.
 */
const logoDevLogo = async (
  key: string,
  domain: string
): Promise<CatalogLogo | null> => {
  const lookup = new URL(logoDevLookup);
  lookup.searchParams.set("domain", domain);
  let response: Response;
  try {
    response = await fetch(lookup, {
      headers: { accept: "application/json", authorization: `Bearer ${key}` },
      redirect: "manual",
      signal: AbortSignal.timeout(logoTimeoutMs),
    });
  } catch (error) {
    throw new LogoUnavailableError("logo.dev didn't answer", error);
  }
  log.info("catalog.logo_looked_up", { status: response.status });
  if (response.status === 202 || isPassing(response.status)) {
    await cancelBody(response);
    throw new LogoUnavailableError(`logo.dev answered ${response.status}`);
  }
  if (response.status !== 200) {
    // 404: no brand, or one without a logo. Anything else: refused.
    await cancelBody(response);
    return null;
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: false,
    }).decode(await readCappedBytes(response, maxLookupBytes));
  } catch (error) {
    if (error instanceof ComposioError && error.unanswered) {
      throw new LogoUnavailableError("logo.dev's answer broke off", error);
    }
    log.warn("catalog.logo_refused", { reason: "lookup_unreadable" });
    return null;
  }
  let answer: unknown;
  try {
    answer = JSON.parse(text);
  } catch {
    answer = undefined;
  }
  const parsed = logoDevAnswerSchema.safeParse(answer);
  const image = parsed.success
    ? logoDevImageOf(parsed.data.data.url)
    : undefined;
  if (image === undefined) {
    log.warn("catalog.logo_refused", { reason: "lookup_unreadable" });
    return null;
  }
  const logo = await fetchLogo(image);
  if (logo?.contentType === "image/svg+xml") {
    // Asked for as a PNG: an SVG is no answer to that.
    log.warn("catalog.logo_refused", { reason: "not_a_raster_image" });
    return null;
  }
  return logo;
};

/**
 * The logo of the connector `id` names, from logo.dev by its server's
 * domain: only for one made from a URL (the release's own have the
 * product's marks), and only while connect has logo.dev's key.
 */
const connectorLogo = async (
  env: Env,
  id: string
): Promise<CatalogLogo | null> => {
  const key = logoDevKey(env);
  if (key === undefined || !urlConnectorIdSchema.safeParse(id).success) {
    return null;
  }
  const manifest = await manifestOf(env.DB, id);
  const domain =
    manifest?.mcp === undefined ? undefined : logoDomainOf(manifest.mcp);
  if (domain === undefined) {
    return null;
  }
  return await cachedLogo(
    `logo.dev:${domain}`,
    async () => await logoDevLogo(key, domain)
  );
};

/** The toolkit `id`'s logo, from Composio's logo host. */
const toolkitLogo = async (
  env: Env,
  id: string
): Promise<CatalogLogo | null> => {
  const key = composioKey(env);
  // Without a key, Composio's toolkits aren't in the catalog at all.
  if (key === undefined) {
    return null;
  }
  const listed = await lastListedToolkits(key);
  const logoSource = listed.find(({ entry }) => entry.id === id)?.logoSource;
  return logoSource === undefined
    ? null
    : await cachedLogo(
        logoSource.href,
        async () => await fetchLogo(logoSource)
      );
};

/** One entry's logo, as `ConnectApi.catalogLogo` describes it. */
export const catalogLogo = async (
  env: Env,
  request: unknown
): Promise<CatalogLogo | null> => {
  const parsed = catalogLogoRequestSchema.safeParse(request);
  if (!parsed.success) {
    throw connectErrors.create("connect.invalid");
  }
  const { source, id } = parsed.data;
  try {
    // A native entry has none: the page draws the product's own mark.
    if (source === "native") {
      return null;
    }
    return source === "composio"
      ? await toolkitLogo(env, id)
      : await connectorLogo(env, id);
  } catch (error) {
    if (!(
      error instanceof ComposioError || error instanceof LogoUnavailableError
    )) {
      throw error;
    }
    log.warn("catalog.logo_unavailable", errorFields(error));
    return null;
  }
};
