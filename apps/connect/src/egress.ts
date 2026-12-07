import {
  contentItemParameter,
  egressHeader,
  egressKind,
  egressTooLargeMessage,
  filledHost,
  httpMethods,
  isWriteMethod,
  pathMatches,
  pathParameters,
  redirectHostMatches,
  requestHost,
  readRouteSchema,
  routeSchema,
} from "@grasp-os/runtime/connector";
import type { EgressKind, Route } from "@grasp-os/runtime/connector";
import { errorFields, log } from "@grasp-os/shared/log";
import { WorkerEntrypoint } from "cloudflare:workers";
import { z } from "zod";

import { admit, writesIn } from "./call-writes.ts";
import { outbound } from "./company-network.ts";
import { credentialForms, withoutCredential } from "./credential-copies.ts";
import { pauseAsked } from "./pause.ts";
import { sessionAfterRefusal, sessionSince } from "./tokens.ts";
import type { SessionRoute } from "./tokens.ts";

// A native connector's only way out. Connect loads each call's connector
// isolate with this as its `globalOutbound`, so every request the
// connector's code sends, by `fetch` or by following a redirect, arrives
// here. Its props, which only connect sets and the connector can't read,
// hold this call's credential (an access token, or an app's API key) and
// the requests the called action declares
// (threat model R9, Q11, EG1 to EG7). A request goes out only to one of
// the connector's hosts, over HTTPS, as a method and path template the
// action declares, with the connector's credential, method-override and
// path-rewrite headers stripped; anything else is refused before it leaves.
// The call's credential is added only for the hosts the connector says it
// goes to (`credentialHosts`), so a connector that lists a host of its own
// choosing (one written by a client's agent, or generated from a spec naming
// a second server) can reach it but never hand it the credential (GN2). A
// host filled per connection (`{company}.example.com`) is named by the
// connector's code as declared and filled here alone, from the values the
// connection signed in with (GRA-2350). Answers reach the connector
// without cookies and with any copy of the credential in their headers
// replaced (`answerHeaders`), so a session a vendor hands out, or a
// credential it echoes in a header, never reaches connector code.
// A session login's session (session-login.ts) the vendor answers 401 is
// logged in for again once, however many calls it refused, unless it was
// logged in for moments before, on a read or a write alike. A read is sent
// again with the new one; a write never is, since it may have done
// something first (threat model LG9): it gets the 401. Every request goes
// with the newest session there is, and none once the connection stopped,
// or was connected again to another address or host since the call began.
// Redirects aren't followed, except one from a route that names the hosts
// it may lead to (a download), which the handler follows itself,
// once, without the token or anything of the connector's request. A
// response is cut off once its bytes pass a size limit. Raw sockets are
// refused. What keeps an allowed name that resolves to a private address
// from being reached (R9) is the network the request goes out through:
// Cloudflare's egress, which doesn't route a Worker's requests to private,
// loopback or metadata addresses, and on-prem connect's public-only
// workerd network (GRA-1481). `global_fetch_strictly_public` isn't it: it
// only sends requests for the Worker's own zone through the front door.
//
// A shared connection an admin marked as reached through the company
// network (company-network.ts, GRA-2327) is the one exception to where a
// request goes, chosen by connect's props, never by the connector: its
// connector has one host, and every request for it goes through the
// company network to the connection's one address, scheme, host and port
// the address's own, path and query the request's. No redirect is
// followed there, not a download's either. Plain HTTP goes only there:
// the connector's own request is HTTPS to its host, as for any other.
//
// What the allowlist doesn't constrain: the query string and the body of
// an allowed request are the connector's own (threat model EG3). Where a
// provider can't name a call's resource in the path (Google Drive), the
// connector's own code holds the call to it.
//
// A run of the connector's code sends at most one write (a route whose
// method isn't GET or HEAD), as its last request, by `fetch` or by the
// SDK's `api` alike (call-writes.ts, GRA-2335): a second write, any
// request after a write, and a write while another request of the run
// is out (its answer's headers not back) are refused before they leave.
// Connect's "nothing was done" and "outcome unknown" rest on that rule; a
// run refused after its write went out is a call of unknown outcome
// (connectors.ts `serverWith`), whatever its connector says. The object
// is told how each request came back, its write's answer's status
// included, so connect believes a call that says it did nothing, or was
// refused access, after its write only when its vendor refused the write
// (a 429 or a 403), or it never left. A request refused for a reason of
// the moment (a write while another request is out, or its object down
// for a moment) is held back (`egressKind.held`): the SDK, which sends
// nothing after its write, says its call did nothing, so its key is free
// to try again, unless the run ends unknown.
//
// A provider's 429 goes back to the connector as it is. Whether its call
// did nothing (`notPerformedMetaKey`) is the connector's to say, within
// what the run's object saw: this handler can't tell a rate limit its
// connector's vendor reports some other way (`isThrottled`). But a rate
// limit from a host the credential goes to is the account's, not the
// call's: the handler pauses the connection for as long as the provider
// asks (`pauseAsked`), on the row every call reads its credential from,
// so every caller waits with it instead of each finding out on its own.
// The answer passed on says how long the pause has left, in
// `retry-after`. Calls already past the credential read still go out;
// their provider refuses them as it refused this one. The answer of a
// download a route is redirected to counts as that route's host's: the
// vendor's own storage, reached because that host sent the call there. A
// rate limit from another host (a public API's, a second server's) isn't
// the connection's, and pauses nothing: on a shared connection, a third
// party's limit would stall everyone's work on it.

/**
 * Largest provider response a connector may read, in bytes: room for the
 * 4 MiB a tool reads (`checkReadable` in runtime/connector).
 */
export const maxEgressResponseBytes = 10 * 1024 * 1024;

/** The status a refused request gets: it never reached the provider. */
const egressRefusedStatus = 403;

/** The status a request held back for now gets: try again later. */
const egressHeldStatus = 503;

/** The status a response gets when it redirected or couldn't be reached. */
const egressFailedStatus = 502;

/** The handler's own answers, passed on as they are (no provider's is). */
const ownAnswers = new WeakSet<Response>();

/**
 * The handler's own answer, marked as such (`egressHeader`), so a
 * connector can tell it from the provider's. The header is dropped from
 * every provider response, so a provider can't pass one off.
 */
const egressAnswer = (
  kind: EgressKind,
  body: string | null = null
): Response => {
  const answer = new Response(body, {
    status: {
      [egressKind.refused]: egressRefusedStatus,
      [egressKind.held]: egressHeldStatus,
      [egressKind.failed]: egressFailedStatus,
    }[kind],
    headers: { [egressHeader]: kind },
  });
  ownAnswers.add(answer);
  return answer;
};

/**
 * Request headers the connector can't send: credentials (the token is
 * connect's to add); method overrides, which some providers (Google)
 * honour on a POST, turning it into a method the action doesn't declare
 * (Q11); path rewrites, which some servers and proxies (IIS) honour,
 * turning it into a path the action doesn't declare; and hop-by-hop
 * headers that could change the connection itself.
 */
const connectorHeadersRefused = [
  "authorization",
  "proxy-authorization",
  "cookie",
  "host",
  "x-http-method-override",
  "x-http-method",
  "x-method-override",
  "x-original-url",
  "x-rewrite-url",
  "upgrade",
  "connection",
  "te",
];

/**
 * Response headers never passed on: cookies, which may hold a session
 * worth as much as the credential, and those that no longer hold for the
 * body as passed on.
 */
const responseHeadersDropped = new Set([
  "set-cookie",
  "set-cookie2",
  "content-encoding",
  "content-length",
  egressHeader,
]);

const egressPropsSchema = z.strictObject({
  /** Which connector, for the log: its name and version. */
  connector: z.string().min(1),
  /**
   * The connection the call is on, which a rate limit pauses; null for a
   * sign-in's read of its account's addresses, which is on no connection
   * yet and pauses none, the account's connection either.
   */
  connectionId: z.string().min(1).nullable(),
  /** Which call, for the log: its capability's ID. */
  callId: z.string().min(1),
  /**
   * Which run of the connector's code this is, for the one-write rule
   * (call-writes.ts): one isolate's. Never `callId`: a recovery's lookup
   * and its send (call.ts `recover`) share their capability's ID, each in
   * an isolate of its own.
   */
  run: z.string().min(1),
  /** The connector's hosts, as declared: templates unfilled. */
  hosts: z.array(z.string().min(1)).min(1),
  /** Those of `hosts` the credential goes to. */
  credentialHosts: z.array(z.string().min(1)).min(1),
  /** The host the connection signed in with for each host template. */
  connectionHosts: z.record(z.string(), z.string()),
  /** The requests the called action declares. */
  routes: z.array(routeSchema),
  /**
   * Path parameters bound to one value: the action's resource property, to
   * the resource the call's capability names.
   */
  values: z.record(z.string(), z.string()),
  /**
   * A content read's own routes (declared-syncs.ts `readSyncContent`),
   * each request bound to `values` and the rest of its path parameters to
   * one of `rows` together, or `free` (`pathMatches`): one row per ID the
   * read asks for, its `{item}` and its parts.
   */
  joint: z
    .strictObject({
      routes: z.array(readRouteSchema),
      rows: z.array(z.record(z.string(), z.string())).min(1),
      free: z.string().min(1).optional(),
    })
    .optional(),
  /**
   * The connection's credential, for this call only: its access token as
   * a bearer token, or an app's API key in the header its record names.
   */
  credential: z.strictObject({
    header: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/u),
    value: z.string().min(1),
    /** The token or key itself, as the vendor issued it. */
    secret: z.string().min(1),
  }),
  /**
   * For a shared connection reached through the company network, the one
   * address its requests go to, as an origin (company-network.ts).
   */
  companyNetwork: z.string().min(1).optional(),
  /**
   * For a session login's connection, which session `credential` is: one
   * the vendor refuses (a 401) is logged in for again, once for that
   * session, and a read sent again with the new one (tokens.ts
   * `sessionAfterRefusal`).
   */
  session: z.number().int().optional(),
  /** When this call's egress closes, in ms since the epoch. */
  expiresAt: z.number().int(),
  /**
   * The largest answer this call reads, in bytes, where it is less than
   * any call's (`maxEgressResponseBytes`): a sign-in's reader of the
   * account's addresses reads one small answer.
   */
  answerBytes: z.number().int().min(1).max(maxEgressResponseBytes).optional(),
});
export type EgressProps = z.infer<typeof egressPropsSchema>;

const knownMethods: ReadonlySet<string> = new Set(httpMethods);

/**
 * The connector's host `url` is for, as declared: one it lists, or a
 * template by its stand-in (`requestHost`).
 */
const declaredHost = (hosts: readonly string[], url: URL): string | undefined =>
  hosts.find((declared) => requestHost(declared) === url.hostname);

/**
 * Refuses a request, and logs it by the connector's own host and a known
 * method only: a host or method the connector's code made up could carry
 * data out into the logs.
 */
export const refuse = (
  call: { connector: string; callId?: string; hosts: readonly string[] },
  reason: string,
  url: URL,
  method: string
): Response => {
  log.warn("egress.refused", {
    connector: call.connector,
    callId: call.callId,
    reason,
    host: declaredHost(call.hosts, url) ?? "other",
    method: knownMethods.has(method) ? method : "other",
  });
  return egressAnswer(
    egressKind.refused,
    "Refused by connect's egress allowlist"
  );
};

/**
 * The route the request is for, on `host` as declared, if the call
 * declares it. In a content or details read (`joint`), `{item}` in the
 * call's other routes (its read action's and its sync's own) is bound
 * too, to one of the items read: a route that names it reaches only the
 * items read (none where no row has one), one that doesn't is matched by
 * `values` alone, and their other parameters take any value their action
 * allows. Nothing matches where `values` binds `{item}` itself beside
 * `joint`: the place's value and an item's would clash.
 */
export const routeFor = (
  { routes, values, joint }: Pick<EgressProps, "routes" | "values" | "joint">,
  method: string,
  host: string,
  url: URL
): Route | undefined => {
  if (joint !== undefined && Object.hasOwn(values, contentItemParameter)) {
    return undefined;
  }
  const on = (route: Route) => route.method === method && route.host === host;
  const items = joint?.rows.flatMap((row) => {
    const item = Object.hasOwn(row, contentItemParameter)
      ? row[contentItemParameter]
      : undefined;
    return item === undefined ? [] : [item];
  });
  const matches = (route: Route): boolean =>
    items === undefined ||
    !pathParameters(route.path).includes(contentItemParameter)
      ? pathMatches(route.path, url.pathname, values)
      : items.some((item) =>
          pathMatches(route.path, url.pathname, {
            ...values,
            [contentItemParameter]: item,
          })
        );
  return (
    routes.find((route) => on(route) && matches(route)) ??
    joint?.routes.find(
      (route) =>
        on(route) && pathMatches(route.path, url.pathname, values, joint)
    )
  );
};

/** Redirects a route's `redirects` hosts may be followed for. */
const followedStatuses: ReadonlySet<number> = new Set([
  301, 302, 303, 307, 308,
]);

/**
 * Where a redirect from `route` leads, if the route follows it there:
 * HTTPS to one of its redirect hosts, on its own port, without credentials
 * in the URL.
 */
const redirectTarget = (
  route: Route,
  from: URL,
  response: Response
): URL | undefined => {
  const location = response.headers.get("location");
  if (
    route.redirects === undefined ||
    location === null ||
    !followedStatuses.has(response.status)
  ) {
    return undefined;
  }
  let target: URL;
  try {
    target = new URL(location, from);
  } catch {
    return undefined;
  }
  const allowed =
    target.protocol === "https:" &&
    target.username === "" &&
    target.password === "" &&
    target.port === "" &&
    route.redirects.some((pattern) =>
      redirectHostMatches(pattern, target.hostname)
    );
  return allowed ? target : undefined;
};

/**
 * The file a download's redirect leads to, fetched from its storage host
 * with nothing of the connector's request, or a failure if it can't be.
 * The host may name any tenant a route's pattern matches: it is logged as
 * the redirect it was, not by name.
 */
const download = async (
  { connector, callId, expiresAt }: EgressProps,
  route: Route,
  target: URL
): Promise<Response> => {
  const logged = { connector, callId, host: "redirect", method: "GET" };
  try {
    const response = await fetch(target, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(Math.max(expiresAt - Date.now(), 1)),
    });
    log.info("egress.request", {
      ...logged,
      route: route.path,
      status: response.status,
    });
    return response;
  } catch {
    log.warn("egress.failed", { ...logged, route: route.path });
    return egressAnswer(egressKind.failed);
  }
};

/**
 * A route's answer, through its download redirect if it has one: the file
 * the redirect leads to, or the answer as it came (a redirect anywhere
 * else is refused after this, as any other is).
 */
const throughDownload = async (
  call: EgressProps,
  route: Route,
  from: URL,
  response: Response
): Promise<Response> => {
  const target = redirectTarget(route, from, response);
  if (target === undefined) {
    return response;
  }
  await response.body?.cancel();
  return await download(call, route, target);
};

/**
 * An answer's headers as the connector gets them: without cookies or
 * what no longer holds for the body, and with every exact copy of the
 * credential, as sent or bare, replaced. A vendor that echoes the
 * request's headers (an error that quotes them) can't hand the connector
 * the credential to send on to a host that doesn't take it. Its body
 * goes as it came: that a vendor encodes it some other way, or echoes it
 * in a body, is the connector's review to catch.
 */
const answerHeaders = (
  response: Response,
  credentials: readonly EgressProps["credential"][]
): Headers => {
  const forms = credentialForms(
    credentials.flatMap(({ value, secret }) => [value, secret])
  );
  const headers = new Headers();
  for (const [name, sent] of response.headers) {
    if (!responseHeadersDropped.has(name)) {
      headers.append(name, withoutCredential(sent, forms));
    }
  }
  return headers;
};

/**
 * The response with its body cut off once its bytes pass the size limit
 * (`limit`): the connector's read fails there, and nothing past it is held
 * in memory. The bytes are counted as they arrive (decoded), never taken
 * from what `content-length` claims. A rate limit's answer says in
 * `retry-after` how long its connection's pause has left (`pausedSeconds`).
 */
const capped = (
  response: Response,
  headers: Headers,
  limit: number,
  pausedSeconds?: number
): Response => {
  if (pausedSeconds !== undefined) {
    headers.set("retry-after", String(pausedSeconds));
  }
  const { body, status, statusText } = response;
  if (body === null) {
    return new Response(null, { status, statusText, headers });
  }
  const reader = body.getReader();
  let bytes = 0;
  const limited = new ReadableStream<Uint8Array>({
    pull: async (controller) => {
      const chunk = await reader.read();
      if (chunk.done) {
        controller.close();
        return;
      }
      const value: unknown = chunk.value;
      if (!(value instanceof Uint8Array)) {
        await reader.cancel();
        controller.error(new TypeError("The response isn't a byte stream"));
        return;
      }
      bytes += value.byteLength;
      if (bytes > limit) {
        await reader.cancel();
        controller.error(new Error(egressTooLargeMessage));
        return;
      }
      controller.enqueue(value);
    },
    cancel: async (reason) => {
      await reader.cancel(reason);
    },
  });
  return new Response(limited, { status, statusText, headers });
};

/**
 * The connector's host and route a request of `call` with `method` to
 * `url` is for, as declared, or why connect's egress refuses it: exactly
 * one of the connector's hosts, a template by its stand-in
 * (`declaredHost`), over HTTPS on its own port, without credentials in the
 * URL, and through the company network its only one; on a route the
 * called action declares (`routeFor`). A template isn't filled here: the
 * egress fills it for the connection (`filledTarget`), and a draft's
 * replay (draft-replay.ts), which has no connection, holds its requests to
 * this alone, so a draft that replays sends only what its approved
 * version could.
 */
export const allowedRequest = (
  call: Pick<EgressProps, "hosts" | "companyNetwork" | "routes" | "values">,
  method: string,
  url: URL
): { declared: string; route: Route } | { refused: "host" | "route" } => {
  const { hosts, companyNetwork } = call;
  const declared = declaredHost(hosts, url);
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== "" ||
    declared === undefined ||
    (companyNetwork !== undefined && hosts.length !== 1)
  ) {
    return { refused: "host" };
  }
  const route = routeFor(call, method, declared, url);
  return route === undefined ? { refused: "route" } : { declared, route };
};

/**
 * The URL a request to `url`, for `declared` of the connector's hosts,
 * goes to on a connection that signed in with `connectionHosts`: a
 * template filled with the host the connection signed in with for it,
 * checked against it again. None where it has none.
 */
const filledTarget = (
  declared: string,
  connectionHosts: EgressProps["connectionHosts"],
  url: URL
): URL | undefined => {
  const host = filledHost(declared, connectionHosts);
  if (host === undefined) {
    return undefined;
  }
  const target = new URL(url);
  target.hostname = host;
  return target;
};

/**
 * The vendor's answer to a request of `call`, whose credential is a
 * session login's (`session` its generation), sent by `send`; each
 * session it went with is added to `credentials`, for `answerHeaders`.
 * Every request goes with the newest session, the one another request
 * logged in for since the call began, if one did. A session the vendor
 * refuses (a 401) is logged in for again, and a read (GET or HEAD) sent
 * again with the new one, once. A write isn't: it may have done
 * something before it was refused (threat model LG9), so it gets the
 * 401, and the next request goes with the new session. Where there is no
 * new session for this call (`sessionAfterRefusal`), a read gets the 401
 * too. `refused`, and nothing is sent, once the connection stopped or
 * moved before the request was sent (`sessionSince`).
 */
const sentWithSession = async (
  env: Env,
  {
    connectionId,
    credential,
    session,
    companyNetwork,
    connectionHosts,
  }: EgressProps & { session: number; connectionId: string },
  method: string,
  send: (sent: EgressProps["credential"]) => Promise<Response | undefined>,
  credentials: EgressProps["credential"][]
): Promise<Response | undefined | "refused"> => {
  const route: SessionRoute = { companyNetwork, connectionHosts };
  const latest = await sessionSince(env, connectionId, session, route);
  if (latest === "refused") {
    return latest;
  }
  const used = latest ?? { credential, generation: session };
  if (latest !== undefined) {
    credentials.push(latest.credential);
  }
  const response = await send(used.credential);
  if (response?.status !== 401) {
    return response;
  }
  const renewed = await sessionAfterRefusal(
    env,
    connectionId,
    used.generation,
    route
  );
  if (renewed === undefined || !(method === "GET" || method === "HEAD")) {
    return response;
  }
  await response.body?.cancel();
  credentials.push(renewed.credential);
  return await send(renewed.credential);
};

/** Says nothing: a request of a run that only reads isn't counted. */
const uncounted = async (): Promise<void> => {
  // Nothing to say.
};

/**
 * A request of `call` checked against the one-write rule and counted, in
 * one step of its run's object (call-writes.ts), where the run can write:
 * how to say it is back, answered or not, or why it is refused. A run
 * that only reads can't break the rule, and isn't counted. One whose
 * object can't be reached is refused (`unreached`), failing closed.
 */
const counted = async (
  env: Env,
  { run, routes }: EgressProps,
  method: string
): Promise<Awaited<ReturnType<typeof admit>> | "unreached"> => {
  if (!writesIn(routes)) {
    return uncounted;
  }
  try {
    return await admit(env, run, isWriteMethod(method));
  } catch (error) {
    log.warn("egress.writes_unreached", errorFields(error));
    return "unreached";
  }
};

/**
 * The egress handler. Reached only as a connector isolate's
 * `globalOutbound`, with props connect sets for one call; without them
 * (another Worker naming this entrypoint), nothing goes out.
 */
export class ConnectorEgress extends WorkerEntrypoint<Env, EgressProps> {
  override async fetch(request: Request): Promise<Response> {
    const props = egressPropsSchema.safeParse(this.ctx.props);
    // A Request's URL is always absolute and parsed.
    const url = new URL(request.url);
    const { method } = request;
    if (!props.success) {
      return refuse(
        { connector: "unknown", hosts: [] },
        "no_call",
        url,
        method
      );
    }
    const call = props.data;
    const {
      connector,
      callId,
      credentialHosts,
      credential,
      companyNetwork,
      expiresAt,
    } = call;
    if (expiresAt <= Date.now()) {
      return refuse(call, "expired", url, method);
    }
    const allowed = allowedRequest(call, method, url);
    if ("refused" in allowed) {
      return refuse(call, allowed.refused, url, method);
    }
    const { declared, route } = allowed;
    const target = filledTarget(declared, call.connectionHosts, url);
    if (target === undefined) {
      return refuse(call, "host", url, method);
    }
    const admitted = await counted(this.env, call, method);
    if (admitted === "no_call") {
      return refuse(call, "no_call", url, method);
    }
    if (typeof admitted === "string") {
      log.warn("egress.refused", {
        connector,
        callId,
        reason: admitted,
        host: declared,
        method,
      });
      // Only a request after a write is refused for good. The others are
      // held back for now (`held`), which the SDK reads as a call that did
      // nothing: a write while another request is out (or one whose `back`
      // wasn't recorded), no write let out before it; and one connect
      // couldn't check, its object down for a moment. A write the object
      // let out that isn't back, or came back unanswered, still ends its
      // run unknown (`endRun`).
      return admitted === "one_write"
        ? egressAnswer(
            egressKind.refused,
            "A call sends at most one write, as its last request: nothing was sent"
          )
        : egressAnswer(
            egressKind.held,
            admitted === "busy"
              ? "A call sends its write only once its other requests are back: nothing was sent"
              : "Connect couldn't check this request against the call's one write just now: nothing was sent. Try again in a moment."
          );
    }
    const carries = credentialHosts.includes(declared);
    /** Whether the request left: a write that never did changed nothing. */
    let left = false;
    /** The status of the provider's answer to it, once it has one. */
    let status: number | undefined;
    const send = async (
      sent: EgressProps["credential"]
    ): Promise<Response | undefined> => {
      // Within the call's window, a resend after a renewal too.
      const remainingMs = expiresAt - Date.now();
      if (remainingMs <= 0) {
        return undefined;
      }
      const headers = new Headers(request.headers);
      // The credential's own header too: the connector can't send another
      // key there, or a second copy that a provider might read first.
      for (const name of [...connectorHeadersRefused, sent.header]) {
        headers.delete(name);
      }
      if (carries) {
        headers.set(sent.header, sent.value);
      }
      left = true;
      try {
        return await outbound(
          this.env,
          companyNetwork
        )(
          new Request(target, {
            method,
            headers,
            body: request.body,
            // A redirect could carry the token to another host: never follow.
            redirect: "manual",
            signal: AbortSignal.timeout(remainingMs),
          })
        );
      } catch {
        log.warn("egress.failed", {
          connector,
          callId,
          host: declared,
          method,
          route: route.path,
        });
        return undefined;
      }
    };
    const credentials = [credential];
    /** The answer, the download's where the route's redirect leads to one. */
    const answered = async (): Promise<Response> => {
      const sent =
        carries && call.session !== undefined && call.connectionId !== null
          ? await sentWithSession(
              this.env,
              {
                ...call,
                connectionId: call.connectionId,
                session: call.session,
              },
              method,
              send,
              credentials
            )
          : await send(credential);
      if (sent === "refused") {
        log.warn("egress.refused", {
          connector,
          callId,
          reason: "connection_changed",
          host: declared,
          method,
        });
        return egressAnswer(
          egressKind.refused,
          "The connection was disconnected, needs signing in again, or was connected again elsewhere since this call began: nothing was sent"
        );
      }
      if (sent === undefined) {
        return egressAnswer(egressKind.failed);
      }
      ({ status } = sent);
      // Hosts, methods, declared paths and statuses only: never the path
      // as sent, the query, headers or bodies (R17, EG7).
      log.info("egress.request", {
        connector,
        callId,
        host: declared,
        method,
        route: route.path,
        status: sent.status,
      });
      // A download: the provider sends the file's pre-authenticated URL on
      // its storage host. It is fetched here, once, with nothing of the
      // connector's request (the token least of all: that URL carries its
      // own authority, and isn't the token's audience), and the connector
      // gets only its answer, never the URL. A second redirect is refused
      // below, as any other is.
      return companyNetwork === undefined
        ? await throughDownload(call, route, target, sent)
        : sent;
    };
    let response: Response | undefined;
    try {
      response = await answered();
    } finally {
      // Its answer's headers are back, or there is none (it failed after
      // it left, or was cut off), or it never left: no longer out, whether
      // or not the connector ever reads its body. A write with no answer
      // leaves its call's outcome unknown; one that never left, none.
      await admitted(status ?? (left ? "unanswered" : "unsent"));
    }
    if (ownAnswers.has(response)) {
      return response;
    }
    // 304 Not Modified goes nowhere; every other 3xx would.
    if (
      response.status >= 300 &&
      response.status < 400 &&
      response.status !== 304
    ) {
      await response.body?.cancel();
      log.warn("egress.refused", {
        connector,
        callId,
        reason: "redirect",
        host: declared,
        method,
      });
      return egressAnswer(egressKind.failed);
    }
    // The provider's answer, or its storage host's for a download.
    const pausedSeconds =
      call.connectionId === null || !carries
        ? undefined
        : await pauseAsked(this.env.DB, call.connectionId, response, {
            connector,
            callId,
          });
    return capped(
      response,
      answerHeaders(response, credentials),
      call.answerBytes ?? maxEgressResponseBytes,
      pausedSeconds
    );
  }

  /** Raw TCP (`cloudflare:sockets`) never leaves: only HTTPS requests. */
  override connect(): never {
    const props = egressPropsSchema.safeParse(this.ctx.props);
    log.warn("egress.refused", {
      connector: props.data?.connector ?? "unknown",
      callId: props.data?.callId,
      reason: "socket",
    });
    throw new Error("Refused by connect's egress allowlist");
  }
}
