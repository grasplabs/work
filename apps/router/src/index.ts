import { clientOfAppLabel } from "@grasp-os/shared/app-addresses";
import { channelsApiPath } from "@grasp-os/shared/channels";
import { requestErrors } from "@grasp-os/shared/errors";
import type { ErrorPayload } from "@grasp-os/shared/errors";
import { eventSourcePath } from "@grasp-os/shared/event-source-path";
import {
  readAtMost,
  requestIdHeader,
  strictTransportSecurity,
} from "@grasp-os/shared/http";
import {
  inboundRecipientOf,
  teammateRecipientOf,
} from "@grasp-os/shared/inbound-mail";
import { interviewHearPath } from "@grasp-os/shared/interview-hear";
import { interviewLeavePath } from "@grasp-os/shared/interview-leave";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  mailIngressHeaders,
  mailIngressMaxBytes,
  mailIngressPath,
  mailIngressRequest,
  mailRejectedStatus,
} from "@grasp-os/shared/mail-ingress";
import {
  appsDomain,
  authRelayHost,
  clientDomain,
  inboundMailDomain,
  stageNamed,
  stageOfHost,
  stages,
  teammateMailDomainForStage,
} from "@grasp-os/shared/names";
import type { Stage } from "@grasp-os/shared/names";
import {
  connectionsRelayPath,
  readRelayRequest,
  relayStateValid,
  relayTarget,
} from "@grasp-os/shared/oauth-relay";
import {
  deriveRouterSecret,
  reservedClientIds,
  routerHostKey,
  routerClientIpHeader,
  routerHostSchema,
  routerSecretHeader,
} from "@grasp-os/shared/router";
import { speechPath, transcriptionPath } from "@grasp-os/shared/voice";

import { clientAddress } from "./client-address.ts";
import { answerFont, approvalFontAt } from "./microsoft-approval-fonts.ts";
import { answerApproval, isApprovalPath } from "./microsoft-approval.ts";
import { limitPeriodS, relayHeaders, relayPage } from "./relay-pages.ts";
import { routeCache } from "./route-cache.ts";
import { answerBroker, brokerEndpointOf } from "./sign-in-broker.ts";
import type { SignInBroker } from "./sign-in-broker.ts";

/** Where one hostname goes: its core's script, and the secret it expects. */
interface Route {
  script: string;
  secret: string;
  /**
   * The next generation's secret. A rotation gives core the new secret,
   * keeping the old one as its previous, before the map takes the new
   * generation, and a router sees that only once this cache and KV's
   * propagation catch up: until then core already signs in to the
   * sign-in broker with the next one (`brokerOf`).
   */
  nextSecret: string;
}

/**
 * How long this isolate trusts what it read from the hostname map (and
 * Secrets Store), found or not. A new or changed host, or a raised
 * generation, takes effect within this cache plus KV's propagation (about
 * 60 s), so while rotating, core must accept the previous secret for at
 * least 2 minutes.
 */
const routeCacheMs = 30_000;

/** Hostnames remembered per isolate. */
const maxCachedHosts = 1000;

const routes = routeCache<Route | null>(maxCachedHosts, routeCacheMs);

/**
 * Reads a host's entry from the map and derives its secret. An entry that
 * doesn't parse (no script, a script that isn't a script's name, or
 * anything more) routes nowhere. Throws when the router key can't be read,
 * so nothing is forwarded (and nothing cached) without the right secret.
 */
const loadRoute = async (host: string, env: Env): Promise<Route | null> => {
  const stored = await env.HOSTS.get(host, "json");
  if (stored === null) {
    return null;
  }
  const parsed = routerHostSchema.safeParse(stored);
  if (!parsed.success) {
    log.error("router.host_refused", { host });
    return null;
  }
  const { clientId, script, generation } = parsed.data;
  const routerKey = await env.ROUTER_KEY.get();
  return {
    script,
    secret: await deriveRouterSecret(routerKey, clientId, generation),
    nextSecret: await deriveRouterSecret(routerKey, clientId, generation + 1),
  };
};

/**
 * The host whose map entry routes `host`: itself, or for an App's address
 * (`<key>-<client id>.<apps domain>`, @grasp-os/shared/app-addresses) its
 * client's own host, `<client id>.<client domain>`, so an App's address
 * reaches exactly its client's core, and goes with the client's entry
 * when the client is offboarded. Undefined, and never looked up, for the
 * Apps' domain itself, a host below it that is no App's, or one naming a
 * reserved client (`reservedClientIds`).
 */
const mappedHostOf = (host: string, stage: Stage): string | undefined => {
  const domain = appsDomain(stage);
  if (host === domain) {
    return undefined;
  }
  const apps = `.${domain}`;
  if (!host.endsWith(apps)) {
    return host;
  }
  const client = clientOfAppLabel(host.slice(0, -apps.length));
  return client === undefined || reservedClientIds.has(client)
    ? undefined
    : `${client}.${clientDomain(stage)}`;
};

/** Whether `host` is on or under either stage's Apps' domain. */
const isAppsHost = (host: string): boolean =>
  stages.some((stage) => {
    const domain = appsDomain(stage);
    return host === domain || host.endsWith(`.${domain}`);
  });

/**
 * What the router itself answers `status` with at `host`, saying `text`.
 * On or under the Apps' domain, inert, as core answers there (core's
 * app-hosts.ts `atAppAddress`): should an App's frame be sent to it, a
 * document of an origin of none that runs nothing, which no page frames
 * and nothing sniffs into a script, and which tells no other site where
 * it was.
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
 * The route of `host`, or null for none: its own entry in the map, or
 * for an App's address its client's (`mappedHostOf`). A host of the other
 * stage is never this router's, whatever its map holds: staging's clients
 * are below production's domain (@grasp-os/shared/names, `stageOfHost`). A
 * router whose STAGE names neither stage routes nothing: it never takes
 * itself for production's.
 */
const routeFor = async (host: string, env: Env): Promise<Route | null> => {
  const stage = stageNamed(env.STAGE);
  const mapped =
    stage === undefined || stageOfHost(host) !== stage
      ? undefined
      : mappedHostOf(host, stage);
  if (mapped === undefined) {
    return null;
  }
  const cached = routes.get(mapped, Date.now());
  if (cached !== undefined) {
    return cached.value;
  }
  const route = await loadRoute(mapped, env);
  routes.set(mapped, route, Date.now());
  return route;
};

/** A client id as its hostname's one label: a lowercase DNS label. */
const clientLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;

/**
 * The host of the client whose inbox `to` is for in `stage`: an address
 * at the stage's inbound mail domain whose inbox's local part
 * (@grasp-os/shared/inbound-mail: before any `+`, in lower case) is a
 * client id, `<id>.<clientDomain>`, which the hostname map is then asked
 * for. Undefined for any other domain, a local part that is no client's
 * label, or a reserved one (`reservedClientIds`), which no client is, so
 * no mail reaches the admin's, the auth relay's or another platform host
 * whatever the map holds; and for a router whose STAGE names no stage.
 * Only the recipient is read, and only its inbox chooses the client.
 */
const clientHostOfMail = (
  to: string,
  stage: Stage | undefined
): string | undefined => {
  if (stage === undefined) {
    return undefined;
  }
  const teammate = teammateRecipientOf(to, teammateMailDomainForStage(stage));
  if (teammate !== undefined) {
    return clientLabel.test(teammate.organization) &&
      !reservedClientIds.has(teammate.organization)
      ? `${teammate.organization}.${clientDomain(stage)}`
      : undefined;
  }
  const recipient = inboundRecipientOf(to);
  if (recipient === undefined) {
    return undefined;
  }
  const at = recipient.inbox.lastIndexOf("@");
  const id = recipient.inbox.slice(0, at);
  return recipient.inbox.slice(at + 1) === inboundMailDomain(stage) &&
    clientLabel.test(id) &&
    !reservedClientIds.has(id)
    ? `${id}.${clientDomain(stage)}`
    : undefined;
};

/**
 * Sends `request` to `route`'s core and answers what core answers: into its
 * user Worker through the dispatch namespace (`DISPATCHER`), never over the
 * internet, and to that one core alone: a script the namespace doesn't
 * have throws, and nothing is tried in its place (GRA-283). The request
 * names the client's hostname, so its core sees the address it was asked
 * at.
 */
const toCore = async (
  route: Route,
  request: Request,
  env: Env
): Promise<Response> => await env.DISPATCHER.get(route.script).fetch(request);

/** The most of core's reason for a bounce the sender is told. */
const maxBounceReason = 500;

/**
 * The reason the sender reads for a message core bounced: core's own, as
 * its answer gives it, or a plain one when that isn't a short string.
 */
const bounceReason = (answer: unknown): string => {
  const reason: unknown =
    typeof answer === "object" && answer !== null
      ? Reflect.get(answer, "reason")
      : undefined;
  return typeof reason === "string" &&
    reason !== "" &&
    reason.length <= maxBounceReason
    ? reason
    : "The message can't be delivered.";
};

/** Core's sign-in routes (Better Auth, core's `authBasePath`). */
const authBasePath = "/api/auth";

/** Whether `key` is within `limiter`'s limit; through when the limiter fails. */
const withinLimitOf = async (
  limiter: RateLimit,
  key: string,
  host: string
): Promise<boolean> => {
  try {
    const { success } = await limiter.limit({ key });
    return success;
  } catch (error) {
    log.error("router.rate_limit_failed", { host, ...errorFields(error) });
    return true;
  }
};

/**
 * Whether a request is within `limiter`'s limit for its hostname and
 * client address: core's sign-in routes (Better Auth's own limiter is off
 * in core, as behind the router every request comes from the router's
 * address), and the interview's and the voice's endpoints, limited
 * before core reads a session. Keyed by the client's IPv4 address or IPv6 /64 (`clientAddress`),
 * so rotating through a /64 buys no fresh budget, and by hostname too, so
 * one office behind one address counts separately for each client. When
 * the limiter itself fails, the request goes through (and is logged):
 * sign-in, interviews and the voice stay up.
 */
const withinLimit = async (
  limiter: RateLimit,
  request: Request,
  host: string
): Promise<boolean> => {
  const ip = clientAddress(
    request.headers.get("cf-connecting-ip") ?? "unknown"
  );
  return await withinLimitOf(limiter, `${host}|${ip}`, host);
};

/**
 * The budget a request counts against besides its client address's, if
 * any: an event source's own (its URL's token), so a URL someone learned
 * can't be flooded from many addresses either, each delivery costing core
 * a body read and a signature check before it is refused unsigned. One
 * source takes every event of its sender (a payment provider's, a
 * shop's), so its budget is its own limiter's, larger than an address's
 * (`WEBHOOK_SOURCE_RATE_LIMIT`, wrangler.jsonc).
 */
const ownBudgetOf = (
  pathname: string
): { limit: LimitBinding; key: string } | undefined =>
  pathname.startsWith(`${eventSourcePath}/`)
    ? {
        limit: "WEBHOOK_SOURCE_RATE_LIMIT",
        key: `webhook:${pathname.slice(eventSourcePath.length + 1)}`,
      }
    : undefined;

/** Core's sign-out route, which the limit leaves alone. */
const signOutPath = `${authBasePath}/sign-out`;

/**
 * The router's own 429, with the headers core puts on every response it
 * makes (a request ID, `nosniff`, HSTS on https), since it answers in
 * core's place. The request ID is logged with the refusal.
 */
const rateLimited = (url: URL, host: string): Response => {
  const requestId = crypto.randomUUID();
  const { code, message } = requestErrors.create("request.rate_limited");
  const headers = new Headers({
    "retry-after": String(limitPeriodS),
    [requestIdHeader]: requestId,
    "x-content-type-options": "nosniff",
  });
  if (url.protocol === "https:") {
    headers.set("strict-transport-security", strictTransportSecurity);
  }
  log.warn("router.rate_limited", { host, requestId });
  return Response.json(
    { code, message, details: { requestId } } satisfies ErrorPayload,
    { status: 429, headers }
  );
};

/**
 * The voice's endpoints: where a line is said (core's
 * src/onboarding/speech.ts), and where what someone says is written down
 * (src/onboarding/transcription.ts, once per socket opened), in an
 * interview or a member's dictation.
 */
const voicePaths: ReadonlySet<string> = new Set([
  speechPath,
  transcriptionPath,
]);

/** The rate limiter bindings, in wrangler.jsonc. */
type LimitBinding =
  | "AUTH_RATE_LIMIT"
  | "CHANNELS_RATE_LIMIT"
  | "INTERVIEW_RATE_LIMIT"
  | "RPC_RATE_LIMIT"
  | "VOICE_RATE_LIMIT"
  | "WEBHOOK_RATE_LIMIT"
  | "WEBHOOK_SOURCE_RATE_LIMIT";

/**
 * The limit a request to `pathname` counts against, if any: the public
 * endpoints core reaches without a session.
 */
const limitFor = (pathname: string): LimitBinding | undefined => {
  // Signing out needs no protection from guessing, and refusing it would
  // leave the person signed in.
  const isAuth =
    pathname === authBasePath || pathname.startsWith(`${authBasePath}/`);
  if (isAuth && pathname !== signOutPath) {
    return "AUTH_RATE_LIMIT";
  }
  // A chat platform's webhook (core's src/channels/door.ts), which anyone
  // can post to; core checks each request is the platform's own.
  if (pathname.startsWith(`${channelsApiPath}/`)) {
    return "CHANNELS_RATE_LIMIT";
  }
  // An interview's recording, written down (core's src/onboarding/hear.ts),
  // and its page's farewell (src/onboarding/leave.ts), the same; core
  // checks the session of the account it belongs to.
  if (pathname === interviewHearPath || pathname === interviewLeavePath) {
    return "INTERVIEW_RATE_LIMIT";
  }
  // Core's connection (src/entry.ts), which anyone can open; core reads
  // its session before its first call.
  if (pathname === "/rpc") {
    return "RPC_RATE_LIMIT";
  }
  // The voice's endpoints (`voicePaths`), the same, from a budget of their
  // own.
  if (voicePaths.has(pathname)) {
    return "VOICE_RATE_LIMIT";
  }
  // An event source's URL (core's workflows/source-events.ts), which
  // anyone can post to; core checks each delivery is signed with its
  // secret. Counted per client address and per URL (`ownBudgetOf`), before
  // core looks the URL up or reads a byte of the body.
  if (pathname.startsWith(`${eventSourcePath}/`)) {
    return "WEBHOOK_RATE_LIMIT";
  }
  return undefined;
};

/**
 * The answer refusing a request to a public endpoint core reaches without
 * a session, past its limit (`limitFor`) or its own budget's
 * (`ownBudgetOf`); none when it is within both, or limits nothing.
 */
const limitRefusal = async (
  env: Env,
  request: Request,
  url: URL,
  host: string
): Promise<Response | undefined> => {
  const { pathname } = url;
  const limit = limitFor(pathname);
  if (limit === undefined) {
    return undefined;
  }
  // Read as the stage may have it: an env's `ratelimits` replace the
  // top level's, so one left out there is missing at run time. Such
  // an endpoint is refused, never let through unlimited.
  const limiter: RateLimit | undefined = env[limit];
  if (limiter === undefined) {
    log.error("router.rate_limit_unbound", { host, limit });
    return new Response("Service unavailable", { status: 503 });
  }
  const own = ownBudgetOf(pathname);
  const ownLimiter: RateLimit | undefined =
    own === undefined ? undefined : env[own.limit];
  if (own !== undefined && ownLimiter === undefined) {
    log.error("router.rate_limit_unbound", { host, limit: own.limit });
    return new Response("Service unavailable", { status: 503 });
  }
  if (
    !(await withinLimit(limiter, request, host)) ||
    (own !== undefined &&
      ownLimiter !== undefined &&
      !(await withinLimitOf(ownLimiter, `${host}|${own.key}`, host)))
  ) {
    return rateLimited(url, host);
  }
  return undefined;
};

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
const oauthRelay = async (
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
  if (!(await relayStateValid(route.secret, relayed))) {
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
    // (app-hosts.ts), and nothing of Grasp's.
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

  /**
   * Sorts the mail Email Routing hands the router (one catch-all on the
   * stage's inbound mail domain, `inboundMailDomain`) to the client whose
   * inbox it is for, and to no other: unknown, the message bounces
   * (`clientHostOfMail`). Passes the raw message on to that client's core,
   * signed for exactly its whole recipient, tag and all, its sender and
   * bytes (@grasp-os/shared/mail-ingress), and keeps nothing of it. Core's
   * answer is the message's: taken, bounced with core's reason, or
   * anything else failed for now (thrown), so Email Routing tells the
   * sender to try again. Logs the client's host, the message's hash and
   * size, never an address or what it says; nothing of a message it
   * bounces as unknown.
   */
  async email(message, env) {
    const host = clientHostOfMail(message.to, stageNamed(env.STAGE));
    // Thrown when the map or the key can't be read: failed for now, never
    // sent anywhere else.
    const route = host === undefined ? null : await routeFor(host, env);
    if (host === undefined || route === null) {
      log.info("router.mail_unrouted", {});
      message.setReject("No such address.");
      return;
    }
    const raw =
      message.rawSize > mailIngressMaxBytes
        ? undefined
        : await readAtMost(message.raw, mailIngressMaxBytes);
    if (raw === undefined) {
      log.info("router.mail_too_large", { host, size: message.rawSize });
      message.setReject("The message is too large.");
      return;
    }
    const { mail, request } = await mailIngressRequest(
      `https://${host}`,
      route.secret,
      {
        to: message.to,
        from: message.from,
        raw,
        sentAt: new Date().toISOString(),
      }
    );
    const response = await toCore(route, request, env);
    const fields = {
      host,
      message: mail.sha256,
      size: mail.size,
      status: response.status,
    };
    if (response.status === mailRejectedStatus) {
      log.info("router.mail_bounced", fields);
      message.setReject(bounceReason(await response.json().catch(() => null)));
      return;
    }
    await response.body?.cancel();
    if (response.status !== 202) {
      log.error("router.mail_failed", fields);
      throw new Error(
        `Core didn't take message ${mail.sha256} (${response.status})`
      );
    }
    log.info("router.mail_delivered", fields);
  },
} satisfies ExportedHandler<Env>;
