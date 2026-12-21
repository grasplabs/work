import type { ValueDescriptor } from "../common/value-descriptor.ts";
import { httpMethods } from "./protocol.ts";
import { truncate } from "./truncate.ts";

// The SDK, spec generator and compiler must agree on one public name.
// A module path or local export name never enters the contract.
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

export interface NamingRoute {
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
 * ends in a colon, which the value never holds (`19:{chat}`, as some IDs
 * start, the template's own as the SDK has it).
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
 * A path less the `.json` that ends it (`/orders.json`, `/orders/{id}.json`):
 * it says how the answer is written, not what it is of. Not where the rest
 * of its segment is only dots (`/.json`, `/..json`, `/...json`): that
 * segment stays as written, never a dot segment, and names nothing.
 */
export const withoutFormat = (path: string): string =>
  path.replace(/(?<=[^/.][^/]*)\.json$/u, "");

/**
 * Reads a path as segments, or undefined for one no route may take: not
 * absolute, an empty, dot or encoded segment, a parameter beside text in
 * one segment, or the same parameter twice. A `.json` that ends the path
 * is no part of its last segment (`withoutFormat`).
 */
export const pathSegments = (path: string): Segment[] | undefined => {
  if (!path.startsWith("/")) {
    return undefined;
  }
  const parts = path === "/" ? [] : withoutFormat(path).slice(1).split("/");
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

/**
 * The page an answer is, if it is one: `page(item)`'s `{ items, next }` and
 * nothing else, or `countedPage(item)`'s, whose `next` is a whole number
 * (`counted`).
 */
export const pageIn = (
  answer: ValueDescriptor
): { item: ValueDescriptor; counted: boolean } | undefined => {
  if (answer.kind !== "object" || answer.nullable) {
    return undefined;
  }
  const { items, next, ...rest } = answer.fields;
  const page =
    Object.keys(rest).length === 0 &&
    items?.kind === "array" &&
    !items.nullable &&
    items.presence === "required" &&
    (next?.kind === "string" || (next?.kind === "number" && next.integer)) &&
    next.nullable &&
    next.presence === "required";
  return page
    ? { item: items.item, counted: next.kind === "number" }
    : undefined;
};

/** What a route's name is made from, or why no name follows from it. */
export type RouteName =
  | {
      readonly family: string;
      /** Undefined where the vendor's operation name is the action. */
      readonly action: string | undefined;
    }
  | { readonly problem: string };

export const standardRouteName = (
  route: NamingRoute,
  pages: boolean
): RouteName => {
  const family = route.segments.flatMap((segment) =>
    segment.kind === "literal" && !isVersion(segment.text) ? [segment.text] : []
  );
  const rest = route.segments;
  if (family.length === 0) {
    return { problem: `${truncate(route.path)} names no collection.` };
  }
  const unnamed = family.find((part) => !isNamePart(part));
  if (unnamed !== undefined) {
    return {
      problem: `The segment ${JSON.stringify(truncate(unnamed))} of ${truncate(route.path)} can't be part of a tool's name.`,
    };
  }
  const last = rest.at(-1);
  const { method } = route;
  let action: string | undefined;
  if (last?.kind === "parameter") {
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
export { truncate } from "./truncate.ts";

/** The checked public name of an array registration. No guessing at vendor operations. */
export const registeredName = (
  routes: readonly string[],
  returns: ValueDescriptor
): string => {
  const route = readRoute(primaryRoute(routes) ?? "");
  const segments = route && pathSegments(route.path);
  if (!route || !segments) {
    throw new Error("Cannot derive a tool name without a valid primary route");
  }
  const name = standardRouteName(
    { ...route, segments },
    pageIn(returns) !== undefined
  );
  if ("problem" in name) {
    throw new Error(name.problem);
  }
  const key =
    name.action === undefined ? undefined : toolName(name.family, name.action);
  if (key === undefined) {
    throw new Error(
      `Register an explicit vendor operation name for ${route.path}`
    );
  }
  return key;
};
