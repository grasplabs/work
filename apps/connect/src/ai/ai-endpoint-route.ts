import { aiProviderHost, aiProviders } from "@grasp-os/shared/ai-providers";
import type { AiProviderId } from "@grasp-os/shared/ai-providers";
import { log } from "@grasp-os/shared/log";

import { checkEndpoint } from "./ai-endpoint-guard.ts";
import type { EndpointPolicy } from "./ai-endpoint-guard.ts";

// Where a request with an AI provider's key goes out, and with which
// headers: for a model request (src/ai/model-transport.ts) and for a key's
// check (src/credentials/ai-key-check.ts) alike. What could go wrong, and how
// it is closed:
//
// - A relay that sends the keys somewhere else (`AI_PROVIDER_ORIGIN`, where
//   an on-prem deployment's fixed-provider requests go instead of the
//   provider's own host): taken only on-prem, only at a private host the
//   deployment's own config names (`AI_PRIVATE_HOSTS`), and only as an
//   origin. Set anywhere it can't be taken, every fixed-provider request
//   is refused rather than sent to the provider it was meant to avoid.

/** Where a custom endpoint may point, for this deployment. */
export const policyOf = (env: Env): EndpointPolicy => ({
  onPrem: env.RUNTIME_PROFILE === "workerd",
  privateHosts: (env.AI_PRIVATE_HOSTS ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter((host) => host !== ""),
});

/**
 * Where a fixed provider's requests go instead of its own host
 * (`AI_PROVIDER_ORIGIN`): none when unset; `refused` when set where it
 * can't be taken, off-prem, at a host the deployment doesn't name, or as
 * more than an origin. On-prem, an egress proxy of the deployment's own;
 * in the e2e stack, its fake providers (e2e/model-fake.ts), so no request
 * of a test reaches a provider.
 */
const relayOf = (
  env: Env,
  policy: EndpointPolicy
): URL | "refused" | undefined => {
  const value = env.AI_PROVIDER_ORIGIN?.trim() ?? "";
  if (value === "") {
    return undefined;
  }
  const checked = checkEndpoint(value, policy);
  if (
    "refused" in checked ||
    !checked.privateHost ||
    checked.url.pathname !== "/" ||
    checked.url.search !== "" ||
    checked.url.hash !== ""
  ) {
    return "refused";
  }
  return checked.url;
};

/**
 * Where a request for `url` is sent: `url` itself, or, through a relay,
 * the same path and query at the relay's origin, with the provider's host
 * in `x-forwarded-host`. A custom endpoint is never relayed: its base URL
 * is the organization's own. `refused` when a relay is set but can't be
 * taken.
 */
export const sendingOf = (
  env: Env,
  url: URL,
  provider: AiProviderId
): { to: URL; forwardedHost?: string } | "refused" => {
  if (provider === "openai-compatible") {
    return { to: url };
  }
  const relay = relayOf(env, policyOf(env));
  if (relay === "refused") {
    log.warn("ai.relay_refused", { provider });
    return "refused";
  }
  if (relay === undefined) {
    return { to: url };
  }
  return {
    to: new URL(`${url.pathname}${url.search}`, relay),
    forwardedHost: url.host,
  };
};

/**
 * The way out to AI endpoints. On-prem, the AI endpoints' own workerd
 * network (`AI_NETWORK`), the one opened to the addresses
 * `AI_PRIVATE_HOSTS` names, so connect's other calls, which go out
 * through its public-only network, never reach them. Hosted, connect's
 * own fetch, whose egress is Cloudflare's.
 */
export const aiRoute = (env: Env): Pick<Fetcher, "fetch"> =>
  env.AI_NETWORK ?? { fetch: async (input, init) => await fetch(input, init) };

/** The same destination for an organization's candidate and its saved key. */
export const organizationBase = (
  provider: AiProviderId,
  baseUrl: string | null
): URL | undefined => {
  if (baseUrl !== null) {
    return new URL(baseUrl);
  }
  const host = aiProviderHost(provider);
  return host === undefined ? undefined : new URL(`https://${host}`);
};

/** The request headers a provider's API needs, and nothing else of core's. */
const forwardedHeaders = [
  "content-type",
  "accept",
  "anthropic-version",
  "anthropic-beta",
  "x-request-id",
] as const;

/** The request's headers for the provider, the key in its one header. */
export const headersFor = (
  incoming: Headers,
  provider: AiProviderId,
  key: string,
  forwardedHost?: string
): Headers => {
  const headers = new Headers();
  for (const name of forwardedHeaders) {
    const value = incoming.get(name);
    if (value !== null) {
      headers.set(name, value);
    }
  }
  const { keyHeader } = aiProviders[provider];
  headers.set(keyHeader, keyHeader === "authorization" ? `Bearer ${key}` : key);
  if (forwardedHost !== undefined) {
    headers.set("x-forwarded-host", forwardedHost);
  }
  return headers;
};
