import { httpMethods } from "@grasp-os/runtime/connector";

// How a connector's tool is named: from its route, never by choice (the
// mirror rule, GRA-2319). A tool is one route of the vendor's API, and its
// name follows from that route, so two connectors for one API, written
// apart, name their tools alike:
//
// - The family is the route's collection: its literal segments, joined by
//   dots (`GET /deals/{id}/followers` is the family `deals.followers`). A
//   route is a path under the API's base path (`/api/v2`), which the
//   connector declares once and its HTTP client puts in front of every
//   route, so a version or an `/api` prefix never names a tool. A version
//   segment left in a path (`/gmail/v1/users`, where one connector reaches
//   several APIs, each with its own version) names none either.
// - The action is `list` for GET on a collection that answers a page, `get`
//   for GET on an item, `create` for POST on a collection, `update` for
//   PATCH or PUT on an item. No route is a DELETE. A route ends on an item
//   when its last segment is a parameter.
// - Where the vendor's spec names the operation by the route's last
//   literal, that literal is no collection but the operation: it is the
//   action, and the literals before it are the family. Its operation name
//   is the literal, or ends in it after a dot. Google names
//   `/gmail/v1/users/{userId}/messages/send` `gmail.users.messages.send`
//   and Graph names `/users/{id}/sendMail` `users.user.sendMail`, so they
//   are `gmail.users.messages.send` and `users.sendMail`. Without a spec, a
//   POST there can't be told from a create (`POST /deals/{id}/followers`),
//   and is one. Only the literal names the tool, never the rest of the
//   vendor's name, which no rule reads alike across vendors.
// - Any other route takes the vendor's operation name as its action. So do
//   two operations that would otherwise take the same name (PATCH and PUT
//   on one item), which only a spec can say.
//
// The generator names what it generates with this, and the mirror check
// holds every other tool to it.

/** The methods a connector's route may take, as the SDK has them. */
export type HttpMethod = (typeof httpMethods)[number];

/** The actions a route's method and shape name; any other is the vendor's. */
export const standardActions: ReadonlySet<string> = new Set([
  "list",
  "get",
  "create",
  "update",
  "delete",
]);

export type Segment =
  | { readonly kind: "literal"; readonly text: string }
  | { readonly kind: "parameter"; readonly name: string };

export interface Route {
  readonly method: HttpMethod;
  /** The path as the route declares it, under the API's base path. */
  readonly path: string;
  readonly segments: readonly Segment[];
}

/**
 * A literal segment: RFC 3986's unreserved characters, never `.` or `..`
 * (checked apart), so no route can climb out of the API's base path or
 * carry a query, a fragment or an encoded character.
 */
const literalSegment = /^[A-Za-z0-9._~-]+$/u;

/**
 * A parameter segment: one plain name, maybe after a literal prefix that
 * ends in a colon, which the value never holds (`19:{chat}`, as every Teams
 * chat's ID starts, the template's own as the SDK has it).
 */
const parameterSegment =
  /^(?:[A-Za-z0-9._~-]+:)?\{(?<name>[A-Za-z_]\w{0,63})\}$/u;

/**
 * A part of a tool's name: a family's segment or an action. What an MCP
 * tool's name may hold, less the dot that joins the parts.
 */
const namePart = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/u;

/** A tool's whole name: MCP's own limit on its length. */
export const nameMaxLength = 128;

const methods: ReadonlySet<string> = new Set(httpMethods);

export const isRouteMethod = (text: string): text is HttpMethod =>
  methods.has(text);

/**
 * A version segment, which never names a tool: `v` and a major, maybe a
 * dotted minor, maybe an alpha or beta with its number (`v1`, `v1.0`,
 * `v2beta1`), and nothing else, so a collection that only starts with a
 * `v` (`views`, `v1users`, `vbeta`) still names one.
 */
const versionSegment = /^v\d+(?:\.\d+)?(?:(?:alpha|beta)\d+)?$/u;

/** Whether a literal segment is an API version (`versionSegment`). */
export const isVersion = (text: string): boolean => versionSegment.test(text);

/** The action each method takes on an item. */
const itemActions: Partial<Readonly<Record<HttpMethod, string>>> = {
  GET: "get",
  PATCH: "update",
  PUT: "update",
};

/** Whether `text` may be a part of a tool's name. */
export const isNamePart = (text: string): boolean =>
  namePart.test(text) && !(text in Object.prototype);

/**
 * Reads a path as segments, or undefined for one no route may take: not
 * absolute, an empty, dot or encoded segment, a parameter beside text in
 * one segment, or the same parameter twice.
 */
export const pathSegments = (path: string): Segment[] | undefined => {
  if (!path.startsWith("/")) {
    return undefined;
  }
  const parts = path === "/" ? [] : path.slice(1).split("/");
  const segments: Segment[] = [];
  const names = new Set<string>();
  for (const part of parts) {
    const parameter = parameterSegment.exec(part)?.groups?.name;
    if (parameter !== undefined) {
      if (names.has(parameter)) {
        return undefined;
      }
      names.add(parameter);
      segments.push({ kind: "parameter", name: parameter });
    } else if (literalSegment.test(part) && part !== "." && part !== "..") {
      segments.push({ kind: "literal", text: part });
    } else {
      return undefined;
    }
  }
  return segments;
};

/** A route as a tool declares it, its path whatever shape it takes. */
export interface DeclaredRoute {
  readonly method: HttpMethod;
  /** The host it names, where its connector has several. */
  readonly host: string | undefined;
  readonly path: string;
}

/**
 * Reads a declared route, `GET /deals`, or undefined. A route that names
 * its host (`GET api.example.com/deals`, where a connector has several) is
 * read by its path.
 */
export const readRoute = (route: string): DeclaredRoute | undefined => {
  const space = route.indexOf(" ");
  const method = route.slice(0, space);
  const target = route.slice(space + 1);
  const slash = target.indexOf("/");
  if (space === -1 || slash === -1 || !isRouteMethod(method)) {
    return undefined;
  }
  return {
    method,
    host: slash === 0 ? undefined : target.slice(0, slash),
    path: target.slice(slash),
  };
};

/**
 * The route a tool is named from, of the `routes` it declares: its one
 * write, if it has one, else the read it declares first. Undefined where
 * it declares no route that can be read.
 */
export const primaryRoute = (routes: readonly string[]): string | undefined => {
  const readable = routes.filter((route) => readRoute(route) !== undefined);
  const write = readable.find((route) => {
    const method = readRoute(route)?.method;
    return method !== "GET" && method !== "HEAD";
  });
  return write ?? readable[0];
};

/** What a route's name is made from, or why no name follows from it. */
export type RouteName =
  | {
      readonly family: string;
      /** Undefined where the vendor's operation name is the action. */
      readonly action: string | undefined;
    }
  | { readonly problem: string };

/**
 * The family and the standard action of a route. `pages` says whether the
 * route answers a page, which makes GET on a collection `list`.
 * `operation` is the vendor's name for it, where its spec gives one: the
 * route's last literal is its action where that names it.
 */
export const routeName = (
  route: Route,
  pages: boolean,
  operation?: string
): RouteName => {
  const family = route.segments.flatMap((segment) =>
    segment.kind === "literal" && !isVersion(segment.text) ? [segment.text] : []
  );
  const rest = route.segments;
  if (family.length === 0) {
    return { problem: `${route.path} names no collection.` };
  }
  const unnamed = family.find((part) => !isNamePart(part));
  if (unnamed !== undefined) {
    return {
      problem: `The segment ${JSON.stringify(unnamed)} of ${route.path} can't be part of a tool's name.`,
    };
  }
  const last = rest.at(-1);
  if (
    last?.kind === "literal" &&
    !isVersion(last.text) &&
    family.length > 1 &&
    (operation === last.text || operation?.endsWith(`.${last.text}`) === true)
  ) {
    return { family: family.slice(0, -1).join("."), action: last.text };
  }
  const item = last?.kind === "parameter";
  const { method } = route;
  let action: string | undefined;
  if (item) {
    action = itemActions[method];
  } else if (method === "GET" && pages) {
    action = "list";
  } else if (method === "POST") {
    action = "create";
  }
  return { family: family.join("."), action };
};

/** A tool's name from its family and action, or undefined if too long. */
export const toolName = (
  family: string,
  action: string
): string | undefined => {
  const name = `${family}.${action}`;
  return name.length <= nameMaxLength ? name : undefined;
};
