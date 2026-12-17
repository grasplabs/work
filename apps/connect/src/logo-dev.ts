import type { McpManifest } from "@grasp-os/runtime/connector";
import {
  carriesAddress,
  isIpLiteral,
  isMetadataHost,
  isPrivateHost,
} from "@grasp-os/shared/private-hosts";
import { parse } from "tldts";

// The logos of connectors served through an MCP server, the release's
// built-ins and those an admin made from a URL, from logo.dev by the company
// domain of the server's host, else the icon that domain's own website
// serves. The page draws a few brands' marks itself and asks for none of
// theirs (the web's brands.ts). Connect alone asks logo.dev, with Grasp's
// secret key, and core serves the picture from the deployment's own origin
// (`ConnectApi.catalogLogo`, src/logos.ts), so no browser calls logo.dev or
// the website, and the page's policy stays shut to both.
//
// logo.dev's own rules decide the path (logo.dev/docs, December 2026):
// a server that hands logos on to its users gets each through logo.dev's
// API (`GET /v2/brands/logo`, a secret `sk_` key in a bearer header) and
// downloads it from the signed address the answer gives, on its image
// host, sending no key; fetching its CDN's image addresses (publishable
// `pk_` keys) from a server is not fair use. The API bills a domain at
// most once a day however often it is asked: nothing for one it doesn't
// know (404) or is still indexing (202), but a brand it knows without a
// logo is billed though it answers 404. Clients wait at least 15 seconds
// for an answer, as logo.dev asks. logo.dev is in the United States and
// keeps its records of lookups.
//
// What can go wrong, and what stops it:
// - A caller makes connect fetch an address of its choosing. Nothing a
//   caller sends names an address: core asks for a catalog entry by its
//   source and ID, and connect reads the connector's server URL from the
//   release's manifest, for a built-in, or from its own database. A built-in
//   whose server is on a domain that isn't its brand's names the brand's
//   (`catalog.website`), which the release alone can: a connector made from
//   a URL has no `catalog`. It is held to the same rules. Only a domain
//   derived from that URL goes to logo.dev, as a query parameter of its
//   fixed endpoint; the picture is downloaded only from logo.dev's image
//   host over https, under its `/assets/` path, and no redirect is followed
//   (src/logos.ts).
// - A subdomain says more than whose server it is: `acme-mna.mcp.vendor.com`
//   names a tenant, a deal or an internal project, and logo.dev keeps what
//   it is asked. Only the registrable domain leaves (`vendor.com`), by the
//   Public Suffix List's ICANN section: never the host itself, its path or
//   its query (`logoDomainOf`). That domain is all of the deployment that
//   reaches logo.dev. A built-in's is public in the release: it names the
//   vendor alone, never a tenant, and nothing sent says whether the company
//   uses it.
// - The website's icon leads connect somewhere else (SSRF). Connect asks
//   only `https://<domain>`, the domain derived as for logo.dev and held to
//   the metadata rule itself too (`mcp.metadata.goog` is under a metadata
//   service's own name): for two fixed paths, then for its homepage, and
//   for one icon that page declares. It follows at most two redirects for
//   each, as a site's bare domain often leads to its `www`. A redirect and
//   a declared icon are the website's word, so each goes only to https on
//   its default port, without credentials, at a host of that same
//   registrable domain that passes the same rules (`publicDomainOf`): any
//   other is never asked, a CDN's included. A public name that DNS answers
//   with a private address can't be told here: the network connect's
//   requests go out on reaches public addresses only (src/mcp-discovery.ts).
// - The homepage is hostile, or huge. Only its first 64 KB are read, and no
//   further than its head; the runtime's own streaming HTML parser reads
//   them (`HTMLRewriter`), runs nothing and builds no tree. Nothing of the
//   page is kept, logged or shown: only its `link` and `base` elements are
//   looked at, for the address of one icon.
// - The website learns who looks. It is asked with nothing of the person
//   or the connector: no cookie, key, referrer or part of the server's URL
//   but the domain; and no more often than logo.dev is.
// - A host that names no company's public domain leaks or wastes a lookup:
//   a server inside the company's network, an IP address, a private-use or
//   single-label name (`.local`, `.internal`), a cloud metadata name, a
//   wildcard-DNS name carrying an address (`10.0.0.1.nip.io`), a malformed
//   name (an empty label) and one under no public suffix. None of them is
//   sent (`logoDomainOf`, with the shared private-host rules).
// - A connector hidden from someone is seen through its logo. Core serves a
//   logo only to people signed in, and a connector's only to those its
//   listing shows it to, as the catalog does (core's
//   `catalogLogoResponse`): anyone else gets 404, and no lookup is made.
// - Someone runs up Grasp's logo.dev bill or its rate limit, which every
//   deployment shares: one key, one pool. Only those people may ask, and
//   only for the release's built-ins, a fixed list, and the connectors the
//   deployment holds, which only its admins add. Each domain is looked up at
//   most once a day per isolate, and logo.dev bills it once a day across
//   them all; one lookup of it at a time, the others meanwhile answered with
//   no logo rather than a lookup of their own; and after a lookup that
//   didn't come (no answer in time, 202, 429, 5xx, or the key refused or out
//   of credits: 401, 402, 403) none for that domain until a cool-down
//   passes, as long as logo.dev's `retry-after` asks within bounds
//   (src/logos.ts). A 402 or a refused key is logged as a warning for Grasp
//   to act on.
// - What comes back is untrusted. The lookup's answer is read to a small
//   cap and checked for its shape. The picture is read to the logo cap and
//   served only as the type its own bytes say, and only as a raster image:
//   it is asked for as PNG, and an SVG, which can carry script, is never
//   served from here. A website's icon goes by the same rules: a PNG, JPEG,
//   WebP or ICO by its own bytes, or none, so never an SVG, nor the page
//   many sites answer any path with. The isolate keeps no more logo bytes
//   than its budget.
// - One domain's logo is served for another (cache poisoning). The cache
//   is keyed by the domain connect derived itself and by which of the two
//   it asked, holds only what that one answered for it, and is connect's
//   own per isolate: each client's connect is a Worker of its own.
// - The key leaks. It goes only to logo.dev's API, in a header; never to
//   the image host, never into a log, an error or the catalog. Logs carry
//   statuses and reasons alone, never the domain or the signed download
//   address.
// - logo.dev has no logo, isn't reachable, or the deployment has no key:
//   the website is asked for its icon. Where it has none either, core
//   answers 404, and the page draws the connector's first letter.

/** Grasp's logo.dev secret key, or `undefined` while it is unset. */
export const logoDevKey = (env: Env): string | undefined =>
  env.LOGO_DEV_SECRET_KEY === undefined || env.LOGO_DEV_SECRET_KEY === ""
    ? undefined
    : env.LOGO_DEV_SECRET_KEY;

/**
 * The registrable domain of `url`'s host by the Public Suffix List's ICANN
 * section. None for a URL not on https, an IP address, a private, metadata
 * or address-carrying name (`@grasp-os/shared/private-hosts`, one rule for
 * every host connect reaches), a malformed name (an empty label), one under
 * no public suffix, or one under a metadata service's own domain.
 */
export const publicDomainOf = (url: URL): string | undefined => {
  if (url.protocol !== "https:") {
    return undefined;
  }
  const host = url.hostname.endsWith(".")
    ? url.hostname.slice(0, -1)
    : url.hostname;
  if (
    host.split(".").includes("") ||
    isIpLiteral(host) ||
    isPrivateHost(host) ||
    isMetadataHost(host) ||
    carriesAddress(host)
  ) {
    return undefined;
  }
  const { domain, isIcann } = parse(host, {
    allowPrivateDomains: false,
    extractHostname: false,
  });
  return isIcann === true && domain !== null && !isMetadataHost(domain)
    ? domain
    : undefined;
};

/** What a connector's manifest says that its logo's domain comes from. */
interface LogoSource {
  mcp?: Pick<McpManifest, "url" | "network"> | undefined;
  catalog?: { website?: string | undefined } | undefined;
}

/**
 * The domain logo.dev is asked for the logo of the connector a manifest
 * describes, and whose website is asked for its icon: the website its
 * catalog entry names, which only a built-in's does, else the
 * registrable domain of its server's host by the Public Suffix List's ICANN
 * section (`acme-mna.mcp.vendor.com` is `vendor.com`), so no subdomain,
 * which may name a tenant or an internal project, leaves the deployment.
 * None for a connector without a server, one whose server is inside the
 * company's network, or a host without a public domain
 * ({@link publicDomainOf}).
 */
export const logoDomainOf = ({
  mcp,
  catalog,
}: LogoSource): string | undefined => {
  if (mcp === undefined || mcp.network === "company") {
    return undefined;
  }
  const url = URL.parse(
    catalog?.website === undefined ? mcp.url : `https://${catalog.website}`
  );
  return url === null ? undefined : publicDomainOf(url);
};
