import { appsFrameSource } from "@grasp-os/shared/app-addresses";
import { internalErrors, requestErrors } from "@grasp-os/shared/errors";
import { withoutSourceToken } from "@grasp-os/shared/event-source-path";
import { requestIdHeader } from "@grasp-os/shared/http";
import { errorFields, log } from "@grasp-os/shared/log";
import type { LogFields } from "@grasp-os/shared/log";

import { appsOriginOf, isAppHost } from "./apps-origin.ts";
import { signInConfig } from "./auth/config.ts";
import { errorResponse } from "./errors.ts";
import { frontendResponse, isFrontendFile } from "./frontend.ts";
import { usualHostsOf } from "./platform-hosts.ts";
import { checkRouterSecret } from "./router-secret.ts";
import { setSecurityHeaders } from "./security-headers.ts";

/** Grasp's own host name, where sign-in is configured. */
const graspHostOf = (env: Env): string | undefined => {
  const origin = signInConfig(env)?.origin;
  return origin === undefined ? undefined : new URL(origin).hostname;
};

/**
 * Answers a request that has passed the router-secret check. The
 * frontend's page and built files, which every first load asks for by
 * the hundred, are answered here (frontend.ts); a browser's connection
 * (`/rpc`) by its own code (rpc.ts); anything else by core's routes
 * (routes.ts). Each loads with the first request that needs it, as each
 * Durable Object's code does (index.ts). So a new isolate answers a static
 * file, or opens a connection, without first evaluating all of core's
 * routes, some 5 MB of modules (December 2026).
 */
const answer = async (
  request: Request,
  url: URL,
  app: boolean,
  env: Env,
  requestId: string,
  ctx: Pick<ExecutionContext, "waitUntil">
): Promise<Response> => {
  if (!app && isFrontendFile(url.pathname)) {
    return await frontendResponse(url.pathname, request, env, requestId);
  }
  const { startIsolate } = await import("./isolate-start.ts");
  startIsolate(env, ctx);
  // A browser's connection, opened on every load: its code alone, the
  // areas of what a session reaches loading as each is first called
  // (session-rpc.ts).
  if (!app && url.pathname === "/rpc") {
    const { rpcResponse } = await import("./rpc.ts");
    return await rpcResponse(request, env, requestId);
  }
  const { route } = await import("./routes.ts");
  return await route(request, url, app, env, requestId, ctx);
};

/** A response, and what the request's log line says about it. */
interface Outcome {
  response: Response;
  level: keyof typeof log;
  fields?: LogFields;
}

const respond = async (
  request: Request,
  url: URL,
  app: boolean,
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil">,
  requestId: string
): Promise<Outcome> => {
  try {
    const checked = await checkRouterSecret(request, env);
    if (checked.ok) {
      const response = await answer(
        checked.request,
        url,
        app,
        env,
        requestId,
        ctx
      );
      return { response, level: "info" };
    }
    const response = errorResponse(
      403,
      requestErrors.create("request.forbidden"),
      requestId
    );
    // A missing secret on core's side refuses everything: that's an error.
    const level = checked.reason === "not_configured" ? "error" : "warn";
    return { response, level, fields: { refused: checked.reason } };
  } catch (error) {
    // A body that took too long to arrive (`readAtMost`): the client's
    // doing, answered as such wherever it was read.
    if (requestErrors.codeOf(error) === "request.timeout") {
      const response = errorResponse(
        408,
        requestErrors.create("request.timeout"),
        requestId
      );
      return { response, level: "warn", fields: { refused: "timeout" } };
    }
    const response = errorResponse(
      500,
      internalErrors.create("internal.unexpected"),
      requestId
    );
    return { response, level: "error", fields: errorFields(error) };
  }
};

/**
 * Headers of a response from a binding are immutable, so it is copied. A
 * WebSocket upgrade can't be copied, but core builds that one itself.
 */
const withRequestId = (response: Response, requestId: string): Response => {
  const tagged = response.webSocket
    ? response
    : new Response(response.body, response);
  tagged.headers.set(requestIdHeader, requestId);
  return tagged;
};

/**
 * The isolate serving requests here, as each request's log line names it:
 * an ID, and how many requests it has served, so the first (1) is one that
 * waited for the isolate to start. Made by its first request, as a Worker
 * may make no random value as it's imported.
 */
let isolate: { id: string; requests: number } | undefined;

/**
 * Every request to core starts here, static files included: each passes
 * the router-secret check, is logged, and gets core's security headers.
 */
export const handleRequest = async (
  request: Request,
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil">
): Promise<Response> => {
  const startedAt = Date.now();
  const requestId = crypto.randomUUID();
  isolate ??= { id: crypto.randomUUID(), requests: 0 };
  isolate.requests += 1;
  const served = { isolate: isolate.id, isolateRequests: isolate.requests };
  const url = new URL(request.url);
  const app = isAppHost(env, url.host, graspHostOf(env));
  const { response, level, fields } = await respond(
    request,
    url,
    app,
    env,
    ctx,
    requestId
  );
  // One line per request. Only the path: query strings can carry a
  // secret (an App frame's one-time code), and so can an event source's
  // path, without it.
  log[level]("request", {
    requestId,
    method: request.method,
    path: withoutSourceToken(url.pathname),
    status: response.status,
    durationMs: Date.now() - startedAt,
    ...served,
    ...fields,
  });
  const tagged = withRequestId(response, requestId);
  // On every response, not only the frontend's: a route added later that
  // serves HTML is covered too.
  const appsOrigin = appsOriginOf(env);
  setSecurityHeaders(tagged.headers, url, {
    origin: signInConfig(env)?.origin ?? url.origin,
    apps: appsOrigin === undefined ? undefined : appsFrameSource(appsOrigin),
    usual: usualHostsOf(env),
    app,
  });
  return tagged;
};
