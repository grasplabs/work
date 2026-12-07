import { validateValue } from "../common/value-interpreter.ts";
import type { AnySchema } from "../common/value-schema.ts";
import type { Infer } from "../common/value-types.ts";
import { requestHost } from "./hosts.ts";
import type { Route } from "./manifest.ts";
import {
  egressHeader,
  httpMethods,
  isTooLarge,
  pathMatches,
} from "./protocol.ts";
import { providerFetch, segment } from "./provider.ts";
import { isWriteMethod, ToolError } from "./server.ts";

// How a connector's handler reaches its vendor: by the routes its tool
// declares, never by URL. The handler names a route as declared (its path
// template, and its host where the connector has several) and gives its
// path parameters, query and body; the client builds the URL, encodes each
// parameter as one path segment, and sends it through `fetch`, whose only
// way out of the isolate is connect's egress. The token is added there,
// never here.
//
// It sends at most one write per call, as the call's last request: a write
// waits for no answer still out, and once it went out any further request
// is refused. Connect's egress holds the isolate's `fetch` to the same rule,
// so code that goes around this client can't break it either. Connect's
// "nothing was done" (a 429 to the one write) and "outcome unknown" rest
// on that.

/** The HTTP methods a route may have. */
export type RouteMethod = (typeof httpMethods)[number];

/** A route as a tool declares it: `"GET /v1/stock/{sku}"`. */
export type RouteText = `${RouteMethod} ${string}`;

/** A query parameter's value; an undefined or null one is left out. */
export type QueryValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly (string | number | boolean)[];

/** One request to a declared route. */
export interface ApiRequest<Returns extends AnySchema | undefined> {
  /** A value for each `{name}` segment of the route, one segment each. */
  path?: Readonly<Record<string, string | number>>;
  query?: Readonly<Record<string, QueryValue>>;
  /**
   * Headers the request adds, such as `if-match` or `prefer`: lowercase
   * names, values of visible ASCII and spaces. Never one the egress or the
   * body sets (`refusedHeaders`).
   */
  headers?: Readonly<Record<string, string>>;
  /**
   * Sent as JSON; or, with `contentType`, a string or bytes sent as they
   * are. Bytes need `contentType`.
   */
  body?: unknown;
  /**
   * The media type a string or bytes `body` goes out as, such as
   * `text/html` (RFC 9110 `media-type`). Only with such a body.
   */
  contentType?: string;
  /**
   * What the answer is: it is checked against it and typed by it. Without
   * it the answer is `unknown`; the tool's `returns` checks what the
   * handler makes of it either way.
   */
  returns?: Returns;
  /** `bytes`: the answer is the body's exact bytes, without `returns`. */
  as?: "bytes";
}

/** An answer, as the request's `returns` types it. */
export type ApiAnswer<Returns extends AnySchema | undefined> =
  Returns extends AnySchema ? Infer<Returns> : unknown;

interface Send {
  (
    route: string,
    request: ApiRequest<undefined> & { as: "bytes" }
  ): Promise<Uint8Array>;
  <Returns extends AnySchema | undefined = undefined>(
    route: string,
    request?: ApiRequest<Returns> & { as?: undefined }
  ): Promise<ApiAnswer<Returns>>;
}

/** The vendor's API, as one tool's routes allow it. */
export interface Api {
  get: Send;
  head: Send;
  post: Send;
  put: Send;
  patch: Send;
}

const routeText = /^(?<method>[A-Z]+) (?<target>\S+)$/u;

/** A base path: literal segments, each after a slash, none a dot segment. */
const basePath = /^(?:\/(?!\.\.?(?:\/|$))[\w.~-]+)+$/u;

const isRouteMethod = (method: string): method is RouteMethod =>
  httpMethods.some((each) => each === method);

/**
 * The route `text` names on the connector's `hosts`, under its `base`
 * path: a path on its only host (`GET /items`), or on the host it names
 * (`GET api.example.com/items`), with `base` in front. Throws when it
 * names neither, or `base` isn't a path; the manifest checks the path.
 */
export const routeOf = (
  text: string,
  hosts: readonly string[],
  base = ""
): Route => {
  if (base !== "" && !basePath.test(base)) {
    throw new Error(`"${base}" is not a base path: /api/v2`);
  }
  const { method = "", target = "" } = routeText.exec(text)?.groups ?? {};
  if (!isRouteMethod(method)) {
    throw new Error(`"${text}" is not a route: METHOD /path`);
  }
  const [onlyHost] = hosts;
  if (target.startsWith("/")) {
    if (hosts.length !== 1 || onlyHost === undefined) {
      throw new Error(`"${text}" names no host, and the connector has several`);
    }
    return { method, host: onlyHost, path: `${base}${target}` };
  }
  const slash = target.indexOf("/");
  const host = target.slice(0, Math.max(slash, 0));
  if (slash === -1 || !hosts.includes(host)) {
    throw new Error(`"${text}" names a host the connector doesn't list`);
  }
  return { method, host, path: `${base}${target.slice(slash)}` };
};

const parameter = /\{(?<name>[A-Za-z_]\w*)\}/gu;

/**
 * Headers a request can't add: the credential and the connection, which
 * are the egress's (it strips them, or answers with `grasp-egress`
 * itself); the body's own, which `contentType` and the body set; the
 * hops a proxy records; method overrides, which some vendors honour on a
 * POST, making it a method the route doesn't declare; and path rewrites,
 * which some servers and proxies honour, making it a path the route
 * doesn't declare.
 */
const refusedHeaders: ReadonlySet<string> = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "host",
  "connection",
  "content-length",
  "content-type",
  "transfer-encoding",
  "te",
  "upgrade",
  "forwarded",
  "x-http-method-override",
  "x-http-method",
  "x-method-override",
  "x-original-url",
  "x-rewrite-url",
  egressHeader,
]);

/** A header name: RFC 9110 `token`, lowercase. */
const headerName = /^[!#$%&'*+\-.^_`|~0-9a-z]+$/u;

/** A header value: visible ASCII and spaces, so no CR or LF. */
const headerValue = /^[\u0020-\u007E]*$/u;

/**
 * RFC 9110's `media-type`, exactly: `type "/" subtype`, each a `token`,
 * then `*( OWS ";" OWS [ parameter ] )`, where a parameter's value is a
 * `token` or a `quoted-string`.
 */
const mediaType =
  /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+\/[!#$%&'*+\-.^_`|~0-9A-Za-z]+(?:[ \t]*;[ \t]*(?:[!#$%&'*+\-.^_`|~0-9A-Za-z]+=(?:[!#$%&'*+\-.^_`|~0-9A-Za-z]+|"(?:[\t !#-[\]-~\u0080-\u00FF]|\\[\t \u0021-\u007E\u0080-\u00FF])*"))?)*$/u;

/** Why `headers` can't be sent, if they can't. */
const headersRefusal = (
  headers: Readonly<Record<string, string>>
): string | undefined => {
  for (const [name, value] of Object.entries(headers)) {
    if (!headerName.test(name) || !headerValue.test(value)) {
      return "A header has a lowercase token for its name, and visible ASCII and spaces for its value";
    }
    if (refusedHeaders.has(name) || name.startsWith("x-forwarded-")) {
      return `A request can't set the ${name} header`;
    }
  }
  return undefined;
};

/**
 * What `body` goes out as: JSON; or, with `contentType`, a string or
 * bytes as they are. Undefined when it can't go out.
 */
const bodyOf = ({
  body,
  contentType,
}: Pick<ApiRequest<undefined>, "body" | "contentType">):
  | { headers: Record<string, string>; body?: string | Uint8Array<ArrayBuffer> }
  | undefined => {
  if (contentType === undefined) {
    if (body instanceof Uint8Array) {
      return undefined;
    }
    return body === undefined
      ? { headers: {} }
      : {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        };
  }
  if (
    !mediaType.test(contentType) ||
    !(typeof body === "string" || body instanceof Uint8Array)
  ) {
    return undefined;
  }
  return {
    headers: { "content-type": contentType },
    body: typeof body === "string" ? body : new Uint8Array(body),
  };
};

/** The headers and body `request` goes out with, or why it can't go out. */
const outgoing = (
  request: ApiRequest<AnySchema | undefined>
):
  | { headers: Record<string, string>; body?: string | Uint8Array<ArrayBuffer> }
  | string => {
  const refusal = headersRefusal(request.headers ?? {});
  if (refusal !== undefined) {
    return refusal;
  }
  if (request.as === "bytes" && request.returns !== undefined) {
    return "An answer read as bytes has no returns";
  }
  const sent = bodyOf(request);
  if (sent === undefined) {
    return "A body is JSON, or a string or bytes with a contentType, which is a media type";
  }
  return { ...sent, headers: { ...request.headers, ...sent.headers } };
};

/**
 * `path` with each `{name}` replaced by its value, encoded; undefined if a
 * value is missing, or holds a lone surrogate, which no URL can encode.
 */
const filledPath = (
  path: string,
  values: Readonly<Record<string, string | number>>
): string | undefined => {
  let complete = true;
  const filled = path.replaceAll(parameter, (_match, name: string) => {
    const value = Object.hasOwn(values, name) ? values[name] : undefined;
    if (value === undefined || !String(value).isWellFormed()) {
      complete = false;
      return "";
    }
    return segment(String(value));
  });
  return complete ? filled : undefined;
};

const queryOf = (
  query: Readonly<Record<string, QueryValue>>
): URLSearchParams => {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    for (const each of [value].flat()) {
      if (each !== undefined && each !== null) {
        params.append(name, String(each));
      }
    }
  }
  return params;
};

/** The code a vendor's error answer names, where it names one. */
const errorCodeOf = (body: unknown): string | undefined => {
  if (typeof body !== "object" || body === null) {
    return undefined;
  }
  const error: unknown = Reflect.get(body, "error");
  const code: unknown =
    typeof error === "object" && error !== null
      ? Reflect.get(error, "code")
      : (error ?? Reflect.get(body, "code"));
  return typeof code === "string" ? code : undefined;
};

/** A vendor's answer as JSON: null for an empty one, undefined for one that isn't. */
const jsonOf = (text: string): unknown => {
  if (text === "") {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/**
 * A vendor's answer to a request: checked against its `returns` and typed
 * by it where it has one, else the JSON, or the text where it isn't JSON.
 * Fields `returns` doesn't name are left out, so a field the vendor adds
 * never breaks a call.
 */
const answerOf = <Returns extends AnySchema | undefined>(
  text: string,
  returns: Returns | undefined,
  name: string,
  write: boolean
): ApiAnswer<Returns> => {
  const answer = jsonOf(text);
  if (returns === undefined) {
    // SAFETY: `unknown` without `returns`.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    return (answer === undefined ? text : answer) as ApiAnswer<Returns>;
  }
  const checked =
    answer === undefined
      ? undefined
      : validateValue(returns.descriptor, answer, { unknownFields: "drop" });
  if (checked !== undefined && checked.issues === undefined) {
    // SAFETY: checked against `returns`, which is what types it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    return checked.value as ApiAnswer<Returns>;
  }
  // More than a check reads (`valueLimits.steps`): a read asked for too
  // much, which the caller fixes by asking for less. A write's answer
  // still leaves what it did unknown.
  if (
    !write &&
    checked?.issues.some(({ code }) => code === "value.too_complex") === true
  ) {
    throw new ToolError(`${name}'s answer is too large to read: ask for less`, {
      code: "too_large",
    });
  }
  // A write the vendor took went through, and what it made can't be told.
  throw new ToolError(`${name}'s answer isn't what the connector expects`, {
    code: "failed",
    outcomeUnknown: write,
  });
};

/**
 * How a vendor's error answers read, where they differ from the default:
 * the code an answer names (`{ error: { code } }`, or `{ code }`), whether
 * an answer other than a 429 is a rate limit, whether a 401 or 403 refuses
 * a whole service to the app Grasp connects with rather than the
 * connection's access (`service_off`: an API the vendor has switched off
 * for that app, which no connection fixes; none by default), whether one
 * refuses a service because the company's own settings at the vendor
 * switched it off for Grasp (`org_blocked`: whoever manages the vendor at
 * the company switches it on, and no connection fixes it; none by
 * default), and the statuses it refuses a request as not valid with (400
 * and 422).
 */
export interface VendorErrors {
  code?: (body: unknown) => string | undefined;
  isThrottled?: (status: number, code: string | undefined) => boolean;
  isServiceOff?: (status: number, code: string | undefined) => boolean;
  isOrgBlocked?: (status: number, code: string | undefined) => boolean;
  invalid?: readonly number[];
}

/**
 * What a call's API knows of its connector: its vendor's name in the
 * errors a caller sees (`title`), the hosts it may reach, those its
 * connection's credential goes to, the path its routes are under, and how
 * its vendor's error answers read.
 */
export interface ApiConnector {
  title: string;
  hosts: readonly string[];
  credentialHosts: readonly string[];
  base?: string;
  errors?: VendorErrors;
}

/**
 * `error` as an answer from a host the connection's credential doesn't go
 * to stands for: a rate limit there (a public API's, a second server's) is
 * not the connection's, so it fails the call as `unavailable`, with its
 * wait, and connect pauses nothing for it, as its egress doesn't.
 */
const fromAnotherHost = (error: unknown): unknown =>
  error instanceof ToolError && error.details?.code === "throttled"
    ? new ToolError(error.message, {
        ...error.details,
        code: "unavailable",
        notPerformed: error.notPerformed,
        reason: error.reason,
      })
    : error;

/**
 * What a request's failure stands for: a read's answer past what connect's
 * egress reads of one, cut off while it came, is a read that asked for too
 * much, which the caller fixes by asking for less, as an answer too
 * complex to check (`answerOf`). A write's answer cut off stays a failure
 * of unknown outcome.
 */
const sentFailure = (name: string, write: boolean, error: unknown): unknown =>
  !write && isTooLarge(error)
    ? new ToolError(`${name}'s answer is too large to read: ask for less`, {
        code: "too_large",
      })
    : error;

/**
 * The API one call of a tool may use: its `routes` on the connector's
 * hosts under its base, its vendor's error answers read as its `errors`
 * say. A refusal of another route names whose routes they are (`owner`):
 * a tool's, or a sync's, which reads its own besides its action's.
 */
export const apiFor = (
  { title: name, hosts, credentialHosts, base = "", errors = {} }: ApiConnector,
  routes: readonly Route[],
  owner: "tool" | "sync" = "tool"
): { api: Api; wrote: () => boolean } => {
  const vendor = providerFetch({
    name,
    errorCodeOf: errors.code ?? errorCodeOf,
    ...(errors.isThrottled === undefined
      ? {}
      : { isThrottled: errors.isThrottled }),
    ...(errors.isServiceOff === undefined
      ? {}
      : { isServiceOff: errors.isServiceOff }),
    ...(errors.isOrgBlocked === undefined
      ? {}
      : { isOrgBlocked: errors.isOrgBlocked }),
    invalidStatuses: errors.invalid ?? [400, 422],
  });
  let wrote = false;
  /** Whether the write's own answer says it did nothing. */
  let writeDidNothing = false;
  /** Whether the write may have done something: sent, and not refused. */
  const took = (): boolean => wrote && !writeDidNothing;
  let pending = 0;
  /**
   * The connector's own mistake, refused before anything is sent: nothing
   * was done, unless its write may have done something before it.
   */
  const refused = (message: string): ToolError =>
    new ToolError(message, {
      code: "failed",
      notPerformed: !took(),
      outcomeUnknown: took(),
    });
  const send = (method: RouteMethod): Send => {
    const sendOne = async (
      route: string,
      request: ApiRequest<AnySchema | undefined> = {}
    ): Promise<unknown> => {
      let target: Route;
      try {
        target = routeOf(`${method} ${route}`, hosts, base);
      } catch {
        throw refused(`${method} ${route} isn't one of the ${owner}'s routes`);
      }
      if (
        !routes.some(
          (each) =>
            each.method === target.method &&
            each.host === target.host &&
            each.path === target.path
        )
      ) {
        throw refused(`${method} ${route} isn't one of the ${owner}'s routes`);
      }
      const write = isWriteMethod(method);
      if (wrote || (write && pending > 0)) {
        throw refused("A tool sends at most one write, as its last request");
      }
      const path = filledPath(target.path, request.path ?? {});
      const url = new URL(`https://${requestHost(target.host)}${path ?? ""}`);
      // Egress's own rule: each value is one segment of plain text, so a
      // value it would refuse is refused here, before anything is sent, as
      // the egress refuses it: an input no call can send, not a mistake of
      // the connector's to try again.
      if (path === undefined || !pathMatches(target.path, url.pathname)) {
        throw new ToolError(
          `${method} ${route} needs a value for each path parameter: one segment, not "." or "..", with no character egress refuses (/ \\ ? # % ; : or a control)`,
          { code: "egress_refused" }
        );
      }
      url.search = queryOf(request.query ?? {}).toString();
      const sent = outgoing(request);
      if (typeof sent === "string") {
        throw refused(sent);
      }
      wrote = write;
      pending += 1;
      let answer: string | Uint8Array;
      try {
        const response = await vendor.fetch(url, { method, ...sent });
        answer =
          request.as === "bytes"
            ? new Uint8Array(await response.arrayBuffer())
            : await response.text();
      } catch (error) {
        const failure = sentFailure(name, write, error);
        // Refused (a throttle, a 4xx, egress) rather than lost on the way.
        writeDidNothing ||=
          write && failure instanceof ToolError && !failure.outcomeUnknown;
        throw credentialHosts.includes(target.host)
          ? failure
          : fromAnotherHost(failure);
      } finally {
        pending -= 1;
      }
      return typeof answer === "string"
        ? answerOf(answer, request.returns, name, write)
        : answer;
    };
    // SAFETY: bytes for `as: "bytes"`, else the answer `returns` checked
    // and types, as `Send`'s overloads say.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    return sendOne as Send;
  };
  return {
    api: {
      get: send("GET"),
      head: send("HEAD"),
      post: send("POST"),
      put: send("PUT"),
      patch: send("PATCH"),
    },
    wrote: took,
  };
};
