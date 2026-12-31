import { errorFields, log } from "@grasp-os/shared/log";
import { authRelayHost, clientDomain } from "@grasp-os/shared/names";
import type { Stage } from "@grasp-os/shared/names";
import {
  connectionsRelayPath,
  readRelayRequest,
  relayStateValid,
  relayTarget,
} from "@grasp-os/shared/oauth-relay";

import { answerFont, approvalFontAt } from "./microsoft-approval-fonts.ts";
import { answerApproval, isApprovalPath } from "./microsoft-approval.ts";
import { withinLimit } from "./rate-limits.ts";
import { relayHeaders, relayPage } from "./relay-pages.ts";
import { routeFor } from "./routes.ts";
import type { Route } from "./routes.ts";
import { answerBroker, brokerEndpointOf } from "./sign-in-broker.ts";
import type { SignInBroker } from "./sign-in-broker.ts";

/**
 * The sign-in broker (./sign-in-broker.ts) of `stage`: its clients are the
 * map's, each with the router secrets it may hold (the map entry's
 * generation's and, while a rotation reaches the map, the next one's), and it alone
 * holds Grasp's Google and Entra apps' secrets and its signing keys, read
 * from Secrets Store when a request needs them: an app's secret only for
 * the code exchange.
 */
const brokerOf = (env: Env, stage: Stage): SignInBroker => ({
  stage,
  routerSecretsOf: async (label) => {
    const route = await routeFor(`${label}.${clientDomain(stage)}`, env);
    return route === null ? null : [route.secret, route.nextSecret];
  },
  google: {
    clientId: env.GOOGLE_CLIENT_ID,
    clientSecret: async () => await env.GOOGLE_CLIENT_SECRET.get(),
  },
  entra: {
    clientId: env.ENTRA_CLIENT_ID,
    clientSecret: async () => await env.ENTRA_CLIENT_SECRET.get(),
  },
  signingKeys: async () => await env.RELAY_SIGNING_KEY.get(),
});

/**
 * The OAuth relay (@grasp-os/shared/oauth-relay), on this stage's relay
 * host: sends a browser a provider brought back from connecting an
 * account on to the client whose signed state it carries, at that client's
 * own callback, with the client's own state. Only a GET to its path, within the
 * sign-in limit for the caller's address, with a state that names a
 * client in the map and that client's MAC, no older than the relay
 * allows; anything else gets a plain page and goes nowhere. It reads
 * nothing of the code, forwards nothing to a core, and logs the client's
 * hostname alone. The sign-in broker's endpoints (`brokerEndpointOf`) are
 * on the same host, its browser-facing ones within the same limit, and so
 * is the Microsoft approval link (./microsoft-approval.ts); its fonts
 * (./microsoft-approval-fonts.ts) are too, outside the limit.
 */
export const oauthRelay = async (
  request: Request,
  url: URL,
  env: Env,
  stage: Stage
): Promise<Response> => {
  const relayHost = authRelayHost(stage);
  const brokered = brokerEndpointOf(url);
  // Deployments call these themselves, from Cloudflare's addresses: the
  // broker answers them without the browsers' limit.
  if (brokered?.kind === "token" || brokered?.kind === "jwks") {
    return await answerBroker(brokerOf(env, stage), request, url, brokered);
  }
  const isApproval = isApprovalPath(url);
  const font = approvalFontAt(url);
  if (
    brokered === undefined &&
    font === undefined &&
    !isApproval &&
    url.pathname !== connectionsRelayPath
  ) {
    return relayPage(url, "notFound");
  }
  if (request.method !== "GET") {
    return relayPage(url, "methodNotAllowed");
  }
  // The approval pages' fonts, up to four a page: fixed bytes of this
  // Worker, so outside the limit, whose room is for the pages themselves.
  if (font !== undefined) {
    return answerFont(url, font);
  }
  // Per address across clients, before anything is looked up: a flood of
  // guessed states costs no map reads.
  if (!(await withinLimit(env.AUTH_RATE_LIMIT, request, relayHost))) {
    log.warn("router.rate_limited", { host: relayHost });
    return relayPage(url, "rateLimited");
  }
  if (brokered !== undefined) {
    return await answerBroker(brokerOf(env, stage), request, url, brokered);
  }
  if (isApproval) {
    return await answerApproval(request, url, stage, {
      signIn: env.ENTRA_CLIENT_ID,
      suite: env.MICROSOFT_365_CLIENT_ID,
      directory: env.MICROSOFT_DIRECTORY_CLIENT_ID,
      documents: env.MICROSOFT_DOCUMENTS_CLIENT_ID,
    });
  }
  const relayed = readRelayRequest(url, stage);
  if (relayed === null) {
    log.info("router.relay_refused", { reason: "malformed" });
    return relayPage(url, "invalid");
  }
  let route: Route | null;
  try {
    route = await routeFor(relayed.host, env);
  } catch (error) {
    log.error("router.route_failed", {
      host: relayed.host,
      ...errorFields(error),
    });
    return relayPage(url, "unavailable");
  }
  // Unknown, or offboarded: offboarding takes the hostname out of the map.
  if (route === null) {
    log.info("router.relay_refused", {
      host: relayed.host,
      reason: "unknown_client",
    });
    return relayPage(url, "unknownClient");
  }
  if (
    !(await relayStateValid(route.secret, relayed)) &&
    !(await relayStateValid(route.nextSecret, relayed))
  ) {
    log.warn("router.relay_refused", {
      host: relayed.host,
      reason: "bad_state",
    });
    return relayPage(url, "invalid");
  }
  const headers = relayHeaders(url);
  headers.set("location", relayTarget(url, relayed));
  log.info("router.relay_forwarded", { host: relayed.host });
  return new Response(null, { status: 302, headers });
};
