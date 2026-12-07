// An App's external links (spec 10.7.7, 32.3): which URL a page may ask
// the page to open through its App's `permission.links` declaration, decided
// the same way by core (app-link-route.ts), which alone decides, and by
// the SDK as a declaration is checked. Apart and with nothing imported
// but the private-host rule (private-hosts.ts), which imports nothing: the
// runtime in every page's frame carries the message types, and can't
// bring Zod along (app-links.ts has the schemas).
//
// A URL is opened only when its own origin, as the URL standard parses
// it, is exactly one the declaration lists. Never by reading the text:
//
// - Userinfo (`https://help.example.com@evil.test`) is refused outright,
//   whatever the origin it parses to.
// - Unicode host names are matched as the ASCII (punycode) origin the
//   parser gives them; a declaration lists only ASCII origins, so a
//   look-alike in another script matches none.
// - Ports and trailing dots are part of the origin: `:443` is the default
//   and drops out, any other port must be declared, and a trailing dot
//   is another origin, which no declaration can list.
// - Only `https:`. Whitespace, controls, backslashes and bidirectional
//   formatting are refused before parsing, rather than quietly removed or
//   rewritten by the parser, so the URL opened is the one asked for.
// - IP addresses, host names ending in a dot or holding an empty label,
//   and private-network hosts are refused whatever was declared
//   (`isPrivateHost`); only origins a declaration may list
//   (`originRefusal`) count, whatever a manifest says.
// - Nothing is fetched or followed: a redirect is the declared origin's own.

import { isIpLiteral, isPrivateHost } from "./private-hosts.ts";

/** Where core's link channel is: `<path>/<app>/<resource alias>/<check|open>`. */
export const appLinksPath = "/api/app-links";

/** The limits of a link, by what they bound. */
export const linkLimits = {
  /** The most UTF-16 code units of one URL. */
  urlLength: 2048,
} as const;

/** How a link was asked for: a click in the frame, or the host's dialog. */
export type LinkIntent = "activation" | "confirmation";

/** What a frame sends over its link port: one open, by its call number. */
export interface FrameLinkMessage {
  readonly type: "open";
  readonly call: number;
  readonly resource: string;
  readonly url: string;
}

/** A refusal, as the frame hears it: its code and message, nothing else. */
export interface LinkFailure {
  readonly code: string;
  readonly message: string;
}

/** What the page answers a frame's open with. */
export type PageLinkMessage =
  | { readonly type: "opened"; readonly call: number }
  | {
      readonly type: "failed";
      readonly call: number;
      readonly error: LinkFailure;
    };

/** Why a URL is no link to open. */
export type LinkRefusal =
  | "invalid"
  | "scheme"
  | "userinfo"
  | "host"
  | "ip_literal"
  | "private_network"
  | "origin";

/** A URL a declaration lets open, or why not. */
export type LinkTarget =
  | { readonly ok: true; readonly url: string; readonly origin: string }
  | { readonly ok: false; readonly reason: LinkRefusal };

/**
 * Characters a URL to open may not hold, though the parser would take it:
 * whitespace and controls it strips or rewrites, backslashes it reads as
 * slashes, and bidirectional or invisible formatting that shows the text
 * otherwise than it reads.
 */
const notInLink =
  // oxlint-disable-next-line no-control-regex -- controls are what it refuses
  /[\u0000-\u0020\u007F-\u009F\\\u00AD\u061C\u180E\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/u;

/** A URL's authority, as written after `https://`. */
const authorityPattern = /^https:\/\/(?<authority>[^/?#]+)/iu;

/**
 * An exact HTTPS origin a links declaration may list: `https://`, a host
 * name of lower-case labels (never an IP address, never a trailing dot or
 * an empty label) and an optional port, with nothing after it, as the URL
 * standard serializes it.
 */
const declarableOriginPattern =
  /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?::\d{1,5})?$/u;

/** The most UTF-16 code units of one declared origin. */
const originMaxLength = 253 + "https://".length + ":65535".length;

/**
 * Why `origin` may not be listed by a links declaration, or undefined when
 * it may: the SDK refuses a declaration listing one, and core opens no
 * link through one that slipped past (a manifest written otherwise).
 */
export const originRefusal = (
  origin: unknown
): "invalid" | "ip_literal" | "private_network" | undefined => {
  if (typeof origin !== "string" || origin.length > originMaxLength) {
    return "invalid";
  }
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return "invalid";
  }
  if (url.protocol !== "https:" || url.origin !== origin) {
    return "invalid";
  }
  if (isIpLiteral(url.hostname)) {
    return "ip_literal";
  }
  if (!declarableOriginPattern.test(origin)) {
    return "invalid";
  }
  return isPrivateHost(url.hostname) ? "private_network" : undefined;
};

/**
 * Whether `url` may be opened through a links declaration listing exactly
 * `origins` (each an exact HTTPS origin, as the SDK checked it), and the
 * URL to open and its origin when it may (see the header).
 */
export const linkTargetOf = (
  url: unknown,
  origins: readonly string[]
): LinkTarget => {
  if (
    typeof url !== "string" ||
    url.length === 0 ||
    url.length > linkLimits.urlLength ||
    notInLink.test(url) ||
    !url.isWellFormed()
  ) {
    return { ok: false, reason: "invalid" };
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, reason: "scheme" };
  }
  // Written out as `https://` and a host, never the forms the parser
  // repairs (`https:host`, `https:/host`): the authority is then the text
  // up to the path, and any `@` in it is userinfo, an empty one
  // (`https://:@host`) included, which the parser drops without a trace.
  const authority = authorityPattern.exec(url)?.groups?.authority;
  if (authority === undefined) {
    return { ok: false, reason: "invalid" };
  }
  if (
    parsed.username !== "" ||
    parsed.password !== "" ||
    authority.includes("@")
  ) {
    return { ok: false, reason: "userinfo" };
  }
  const host = parsed.hostname;
  if (host.endsWith(".") || host.split(".").includes("")) {
    return { ok: false, reason: "host" };
  }
  if (isIpLiteral(host)) {
    return { ok: false, reason: "ip_literal" };
  }
  if (isPrivateHost(host)) {
    return { ok: false, reason: "private_network" };
  }
  // Only origins a declaration may list count, whatever the manifest says.
  if (
    !origins.includes(parsed.origin) ||
    originRefusal(parsed.origin) !== undefined
  ) {
    return { ok: false, reason: "origin" };
  }
  return { ok: true, url: parsed.href, origin: parsed.origin };
};

/**
 * Whether Grasp may send an App's events to `url`, a company's webhook
 * (core's app-webhooks.ts, connect's webhooks.ts), and the URL to send to
 * when it may: any URL a link could open, under its own origin. So the
 * same rules hold: `https:` only, no userinfo, no IP address, no private
 * network name, nothing the parser would quietly rewrite.
 */
export const webhookTargetOf = (url: unknown): LinkTarget => {
  if (typeof url !== "string") {
    return { ok: false, reason: "invalid" };
  }
  let origin: string;
  try {
    ({ origin } = new URL(url));
  } catch {
    return { ok: false, reason: "invalid" };
  }
  return linkTargetOf(url, [origin]);
};
