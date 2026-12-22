import type {
  Api,
  AssistantMessageEventStream,
  CacheRetention,
  FetchFunction,
  Model,
  ProviderHeaders,
  SimpleStreamOptions,
  TranscriptContext,
} from "@earendil-works/pi-ai";

import { adapterFor } from "./model-catalog.ts";
import type { RouteApi } from "./model-catalog.ts";

// How the model gateway (models.ts) reaches a model: a route through
// connect (model-transport-connect.ts). The gateway stays the one choke
// point: the
// organization's chosen models and the rules (model-rules.ts), the audit
// log and the record of what each response used (model-usage.ts) all run
// before and around it, never inside it. A transport only says where a request goes and how
// it is authenticated: the endpoint, the model's name there, the headers,
// and the fetch that carries it. Everything a transport sends goes through
// the fetch the gateway wraps around it (`open` in models.ts), so no
// request leaves unchecked or unaudited.
//
// The interface:
// - Streaming and whole answers: `streamRoute` streams one request with
//   pi's adapter for the route's API; a whole answer is the stream read to
//   its end (models.ts, `send`).
// - Cancellation and timeouts: the caller's `AbortSignal`, which the
//   gateway's deadline aborts (`@grasp-os/shared/deadline`), reaches the
//   adapter and the fetch, so a cancelled or late request is cut off at
//   the socket.
// - Typed failures: `failureOfResponse` names a refused response by what
//   it means for the caller (`TransportFailure`), from its status and
//   headers alone, never its body, which may quote the prompt.

/** One model reached one way: everything the gateway needs to send to it. */
export interface TransportRoute {
  transport: "connect";
  /** pi's model, pointed at the endpoint, under the name it has there. */
  model: Model<Api>;
  /** The API the endpoint speaks, which picks pi's adapter. */
  api: RouteApi;
  /** The endpoint's host, which every request the route sends must go to. */
  host: string;
  /** The headers every request carries: authentication, logging, caching. */
  headers: ProviderHeaders;
  /** What carries each request to the endpoint. */
  fetch: FetchFunction;
  /** The request's body as the endpoint takes it, where it differs from pi's. */
  onPayload?: (payload: unknown) => unknown;
  /**
   * `init` tagged with the provider request's ID, for the endpoint's own
   * logs, and the call's deadline (ms since the epoch), for a transport
   * that must cut the request off on its own side too.
   */
  tagged: (
    init: RequestInit | undefined,
    providerRequest: string,
    endsAt: number
  ) => RequestInit;
  /** The ID the endpoint logged the request under, from its response's headers. */
  logIdOf: (headers: Headers) => string | undefined;
}

/**
 * Why a provider request failed, as the gateway acts on it:
 * - `auth`: the endpoint refused the credentials (401, 403). Nothing was
 *   taken on; asking again the same way fails the same way.
 * - `quota`: the key's account has no credit or quota left (OpenAI's 429
 *   `insufficient_quota`, a 402, Anthropic's billing refusal). The gateway
 *   checks the status separately for billing risk. It never retries a
 *   quota error as a rate limit.
 * - `rate_limited`: the endpoint is taking no more for now (429), with how
 *   long it asks to wait. Nothing was taken on.
 * - `refused`: another client error. The gateway treats 408 and 409 as
 *   possibly billed even when the response body reports a refusal.
 * - `provider_down`: the endpoint failed (5xx) or didn't answer. The
 *   transport never retries it. Only Anthropic's explicit 529 overload
 *   lets a workflow send again (models.ts, `RequestFate`).
 */
export type TransportFailure =
  | { kind: "auth"; status: number }
  | { kind: "quota"; status: number }
  | { kind: "rate_limited"; status: number; retryAfterSeconds: number }
  | { kind: "refused"; status: number }
  | { kind: "provider_down"; status: number | undefined };

/**
 * What a refused response means (`TransportFailure`), from its status, the
 * wait it asks for, as core bounds it (`retryAfterSeconds`), and whether
 * its body says the account ran out of credit (`outOfCredit`).
 */
export const failureOfResponse = (
  status: number,
  retryAfterSeconds: number,
  outOfCredit = false
): TransportFailure => {
  if (status === 402 || (outOfCredit && status < 500)) {
    return { kind: "quota", status };
  }
  if (status === 401 || status === 403) {
    return { kind: "auth", status };
  }
  if (status === 429) {
    return { kind: "rate_limited", status, retryAfterSeconds };
  }
  return status < 500
    ? { kind: "refused", status }
    : { kind: "provider_down", status };
};

/** A request's prompt cache: pi's own options for it. */
export interface RequestCache {
  sessionId?: string;
  retention?: CacheRetention;
}

/** What one streamed request takes beyond its route and conversation. */
export interface StreamOptions {
  /** The gateway's fetch around the route's: its checks, and what it notes. */
  fetch: FetchFunction;
  /** The answer's cap; none for pi's default, the model's maximum. */
  maxTokens: number | undefined;
  reasoning: SimpleStreamOptions["reasoning"];
  signal: AbortSignal;
  /**
   * The provider's prompt cache for this request, as pi sets it in the
   * body: the conversation it belongs to (OpenAI's `prompt_cache_key`),
   * and how long a cached prefix is kept (Anthropic's `cache_control`
   * markers). Unset, pi's default: a short cache, and no key.
   */
  cache?: RequestCache;
  onProviderStreamEvent?: SimpleStreamOptions["onProviderStreamEvent"];
}

/**
 * Streams one request along `route`: pi's adapter for its API, with the
 * route's model, headers and payload, and the gateway's fetch. pi reports
 * a failed request as the stream's last event instead of throwing.
 */
export const streamRoute = async (
  route: TransportRoute,
  context: TranscriptContext,
  options: StreamOptions
): Promise<AssistantMessageEventStream> => {
  const adapter = await adapterFor(route.api);
  return adapter(route.model, context, {
    fetch: options.fetch,
    headers: route.headers,
    // pi's Google adapter requires the placeholder as an SDK option too.
    apiKey: route.headers["x-goog-api-key"] ?? undefined,
    maxTokens: options.maxTokens,
    // pi's provider SDKs never retry: the gateway retries only what can't
    // have been billed (models.ts).
    maxRetries: 0,
    reasoning: options.reasoning,
    signal: options.signal,
    sessionId: options.cache?.sessionId,
    cacheRetention: options.cache?.retention,
    onPayload: route.onPayload,
    onProviderStreamEvent: options.onProviderStreamEvent,
  });
};
