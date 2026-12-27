import type { ValueDescriptor } from "@grasp-os/runtime/app";
import { toolContractOf } from "@grasp-os/runtime/connector";
import type { ConnectorManifest } from "@grasp-os/runtime/connector";
import type { DeclaredShapes } from "@grasp-os/runtime/connector/declared";
import {
  isNamePart,
  nameMaxLength,
  pathSegments,
  primaryRoute,
  readRoute,
  isVersion,
  standardActions,
  pageIn,
} from "@grasp-os/runtime/connector/names";
import type {
  DeclaredRoute,
  HttpMethod,
} from "@grasp-os/runtime/connector/names";
import {
  descriptorFromText,
  isPathSegment,
  validateValue,
} from "@grasp-os/runtime/host";
import {
  specListSchema,
  specSchemeSchema,
  specUrlSchema,
} from "@grasp-os/shared/connector-specs";
import { canonicalText } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import { permissionActionSchema } from "@grasp-os/shared/permissions";
import { z } from "zod";

import { servedElsewhere } from "./openapi.ts";
import type { Spec, SpecOperation } from "./openapi.ts";
import { classedNoLower, qualifiedBy, routeName } from "./tool-names.ts";
import type { RuledShape } from "./tool-names.ts";

// The mirror rule, checked for every connector's tools whoever wrote them
// (GRA-2319): a tool is one route of the vendor's API, its primary route,
// named from that route (tool-names.ts), with the vendor's own parameter
// and field names, and a list answers `{ items, next }`. Narrowing is
// allowed: a tool may take fewer arguments, fix values, keep fewer fields
// of an answer, and read before it writes.
//
// The primary route is the tool's one write, if it has one (sent last, as
// the API holds it), else the read it declares first. Every other route is
// a GET, of any family, on the connector's hosts: a check before a write
// (whose mailbox, whether a list is shared) or a write's `find`. A path the
// naming rule can't name (`/drive/root:/{name}:/content`) takes the vendor's
// operation name, and only such a path does. Renaming and reshaping are
// refused.
//
// Every tool is held to the naming rule, and each argument named after a
// path parameter that fills a whole segment of its routes to one segment,
// exactly as the egress sends one there; a parameter inside literal text
// (`('{id}')`) is held to the egress's looser rule by `api`, which refuses
// a value the egress wouldn't send before anything goes out. Where the
// vendor's spec is known
// (a generated connector, or one narrowed from it), each tool on one of its
// routes is held to the spec's operation field by field: an argument or a
// field the vendor doesn't have is a renamed one. A connector written by
// hand may instead have the vendor's operation name for each route its
// tools are named from, derived from the vendor's spec, which says where a
// route's last literal is the operation, not a collection (tool-names.ts).

/** A tool as the check reads it: what its definition declares. */
export interface MirrorTool {
  readonly name: string;
  /** Its one write, or else its first read, is the route it is named from. */
  readonly routes: readonly string[];
  readonly args: Readonly<Record<string, ValueDescriptor>>;
  readonly returns: ValueDescriptor;
  /** Its input as its manifest's contract has it, which the tool rules read. */
  readonly input: Json;
  /** What the tool rules read of it besides its name and input (tool-names.ts). */
  readonly ruled: RuledShape;
}

/**
 * A descriptor as code of unknown origin answered it, checked as one read
 * from text is (`descriptorFromText`): refused unless it is one.
 */
const descriptorSchema = z.unknown().transform((value, context) => {
  try {
    return descriptorFromText(JSON.stringify(value));
  } catch (error) {
    context.addIssue({
      code: "custom",
      message: error instanceof Error ? error.message : String(error),
    });
    return z.NEVER;
  }
});

/**
 * Printable ASCII and no space: what a route's target, a domain, a base and
 * a scheme are written in. Nothing a connector says of itself can then start
 * a line of what the build prints.
 */
const unspaced = /^[!-~]+$/u;

/** A route as a connector declares it: `GET /items/{id}`, its host first where it has several. */
const routeTextSchema = z
  .string()
  .max(2048)
  .regex(/^[A-Z]+ [!-~]+$/u);

/**
 * {@link DeclaredShapes} as a connector's isolate answered it (connect's
 * build): anything else is refused, a tool named as no manifest's action
 * may be (`permissionActionSchema`) and text that isn't a route, a path or
 * a digest too.
 */
export const declaredShapesSchema: z.ZodType<DeclaredShapes> = z.strictObject({
  domain: z.string().max(253).regex(unspaced).optional(),
  base: z.string().max(2048).regex(unspaced).optional(),
  openapi: z
    .strictObject({
      url: specUrlSchema,
      sha256: z.string().regex(/^[0-9a-f]{64}$/u),
      scheme: specSchemeSchema.optional(),
      server: specUrlSchema.optional(),
      list: specListSchema.optional(),
    })
    .optional(),
  tools: z.record(
    permissionActionSchema,
    z.strictObject({
      routes: z.array(routeTextSchema),
      args: z.record(z.string(), descriptorSchema),
      returns: descriptorSchema,
    })
  ),
});

/** What breaks the rule: of a tool, or of a route the vendor's names name. */
export type MirrorProblem =
  | { readonly tool: string; readonly message: string }
  | { readonly route: string; readonly message: string };

const listShape = "A list answers page(item): { items, next }.";

/** A path's shape: its parameters' names left out. */
export const shapeOf = (path: string): string =>
  path.replaceAll(/\{[^{}]*\}/gu, "{}");

type Side = "args" | "returns";

/** The strings or numbers a scalar holds, all of them for its kind's. */
const valuesOf = (
  descriptor: ValueDescriptor
): readonly unknown[] | undefined => {
  if (descriptor.kind === "enum") {
    return descriptor.values;
  }
  return descriptor.kind === "literal" ? [descriptor.value] : undefined;
};

/** A string's format, if it has one. */
const formatOf = (descriptor: ValueDescriptor): string | undefined =>
  descriptor.kind === "string"
    ? ["email", "datetime", "date", "url", "segment"].find(
        (name) =>
          Object.hasOwn(descriptor, name) &&
          Reflect.get(descriptor, name) === true
      )
    : undefined;

/**
 * Whether an argument put into a path parameter is one segment whatever it
 * holds: a string held to `segment`, a number, or fixed values that each
 * are one.
 */
const isOneSegment = (descriptor: ValueDescriptor): boolean => {
  if (descriptor.nullable) {
    return false;
  }
  if (descriptor.kind === "string") {
    return descriptor.segment === true;
  }
  return (
    descriptor.kind === "number" ||
    valuesOf(descriptor)?.every(
      (value) =>
        typeof value === "number" ||
        (typeof value === "string" && isPathSegment(value))
    ) === true
  );
};

/** Each argument a tool's routes put into a path parameter that isn't one segment. */
const pathArgsOf = (
  tool: MirrorTool,
  routes: readonly DeclaredRoute[]
): string[] => {
  const names = new Set(
    routes.flatMap(({ path }) =>
      (pathSegments(path) ?? []).flatMap((segment) =>
        segment.kind === "parameter" ? [segment.name] : []
      )
    )
  );
  return [...names]
    .filter((name) => {
      const arg = Object.hasOwn(tool.args, name) ? tool.args[name] : undefined;
      return arg !== undefined && !isOneSegment(arg);
    })
    .map(
      (name) =>
        `args.${name} fills the path parameter {${name}}: declare it v.string().segment(), a number or fixed values.`
    );
};

/**
 * Whether a number `inner` takes stays within the bounds `outer` sets
 * (a list's limit, as the reading of its spec bounds it).
 */
const boundsWithin = (
  inner: ValueDescriptor,
  outer: Extract<ValueDescriptor, { kind: "number" }>
): boolean => {
  const { min, max } = outer;
  if (inner.kind === "number") {
    return (
      (min === undefined || (inner.min !== undefined && inner.min >= min)) &&
      (max === undefined || (inner.max !== undefined && inner.max <= max))
    );
  }
  return (
    valuesOf(inner)?.every(
      (value) =>
        typeof value === "number" &&
        (min === undefined || value >= min) &&
        (max === undefined || value <= max)
    ) === true
  );
};

/**
 * Whether every value of a scalar `inner` is one of scalar `outer`'s. Fixed
 * strings are when `outer` takes each, its format included (a `segment`
 * the spec's path parameter has), and numbers when they keep its bounds.
 */
const scalarWithin = (
  inner: ValueDescriptor,
  outer: ValueDescriptor
): boolean => {
  const values = valuesOf(inner);
  if (outer.kind === "string") {
    const format = formatOf(outer);
    const required = { ...outer, presence: "required" as const };
    return inner.kind === "string"
      ? format === undefined || formatOf(inner) === format
      : values?.every(
          (value) =>
            typeof value === "string" &&
            "value" in validateValue(required, value)
        ) === true;
  }
  if (outer.kind === "number") {
    const integers =
      inner.kind === "number"
        ? inner.integer
        : values?.every((value) => Number.isInteger(value)) === true;
    const numbers =
      inner.kind === "number" ||
      values?.every((value) => typeof value === "number") === true;
    return (
      numbers && (integers || !outer.integer) && boundsWithin(inner, outer)
    );
  }
  if (outer.kind === "boolean") {
    return (
      inner.kind === "boolean" ||
      values?.every((value) => typeof value === "boolean") === true
    );
  }
  const allowed = valuesOf(outer);
  if (allowed !== undefined) {
    return values?.every((value) => allowed.includes(value)) === true;
  }
  return outer.kind === "null" && inner.kind === "null";
};

/**
 * Why `inner`'s values aren't all `outer`'s, or undefined if they are. In
 * `args` the tool is inner (what it sends must be what the vendor takes);
 * in `returns` the vendor is (what it answers must be what the tool
 * declares). Either way the tool's fields must be the vendor's.
 */
const within = (
  inner: ValueDescriptor,
  outer: ValueDescriptor,
  side: Side,
  at: string
): string | undefined => {
  if (inner.nullable && !outer.nullable) {
    return side === "args"
      ? `${at} may be null, which the vendor's isn't.`
      : `${at} isn't nullable, but the vendor's answer may be null.`;
  }
  const optional =
    inner.presence !== "required" && outer.presence === "required";
  if (side === "returns" && optional) {
    return `${at} is required, but the vendor's answer may leave it out.`;
  }
  const differs = `${at} doesn't keep the vendor's type.`;
  if (outer.kind === "json") {
    return undefined;
  }
  if (outer.kind === "union") {
    const members = inner.kind === "union" ? inner.members : [inner];
    const kept = members.every((member) =>
      outer.members.some(
        (candidate) => within(member, candidate, side, at) === undefined
      )
    );
    return kept ? undefined : differs;
  }
  if (inner.kind === "union") {
    return inner.members
      .map((member) => within(member, outer, side, at))
      .find((problem) => problem !== undefined);
  }
  if (outer.kind === "array") {
    return inner.kind === "array"
      ? within(inner.item, outer.item, side, `${at}[]`)
      : differs;
  }
  if (outer.kind === "record") {
    return inner.kind === "record"
      ? within(inner.value, outer.value, side, `${at}{}`)
      : differs;
  }
  if (outer.kind === "object") {
    return inner.kind === "object"
      ? // oxlint-disable-next-line no-use-before-define -- an object's fields are values
        fieldsWithin(inner.fields, outer.fields, side, at)
      : differs;
  }
  return scalarWithin(inner, outer) ? undefined : differs;
};

/** An object's fields: the tool's must be the vendor's, each within. */
const fieldsWithin = (
  inner: Readonly<Record<string, ValueDescriptor>>,
  outer: Readonly<Record<string, ValueDescriptor>>,
  side: Side,
  at: string
): string | undefined => {
  const tool = side === "args" ? inner : outer;
  const vendor = side === "args" ? outer : inner;
  for (const [name, own] of Object.entries(tool)) {
    const theirs = Object.hasOwn(vendor, name) ? vendor[name] : undefined;
    const field = `${at}.${name}`;
    if (theirs === undefined) {
      return `${field} isn't a field of the vendor's: keep the vendor's names and shapes.`;
    }
    const problem =
      side === "args"
        ? within(own, theirs, side, field)
        : within(theirs, own, side, field);
    if (problem !== undefined) {
      return problem;
    }
  }
  return undefined;
};

/** A tool's answer against the vendor's: a page of its items, or as it is. */
const answerAgainst = (
  tool: MirrorTool,
  operation: SpecOperation
): string | undefined => {
  if (operation.page === undefined) {
    return within(operation.returns, tool.returns, "returns", "returns");
  }
  const page = pageIn(tool.returns);
  if (page === undefined) {
    return listShape;
  }
  // Given back as the argument that asks for the next page, so of its type.
  const { item, counted, offset } = operation.page;
  if (page.counted !== (counted?.number === true || offset !== undefined)) {
    return page.counted
      ? "Its next page isn't asked for with a number: it answers page(item), whose next is text."
      : "Its next page is asked for with a number: it answers countedPage(item), whose next is one.";
  }
  return within(item, page.item, "returns", "returns.items[]");
};

/** A tool's name, path, arguments and answer against the vendor's operation. */
const againstOperation = (
  tool: MirrorTool,
  route: DeclaredRoute,
  operation: SpecOperation
): string[] => {
  const vendorArgs =
    operation.args.kind === "object" ? operation.args.fields : {};
  return [
    tool.name === operation.name
      ? undefined
      : `${operation.method} ${operation.path} is named ${operation.name}.`,
    route.path === operation.path
      ? undefined
      : `Its route renames the vendor's path parameters: ${operation.path}.`,
    fieldsWithin(tool.args, vendorArgs, "args", "args"),
    answerAgainst(tool, operation),
  ].filter((problem) => problem !== undefined);
};

/** The standard actions a method may take, where the path can't say which. */
const impliedActions: Readonly<Record<HttpMethod, readonly string[]>> = {
  GET: ["get", "list"],
  HEAD: [],
  POST: ["create"],
  PUT: ["update"],
  PATCH: ["update"],
};

/**
 * A tool on a path the naming rule can't read (`/drive/root:/{name}:/content`):
 * named `<family>.<the vendor's operation name>`, the family its leading
 * segments. A standard action there follows the vendor's operation name,
 * and is only the one its method takes.
 */
const againstUnreadable = (
  tool: MirrorTool,
  { method, path }: DeclaredRoute
): string[] => {
  const family: string[] = [];
  for (const part of path.slice(1).split("/")) {
    if (!isNamePart(part)) {
      break;
    }
    if (!isVersion(part)) {
      family.push(part);
    }
  }
  if (family.length === 0) {
    return [`${path} names no collection.`];
  }
  const prefix = `${family.join(".")}.`;
  const parts = tool.name.startsWith(prefix)
    ? tool.name.slice(prefix.length).split(".")
    : [];
  const action = parts.at(-1) ?? "";
  const vendors =
    tool.name.length <= nameMaxLength &&
    parts.length > 0 &&
    parts.every(isNamePart) &&
    // A standard action follows a vendor's part: alone, it would name the
    // family's own route.
    (!standardActions.has(action) ||
      (parts.length > 1 && impliedActions[method].includes(action)));
  if (!vendors) {
    return [
      `${method} ${path} is named ${prefix}<the vendor's operation name>.`,
    ];
  }
  return action === "list" && pageIn(tool.returns) === undefined
    ? [listShape]
    : [];
};

/**
 * A tool's name against its route, where no spec says more than, maybe,
 * the vendor's `operation` name for it. `beside` names the connector's
 * other tools named from the same route: beside the one that takes the
 * route's name, a tool may put a part of its own before the action
 * (`qualifiedBy`).
 */
const againstRoute = (
  tool: MirrorTool,
  route: DeclaredRoute,
  operation: string | undefined,
  beside: readonly string[]
): string[] => {
  const segments = pathSegments(route.path);
  if (segments === undefined) {
    return againstUnreadable(tool, route);
  }
  const pages = pageIn(tool.returns) !== undefined;
  const naming = routeName(
    { ...route, segments },
    pages,
    operation === undefined ? undefined : { operation, ruled: tool.ruled }
  );
  if ("problem" in naming) {
    return [naming.problem];
  }
  const prefix = `${naming.family}.`;
  const action = tool.name.startsWith(prefix)
    ? tool.name.slice(prefix.length)
    : undefined;
  const problems: string[] = [];
  if (naming.action !== undefined && action !== naming.action) {
    const plain = `${prefix}${naming.action}`;
    const part = beside.includes(plain)
      ? qualifiedBy(tool.name, { family: naming.family, action: naming.action })
      : undefined;
    if (part === undefined) {
      problems.push(`${route.method} ${route.path} is named ${plain}.`);
    } else if (
      // The tool rules read the part, and the tool's input, as they read
      // any name: by it the tool may not class lower than by the route's.
      !classedNoLower(tool.name, plain, tool.ruled, tool.input)
    ) {
      problems.push(
        `${route.method} ${route.path} is named ${plain}, and the tool rules class ${tool.name} lower than that.`
      );
    }
  }
  const vendors =
    action !== undefined && isNamePart(action) && !standardActions.has(action);
  if (naming.action === undefined && !vendors) {
    problems.push(
      `${route.method} ${route.path} is named ${prefix}<the vendor's operation name>.`
    );
  }
  if (tool.name.endsWith(".list") && !pages) {
    problems.push(listShape);
  }
  return problems;
};

/**
 * The vendor's name for each route a connector's tools are named from
 * (`primaryRoute`), by the route as its tool declares it, or null where
 * the vendor's spec has none: derived from the spec, for a connector
 * written by hand.
 */
export type OperationNames = ReadonlyMap<string, string | null>;

/** The file beside a connector's entry that keeps its `OperationNames`. */
export const operationNamesFile = "operations.json";

/**
 * The `operationNamesFile`, as scripts/connectors/connector-operations.ts derives it:
 * the vendor's documents it read, each at its URL with the SHA-256 of its
 * content, and each route's name.
 */
export const operationNamesSchema = z.strictObject({
  sources: z
    .array(
      z.strictObject({
        url: z.url(),
        sha256: z.string().regex(/^[0-9a-f]{64}$/u),
      })
    )
    .min(1),
  operations: z.record(z.string(), z.string().nullable()),
});

const key = (method: string, path: string): string =>
  `${method} ${shapeOf(path)}`;

/**
 * Holds a connector's tools to the mirror rule, and to the vendor's spec
 * where the connector declares one, or else to the vendor's `names` for
 * its routes where it has them, which must name every tool's route and
 * no other.
 */
export const checkMirror = (
  tools: readonly MirrorTool[],
  spec?: Spec,
  names?: OperationNames
): MirrorProblem[] => {
  const byShape = new Map(
    (spec?.operations ?? []).map((operation) => [
      key(operation.method, operation.path),
      operation,
    ])
  );
  const skipped = new Map(
    (spec?.skipped ?? []).map(({ method, path, reason }) => [
      key(method, path),
      reason,
    ])
  );
  /** Why a route of a tool held to the spec is none of its operations. */
  const missing = (route: DeclaredRoute): string => {
    const reason = skipped.get(key(route.method, route.path));
    return reason === undefined
      ? `${route.method} ${route.path} isn't an operation of the vendor's spec.`
      : `${route.method} ${route.path} makes no tool: ${reason}`;
  };
  /**
   * Why a route calls a host its spec doesn't. One its connector doesn't
   * list, `defineConnector` already refuses.
   */
  const offHost = ({ method, host, path }: DeclaredRoute): string[] =>
    spec === undefined || host === undefined || host === spec.host
      ? []
      : [`${method} ${host}${path} isn't on the spec's host ${spec.host}.`];
  /** The tool against the route it is named from, declared as `text`. */
  const againstPrimary = (
    tool: MirrorTool,
    route: DeclaredRoute,
    text: string
  ): string[] => {
    const operation = byShape.get(key(route.method, route.path));
    if (operation !== undefined) {
      return againstOperation(tool, route, operation);
    }
    if (spec !== undefined) {
      return [missing(route)];
    }
    if (names !== undefined && !names.has(text)) {
      return [
        `The vendor's operation names don't say what ${text} is named: derive them again from the vendor's spec.`,
      ];
    }
    return againstRoute(
      tool,
      route,
      names?.get(text) ?? undefined,
      tools.flatMap((other) =>
        other !== tool && primaryRoute(other.routes) === text
          ? [other.name]
          : []
      )
    );
  };
  /** Why a route besides the primary one isn't a read the tool may make. */
  const againstOther = (route: DeclaredRoute): string[] => {
    if (route.method !== "GET") {
      return [
        `${route.method} ${route.path} isn't a GET, as a tool's other routes are.`,
      ];
    }
    // A skipped operation is still the vendor's to read, unless it is on
    // another server, which a route under the spec's base never reaches.
    const shape = key(route.method, route.path);
    const reason = skipped.get(shape);
    const vendors =
      byShape.has(shape) ||
      (reason !== undefined && reason !== servedElsewhere);
    return spec === undefined || vendors
      ? []
      : [
          `${route.method} ${route.path} isn't an operation of the vendor's spec.`,
        ];
  };
  const named = new Set<string>();
  const found = tools.flatMap((tool) => {
    const declared = tool.routes.map(readRoute);
    const routes = declared.filter((route) => route !== undefined);
    const writes = routes.filter(
      ({ method }) => method !== "GET" && method !== "HEAD"
    );
    const text = primaryRoute(tool.routes);
    const primary =
      text === undefined ? undefined : declared[tool.routes.indexOf(text)];
    if (text === undefined || primary === undefined) {
      return [
        { tool: tool.name, message: "It declares no route it is named from." },
      ];
    }
    named.add(text);
    const problems = [
      ...(routes.length < declared.length
        ? ["A route it declares can't be read."]
        : []),
      ...(writes.length > 1
        ? [`It declares ${writes.length} writes, and a tool sends one.`]
        : []),
      ...againstPrimary(tool, primary, text),
      ...routes
        .filter((route) => route !== primary && !writes.includes(route))
        .flatMap(againstOther),
      ...routes.flatMap(offHost),
      ...pathArgsOf(tool, routes),
    ];
    return problems.map((message) => ({ tool: tool.name, message }));
  });
  // A name for a route no tool is named from is one the vendor's names
  // were derived for and no tool has any more.
  const unused = [...(names?.keys() ?? [])]
    .filter((route) => !named.has(route))
    .map((route) => ({
      route,
      message:
        "No tool is named from it, but the vendor's operation names say what it is named: derive them again from the vendor's spec.",
    }));
  return [...found, ...unused];
};

/** A route as connect enforces it: its method, host and whole path. */
const routeKey = ({
  method,
  host,
  path,
}: {
  method: string;
  host: string;
  path: string;
}): string => `${method} ${host}${path}`;

/**
 * A connector's tools as the mirror rule reads them, from what its isolate
 * answered: the shapes it declares (`DeclaredShapes`) and the manifest it
 * makes. Each tool is held to its manifest action's routes, which are what
 * connect enforces, as the connector declares them (under its `base`,
 * naming the host where it has several); its shapes' routes must be the
 * same, or the shapes say of one tool what another does. Its shapes must
 * make its manifest's contract (`toolContractOf`), the JSON Schemas of
 * its arguments and answer that connect and core check calls by, so the
 * rule reads what is served; what JSON Schema doesn't say (a trim, a
 * default, the table an ID names) stays the code's word. The manifest
 * also says what the tool rules read of each tool besides its name
 * (`declarationProblem`). A tool the manifest doesn't have is a problem
 * of its own, as is one the manifest has and the shapes don't.
 */
export const mirrorToolsOf = (
  declared: DeclaredShapes,
  manifest: ConnectorManifest
): { tools: MirrorTool[]; problems: MirrorProblem[] } => {
  const tools: MirrorTool[] = [];
  const problems: MirrorProblem[] = [];
  const base = declared.base ?? "";
  const [onlyHost] = manifest.hosts;
  const single = manifest.hosts.length === 1 ? onlyHost : undefined;
  for (const [name, each] of Object.entries(declared.tools)) {
    const action = Object.hasOwn(manifest.actions, name)
      ? manifest.actions[name]
      : undefined;
    if (action === undefined) {
      problems.push({ tool: name, message: "It isn't in its manifest." });
      continue;
    }
    const { routes, mail, resource } = action;
    const off = routes.find(({ path }) => !path.startsWith(`${base}/`));
    if (off !== undefined) {
      problems.push({
        tool: name,
        message: `Its manifest's route ${routeKey(off)} isn't under the connector's base ${JSON.stringify(base)}.`,
      });
      continue;
    }
    // As the connector declares them: under its base, and naming the
    // host only where it has several (define.ts `routeOf`).
    const texts = routes.map(
      ({ method, host, path }) =>
        `${method} ${host === single ? "" : host}${path.slice(base.length)}`
    );
    const enforced = routes.map(routeKey);
    const shaped = each.routes.map((text) => {
      const route = readRoute(text);
      const host = route?.host ?? single;
      return route === undefined || host === undefined
        ? text
        : routeKey({
            method: route.method,
            host,
            path: `${base}${route.path}`,
          });
    });
    if (
      shaped.length !== enforced.length ||
      shaped.some((route, index) => route !== enforced[index])
    ) {
      problems.push({
        tool: name,
        message: `Its shapes declare the routes ${shaped.join(", ") || "none"}, and its manifest ${enforced.join(", ") || "none"}: a tool's shapes are of the routes connect lets it call.`,
      });
      continue;
    }
    const contract = toolContractOf(
      each.args,
      each.returns,
      action.takesFiles === true
    );
    if (canonicalText(contract) !== canonicalText(action.contract)) {
      problems.push({
        tool: name,
        message:
          "Its shapes make other JSON Schemas than its manifest's contract: a tool's shapes are of the arguments and the answer it serves.",
      });
      continue;
    }
    tools.push({
      name,
      routes: texts,
      args: each.args,
      returns: each.returns,
      input: action.contract.input,
      ruled: {
        readOnly: action.readOnly,
        routes,
        mail:
          mail === undefined || resource === null
            ? undefined
            : { mailbox: resource, sortsOnly: mail === true },
      },
    });
  }
  for (const name of Object.keys(manifest.actions)) {
    if (!Object.hasOwn(declared.tools, name)) {
      problems.push({
        tool: name,
        message: "Its manifest has it, but it declares no such tool.",
      });
    }
  }
  return { tools, problems };
};
