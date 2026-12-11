import {
  httpMethods,
  isNeverTool,
  ruledDeclaration,
} from "@grasp-os/runtime/connector";
import type { DeclaredMail, RuledRoute } from "@grasp-os/runtime/connector";
import { isImplicitAction } from "@grasp-os/runtime/host";
import type { Json } from "@grasp-os/shared/json";

import { shortened } from "./shortened.ts";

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
//   vendor's name, which no rule reads alike across vendors. It names only
//   a route the rest of the rule gives a standard action (a POST, or a GET
//   answering a page), never with a standard action's name or a member an
//   App can't list (`then`), and only where the tool rules class the tool
//   no lower by it than by its standard name: a vendor that names a
//   create by its collection (`chat.channels.messages` for
//   `POST /channels/{id}/messages`) leaves it `channels.messages.create`.
// - Any other route takes the vendor's operation name as its action. So do
//   two operations that would otherwise take the same name (PATCH and PUT
//   on one item), which only a spec can say.
//
// - A second tool on one route: where a vendor serves two things a
//   connector must keep apart on one route (Drive lists a shared drive's
//   files and a person's own on `GET /drive/v3/files`, one the company's
//   and one the person's own), one tool takes the route's name and each
//   other puts one part of its own before the action, saying what it
//   narrows the route to: `drive.files.list` and `drive.files.own.list`.
//   Only beside the tool that takes the route's name, only before a
//   standard action, and never with a standard action's name or a version
//   (`qualifiedBy`). And only where the tool rules, reading its input and
//   routes and whether it declares it only reads (a vendor's GET may
//   change something), class it by its name no lower than by the route's
//   (`classedNoLower`): the rules read words in a name, and a part can
//   change what they find (`events.draft.create` writes a draft, which
//   reaches none of its attendees; `comments.own.update` parts a comment
//   from the change that would send it; `access.own.update` pushes the
//   change out of the words that make it one Grasp never runs). A tool
//   declares the routes it sends and no other: none is declared for a
//   name.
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

/**
 * What the tool rules read of a tool besides its name and input
 * (`ruledDeclaration`): whether it declares that it only reads, its routes
 * as it sends them, and its mail.
 */
export interface RuledShape {
  /**
   * Whether it declares that it only reads, which its method doesn't say:
   * a vendor's GET may change something, and a read may be sent as a POST.
   */
  readonly readOnly: boolean;
  readonly routes: readonly RuledRoute[];
  readonly mail?: DeclaredMail;
}

/** The vendor's name for a route's operation, and its tool's `ruled` shape. */
export interface VendorOperation {
  readonly operation: string;
  readonly ruled: RuledShape;
}

/** An input with no properties: the rules then read a name by itself. */
const noInput = { type: "object" };

/**
 * Whether the tool rules class a tool named `named` no
 * lower than one named `plain` (`ruledDeclaration` from the least a tool
 * may claim, as `ruled`, taking `input`): never run where that one is, and
 * no stricter in what it changes or whom it reaches. Whether it only reads
 * is what it declares (`RuledShape.readOnly`), never its method's guess.
 *
 * Naming by the vendor's operation reads no input, so a tool's name never
 * depends on its fields, which a tool held to its vendor's spec may
 * narrow. They read its mail, as a mail tool that only sorts its mailbox
 * writes no conversation, whatever its name's words, so its vendor's name
 * may class it no lower only with that mail. So a change to a tool's mail
 * can change its name, which the mirror check then refuses until the tool
 * is renamed. A second tool on one route is held with its input
 * (`qualifiedBy`).
 */
export const classedNoLower = (
  named: string,
  plain: string,
  { readOnly, routes, mail }: RuledShape,
  input: Json = noInput
): boolean => {
  const least = { readOnly, reach: "own" as const };
  const byNamed = ruledDeclaration(named, input, least, routes, mail);
  const byPlain = ruledDeclaration(plain, input, least, routes, mail);
  return (
    (!isNeverTool(plain) || isNeverTool(named)) &&
    (byPlain.readOnly || !byNamed.readOnly) &&
    (byPlain.reach !== "others" || byNamed.reach === "others")
  );
};

/**
 * The part a tool named `name` puts before `action` in the route's name,
 * `family.action`, as a second tool on that route may (the rule above):
 * one part, before a standard action, itself no standard action's name
 * and no version. Undefined for any other name. Whether another tool
 * takes the route's name, and whether the part classes the tool lower
 * (`classedNoLower`, with its input), is the mirror check's to say.
 */
export const qualifiedBy = (
  name: string,
  { family, action }: { family: string; action: string }
): string | undefined => {
  const start = `${family}.`;
  const end = `.${action}`;
  const part =
    name.startsWith(start) && name.endsWith(end)
      ? name.slice(start.length, name.length - end.length)
      : "";
  return standardActions.has(action) &&
    isNamePart(part) &&
    !standardActions.has(part) &&
    !isVersion(part) &&
    name.length <= nameMaxLength
    ? part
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

/**
 * The family and the standard action of a route. `pages` says whether the
 * route answers a page, which makes GET on a collection `list`. `vendor`
 * is the vendor's name for its operation, where its spec gives one: the
 * route's last literal is its action where that names it, as the rule
 * above has it.
 */
export const routeName = (
  route: Route,
  pages: boolean,
  vendor?: VendorOperation
): RouteName => {
  const family = route.segments.flatMap((segment) =>
    segment.kind === "literal" && !isVersion(segment.text) ? [segment.text] : []
  );
  const rest = route.segments;
  if (family.length === 0) {
    return { problem: `${shortened(route.path)} names no collection.` };
  }
  const unnamed = family.find((part) => !isNamePart(part));
  if (unnamed !== undefined) {
    return {
      problem: `The segment ${JSON.stringify(shortened(unnamed))} of ${shortened(route.path)} can't be part of a tool's name.`,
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
  const plain = { family: family.join("."), action };
  const literal = last?.kind === "literal" ? last.text : undefined;
  if (
    vendor === undefined ||
    action === undefined ||
    literal === undefined ||
    isVersion(literal) ||
    family.length < 2 ||
    standardActions.has(literal) ||
    isImplicitAction(literal) ||
    (vendor.operation !== literal && !vendor.operation.endsWith(`.${literal}`))
  ) {
    return plain;
  }
  const named = { family: family.slice(0, -1).join("."), action: literal };
  return classedNoLower(
    `${named.family}.${literal}`,
    `${plain.family}.${action}`,
    vendor.ruled
  )
    ? named
    : plain;
};

/** A tool's name from its family and action, or undefined if too long. */
export const toolName = (
  family: string,
  action: string
): string | undefined => {
  const name = `${family}.${action}`;
  return name.length <= nameMaxLength ? name : undefined;
};
