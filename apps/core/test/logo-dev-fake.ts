/**
 * logo.dev as the connect Worker reaches it in core's tests: part of the
 * `connect-providers` Worker (test/connect-providers.ts), so the real
 * connect runs unchanged behind core. Its API answers a lookup made with
 * {@link logoDevTestKey} for {@link logoDevDomain} with a signed address on
 * its image host, and 404 for any other domain; its image host serves that
 * address's PNG. Imported by vite.config.ts (Node) and the tests (workerd),
 * so it only holds data. Beside it, the websites of the domains it has no
 * logo for: {@link siteIconDomain}'s, which serves a favicon alone, and any
 * other's here, which serves nothing.
 */

/** The logo.dev key connect has in core's tests. */
export const logoDevTestKey = "sk_test-core-logo-dev-key";

/** The one domain logo.dev has a logo for in core's tests. */
export const logoDevDomain = "vendor-logos.com";

/** Its logo, a one-pixel PNG, as base64. */
export const logoDevPng =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

/** A domain logo.dev has no logo for, whose website serves a favicon. */
export const siteIconDomain = "site-icon.com";

/** That favicon, an ICO's header and its one directory entry, as base64. */
export const siteIconIco = "AAABAAEAAAAAAAAAAAAAAAAAAAAAAA==";

/** A domain neither logo.dev nor its own website has a logo for. */
export const noLogoDomain = "unknown-vendor.com";

/** Where its image host serves it, as logo.dev's lookup names it. */
const signedPath = "/assets/signed-vendor-logos";

/** logo.dev's API and image host, as script for the `connect-providers` Worker. */
export const logoDevScript = `
const logoDev = (request, url) => {
  if (url.hostname === "api.logo.dev") {
    if (request.headers.get("authorization") !== ${JSON.stringify(`Bearer ${logoDevTestKey}`)}) {
      return Response.json({ msg: "Unauthorized" }, { status: 401 });
    }
    return url.pathname === "/v2/brands/logo" && url.searchParams.get("domain") === ${JSON.stringify(logoDevDomain)}
      ? Response.json({ data: { url: ${JSON.stringify(`https://img.logo.dev${signedPath}?signature=test`)} } })
      : Response.json({ error: { code: "not_found" } }, { status: 404 });
  }
  return url.pathname === ${JSON.stringify(signedPath)}
    ? new Response(Uint8Array.from(atob(${JSON.stringify(logoDevPng)}), (char) => char.codePointAt(0)), { headers: { "content-type": "image/png" } })
    : new Response("Not found", { status: 404 });
};
const iconSites = ${JSON.stringify([siteIconDomain, noLogoDomain])};
const iconSite = (url) =>
  url.href === ${JSON.stringify(`https://${siteIconDomain}/favicon.ico`)}
    ? new Response(Uint8Array.from(atob(${JSON.stringify(siteIconIco)}), (char) => char.codePointAt(0)))
    : new Response("<!doctype html>", { status: 404 });
`;
