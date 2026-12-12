import type { McpManifest } from "@grasp-os/runtime/connector";

// The logos of connectors an admin made from an MCP server's URL, from
// logo.dev by the company domain of the server's host. Grasp draws its
// own connectors' marks itself and Composio serves its toolkits'; a
// connector made from a URL had only its first letter. Connect alone asks
// logo.dev, with Grasp's secret key, and core serves the picture from the
// deployment's own origin (`ConnectApi.catalogLogo`, src/logos.ts), so no
// browser calls logo.dev and the page's policy stays shut to it.
//
// logo.dev's own rules decide the path (logo.dev/docs, December 2026):
// a server that hands logos on to its users gets each through logo.dev's
// API (`GET /v2/brands/logo`, a secret `sk_` key in a bearer header) and
// downloads it from the signed address the answer gives, on its image
// host, sending no key; fetching its CDN's image addresses (publishable
// `pk_` keys) from a server is not fair use. The API bills a domain once
// a day, however often it is asked, and nothing for one it doesn't know.
//
// What can go wrong, and what stops it:
// - A caller makes connect fetch an address of its choosing. Nothing a
//   caller sends names an address: core asks for a catalog entry by its
//   source and ID, and connect reads the connector's server URL from its
//   own database. Only that URL's host name, read by the URL parser, goes
//   to logo.dev, as a query parameter of its fixed endpoint; the picture
//   is downloaded only from logo.dev's image host over https, and no
//   redirect is followed (src/logos.ts).
// - A host that isn't a company's domain leaks or wastes a lookup: a
//   server inside the company's network names a host only that network
//   knows, and an IP address or a single-label name is no domain. None of
//   them is sent (`logoDomainOf`).
// - Someone runs up Grasp's logo.dev bill or fills connect's memory. Only
//   people signed in to the deployment may ask (core's
//   `catalogLogoResponse`), and only for connectors it holds, which only
//   its admins add: each domain is looked up once a day per isolate, which
//   is what logo.dev bills, and kept within the isolate's logo budget
//   (src/logos.ts).
// - What comes back is untrusted. The lookup's answer is read to a small
//   cap and checked for its shape. The picture is read to the logo cap and
//   served only as the type its own bytes say, and only as a raster image:
//   it is asked for as PNG, and an SVG, which can carry script, is never
//   served from here.
// - One domain's logo is served for another (cache poisoning). The cache
//   is keyed by the domain connect derived itself, holds only what
//   logo.dev answered for it, and is connect's own per isolate: each
//   client's connect is a Worker of its own.
// - The key leaks. It goes only to logo.dev's API, in a header; never to
//   the image host, never into a log, an error or the catalog. Logs carry
//   statuses alone, never the domain's signed download address.
// - logo.dev has no logo, isn't reachable, or the deployment has no key:
//   the entry has no logo (`CatalogEntry.logo` null without a key) or core
//   answers 404, and the page draws the connector as before.

/** Grasp's logo.dev secret key, or `undefined` while it is unset. */
export const logoDevKey = (env: Env): string | undefined =>
  env.LOGO_DEV_SECRET_KEY === undefined || env.LOGO_DEV_SECRET_KEY === ""
    ? undefined
    : env.LOGO_DEV_SECRET_KEY;

/**
 * An IPv4 address as the URL parser writes every form of one (hex, octal,
 * fewer parts): four decimal parts. An IPv6 address is in brackets.
 */
const ipv4Address = /^\d+\.\d+\.\d+\.\d+$/u;

/**
 * The domain logo.dev is asked for the logo of the server `mcp` names:
 * its URL's host name, which logo.dev reduces to the registrable domain
 * (`mcp.acme.com` is `acme.com`'s). None for a server inside the company's
 * network, one not on https, an IP address or a single-label name.
 */
export const logoDomainOf = (mcp: McpManifest): string | undefined => {
  if (mcp.network === "company") {
    return undefined;
  }
  const url = URL.parse(mcp.url);
  if (url === null || url.protocol !== "https:") {
    return undefined;
  }
  const host = url.hostname.endsWith(".")
    ? url.hostname.slice(0, -1)
    : url.hostname;
  return host.startsWith("[") || ipv4Address.test(host) || !host.includes(".")
    ? undefined
    : host;
};
