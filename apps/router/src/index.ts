import { errorFields, log } from "@grasp-os/shared/log";
import {
  mailIngressHeaders,
  mailIngressPath,
} from "@grasp-os/shared/mail-ingress";
import { authRelayHost, stageNamed } from "@grasp-os/shared/names";
import {
  routerClientIpHeader,
  routerHostKey,
  routerSecretHeader,
} from "@grasp-os/shared/router";

import { sortMail } from "./mail-sorter.ts";
import { oauthRelay } from "./oauth-relay.ts";
import { limitRefusal } from "./rate-limits.ts";
import { relayPage } from "./relay-pages.ts";
import { isAppsHost, routeFor, toCore } from "./routes.ts";
import type { Route } from "./routes.ts";

/**
 * What the router itself answers `status` with at `host`, saying `text`.
 * On or under the Apps' domain, inert, as core answers there (core's
 * apps/pages/address-route.ts `atAppAddress`): should an App's frame be sent
 * to it, a document of an origin of none that runs nothing, which no page
 * frames and nothing sniffs into a script, and which tells no other site
 * where it was.
 */
const answerAt = (host: string, status: number, text: string): Response =>
  new Response(text, {
    status,
    headers: isAppsHost(host)
      ? {
          "content-security-policy":
            "sandbox; default-src 'none'; frame-ancestors 'none'",
          "x-content-type-options": "nosniff",
          "cross-origin-resource-policy": "same-origin",
          "referrer-policy": "no-referrer",
          "cache-control": "no-store",
        }
      : {},
  });

/**
 * Forwards each request on a client's hostname, or on the address of one
 * of its Apps, to that client's core (its user Worker through the dispatch
 * namespace: `toCore`), with the router secret so a core is reached
 * through the router alone.
 * Pass-through only: the method, path, query, headers and body go as they
 * came (but for Host, the router secret and the client-IP header),
 * WebSocket upgrades included, and core's response comes back as it
 * is, redirects included. Logs no headers, URLs or bodies.
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const host = routerHostKey(url.hostname);
    // The relay only on this router's own stage's host, and only when
    // STAGE names one exactly: never production's by default.
    const stage = stageNamed(env.STAGE);
    if (stage !== undefined && host === authRelayHost(stage)) {
      return await oauthRelay(request, url, env, stage);
    }
    // No client is `auth` (reservedClientIds): a map entry for such a
    // host, at any domain, is never forwarded to.
    if (host.startsWith("auth.") && !isAppsHost(host)) {
      if (stage === undefined) {
        log.error("router.relay_stage_unset", { host });
      }
      return relayPage(url, "notFound");
    }

    let route: Route | null;
    try {
      route = await routeFor(host, env);
    } catch (error) {
      log.error("router.route_failed", { host, ...errorFields(error) });
      return answerAt(host, 503, "Service unavailable");
    }
    if (route === null) {
      return answerAt(host, 404, "Not found");
    }

    // An App's address has none of Grasp's own paths, and no endpoint the
    // router limits: core answers there whatever it is asked
    // (apps/pages/address-route.ts), and nothing of Grasp's.
    if (!isAppsHost(host)) {
      // Mail reaches core only through `email` below, signed: never from
      // the public, whatever it sends.
      if (url.pathname === mailIngressPath) {
        return new Response("Not found", { status: 404 });
      }
      const limited = await limitRefusal(env, request, url, host);
      if (limited !== undefined) {
        return limited;
      }
    }

    // Any copy the caller sent is replaced (threat model RT3): the secret
    // comes only from the map entry for the hostname the request came to.
    // The client's IP comes only from Cloudflare's `cf-connecting-ip`, which
    // the edge sets itself. The client's Host goes too: the target's host
    // comes from the URL alone.
    const headers = new Headers(request.headers);
    headers.delete("host");
    headers.set(routerSecretHeader, route.secret);
    headers.delete(routerClientIpHeader);
    for (const name of mailIngressHeaders) {
      headers.delete(name);
    }
    const clientIp = request.headers.get("cf-connecting-ip");
    if (clientIp !== null) {
      headers.set(routerClientIpHeader, clientIp);
    }
    try {
      return await toCore(
        route,
        new Request(`https://${host}${url.pathname}${url.search}`, {
          method: request.method,
          headers,
          body: request.body,
          redirect: "manual",
        }),
        env
      );
    } catch (error) {
      // The error's kind only: its message or stack can name the client's
      // script, or carry the URL, and with it an OAuth callback's code and
      // state.
      log.error("router.forward_failed", {
        host,
        errorName: error instanceof Error ? error.name : typeof error,
      });
      return answerAt(host, 502, "Bad gateway");
    }
  },

  async email(message, env) {
    await sortMail(message, env);
  },
} satisfies ExportedHandler<Env>;
