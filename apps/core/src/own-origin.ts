import { signInConfig } from "./auth/config.ts";

/**
 * Whether `request` comes from the deployment's own pages. Browsers send
 * cookies with a WebSocket upgrade from any site and apply no CORS to it,
 * so without this check any page could open a signed-in connection in the
 * person's name (cross-site WebSocket hijacking, rpc.ts); the same goes for
 * a request a page of another site makes with the person's cookie. The
 * `Origin` a browser sends can't be forged by a page, so it must be exactly
 * the deployment's own origin from its config; a missing one is refused too.
 * The request's own URL is no guide: the router forwards it to core's
 * workers.dev address. Without sign-in config (local development) nobody can
 * have a session, and the page's own origin is accepted.
 */
export const isOwnOrigin = (request: Request, env: Env): boolean =>
  request.headers.get("Origin") ===
  (signInConfig(env)?.origin ?? new URL(request.url).origin);
