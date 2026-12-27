import {
  agentConfigPath,
  agentConversationPath,
  agentSignedUrlQuery,
  agentTokenQuery,
  aiCredentialPlaceholder,
  aiGrantHeader,
  aiProviders,
  aiRefusedHeader,
  platformHostOf,
  usualHostProviders,
} from "@grasp-os/shared/ai-providers";
import type { AiProviderId, AiRefusal } from "@grasp-os/shared/ai-providers";
import { verifyModelGrant } from "@grasp-os/shared/capability";
import type { ModelGrantClaims } from "@grasp-os/shared/capability";
import { sha256HexOfBytes } from "@grasp-os/shared/encoding";
import { log } from "@grasp-os/shared/log";

import { platformKeyOf, savedKeyOf } from "../credentials/ai-provider-keys.ts";
import { checkEndpoint } from "./ai-endpoint-guard.ts";
import type { EndpointPolicy } from "./ai-endpoint-guard.ts";
import {
  aiRoute,
  headersFor,
  organizationBase,
  policyOf,
  sendingOf,
} from "./ai-endpoint-route.ts";

// The one place a model request leaves for a provider with its credential
// (src/credentials/ai-provider-keys.ts). Core's model gateway decides each
// call, audits it and records what it used (core's models/models.ts); it runs
// pi's adapter for the provider's API with a fetch that hands each request here
// (`modelFetch`), with a grant it signed for that request
// (@grasp-os/shared/capability, `signModelGrant`). Connect adds the key
// and sends it. Core never holds a key. Threat model, and how each is
// closed:
//
// - A key sent somewhere else: only to its provider's own host, or the
//   organization's registered base URL for a custom endpoint (checked by
//   src/ai/ai-endpoint-guard.ts when it is saved and again on every request),
//   over HTTPS, and only to the provider's model paths, with no query but
//   one it names, never its files, fine-tuning or account endpoints. The
//   grant names the host too, so a request core didn't decide for that
//   host is refused. Redirects are never followed (one would take the key
//   along).
// - The key in more than one place, or core's own: the request must carry
//   `aiCredentialPlaceholder` exactly where the key goes, or it is refused
//   before anything is sent; nothing else of core's headers goes on but
//   what the API needs (content type, the Messages API's version and
//   betas), and the key goes in that one header.
// - A request core's gateway didn't decide: each needs a grant, made with
//   the capability key only core and connect hold, for a few seconds, for
//   that credential, provider, host and body (its hash); a grant never
//   passes for a connector capability, nor one for a grant.
// - One client's conversation kept by a provider on Grasp's key, where
//   anything else holding that key could read it back: a request on
//   Grasp's key to OpenAI goes with `store: false`, set here whatever core
//   sent, and one that names a stored response or conversation to build
//   on is refused.
// - A chat kept by Anthropic on any key, outside zero data retention and
//   with no way to delete it: every request to Anthropic whose
//   `anthropic-beta` header names a message threads beta is refused.
// - A request left running, and billing, after core gave up on it: core
//   tells connect to stop it (`modelFetch`'s `stop`) as soon as its caller
//   cancels, even before the provider answered, and connect stops any at
//   the call's deadline (and a few seconds) whatever core does.
// - A provider's answer read as connect's: connect's own refusals carry
//   `aiRefusedHeader`, which is never passed back from a provider, nor any
//   other header but the content type, the request's ID and a rate
//   limit's wait.
// - A request that streams forever: the grant names the call's deadline,
//   which cuts the provider's request off here too.
// - A realtime socket (`modelSocket`, Grasp's live listening): the same
//   grant, placeholder, host and credential checks as a request, only to
//   the provider's realtime paths with their one query, and only on
//   Grasp's own key (an organization's key never opens one). Connect holds
//   both ends and passes each message on as it comes, keeping and logging
//   none; when either end closes, so does the other, and both close at the
//   grant's deadline.
// - An agent's conversation token (`agentTokens`, ElevenLabs's agents for
//   Grasp's interviews), or a typed conversation's signed address
//   (`agentSignedUrls`): a GET its grant names, at that one path with the
//   agent's ID as its one query (and, for the address, that the
//   conversation's ID comes with it), and only on Grasp's own key. The
//   browser joins the conversation with the token or address alone. Once
//   it ended, core reads that one conversation (`agentConversationPath`),
//   a GET with no query, for how long it ran.

/** Connect's refusal of a model request: it never reached the provider. */
const refused = (
  reason: AiRefusal,
  claims?: Pick<ModelGrantClaims, "provider" | "credential">
): Response => {
  log.warn("ai.refused", {
    reason,
    provider: claims?.provider,
    credential: claims?.credential,
  });
  // A request that may have reached the provider without an answer is a
  // failure core can't call refused: never sent again, nor billed as nothing.
  const status = reason === "unreachable" ? 502 : 400;
  return Response.json(
    { error: { type: `grasp_${reason}` } },
    { status, headers: { [aiRefusedHeader]: reason } }
  );
};

/** The response headers core may read: never a cookie, nor a refusal's. */
const answeredHeaders = [
  "content-type",
  "retry-after",
  "retry-after-ms",
  "request-id",
  "x-request-id",
] as const;

/** Whether `request` carries the placeholder, exactly, where the key goes. */
const carriesPlaceholder = (
  request: Request,
  provider: AiProviderId
): boolean => {
  const { keyHeader } = aiProviders[provider];
  return keyHeader === "authorization"
    ? request.headers.get("authorization") ===
        `Bearer ${aiCredentialPlaceholder}`
    : request.headers.get(keyHeader) === aiCredentialPlaceholder;
};

/** One ID a `*` path segment stands for: letters and digits, nothing else. */
const idSegment = /^[A-Za-z0-9]{1,64}$/u;

/** Whether `pathname` is `path`, each `*` segment of it one ID. */
const matchesPath = (pathname: string, path: string): boolean => {
  const asked = pathname.split("/");
  const allowed = path.split("/");
  return (
    asked.length === allowed.length &&
    allowed.every((segment, index) => {
      const given = asked[index] ?? "";
      return segment === "*" ? idSegment.test(given) : segment === given;
    })
  );
};

/** Whether `url` is one of the provider's model endpoints, at `base`. */
const isModelEndpoint = (
  url: URL,
  provider: AiProviderId,
  base: URL
): boolean => {
  const prefix = base.pathname.replace(/\/+$/u, "");
  // A fixed provider's paths are whole; a custom endpoint's sit below its
  // base URL's own path.
  const custom = provider === "openai-compatible";
  return aiProviders[provider].paths.some((path) =>
    matchesPath(url.pathname, custom ? `${prefix}${path}` : path)
  );
};

/**
 * Whether `url` asks for a conversation token of one of the provider's
 * agents (`agentTokens`), with the agent's ID as its one query, or a
 * typed conversation's signed address (`agentSignedUrlQuery`), or reads
 * how one of them is set up (`agentConfigPath`) or one conversation once
 * it ended (`agentConversationPath`), no query: a GET, on Grasp's own key
 * alone.
 */
const isAgentTokenEndpoint = (
  url: URL,
  claims: Pick<ModelGrantClaims, "provider" | "credential">,
  method: string
): boolean => {
  const { agentTokens, agentSignedUrls } = aiProviders[claims.provider];
  if (
    agentTokens === undefined ||
    claims.credential !== "platform" ||
    method !== "GET"
  ) {
    return false;
  }
  // Its conversation token or, for a typed one, signed address, how the agent is set up (its
  // voice), or how long one conversation ran: one path each, nothing more.
  return (
    (url.pathname === agentTokens && agentTokenQuery.test(url.search)) ||
    (url.pathname === agentSignedUrls &&
      agentSignedUrlQuery.test(url.search)) ||
    ((agentConfigPath.test(url.pathname) ||
      agentConversationPath.test(url.pathname)) &&
      url.search === "")
  );
};

/** Whether `url` is a model endpoint a POST goes to, or an agent's token. */
const isEndpoint = (
  url: URL,
  claims: ModelGrantClaims,
  base: URL,
  method: string
): boolean =>
  (method === "POST" && isModelEndpoint(url, claims.provider, base)) ||
  isAgentTokenEndpoint(url, claims, method);

/** Where the credential for `claims` may be sent, and the key. */
interface Destination {
  key: string;
  base: URL;
}

/** The key and where it may go, for `claims`; none when there is no key. */
const destinationOf = async (
  env: Env,
  claims: ModelGrantClaims
): Promise<Destination | undefined> => {
  const { provider, credential } = claims;
  if (credential === "platform") {
    // Grasp's own key goes only to its provider's one platform host, its
    // EU data residency host where it has one (`platformHostOf`): a grant
    // that names any other is sent nowhere, its request's host failing
    // as `endpoint`.
    const key = platformKeyOf(env, provider);
    // On a staging deployment set up for it, a provider's usual host
    // (`PLATFORM_AI_USUAL_HOSTS`): what core routes to, connect pins to.
    const host = platformHostOf(
      provider,
      usualHostProviders(env.PLATFORM_AI_USUAL_HOSTS)
    );
    return key === undefined || host === undefined
      ? undefined
      : { key, base: new URL(`https://${host}`) };
  }
  const found = await savedKeyOf(env, claims);
  if (found === undefined) {
    return undefined;
  }
  const base = organizationBase(provider, found.baseUrl);
  return base === undefined ? undefined : { key: found.key, base };
};

/**
 * How long past the call's deadline connect still lets a request run: core
 * cuts it off at its deadline itself; this is the backstop should core's
 * cut never reach here.
 */
const deadlineBackstopMs = 5000;

/** The longest a provider may take to accept a realtime socket. */
const socketOpenMs = 10_000;

/** Whether `url` may be sent to, `base`'s origin, checked again as it is sent. */
const sendsToBase = (
  url: URL,
  base: URL,
  claims: ModelGrantClaims,
  policy: EndpointPolicy
): boolean => {
  const { provider } = claims;
  const checked = checkEndpoint(url.href, policy);
  // Pi uses the Anthropic SDK for Messages both directly and through
  // OpenRouter. Its fixed beta query belongs only to that endpoint.
  const spec = aiProviders[provider];
  const query =
    spec.queries.includes(url.search) ||
    (spec.baseUrls["anthropic-messages"] !== undefined &&
      url.pathname.endsWith("/v1/messages") &&
      url.search === "?beta=true") ||
    isAgentTokenEndpoint(url, claims, claims.method ?? "POST");
  return (
    !("refused" in checked) &&
    url.origin === base.origin &&
    query &&
    url.hash === ""
  );
};

/** The provider's response as core may read it: its status, body and few headers. */
const passedBack = (answered: Response): Response => {
  const headers = new Headers();
  for (const name of answeredHeaders) {
    const value = answered.headers.get(name);
    if (value !== null) {
      headers.set(name, value);
    }
  }
  return new Response(answered.body, { status: answered.status, headers });
};

/** OpenAI's model paths whose JSON bodies take `store`. */
const storingPaths: ReadonlySet<string> = new Set([
  "/v1/responses",
  "/v1/chat/completions",
]);

/** Fields that build on what OpenAI kept of an earlier request. */
const storedContextFields = ["previous_response_id", "conversation"] as const;

/**
 * Whether a request asks Anthropic for message threads: one of the betas its
 * `anthropic-beta` header lists starts with `message-threads`. Anthropic wants
 * that header on every request of a thread, so it alone decides, and no large
 * body has to be parsed.
 */
const asksForAnthropicThreads = (
  provider: AiProviderId,
  headers: Headers
): boolean => {
  if (provider !== "anthropic") {
    return false;
  }
  const beta = headers.get("anthropic-beta");
  if (beta === null) {
    return false;
  }
  return beta
    .split(",")
    .some((value) => value.trim().toLowerCase().startsWith("message-threads"));
};

/**
 * The body to send: on Grasp's own key to OpenAI, with `store: false`
 * whatever core sent, so nothing of one client's is kept where another
 * holding the same key could read it; `undefined` for one that names a
 * stored response or conversation, or isn't a JSON object. Any other
 * request's body goes as it came: an organization's own key keeps what
 * its owner's account settings say (pi asks `store: false` anyway).
 */
const unstoredBody = (
  asked: ArrayBuffer,
  claims: ModelGrantClaims,
  url: URL
): ArrayBuffer | Uint8Array | undefined => {
  if (
    claims.credential !== "platform" ||
    claims.provider !== "openai" ||
    !storingPaths.has(url.pathname)
  ) {
    return asked;
  }
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(asked));
  } catch {
    return undefined;
  }
  if (
    typeof json !== "object" ||
    json === null ||
    Array.isArray(json) ||
    storedContextFields.some((field) => field in json)
  ) {
    return undefined;
  }
  return new TextEncoder().encode(JSON.stringify({ ...json, store: false }));
};

/**
 * A signal that aborts when core stops the request (`modelFetch`'s
 * `stop`, core's models/transport-connect.ts): a byte arrives, or the
 * stream breaks, as when core went away; and `release`, once the answer
 * began, after which cancelling its body stops it. Never aborts without
 * a stream.
 */
const stoppedBy = (
  stop: unknown
): { signal: AbortSignal; release: () => void } => {
  const controller = new AbortController();
  if (!(stop instanceof ReadableStream)) {
    return {
      signal: controller.signal,
      release: () => {
        // Nothing listened.
      },
    };
  }
  const reader = stop.getReader();
  let released = false;
  const listen = async () => {
    try {
      const { done } = await reader.read();
      if (done) {
        return;
      }
    } catch {
      // Broken: core went away.
    }
    if (!released) {
      controller.abort();
    }
  };
  const release = async () => {
    released = true;
    try {
      await reader.cancel();
    } catch {
      // Core closed it already.
    }
  };
  void listen();
  return {
    signal: controller.signal,
    release: () => {
      void release();
    },
  };
};

/** Whether an HTTP status sends the client elsewhere. */
const isRedirect = (status: number): boolean => status >= 300 && status < 400;

/**
 * Sends one provider request of a model call core's gateway decided, with
 * the credential its grant names, or refuses it (`aiRefusedHeader`).
 */
export const modelFetch = async (
  env: Env,
  signingKeys: readonly string[],
  request: unknown,
  grant: unknown,
  stop?: unknown
): Promise<Response> => {
  if (!(request instanceof Request)) {
    return refused("method");
  }
  let claims: ModelGrantClaims;
  try {
    claims = await verifyModelGrant(signingKeys, grant);
  } catch {
    return refused("grant");
  }
  // A POST, or the one other method its grant names.
  const method = claims.method ?? "POST";
  if (request.method !== method) {
    return refused("method", claims);
  }
  if (!carriesPlaceholder(request, claims.provider)) {
    return refused("credential_header", claims);
  }
  const destination = await destinationOf(env, claims);
  if (destination === undefined) {
    return refused("no_credential", claims);
  }
  const { key, base } = destination;
  // A Request's URL is always absolute and parsed.
  const url = new URL(request.url);
  if (
    url.hostname !== claims.host ||
    !sendsToBase(url, base, claims, policyOf(env))
  ) {
    return refused("endpoint", claims);
  }
  if (!isEndpoint(url, claims, base, method)) {
    return refused("path", claims);
  }
  const sending = sendingOf(env, url, claims.provider);
  if (sending === "refused") {
    return refused("endpoint", claims);
  }
  const headers = headersFor(
    request.headers,
    claims.provider,
    key,
    sending.forwardedHost
  );
  if (asksForAnthropicThreads(claims.provider, headers)) {
    return refused("stored", claims);
  }
  const startedAt = Date.now();
  const asked = await request.arrayBuffer();
  if ((await sha256HexOfBytes(asked)) !== claims.body) {
    return refused("body", claims);
  }
  const body = unstoredBody(asked, claims, url);
  if (body === undefined) {
    return refused("stored", claims);
  }
  const stopped = stoppedBy(stop);
  let answered: Response;
  try {
    answered = await aiRoute(env).fetch(sending.to, {
      method,
      headers,
      // Asking for an agent's token sends no body; its grant's hash is of
      // none, so none came.
      body: method === "POST" ? body : undefined,
      redirect: "manual",
      signal: AbortSignal.any([
        stopped.signal,
        AbortSignal.timeout(
          Math.max(1, claims.notAfter - startedAt + deadlineBackstopMs)
        ),
      ]),
    });
  } catch (error) {
    if (stopped.signal.aborted) {
      // Core stopped waiting: nobody reads this refusal.
      log.info("ai.stopped", {
        provider: claims.provider,
        credential: claims.credential,
        request: claims.request,
        ms: Date.now() - startedAt,
      });
      return refused("unreachable", claims);
    }
    // Never the error's message, which may name the URL: its kind only.
    log.warn("ai.unanswered", {
      provider: claims.provider,
      credential: claims.credential,
      error: error instanceof Error ? error.name : "unknown",
    });
    return refused("unreachable", claims);
  } finally {
    stopped.release();
  }
  log.info("ai.request", {
    provider: claims.provider,
    credential: claims.credential,
    request: claims.request,
    status: answered.status,
    ms: Date.now() - startedAt,
  });
  if (isRedirect(answered.status)) {
    // Never followed: an endpoint that moves is refused, its body unread.
    await answered.body?.cancel();
    return refused("redirect", claims);
  }
  return passedBack(answered);
};

/** Passes a message's `data` on to `to` while it is open; a closed socket drops it. */
const passOn = (to: WebSocket, data: unknown): void => {
  if (!(typeof data === "string" || data instanceof ArrayBuffer)) {
    return;
  }
  try {
    to.send(data);
  } catch {
    // Closed meanwhile: its close ends the other end too.
  }
};

/** Closes `socket` with `code`, if it is still open. */
const closeEnd = (socket: WebSocket, code: number): void => {
  try {
    // 1005 and 1006 are reported, never sent.
    socket.close(code === 1005 || code === 1006 ? 1011 : code, "");
  } catch {
    // Closed already.
  }
};

/**
 * Opens a realtime WebSocket of a model call core's gateway decided (a
 * listening or a line said, core's models/voice/gateway.ts) to the provider,
 * with Grasp's key, and
 * relays it: the upgrade carries its grant (`aiGrantHeader`) and the
 * placeholder where the key goes, to the provider's own realtime URL.
 * Its client end, or connect's refusal (`aiRefusedHeader`).
 */
export const modelSocket = async (
  env: Env,
  signingKeys: readonly string[],
  request: Request
): Promise<Response> => {
  let claims: ModelGrantClaims;
  try {
    claims = await verifyModelGrant(
      signingKeys,
      request.headers.get(aiGrantHeader)
    );
  } catch {
    return refused("grant");
  }
  if (
    request.method !== "GET" ||
    request.headers.get("upgrade")?.toLowerCase() !== "websocket"
  ) {
    return refused("method", claims);
  }
  // Only Grasp's own key opens a socket: no organization's is ever held
  // open for minutes on end.
  if (claims.credential !== "platform") {
    return refused("no_credential", claims);
  }
  if (!carriesPlaceholder(request, claims.provider)) {
    return refused("credential_header", claims);
  }
  const destination = await destinationOf(env, claims);
  if (destination === undefined) {
    return refused("no_credential", claims);
  }
  const url = new URL(request.url);
  const { base, key } = destination;
  const checked = checkEndpoint(url.href, policyOf(env));
  if (
    url.hostname !== claims.host ||
    "refused" in checked ||
    url.origin !== base.origin ||
    url.hash !== ""
  ) {
    return refused("endpoint", claims);
  }
  if (
    !aiProviders[claims.provider].realtime.some(
      ({ path, query }) => url.pathname === path && url.search === query
    )
  ) {
    return refused("path", claims);
  }
  const sending = sendingOf(env, url, claims.provider);
  if (sending === "refused") {
    return refused("endpoint", claims);
  }
  const startedAt = Date.now();
  // Only the opening is timed. An upgrade's fetch keeps its signal for the
  // socket's whole life: aborted later, it ends the socket mid-listening
  // (workerd), so the timer is cleared once the provider answered.
  const opening = new AbortController();
  const openTimer = setTimeout(() => {
    opening.abort(
      new DOMException("The provider didn't accept the socket", "TimeoutError")
    );
  }, socketOpenMs);
  let answered: Response;
  try {
    answered = await aiRoute(env).fetch(sending.to, {
      headers: {
        upgrade: "websocket",
        authorization: `Bearer ${key}`,
        ...(sending.forwardedHost === undefined
          ? {}
          : { "x-forwarded-host": sending.forwardedHost }),
      },
      redirect: "manual",
      signal: opening.signal,
    });
  } catch (error) {
    log.warn("ai.unanswered", {
      provider: claims.provider,
      credential: claims.credential,
      error: error instanceof Error ? error.name : "unknown",
    });
    return refused("unreachable", claims);
  } finally {
    clearTimeout(openTimer);
  }
  const upstream = answered.webSocket;
  if (upstream === null) {
    log.warn("ai.socket_refused", {
      provider: claims.provider,
      status: answered.status,
    });
    await answered.body?.cancel();
    return refused("upgrade", claims);
  }
  upstream.accept();
  const { 0: client, 1: server } = new WebSocketPair();
  server.accept();
  log.info("ai.socket", {
    provider: claims.provider,
    credential: claims.credential,
    request: claims.request,
    ms: Date.now() - startedAt,
  });
  const ending = setTimeout(
    () => {
      closeEnd(upstream, 1000);
      closeEnd(server, 1000);
    },
    Math.max(1, claims.notAfter - startedAt + deadlineBackstopMs)
  );
  const end = (code: number): void => {
    clearTimeout(ending);
    closeEnd(upstream, code);
    closeEnd(server, code);
  };
  server.addEventListener("message", (event) => {
    passOn(upstream, event.data);
  });
  upstream.addEventListener("message", (event) => {
    passOn(server, event.data);
  });
  server.addEventListener("close", ({ code }) => {
    end(code);
  });
  upstream.addEventListener("close", ({ code }) => {
    end(code);
  });
  server.addEventListener("error", () => {
    end(1011);
  });
  upstream.addEventListener("error", () => {
    end(1011);
  });
  return new Response(null, { status: 101, webSocket: client });
};
