import type { Model } from "@earendil-works/pi-ai";

import type { RouteApi } from "./model-catalog.ts";

/** Pi prepares the request. The gateway admits each send and Connect supplies the key. */
export interface TransportRoute {
  transport: "connect";
  model: Model<RouteApi>;
  /** The only host this route may send to. */
  host: string;
  /** How Pi puts Connect's placeholder on the request. */
  auth: { apiKey: string } | { headers: Record<string, string> };
  send: (
    request: Request,
    providerRequest: string,
    endsAt: number
  ) => Promise<Response>;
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
