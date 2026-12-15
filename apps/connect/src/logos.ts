import {
  catalogLogoRequestSchema,
  connectErrors,
  urlConnectorIdSchema,
} from "@grasp-os/shared/connect";
import type { CatalogLogo, CatalogLogoType } from "@grasp-os/shared/connect";
import { errorFields, log } from "@grasp-os/shared/log";
import { decodeHTMLAttribute } from "entities/decode";
import { z } from "zod";

import { lastListedToolkits } from "./catalog.ts";
import { ComposioError, composioKey, readCappedBytes } from "./composio.ts";
import { manifestOf } from "./connector-providers.ts";
import { logoDevKey, logoDomainOf, publicDomainOf } from "./logo-dev.ts";

// Catalog entries' logos. The Integrations page shows each toolkit's logo
// from the deployment's own origin: core asks connect, and connect fetches
// it from Composio's logo host, so the browser never calls Composio (an
// external call outside connect, which would tell Composio who looks, and
// which the page's policy refuses anyway). A connector made from a URL
// has its logo from logo.dev, by its server's domain, the same way, else
// the icon that domain's website serves (src/logo-dev.ts says why each
// step is as it is).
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
// - A website's icon: only from that domain over https, at two fixed paths,
//   else where its homepage says it is, each through at most two redirects
//   that stay on the domain, and only as a raster image.
// - A logo that is no image, too big, or answered with an error is none:
//   the page draws the entry's first letter. That answer is kept as a logo
//   is. One that didn't come (no answer in time, a 5xx, a 429; logo.dev's
//   202, or its key refused) is asked again only once a cool-down has
//   passed, and only one request at a time asks for each logo: Grasp's
//   logo.dev key and its rate limit are shared by every deployment.

/** Largest logo connect serves, in bytes. */
export const maxLogoBytes = 256 * 1024;

/**
 * How long one request for a logo may take: logo.dev asks its clients to
 * wait at least 15 seconds.
 */
const logoTimeoutMs = 15_000;

/**
 * How long a load under way holds its logo: the longest it can take, a
 * lookup and a download. Should the request that began it end early, the
 * hold lapses on its own.
 */
const loadHoldMs = 2 * logoTimeoutMs;

/**
 * How long no request asks again for a logo that didn't come, unless its
 * host's `retry-after` says otherwise within {@link minCoolDownMs} and
 * {@link maxCoolDownMs}.
 */
const coolDownMs = 60_000;
const minCoolDownMs = 30_000;
const maxCoolDownMs = 5 * 60_000;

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
// domain logo.dev is asked for.
const logos = new Map<string, CachedLogo>();

// Until when each logo is not asked for again: one that didn't come
// (cooling), and one a request is loading now (held). A load under way
// is marked, never shared: its promise settles only in the request that
// began it, so a request awaiting it would wait forever once that one
// ended early (src/catalog.ts). A request that finds a logo held answers
// that it has none now, and the page draws the entry's first letter.
const cooling = new Map<string, number>();
const held = new Map<string, number>();

/** Forgets every logo kept, cooling or held, so the next is fetched afresh. */
export const forgetCatalogLogos = (): void => {
  logos.clear();
  cooling.clear();
  held.clear();
};

/** Drops the marks in `marks` that have lapsed by `now`. */
const dropLapsed = (marks: Map<string, number>, now: number): void => {
  for (const [each, until] of marks) {
    if (until <= now) {
      marks.delete(each);
    }
  }
};

const sizeOf = (cached: CachedLogo | undefined): number =>
  cached?.logo?.bytes.byteLength ?? 0;

/** Keeps `logo` under `source`, dropping expired logos, then the oldest. */
const keep = (source: string, logo: CatalogLogo | null, now: number): void => {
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
  // An ICO: an icon (type 1) of at least one image, and room for its
  // header (6 bytes) and that image's directory entry (16).
  if (
    startsWith(bytes, [0, 0, 1, 0]) &&
    (bytes[4] !== 0 || bytes[5] !== 0) &&
    bytes.byteLength >= 22
  ) {
    return "image/x-icon";
  }
  if (
    startsWith(bytes, ascii("RIFF")) &&
    startsWith(bytes.subarray(8), ascii("WEBP"))
  ) {
    return "image/webp";
  }
  return isSvg(bytes) ? "image/svg+xml" : undefined;
};

/**
 * A logo that didn't come: never kept, and asked again once its cool-down
 * has passed, `retryAfterMs` from now if its host said when.
 */
class LogoUnavailableError extends Error {
  readonly retryAfterMs: number | undefined;

  constructor(
    message: string,
    { cause, retryAfterMs }: { cause?: unknown; retryAfterMs?: number } = {}
  ) {
    super(message, { cause });
    this.name = "LogoUnavailableError";
    this.retryAfterMs = retryAfterMs;
  }
}

/** Whole seconds as RFC 9110's `delay-seconds` writes them. */
const delaySeconds = /^\d+$/u;

/**
 * How long `response` asks to wait from `now`, if it says: its
 * `retry-after` (RFC 9110: whole seconds, or an HTTP date), else its
 * `ratelimit-reset` (whole seconds), which logo.dev's API sends with a
 * 429 in place of one.
 */
const retryAfterMsOf = (
  response: Response,
  now: number
): number | undefined => {
  const retryAfter = response.headers.get("retry-after")?.trim();
  if (retryAfter !== undefined && delaySeconds.test(retryAfter)) {
    return Number(retryAfter) * 1000;
  }
  if (retryAfter !== undefined) {
    const at = Date.parse(retryAfter);
    if (!Number.isNaN(at)) {
      return at - now;
    }
  }
  const reset = response.headers.get("ratelimit-reset")?.trim();
  return reset !== undefined && delaySeconds.test(reset)
    ? Number(reset) * 1000
    : undefined;
};

/** The cool-down after `error`: its host's ask, within bounds. */
const coolDownOf = (error: LogoUnavailableError): number =>
  Math.min(
    maxCoolDownMs,
    Math.max(minCoolDownMs, error.retryAfterMs ?? coolDownMs)
  );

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
 * What the host of `source` answers when asked for an `accept`, a redirect
 * included. Throws {@link LogoUnavailableError} when it doesn't.
 */
const askFor = async (
  accept: "image/*" | "text/html",
  source: URL,
  signal: AbortSignal
): Promise<Response> => {
  let response: Response;
  try {
    response = await fetch(source, {
      headers: { accept },
      // A redirect could lead anywhere: never followed unchecked.
      redirect: "manual",
      signal,
    });
  } catch (error) {
    throw new LogoUnavailableError("The logo host didn't answer", {
      cause: error,
    });
  }
  log.info("catalog.logo_fetched", { status: response.status });
  return response;
};

/**
 * Whether `response` has what was asked for, its body left to read; that of
 * any other is cancelled. Throws {@link LogoUnavailableError} for one that
 * says only that it didn't come now.
 */
const isFound = async (response: Response, now: number): Promise<boolean> => {
  if (response.ok) {
    return true;
  }
  await cancelBody(response);
  if (isPassing(response.status)) {
    throw new LogoUnavailableError(
      `The logo host answered ${response.status}`,
      { retryAfterMs: retryAfterMsOf(response, now) }
    );
  }
  return false;
};

/**
 * The logo `response` carries, or `null` when it isn't one connect serves.
 * Throws {@link LogoUnavailableError} when it doesn't come.
 */
const logoIn = async (
  response: Response,
  now: number
): Promise<CatalogLogo | null> => {
  if (!(await isFound(response, now))) {
    return null;
  }
  let bytes: Uint8Array;
  try {
    bytes = await readCappedBytes(response, maxLogoBytes);
  } catch (error) {
    // Too big, or no bytes: refused. The answer breaking off: it didn't come.
    if (!(error instanceof ComposioError) || error.unanswered) {
      throw new LogoUnavailableError("The logo broke off", { cause: error });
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

/**
 * The logo at `source`, or `null` when what its host answers isn't one
 * connect serves: no redirect is followed. Throws
 * {@link LogoUnavailableError} when it doesn't come.
 */
const fetchLogo = async (
  source: URL,
  now: number
): Promise<CatalogLogo | null> =>
  await logoIn(
    await askFor("image/*", source, AbortSignal.timeout(logoTimeoutMs)),
    now
  );

/**
 * The logo kept as `id` while it is fresh, else `load`'s, then kept; none
 * while it cools after a load that didn't come, or another request is
 * loading it.
 */
const cachedLogo = async (
  id: string,
  now: number,
  load: () => Promise<CatalogLogo | null>
): Promise<CatalogLogo | null> => {
  const hit = logos.get(id);
  if (hit !== undefined && hit.expiresAt > now) {
    return hit.logo;
  }
  dropLapsed(cooling, now);
  dropLapsed(held, now);
  if (cooling.has(id) || held.has(id)) {
    return null;
  }
  held.set(id, now + loadHoldMs);
  try {
    const logo = await load();
    keep(id, logo, now);
    return logo;
  } catch (error) {
    if (error instanceof LogoUnavailableError) {
      cooling.set(id, now + coolDownOf(error));
    }
    throw error;
  } finally {
    held.delete(id);
  }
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

/** The path logo.dev's image host serves its signed logos under. */
const logoDevImagePath = "/assets/";

/**
 * Where logo.dev's answer says the logo is, as a PNG of
 * {@link logoDevSize}, if that is a logo on its image host over https: any
 * other address is none.
 */
const logoDevImageOf = (address: string): URL | undefined => {
  const url = URL.parse(address);
  if (
    url === null ||
    url.protocol !== "https:" ||
    url.host !== logoDevImageHost ||
    url.username !== "" ||
    url.password !== "" ||
    !url.pathname.startsWith(logoDevImagePath) ||
    url.pathname.length === logoDevImagePath.length
  ) {
    return undefined;
  }
  url.searchParams.set("size", logoDevSize);
  url.searchParams.set("format", "png");
  return url;
};

/**
 * The logo logo.dev has for `domain`, or `null` when it has none (404), it
 * refuses the domain (400), or what it answers isn't one connect serves.
 * Throws {@link LogoUnavailableError} when it doesn't come now: no answer
 * in time, a brand it is still indexing (202), the key refused or out of
 * credits (401, 402, 403), a 429, a 5xx or any other answer, each asked
 * again once its cool-down has passed.
 */
const logoDevLogo = async (
  key: string,
  domain: string,
  now: number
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
    throw new LogoUnavailableError("logo.dev didn't answer", { cause: error });
  }
  const { status } = response;
  log.info("catalog.logo_looked_up", { status });
  if (status !== 200) {
    await cancelBody(response);
    // No brand, or one without a logo; or no domain it takes: kept a day.
    if (status === 404 || status === 400) {
      return null;
    }
    if (status === 401 || status === 402 || status === 403) {
      // Grasp's key refused, or out of credits: for Grasp to act on.
      log.warn("catalog.logo_dev_refused", { status });
    }
    throw new LogoUnavailableError(`logo.dev answered ${status}`, {
      retryAfterMs: retryAfterMsOf(response, now),
    });
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: false,
    }).decode(await readCappedBytes(response, maxLookupBytes));
  } catch (error) {
    if (error instanceof ComposioError && error.unanswered) {
      throw new LogoUnavailableError("logo.dev's answer broke off", {
        cause: error,
      });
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
  const logo = await fetchLogo(image, now);
  if (logo?.contentType === "image/svg+xml") {
    // Asked for as a PNG: an SVG is no answer to that.
    log.warn("catalog.logo_refused", { reason: "not_a_raster_image" });
    return null;
  }
  return logo;
};

/** Where a website serves its icon unasked, the larger one first. */
const siteIconPaths = ["/apple-touch-icon.png", "/favicon.ico"] as const;

/**
 * How long a website may take over each thing asked of it, its redirects
 * and its bytes included. Four are asked at most (the two
 * {@link siteIconPaths}, its homepage and the icon that declares), which
 * together stay well within {@link loadHoldMs}.
 */
const siteTimeoutMs = 5000;

/** Most redirects followed for each, every one checked (`siteUrlOf`). */
const maxSiteRedirects = 2;

/** Most of a homepage read, in bytes: its icons are in its head. */
const maxPageBytes = 64 * 1024;

const redirectStatuses: ReadonlySet<number> = new Set([301, 302, 307, 308]);

/** The images a website's icon may be: raster ones alone. */
const siteIconTypes: ReadonlySet<CatalogLogoType> = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/x-icon",
]);

/**
 * The address `named` is, as the website of `domain` wrote it at `base`, if
 * connect may go there for that domain's icon: https on its default port,
 * without credentials, at a public host of that same registrable domain.
 */
const siteUrlOf = (
  named: string,
  base: URL,
  domain: string
): URL | undefined => {
  const url = URL.parse(named, base.href);
  return url !== null &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    publicDomainOf(url) === domain
    ? url
    : undefined;
};

/**
 * What the website of `domain` answers at `from`, and where it answered it,
 * after the redirects connect may follow: one it may not is the answer.
 */
const siteAnswer = async (
  accept: "image/*" | "text/html",
  from: URL,
  domain: string
): Promise<{ response: Response; at: URL }> => {
  const signal = AbortSignal.timeout(siteTimeoutMs);
  let at = from;
  let response = await askFor(accept, at, signal);
  for (let followed = 0; followed < maxSiteRedirects; followed += 1) {
    const location = redirectStatuses.has(response.status)
      ? response.headers.get("location")
      : null;
    const to = location === null ? undefined : siteUrlOf(location, at, domain);
    if (to === undefined) {
      break;
    }
    // oxlint-disable-next-line no-await-in-loop -- each redirect in turn
    await cancelBody(response);
    at = to;
    // oxlint-disable-next-line no-await-in-loop -- each redirect in turn
    response = await askFor(accept, at, signal);
  }
  return { response, at };
};

/**
 * The icon the website of `domain` serves at `from`, or `null` when what it
 * answers isn't one connect serves, a redirect connect doesn't follow
 * included. Throws {@link LogoUnavailableError} when it doesn't come.
 */
const siteIconAt = async (
  from: URL,
  domain: string,
  now: number
): Promise<CatalogLogo | null> => {
  const { response } = await siteAnswer("image/*", from, domain);
  const icon = await logoIn(response, now);
  if (icon !== null && !siteIconTypes.has(icon.contentType)) {
    log.warn("catalog.logo_refused", { reason: "not_a_raster_image" });
    return null;
  }
  return icon;
};

/**
 * The first `maxBytes` of `body`, which is cancelled once they are read. A
 * body that breaks off ends there, and `onBreak` is told why.
 */
const firstBytes = (
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
  onBreak: (error: unknown) => void
): ReadableStream<Uint8Array> => {
  const reader = body.getReader();
  let left = maxBytes;
  return new ReadableStream<Uint8Array>({
    pull: async (controller) => {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        const part = value.subarray(0, left);
        left -= part.byteLength;
        controller.enqueue(part);
        if (left === 0) {
          controller.close();
          await reader.cancel();
        }
      } catch (error) {
        if (left === 0) {
          // All it was to read was read: only the cancel failed.
          log.warn("catalog.logo_cancel_failed", errorFields(error));
          return;
        }
        onBreak(error);
        controller.close();
      }
    },
    cancel: async (reason) => {
      await reader.cancel(reason);
    },
  });
};

/** An icon a page declares: a `link` element's attributes, as it wrote them. */
interface DeclaredIcon {
  /** Whether it is the one for a phone's home screen, drawn large. */
  touch: boolean;
  href: string;
  sizes: string;
  type: string;
}

/** A space-separated attribute's words, in lower case. */
const wordsOf = (value: string): string[] =>
  value
    .toLowerCase()
    .split(/[\t\n\f\r ]+/u)
    .filter((word) => word !== "");

/**
 * Attribute `name` of `element`, its character references read (`&amp;`):
 * HTMLRewriter gives it as the page wrote it.
 */
const attributeOf = (element: Element, name: string): string =>
  decodeHTMLAttribute(element.getAttribute(name) ?? "").trim();

/**
 * The icons `page` declares in its head, within its first
 * {@link maxPageBytes}, and the address it says its own are relative to
 * (`base`), if any. Throws {@link LogoUnavailableError} when the page
 * breaks off before its head ends.
 */
const declaredIn = async (
  page: ReadableStream<Uint8Array>
): Promise<{ icons: DeclaredIcon[]; base: string | undefined }> => {
  const icons: DeclaredIcon[] = [];
  let base: string | undefined;
  const head: { ended: boolean; brokeOff?: { cause: unknown } } = {
    ended: false,
  };
  const reader = new HTMLRewriter()
    .on("head", {
      element: (element) => {
        element.onEndTag(() => {
          head.ended = true;
        });
      },
    })
    // A page may leave its head's tags out: its body ends it as well.
    .on("body", {
      element: () => {
        head.ended = true;
      },
    })
    .on("base[href]", {
      element: (element) => {
        if (!head.ended) {
          base ??= attributeOf(element, "href");
        }
      },
    })
    .on("link[rel][href]", {
      element: (element) => {
        const rel = wordsOf(attributeOf(element, "rel"));
        const touch = rel.includes("apple-touch-icon");
        const href = attributeOf(element, "href");
        if (!head.ended && href !== "" && (touch || rel.includes("icon"))) {
          icons.push({
            touch,
            href,
            sizes: attributeOf(element, "sizes"),
            type: attributeOf(element, "type").toLowerCase(),
          });
        }
      },
    })
    .transform(
      new Response(
        firstBytes(page, maxPageBytes, (cause) => {
          head.brokeOff = { cause };
        })
      )
    )
    .body?.getReader();
  try {
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- a stream is read in order
      const chunk = await reader?.read();
      if (chunk === undefined || chunk.done || head.ended) {
        break;
      }
    }
  } catch (error) {
    // Markup the parser won't take within its own memory limit.
    head.brokeOff = { cause: error };
  } finally {
    // Never in place of the error that ended the read.
    await reader?.cancel().catch((error: unknown) => {
      log.warn("catalog.logo_cancel_failed", errorFields(error));
    });
  }
  if (!head.ended && head.brokeOff !== undefined) {
    throw new LogoUnavailableError("The website's page broke off", {
      cause: head.brokeOff.cause,
    });
  }
  return { icons, base };
};

/** The widest size `sizes` names (`32x32 180x180`), or 0 when it names none. */
const widestOf = (sizes: string): number =>
  Math.max(
    0,
    ...wordsOf(sizes).map((size) =>
      /^\d+x\d+$/u.test(size) ? Number(size.split("x", 1)[0]) : 0
    )
  );

/** How well an icon at `url` suits a logo: an ICO least, a touch icon best. */
const suitsOf = ({ touch, type }: DeclaredIcon, url: URL): number => {
  if (touch) {
    return 2;
  }
  const ico =
    type === "image/x-icon" ||
    type === "image/vnd.microsoft.icon" ||
    url.pathname.toLowerCase().endsWith(".ico");
  return ico ? 0 : 1;
};

/**
 * Where the best of the `icons` a page at `base` declares is, of those
 * connect may ask the website of `domain` for (`siteUrlOf`, so never a
 * `data:` address) and would serve (never one it says is an SVG).
 */
const bestIconOf = (
  icons: readonly DeclaredIcon[],
  base: URL,
  domain: string
): URL | undefined =>
  icons
    .flatMap((icon) => {
      const url = siteUrlOf(icon.href, base, domain);
      return url === undefined ||
        icon.type === "image/svg+xml" ||
        url.pathname.toLowerCase().endsWith(".svg")
        ? []
        : [{ url, suits: suitsOf(icon, url), width: widestOf(icon.sizes) }];
    })
    .toSorted((a, b) => b.suits - a.suits || b.width - a.width)[0]?.url;

/** Whether `response` says it is an HTML page. */
const isHtml = (response: Response): boolean =>
  response.headers
    .get("content-type")
    ?.split(";", 1)[0]
    ?.trim()
    .toLowerCase() === "text/html";

/**
 * The icon the homepage of `domain` declares, or `null` when it declares
 * none connect may ask for, or that one isn't one it serves. Throws
 * {@link LogoUnavailableError} when the page or the icon doesn't come.
 */
const declaredSiteIcon = async (
  domain: string,
  now: number
): Promise<CatalogLogo | null> => {
  const { response, at } = await siteAnswer(
    "text/html",
    new URL(`https://${domain}/`),
    domain
  );
  if (!(await isFound(response, now))) {
    return null;
  }
  const page: ReadableStream<Uint8Array> | null = response.body;
  if (!isHtml(response) || page === null) {
    await cancelBody(response);
    return null;
  }
  const { icons, base } = await declaredIn(page);
  const icon = bestIconOf(
    icons,
    (base === undefined ? null : URL.parse(base, at.href)) ?? at,
    domain
  );
  return icon === undefined ? null : await siteIconAt(icon, domain, now);
};

/**
 * The icon the website of `domain` serves: at the paths websites serve one
 * at, else where its homepage says; or `null` when it has none connect
 * serves. Throws {@link LogoUnavailableError} when none came and one of
 * its places didn't answer now.
 */
const siteIcon = async (
  domain: string,
  now: number
): Promise<CatalogLogo | null> => {
  const places = [
    ...siteIconPaths.map(
      (path) => async () =>
        await siteIconAt(new URL(path, `https://${domain}`), domain, now)
    ),
    async () => await declaredSiteIcon(domain, now),
  ];
  let unavailable: LogoUnavailableError | undefined;
  for (const place of places) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- the next only without this one
      const icon = await place();
      if (icon !== null) {
        return icon;
      }
    } catch (error) {
      if (!(error instanceof LogoUnavailableError)) {
        throw error;
      }
      unavailable = error;
    }
  }
  if (unavailable !== undefined) {
    throw unavailable;
  }
  return null;
};

/**
 * The logo of the connector `id` names, by its server's domain: only for
 * one made from a URL (the release's own have the product's marks). It is
 * logo.dev's while connect has its key, else, or where logo.dev has none
 * now, the icon the domain's website serves. Each of the two is kept,
 * cooled and held on its own, so logo.dev's rules hold whatever the
 * website answers.
 */
const connectorLogo = async (
  env: Env,
  id: string,
  now: number
): Promise<CatalogLogo | null> => {
  if (!urlConnectorIdSchema.safeParse(id).success) {
    return null;
  }
  const manifest = await manifestOf(env.DB, id);
  const domain =
    manifest?.mcp === undefined ? undefined : logoDomainOf(manifest.mcp);
  if (domain === undefined) {
    return null;
  }
  const key = logoDevKey(env);
  if (key !== undefined) {
    const lookup = `logo.dev:${domain}`;
    if ((held.get(lookup) ?? 0) > now) {
      // Another request is asking logo.dev, and goes on to the website.
      return null;
    }
    try {
      const logo = await cachedLogo(
        lookup,
        now,
        async () => await logoDevLogo(key, domain, now)
      );
      if (logo !== null) {
        return logo;
      }
    } catch (error) {
      if (!(error instanceof LogoUnavailableError)) {
        throw error;
      }
      log.warn("catalog.logo_unavailable", errorFields(error));
    }
  }
  return await cachedLogo(
    `site:${domain}`,
    now,
    async () => await siteIcon(domain, now)
  );
};

/** The toolkit `id`'s logo, from Composio's logo host. */
const toolkitLogo = async (
  env: Env,
  id: string,
  now: number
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
        now,
        async () => await fetchLogo(logoSource, now)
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
  const now = Date.now();
  try {
    // A native entry has none: the page draws the product's own mark.
    if (source === "native") {
      return null;
    }
    return source === "composio"
      ? await toolkitLogo(env, id, now)
      : await connectorLogo(env, id, now);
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
