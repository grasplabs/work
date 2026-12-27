/**
 * The headers that keep a browser's hands off what the admin answers, on
 * every answer its Worker makes (src/server.ts): its pages, server
 * functions, MCP, refusals and failures alike, so a route added later is
 * covered too. The admin's own copy of the platform's pattern (core's
 * http/security-headers.ts), through the shared policy builder. The built
 * client files are served before the Worker and carry none of them: they
 * are the open-source app's own scripts and styles, which no policy
 * governs.
 *
 * Its Content Security Policy:
 * - Scripts only from this origin, and inline ones only with the nonce of
 *   the answer they came in (`scriptNonce`): TanStack Start stamps it on
 *   the ones it writes into the document (the router's state, the
 *   sidebar's head script), so an injected one runs nothing. This origin
 *   serves no code but the admin's own; its JSON answers (server
 *   functions, the MCP) aren't scripts, which `nosniff` holds a browser
 *   to.
 * - Stylesheets only from this origin, and inline styles: Damsko's parts
 *   set custom properties in `style` attributes. A style runs no code,
 *   and what injected CSS could fetch reaches only this origin.
 * - Images from this origin, or written into the page (`data:`): the
 *   admin shows none from elsewhere.
 * - Connections only to this origin: server functions, and the page's
 *   socket to `/live` (same-origin WebSockets count as `'self'`). A server
 *   function's call that Access sends to its sign-in, once a session ends,
 *   fails as it would without the policy: Access's page answers no
 *   cross-origin read.
 * - No workers, plugins, frames or `<base>`; no form posts elsewhere;
 *   never framed itself, so no site can lay the admin under its own page
 *   and steer staff's clicks. Signing in through Access is a top-level
 *   navigation, which the policy doesn't govern.
 */
import "@tanstack/react-start/server-only";
import { policy } from "@grasp-os/shared/content-security-policy";
import { randomToken } from "@grasp-os/shared/encoding";
import { strictTransportSecurity } from "@grasp-os/shared/http";

/** A nonce for one answer's inline scripts: never the same twice. */
export const scriptNonce = (): string => randomToken(16);

/** The admin's Content Security Policy, letting inline scripts with `nonce` run. */
const adminPolicy = (nonce: string): string =>
  policy({
    "default-src": "'self'",
    "script-src": `'self' 'nonce-${nonce}'`,
    "style-src": "'self' 'unsafe-inline'",
    "img-src": "'self' data:",
    // Staff review clips are fetched through Access and played from temporary blobs.
    "media-src": "'self' blob:",
    "connect-src": "'self'",
    "worker-src": "'none'",
    "object-src": "'none'",
    "base-uri": "'none'",
    "form-action": "'self'",
    "frame-src": "'none'",
    "frame-ancestors": "'none'",
  });

/**
 * `response` to a request for `url` with the admin's security headers, its
 * policy naming `nonce`. Never stored: everything the Worker answers is
 * dynamic (the built files never reach it), a page carries a nonce that
 * must not be served twice, and the rest is staff's alone. HSTS on https
 * only: browsers ignore it over http. A WebSocket upgrade (`/live`) is
 * passed on as it came: it can't be copied, and nothing a browser shows
 * is in it.
 */
export const withSecurityHeaders = (
  response: Response,
  url: URL,
  nonce: string
): Response => {
  if (response.webSocket) {
    return response;
  }
  const secured = new Response(response.body, response);
  secured.headers.set("cache-control", "no-store");
  secured.headers.set("content-security-policy", adminPolicy(nonce));
  secured.headers.set("x-content-type-options", "nosniff");
  secured.headers.set("referrer-policy", "strict-origin-when-cross-origin");
  // A page opened from another site keeps no handle on its opener, nor
  // that site on it.
  secured.headers.set("cross-origin-opener-policy", "same-origin");
  if (url.protocol === "https:") {
    secured.headers.set("strict-transport-security", strictTransportSecurity);
  }
  return secured;
};
