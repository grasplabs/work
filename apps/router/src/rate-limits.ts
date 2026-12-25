import { channelsApiPath } from "@grasp-os/shared/channels";
import { clientAddress } from "@grasp-os/shared/client-address";
import { requestErrors } from "@grasp-os/shared/errors";
import type { ErrorPayload } from "@grasp-os/shared/errors";
import { eventSourcePath } from "@grasp-os/shared/event-source-path";
import {
  requestIdHeader,
  strictTransportSecurity,
} from "@grasp-os/shared/http";
import { interviewLeavePath } from "@grasp-os/shared/interview-leave";
import { errorFields, log } from "@grasp-os/shared/log";
import { speechPath, transcriptionPath } from "@grasp-os/shared/voice";

import { limitPeriodS } from "./relay-pages.ts";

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
export const withinLimit = async (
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
  // An interview page's farewell (core's src/onboarding/leave.ts), the
  // same; core checks the session of the account it belongs to.
  if (pathname === interviewLeavePath) {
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
export const limitRefusal = async (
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
