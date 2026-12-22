import { v } from "@grasp-os/runtime/app";
import type { ValueDescriptor } from "@grasp-os/runtime/app";
import {
  descriptionMaxLength,
  hostSchema,
  hostTemplateOf,
  jsonSchemaOf,
  keyHeaderSchema,
  plainEndpointSchema,
  neverIn,
  routeSchema,
  ruledDeclaration,
  signInScopesSchema,
} from "@grasp-os/runtime/connector";
import type { DeclaredSpec } from "@grasp-os/runtime/connector";
import {
  isNamePart,
  isRouteMethod,
  pathSegments,
  standardActions,
  toolName,
  truncate,
} from "@grasp-os/runtime/connector/names";
import type { HttpMethod, Segment } from "@grasp-os/runtime/connector/names";
import type { SpecList, ToolReach } from "@grasp-os/shared/connect";
import { isRecord } from "@grasp-os/shared/json";

import { documentOf, SpecError } from "./openapi-document.ts";
import {
  built,
  fieldsOf,
  list,
  OperationError,
  record,
  schemaOf,
} from "./openapi-schemas.ts";
import type { Modifiable, Reading, Schema } from "./openapi-schemas.ts";
import { routeName } from "./tool-names.ts";

/** The methods OpenAPI names an operation by, in its own order. */
const specMethods = [
  "GET",
  "PUT",
  "POST",
  "DELETE",
  "OPTIONS",
  "HEAD",
  "PATCH",
  "TRACE",
] as const;

// The OpenAPI generator's reading of a spec (GRA-2319): a vendor's spec, read
// by a conformant parser (Scalar's: upgraded to 3.1 and dereferenced,
// with nothing fetched, each part read checked first: openapi-document.ts),
// as the tools it becomes, one per operation. The generator writes them as source (openapi-source.ts) and
// the mirror check holds tools to them (mirror.ts).
//
// A spec is a vendor's text, so it is read as hostile: every name it gives
// is checked before it can reach source (a tool's name by the mirror rule,
// a route by the route grammar, a field's name by `v`), and a schema that
// refers to itself, nests too deep or grows too large is cut off. What
// can't be typed is left out and said: an optional parameter or a field of
// an answer is dropped, which makes a narrower tool, and an operation that
// can't be called without it is skipped with the reason.

/** How long an OAuth scope's description may be; the rest is cut. */
const scopeDescriptionMaxLength = 1000;

/** Where a list's answer names its next page, by the vendor's name for it. */
const nextNames: ReadonlySet<string> = new Set([
  "next_cursor",
  "nextCursor",
  "next_page_token",
  "nextPageToken",
]);

/** The statuses an operation's answer is read from, the first one present. */
const successes = ["200", "201", "202", "203", "204", "205", "206", "2XX"];

/**
 * How a connector signs in, as the spec's security schemes say and the
 * SDK's `auth` takes it: OAuth 2.0's authorization code, or a key in a
 * header (a bearer token is one, after `Bearer `). Whose account a
 * sign-in is, no spec says: the connector adds it.
 */
export type SpecAuth =
  | {
      readonly kind: "oauth2";
      readonly authorizeUrl: string;
      readonly tokenUrl: string;
      readonly scopes: Readonly<Record<string, string>>;
    }
  | {
      readonly kind: "apiKey";
      readonly header: string;
      readonly prefix?: string;
    };

/** One argument the route takes outside the body. */
interface SpecParameter {
  readonly name: string;
  readonly in: "path" | "query";
  /** For an array sent as one value: what joins its items. */
  readonly separator?: string;
}

/** A list's answer: where its items are, and how its next page is asked for. */
interface SpecPage {
  readonly item: ValueDescriptor;
  /** Keys from the answer to its items; none when the answer is the list. */
  readonly items: readonly string[];
  /** Keys from the answer to the cursor; undefined when it names none. */
  readonly next: readonly string[] | undefined;
  /**
   * The query parameter that counts the pages, from 1, if one does, and
   * whether it is a number: `next` is then one, to be given as it.
   */
  readonly counted?: { readonly name: string; readonly number: boolean };
  /**
   * The query parameters that skip a number of items and ask for at most
   * a number, where the list is read so, and the most a page may ask for:
   * `next` is then the offset after the page, a number to be given as it.
   */
  readonly offset?: {
    readonly offset: string;
    readonly limit: string;
    readonly most: number;
  };
}

/** One operation, as the tool it becomes. */
export interface SpecOperation {
  readonly name: string;
  readonly method: HttpMethod;
  /** The route's path as the spec keys it, under the API's base path. */
  readonly path: string;
  readonly description: string;
  readonly readOnly: boolean;
  readonly scopes: readonly string[];
  readonly parameters: readonly SpecParameter[];
  /** The body's fields, among the arguments beside the parameters. */
  readonly body: readonly string[];
  /** An object: every parameter and body field, as the vendor names them. */
  readonly args: ValueDescriptor;
  /** The vendor's answer, or undefined where it answers nothing. */
  readonly answer: ValueDescriptor | undefined;
  /** The answer as the tool gives it: the vendor's, or a page of it. */
  readonly returns: ValueDescriptor;
  readonly page: SpecPage | undefined;
  /** Whether the tool gives the answer, which has no fixed shape, as `answer`. */
  readonly wrapped: boolean;
}

/**
 * What a spec is read with that it doesn't say, or says wrong: recorded
 * beside its hash (`DeclaredSpec`), as the same spec read otherwise is
 * other tools.
 */
export type SpecReading = Pick<DeclaredSpec, "scheme" | "server" | "list">;

/** A method OpenAPI names an operation by. */
type SpecMethod = (typeof specMethods)[number];

/**
 * An operation the spec has and no tool is made from: its method and its
 * path as the spec keys it, in full, and why.
 */
interface SkippedOperation {
  readonly method: SpecMethod;
  readonly path: string;
  readonly reason: string;
}

export interface Spec {
  /** SHA-256 of the spec's text, in hex. */
  readonly sha256: string;
  readonly host: string;
  /** The path every route starts with, `/api/v2`, or `` for none. */
  readonly base: string;
  readonly auth: SpecAuth | undefined;
  readonly operations: readonly SpecOperation[];
  readonly skipped: readonly SkippedOperation[];
}

type Node = Readonly<Record<string, unknown>>;

const text = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

/** A spec's text on one line; empty where it isn't text. */
const oneLine = (value: unknown): string =>
  (text(value) ?? "").replaceAll(/\s+/gu, " ").trim();

const quoted = (value: string): string => JSON.stringify(truncate(value));

const sha256 = async (input: string): Promise<string> => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input)
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
};

const serverVariable = /\{(?<name>[^{}]*)\}/gu;

/** The address of the spec's one server, its variables at their defaults. */
const serverIn = (document: Node, url: string): URL => {
  const server = record(list(document.servers)[0]);
  const template = text(server.url);
  if (template === undefined) {
    throw new SpecError("The spec names no server.");
  }
  const variables = record(server.variables);
  const filled = template.replaceAll(serverVariable, (...match: unknown[]) => {
    const name = text(record(match.at(-1)).name) ?? "";
    const fallback = text(record(variables[name]).default);
    if (fallback === undefined) {
      throw new SpecError(
        `The server's variable ${quoted(name)} has no default.`
      );
    }
    return fallback;
  });
  if (!URL.canParse(filled, url)) {
    throw new SpecError("The spec's server isn't a URL.");
  }
  return new URL(filled, url);
};

/**
 * The API's host, and the path every route starts with: the spec's one
 * server's, or `given`'s, whose host may be a template filled per
 * connection (`{company}.example.com`), always under the vendor's name: a
 * whole host (`{host}`) would leave a spec of one API to any server.
 */
const serverOf = (
  document: Node,
  url: string,
  given: string | undefined
): { host: string; base: string } => {
  if (given !== undefined && !URL.canParse(given)) {
    throw new SpecError("The server given isn't a URL.");
  }
  const address =
    given === undefined ? serverIn(document, url) : new URL(given);
  if (
    address.protocol !== "https:" ||
    address.username !== "" ||
    address.password !== "" ||
    address.search !== "" ||
    address.hash !== ""
  ) {
    throw new SpecError("The spec's server must be a plain HTTPS address.");
  }
  const base = address.pathname.replace(/\/$/u, "");
  const segments = pathSegments(base === "" ? "/" : base);
  if (
    segments === undefined ||
    segments.some((segment) => segment.kind !== "literal")
  ) {
    throw new SpecError("The spec's server has a path no route may take.");
  }
  // Only the connector may say its host differs per connection.
  const template =
    given === undefined ? undefined : hostTemplateOf(address.host);
  const isHost =
    hostSchema.safeParse(address.host).success ||
    typeof template?.suffix === "string";
  if (!isHost) {
    throw new SpecError("The spec's server isn't a host a connector may call.");
  }
  return { host: address.host, base };
};

/** An OAuth endpoint the SDK takes, or undefined. */
const endpointOf = (value: unknown): string | undefined => {
  const candidate = text(value);
  return plainEndpointSchema.safeParse(candidate).success
    ? candidate
    : undefined;
};

const oauthOf = (scheme: Node): SpecAuth | undefined => {
  const flow = record(record(scheme.flows).authorizationCode);
  const authorizeUrl = endpointOf(flow.authorizationUrl);
  const tokenUrl = endpointOf(flow.tokenUrl);
  const scopes = Object.fromEntries(
    Object.entries(record(flow.scopes)).flatMap(([scope, description]) =>
      typeof description === "string"
        ? [[scope, description.slice(0, scopeDescriptionMaxLength)]]
        : []
    )
  );
  return authorizeUrl === undefined || tokenUrl === undefined
    ? undefined
    : { kind: "oauth2", authorizeUrl, tokenUrl, scopes };
};

/** A scheme as the sign-in it becomes, or undefined for one not supported. */
const authOf = (scheme: Node): SpecAuth | undefined => {
  if (scheme.type === "oauth2") {
    return oauthOf(scheme);
  }
  // HTTP header names are case-insensitive; a connector's are lowercase.
  const header = text(scheme.name)?.toLowerCase();
  if (scheme.type === "apiKey" && scheme.in === "header") {
    return keyHeaderSchema.safeParse(header).success && header !== undefined
      ? { kind: "apiKey", header }
      : undefined;
  }
  const bearer = text(scheme.scheme)?.toLowerCase() === "bearer";
  return scheme.type === "http" && bearer
    ? { kind: "apiKey", header: "authorization", prefix: "Bearer " }
    : undefined;
};

/** The order the connector picks among the schemes a spec offers. */
const preference: Readonly<Record<SpecAuth["kind"], number>> = {
  oauth2: 0,
  apiKey: 1,
};

/** The scheme a connector signs in with; no sign-in where it writes its own. */
interface ChosenScheme {
  readonly name: string;
  readonly auth: SpecAuth | undefined;
}

/**
 * The scheme the connector signs in with: `wanted`, the name the spec
 * gives it, where the connector picks one, or else the one people sign in
 * with most easily among those the operations take. An HTTP scheme other
 * than `bearer` is taken only by its name: no spec says in full what goes
 * in its header, so the connector writes its own sign-in.
 */
const chosenScheme = (
  document: Node,
  requirements: readonly unknown[],
  wanted: string | undefined
): ChosenScheme | undefined => {
  const schemes = record(record(document.components).securitySchemes);
  const used = new Set(
    requirements.flatMap((requirement) => Object.keys(record(requirement)))
  );
  const candidates = [...used].flatMap((name) => {
    const auth = authOf(record(schemes[name]));
    return auth === undefined ? [] : [{ name, auth }];
  });
  if (wanted === undefined) {
    candidates.sort(
      (a, b) => preference[a.auth.kind] - preference[b.auth.kind]
    );
    return candidates[0];
  }
  const named =
    candidates.find((candidate) => candidate.name === wanted) ??
    (used.has(wanted) && record(schemes[wanted]).type === "http"
      ? { name: wanted, auth: undefined }
      : undefined);
  if (named === undefined) {
    throw new SpecError(
      `No operation signs in with a scheme ${quoted(wanted)} the connector can use.`
    );
  }
  return named;
};

/**
 * The scopes an operation needs under the chosen scheme, from the first
 * requirement that scheme meets alone (one naming two schemes needs both at
 * once). Every scope a requirement lists is needed, as OpenAPI reads it.
 */
const scopesOf = (
  requirements: readonly unknown[],
  scheme: ChosenScheme | undefined
): string[] => {
  if (requirements.length === 0) {
    return [];
  }
  for (const requirement of requirements) {
    const names = Object.keys(record(requirement));
    if (names.length === 0) {
      return [];
    }
    if (
      scheme !== undefined &&
      names.length === 1 &&
      names[0] === scheme.name
    ) {
      // Only OAuth 2.0 has scopes: under any other scheme the list names
      // roles, which OpenAPI 3.1 says are not exchanged in-band (Security
      // Requirement Object), so a sign-in asks for none of them.
      if (scheme.auth?.kind !== "oauth2") {
        return [];
      }
      const scopes = list(record(requirement)[scheme.name]).filter(
        (scope): scope is string => typeof scope === "string"
      );
      const declared = scheme.auth.scopes;
      if (scopes.some((scope) => !Object.hasOwn(declared, scope))) {
        throw new OperationError(
          "It needs a scope its sign-in doesn't declare."
        );
      }
      return scopes;
    }
  }
  throw new OperationError("It needs a sign-in the connector doesn't use.");
};

const scalarKinds: ReadonlySet<string> = new Set([
  "string",
  "number",
  "boolean",
  "literal",
  "enum",
]);

/** What joins an array's items in a query sent as one value, by style. */
const separators: Readonly<Record<string, string>> = {
  form: ",",
  spaceDelimited: " ",
  pipeDelimited: "|",
};

interface Declared {
  readonly name: string;
  readonly where: string;
  readonly node: Node;
}

/**
 * How a query sends an array, by the parameter's style: item by item (the
 * exploded form), joined into one value, or undefined for a style not sent.
 */
const arrayStyle = (node: Node): { separator?: string } | undefined => {
  const style = text(node.style) ?? "form";
  const exploded =
    node.explode === undefined ? style === "form" : node.explode === true;
  if (exploded) {
    return style === "form" ? {} : undefined;
  }
  return Object.hasOwn(separators, style)
    ? { separator: separators[style] }
    : undefined;
};

/**
 * Whether a value names every key it may hold, as a tool's arguments must
 * throughout (the runtime's `isClosed`): no record and no free-form JSON.
 */
const isStrict = (descriptor: ValueDescriptor): boolean => {
  if (descriptor.kind === "record" || descriptor.kind === "json") {
    return false;
  }
  if (descriptor.kind === "object") {
    return Object.values(descriptor.fields).every(isStrict);
  }
  if (descriptor.kind === "array") {
    return isStrict(descriptor.item);
  }
  return descriptor.kind !== "union" || descriptor.members.every(isStrict);
};

/** Whether a path segment may hold the value: a string or a number, never null or a boolean. */
const holdsSegment = (descriptor: ValueDescriptor): boolean => {
  if (descriptor.nullable) {
    return false;
  }
  if (descriptor.kind === "literal") {
    return (
      typeof descriptor.value === "string" ||
      typeof descriptor.value === "number"
    );
  }
  return ["string", "number", "enum"].includes(descriptor.kind);
};

/** The OpenAPI formats that make a number a whole one (Format Registry). */
const integerFormats: ReadonlySet<string> = new Set(["int32", "int64"]);

/**
 * A parameter that may be a number or a string (`type: [integer, string]`):
 * the whole number it is where its `format` is an integer's (`int32`, as
 * .NET writes an integer it also reads from its text), so no other text
 * passes; otherwise text, which a path or a query carries either way and
 * which takes every value of both. Any other union is left as it is.
 */
const numberOrText = (
  node: unknown,
  schema: Modifiable | undefined
): Modifiable | undefined => {
  const descriptor = schema?.descriptor;
  if (descriptor?.kind !== "union" || descriptor.nullable) {
    return schema;
  }
  const kinds = new Set(
    descriptor.members.map(({ kind, nullable }) => (nullable ? "" : kind))
  );
  if (kinds.size !== 2 || !kinds.has("number") || !kinds.has("string")) {
    return schema;
  }
  return integerFormats.has(text(record(node).format) ?? "")
    ? v.number().integer()
    : v.string();
};

/**
 * Text in a path as one segment, whatever format the spec gives it: a
 * string has one format, and the route can carry only this one.
 */
const pathTyped = (schema: Modifiable | undefined): Modifiable | undefined =>
  schema?.descriptor.kind === "string" && !schema.descriptor.nullable
    ? v.string().segment()
    : schema;

/** One parameter as an argument, or undefined where it can't be typed. */
const parameterOf = (
  { name, where, node }: Declared,
  segments: readonly Segment[],
  reading: Reading
): { field: Schema; parameter: SpecParameter } | undefined => {
  const inPath = segments.some(
    (segment) => segment.kind === "parameter" && segment.name === name
  );
  if (node.content !== undefined || (where === "path" && !inPath)) {
    return undefined;
  }
  if (where !== "path" && where !== "query") {
    return undefined;
  }
  const read = numberOrText(node.schema, schemaOf(node.schema, reading, 1));
  const schema = where === "path" ? pathTyped(read) : read;
  const descriptor = schema?.descriptor;
  if (schema === undefined || descriptor === undefined) {
    return undefined;
  }
  const required = node.required === true || where === "path";
  const field = required ? schema : schema.optional();
  if (where === "path" && !holdsSegment(descriptor)) {
    return undefined;
  }
  if (scalarKinds.has(descriptor.kind)) {
    return { field, parameter: { name, in: where } };
  }
  const items =
    descriptor.kind === "array" &&
    !descriptor.item.nullable &&
    scalarKinds.has(descriptor.item.kind);
  const sent = where === "query" && items ? arrayStyle(node) : undefined;
  return sent === undefined
    ? undefined
    : { field, parameter: { name, in: where, ...sent } };
};

/** The arguments an operation takes outside its body. */
const parametersOf = (
  declared: readonly unknown[],
  path: string,
  reading: Reading
): {
  fields: Record<string, Schema>;
  parameters: SpecParameter[];
  /** What the spec says of each, by name. */
  notes: string[];
  /** Every parameter it declares, typed or not, and where. */
  named: readonly { readonly name: string; readonly where: string }[];
} => {
  const byKey = new Map<string, Declared>();
  for (const node of declared) {
    const name = text(record(node).name);
    const where = text(record(node).in);
    if (name !== undefined && where !== undefined) {
      byKey.set(`${where} ${name}`, { name, where, node: record(node) });
    }
  }
  const segments = pathSegments(path) ?? [];
  for (const segment of segments) {
    if (segment.kind === "parameter" && !byKey.has(`path ${segment.name}`)) {
      throw new OperationError(
        `Its path parameter ${quoted(segment.name)} isn't declared.`
      );
    }
  }
  const fields: Record<string, Schema> = {};
  const parameters: SpecParameter[] = [];
  const notes: string[] = [];
  for (const entry of byKey.values()) {
    // An argument named as an object's own (`toString`) reads as it when
    // left out: no tool takes one.
    const typed =
      entry.name in Object.prototype
        ? undefined
        : parameterOf(entry, segments, reading);
    const named =
      typed === undefined || Object.hasOwn(fields, entry.name)
        ? undefined
        : built(() => v.object({ [entry.name]: typed.field }));
    if (typed === undefined || named === undefined) {
      if (entry.node.required === true || entry.where === "path") {
        throw new OperationError(
          `Its ${entry.where} parameter ${quoted(entry.name)} can't be typed.`
        );
      }
      continue;
    }
    Object.defineProperty(fields, entry.name, {
      enumerable: true,
      value: typed.field,
    });
    parameters.push(typed.parameter);
    const note = oneLine(entry.node.description);
    if (note !== "") {
      notes.push(`${entry.name}: ${note}`);
    }
  }
  const named = [...byKey.values()].map(({ name, where }) => ({
    name,
    where,
  }));
  return { fields, parameters, notes, named };
};

const jsonMedia = /^application\/(?:[\w.-]+(?:\+[\w.-]+)*\+)?json(?:\s*;.*)?$/u;

/** A request's or an answer's content: whether it has any, and its JSON schema. */
const contentOf = (holder: unknown): { found: boolean; schema: unknown } => {
  const content = record(record(holder).content);
  const media = Object.keys(content).find((type) => jsonMedia.test(type));
  return media === undefined
    ? { found: Object.keys(content).length > 0, schema: undefined }
    : { found: true, schema: record(content[media]).schema };
};

/**
 * A JSON body's fields, each required as the body's schema has it: a body
 * is sent with its required fields, never without them.
 */
const bodyOf = (operation: Node, reading: Reading): Record<string, Schema> => {
  const body = operation.requestBody;
  if (!isRecord(body)) {
    return {};
  }
  const required = body.required === true;
  const { schema } = contentOf(body);
  const fields = isRecord(schema) ? fieldsOf(schema, reading, 1) : undefined;
  if (required && (fields === undefined || Object.keys(fields).length === 0)) {
    throw new OperationError("Its body can't be typed as an object.");
  }
  return fields ?? {};
};

/** The success answer's schema, or undefined where it answers nothing. */
const answerOf = (
  operation: Node,
  reading: Reading
): Modifiable | undefined => {
  const responses = record(operation.responses);
  const code = successes.find((status) => Object.hasOwn(responses, status));
  if (code === undefined) {
    throw new OperationError("It declares no success answer.");
  }
  const { found, schema } = contentOf(responses[code]);
  if (!found) {
    return undefined;
  }
  const answer = schemaOf(schema, reading, 1);
  if (answer === undefined) {
    throw new OperationError("Its answer can't be typed.");
  }
  return answer;
};

/** Where the answer's fields name the next page's cursor, if they do. */
const cursorIn = (
  fields: Readonly<Record<string, ValueDescriptor>>,
  within: readonly string[]
): string[] | undefined => {
  const found = Object.entries(fields).find(
    ([name, field]) => nextNames.has(name) && field.kind === "string"
  );
  return found === undefined ? undefined : [...within, found[0]];
};

/** The page in a GET's answer: the one list it holds, and its cursor. */
const pageOf = (answer: ValueDescriptor): SpecPage | undefined => {
  if (answer.nullable) {
    return undefined;
  }
  // A whole list, or an envelope that names its cursor: one array field
  // beside fields of its own is an item, not a page.
  if (answer.kind === "array") {
    return { item: answer.item, items: [], next: undefined };
  }
  if (answer.kind !== "object") {
    return undefined;
  }
  const entries = Object.entries(answer.fields);
  const lists = entries.flatMap(([name, field]) =>
    field.kind === "array" ? [{ name, item: field.item }] : []
  );
  const [only] = lists;
  if (lists.length !== 1 || only === undefined) {
    return undefined;
  }
  let next = cursorIn(answer.fields, []);
  for (const [name, field] of entries) {
    if (next === undefined && field.kind === "object") {
      next = cursorIn(field.fields, [name]);
    }
  }
  return next === undefined
    ? undefined
    : { item: only.item, items: [only.name], next };
};

/**
 * `{ items, next }`: what every list answers, as `page(item)` declares it,
 * or `countedPage(item)` where its next page is asked for with a number:
 * its pages counted in one, or its items by offset.
 */
const pageDescriptor = ({
  item,
  counted,
  offset,
}: SpecPage): ValueDescriptor => ({
  descriptorVersion: 1,
  nullable: false,
  presence: "required",
  kind: "object",
  fields: {
    items: {
      descriptorVersion: 1,
      nullable: false,
      presence: "required",
      kind: "array",
      item,
    },
    next: (counted?.number === true || offset !== undefined
      ? v.number().integer()
      : v.string()
    ).nullable().descriptor,
  },
});

/**
 * What a tool's description says: what the operation does, how its next
 * page is asked for where the pages are counted, and what the spec says of
 * its parameters, whose types don't say how a date is written or what a
 * filter matches.
 */
const descriptionOf = (
  operation: Node,
  fallback: string,
  counted: string | undefined,
  notes: readonly string[]
): string => {
  const written = oneLine(text(operation.summary) ?? operation.description);
  return [
    written === "" ? fallback : written,
    ...(counted === undefined
      ? []
      : [`For the next page, give \`next\` as \`${counted}\`.`]),
    ...(notes.length === 0 ? [] : [`Arguments: ${notes.join("; ")}`]),
  ]
    .join("\n")
    .slice(0, descriptionMaxLength);
};

interface Candidate {
  /** Unnamed until every operation's standard name is known. */
  readonly operation: SpecOperation;
  readonly operationId: string | undefined;
  readonly family: string;
  readonly action: string | undefined;
}

interface Source {
  readonly method: HttpMethod;
  /** The path as the spec keys it, under the base. */
  readonly key: string;
  /** The API's base path, which the route's requests go under. */
  readonly base: string;
  readonly item: Node;
  readonly operation: Node;
  readonly security: readonly unknown[];
  readonly scheme: ChosenScheme | undefined;
  readonly list: SpecList | undefined;
}

/** Whether an answer has no fixed shape: any JSON, or an object of it. */
const isOpen = (answer: ValueDescriptor): boolean =>
  answer.kind === "json" ||
  (answer.kind === "record" && !answer.nullable && isOpen(answer.value));

/**
 * Whether an argument can be a page's number: a number, or text of no
 * format. A choice, a yes or no, or a date has no page after it.
 */
const takesCount = (argument: ValueDescriptor): boolean =>
  argument.kind === "number" ||
  (argument.kind === "string" &&
    !argument.email &&
    argument.date === undefined &&
    argument.datetime === undefined &&
    argument.url === undefined);

/**
 * Whether a list is read by offset as `listing` says: where its operation
 * declares both the offset and the limit, each only as one query value of
 * text or a number, or, where the API takes them on every list, where it
 * declares neither name anywhere, nor takes either in its body.
 */
const readByOffset = (
  { offset, limit, everyList }: Extract<SpecList, { offset: string }>,
  {
    named,
    parameters,
    fields,
  }: Pick<ReturnType<typeof parametersOf>, "named" | "parameters" | "fields">
): boolean => {
  const names = [offset, limit];
  if (
    everyList === true &&
    names.every(
      (name) =>
        !named.some((declared) => declared.name === name) &&
        !Object.hasOwn(fields, name)
    )
  ) {
    return true;
  }
  // Declared, each is a query parameter only, typed as a count: one in a
  // header, of another type, or that only one of the two names, is the
  // operation's own, never the list's.
  return names.every((name) => {
    const field = Object.hasOwn(fields, name) ? fields[name] : undefined;
    return (
      named.every(
        (declared) => declared.name !== name || declared.where === "query"
      ) &&
      parameters.some(
        (parameter) => parameter.name === name && parameter.in === "query"
      ) &&
      field !== undefined &&
      takesCount(field.descriptor)
    );
  });
};

/**
 * The page in an answer the spec doesn't say is one, where the connector
 * says how the API answers its lists: the answer as the list's handler
 * reads it, its items as typed, or free-form where the answer is.
 */
const listedIn = (
  answer: ValueDescriptor,
  listing: SpecList,
  declared: Pick<
    ReturnType<typeof parametersOf>,
    "named" | "parameters" | "fields"
  >
): { answer: ValueDescriptor; page: SpecPage } | undefined => {
  const { parameters, fields } = declared;
  const { items } = listing;
  const typed = isOpen(answer)
    ? built(() => v.object({ [items]: v.array(v.json()) }))?.descriptor
    : answer;
  const held =
    typed?.kind === "object" &&
    !typed.nullable &&
    Object.hasOwn(typed.fields, items)
      ? typed.fields[items]
      : undefined;
  if (typed === undefined || held?.kind !== "array") {
    return undefined;
  }
  const listed = { item: held.item, items: [items], next: undefined };
  if ("offset" in listing) {
    const { offset, limit, most } = listing;
    return {
      answer: typed,
      page: readByOffset(listing, declared)
        ? { ...listed, offset: { offset, limit, most } }
        : listed,
    };
  }
  const { page } = listing;
  const counter = parameters.some(
    ({ name, in: where }) => where === "query" && name === page
  )
    ? fields[page ?? ""]?.descriptor
    : undefined;
  return {
    answer: typed,
    page: {
      ...listed,
      ...(page !== undefined &&
        counter !== undefined &&
        takesCount(counter) && {
          counted: { name: page, number: counter.kind === "number" },
        }),
    },
  };
};

/**
 * What an operation answers: the vendor's answer, the page in it where a
 * GET on a collection answers one, and what the tool returns of it.
 */
const answeredBy = (
  operation: Node,
  collection: boolean,
  declared: Pick<
    ReturnType<typeof parametersOf>,
    "named" | "parameters" | "fields"
  >,
  listing: SpecList | undefined,
  reading: Reading
): Pick<SpecOperation, "answer" | "page" | "returns" | "wrapped"> => {
  const answer = answerOf(operation, reading)?.descriptor;
  const wrapped = false;
  if (answer === undefined) {
    const returns = v.object({}).descriptor;
    return { answer, page: undefined, returns, wrapped };
  }
  const page = collection ? pageOf(answer) : undefined;
  if (page !== undefined) {
    return { answer, page, returns: pageDescriptor(page), wrapped };
  }
  const listed =
    collection && listing !== undefined
      ? listedIn(answer, listing, declared)
      : undefined;
  if (listed !== undefined) {
    return { ...listed, returns: pageDescriptor(listed.page), wrapped };
  }
  if (isOpen(answer)) {
    // A tool answers an object whose fields it names: the vendor's answer,
    // of whose shape the spec says nothing, is one of them.
    return {
      answer: v.json().descriptor,
      page,
      returns: v.object({ answer: v.json() }).descriptor,
      wrapped: true,
    };
  }
  if (answer.kind !== "object" || answer.nullable) {
    throw new OperationError("Its answer isn't an object.");
  }
  return { answer, page, returns: answer, wrapped };
};

/**
 * What an operation takes, as the page in its answer is asked for: its
 * arguments, the parameters it sends and the notes on them, and the
 * argument its `next` is given as, if one is. A list read by offset takes
 * the offset, from 0, and the limit, from 1 to the most a page may ask
 * for, each a whole number the caller may leave out, in place of what the
 * operation declares of them or beside what it declares, with a note on
 * each it doesn't declare.
 */
const takenBy = (
  page: SpecPage | undefined,
  declared: ValueDescriptor,
  {
    fields,
    parameters,
    notes,
  }: {
    fields: Readonly<Record<string, Schema>>;
    parameters: readonly SpecParameter[];
    notes: readonly string[];
  }
): {
  args: ValueDescriptor;
  parameters: readonly SpecParameter[];
  notes: readonly string[];
  nextAs: string | undefined;
} => {
  if (page?.offset === undefined) {
    return { args: declared, parameters, notes, nextAs: page?.counted?.name };
  }
  const { offset, limit, most } = page.offset;
  const taken: readonly (readonly [string, Schema, string])[] = [
    [offset, v.number().integer().min(0).optional(), "how many items to skip"],
    [
      limit,
      v.number().integer().min(1).max(most).optional(),
      `how many items a page holds, at most ${most}, and ${most} unless given`,
    ],
  ];
  const own = new Map(taken.map(([name, field]) => [name, field]));
  const added = taken.filter(([name]) => !Object.hasOwn(fields, name));
  const args = built(() =>
    v.object(
      Object.fromEntries([
        ...Object.entries(fields).map(([name, field]) => [
          name,
          own.get(name) ?? field,
        ]),
        ...added.map(([name, field]) => [name, field]),
      ])
    )
  );
  if (args === undefined) {
    throw new OperationError("Its arguments are too large.");
  }
  return {
    args: args.descriptor,
    parameters: [
      ...parameters,
      ...added.map(([name]): SpecParameter => ({ name, in: "query" })),
    ],
    notes: [...notes, ...added.map(([name, , note]) => `${name}: ${note}`)],
    nextAs: offset,
  };
};

/** Why an operation on a server of its own makes no tool, nor any route. */
export const servedElsewhere = "It is served from a server of its own.";

const candidateOf = (from: Source): Candidate => {
  const { method, item, operation } = from;
  const path = from.key;
  // First: a route on another server, whatever else is wrong with it, is
  // one no route under the spec's base reaches.
  if (operation.servers !== undefined || item.servers !== undefined) {
    throw new OperationError(servedElsewhere);
  }
  const segments = pathSegments(path);
  if (segments === undefined) {
    throw new OperationError("Its path isn't one a route may take.");
  }
  const request: Reading = {
    mode: "request",
    open: new Set(),
    read: { nodes: 0 },
  };
  const { fields, parameters, notes, named } = parametersOf(
    [...list(item.parameters), ...list(operation.parameters)],
    path,
    request
  );
  const body = bodyOf(operation, request);
  for (const [name, field] of Object.entries(body)) {
    if (Object.hasOwn(fields, name)) {
      throw new OperationError(
        `Its body field ${quoted(name)} has a parameter's name.`
      );
    }
    Object.defineProperty(fields, name, { enumerable: true, value: field });
  }
  const args = built(() => v.object(fields));
  if (args === undefined) {
    throw new OperationError("Its arguments are too large.");
  }
  if (!isStrict(args.descriptor)) {
    throw new OperationError(
      "Its arguments take a free-form value, and a tool's are strict."
    );
  }
  const answered = answeredBy(
    operation,
    method === "GET" && segments.at(-1)?.kind === "literal",
    { named, parameters, fields },
    from.list,
    { ...request, mode: "response" }
  );
  const taken = takenBy(answered.page, args.descriptor, {
    fields,
    parameters,
    notes,
  });
  const operationId = text(operation.operationId);
  const naming = routeName(
    { method, path, segments },
    answered.page !== undefined,
    operationId === undefined
      ? undefined
      : {
          operation: operationId,
          // As the generator declares its tool (openapi-source.ts).
          ruled: {
            readOnly: method === "GET" || method === "HEAD",
            routes: [{ method, path: `${from.base}${path}` }],
          },
        }
  );
  if ("problem" in naming) {
    throw new OperationError(naming.problem);
  }
  return {
    operation: {
      name: "",
      method,
      path,
      description: descriptionOf(
        operation,
        `${method} ${from.key}`,
        taken.nextAs,
        taken.notes
      ),
      readOnly: method === "GET" || method === "HEAD",
      scopes: scopesOf(from.security, from.scheme),
      parameters: taken.parameters,
      body: Object.keys(body),
      args: taken.args,
      ...answered,
    },
    // A vendor's name that is a standard action would name the route as
    // one it isn't (a POST named `delete`): no name, as the mirror rule has it.
    operationId:
      operationId !== undefined &&
      isNamePart(operationId) &&
      !standardActions.has(operationId)
        ? operationId
        : undefined,
    family: naming.family,
    action: naming.action,
  };
};

/** A candidate's name by its standard action, if one applies. */
const standard = (candidate: Candidate): string | undefined =>
  candidate.action === undefined
    ? undefined
    : `${candidate.family}.${candidate.action}`;

/**
 * Names each candidate: its standard action where one applies and no other
 * operation would take the same name, the vendor's operation name otherwise.
 * Skips one whose name, or path under `base`, Grasp never runs, declared
 * as the generator declares it (openapi-source.ts), reaching `reach`.
 */
const named = (
  candidates: readonly Candidate[],
  base: string,
  reach: ToolReach,
  skipped: SkippedOperation[]
): SpecOperation[] => {
  const counts = new Map<string, number>();
  for (const candidate of candidates) {
    const name = standard(candidate);
    if (name !== undefined) {
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  const taken = new Set<string>();
  const operations: SpecOperation[] = [];
  for (const candidate of candidates) {
    const alone = counts.get(standard(candidate) ?? "") === 1;
    const action = alone ? candidate.action : candidate.operationId;
    const name =
      action === undefined ? undefined : toolName(candidate.family, action);
    if (name === undefined || taken.has(name)) {
      skipped.push({
        method: candidate.operation.method,
        path: candidate.operation.path,
        reason:
          name === undefined
            ? "It needs a plain operation name for its tool's name, and has none."
            : `Another operation is named ${name}.`,
      });
      continue;
    }
    const { method, path, readOnly, args } = candidate.operation;
    const routes = [{ method, path: `${base}${path}` }];
    const never = neverIn(name, {
      ...ruledDeclaration(
        name,
        jsonSchemaOf(args),
        { readOnly, reach },
        routes
      ),
      routes,
    });
    if (never !== undefined) {
      skipped.push({
        method,
        path,
        reason:
          never === "name"
            ? `Its tool, ${name}, is named for what Grasp never does.`
            : "Its path names what Grasp never does.",
      });
      continue;
    }
    taken.add(name);
    operations.push({ ...candidate.operation, name });
  }
  return operations;
};

/** A sign-in that asks for the scopes its tools need, and no others. */
const neededAuth = (
  auth: SpecAuth,
  operations: readonly SpecOperation[]
): SpecAuth => {
  if (auth.kind !== "oauth2") {
    return auth;
  }
  const needed = new Set(operations.flatMap((operation) => operation.scopes));
  // Where no operation names a scope, the spec says nothing of which are
  // needed: the sign-in asks for every one it declares.
  const scopes =
    needed.size === 0
      ? auth.scopes
      : Object.fromEntries(
          Object.entries(auth.scopes).filter(([scope]) => needed.has(scope))
        );
  const count = Object.keys(scopes).length;
  if (!signInScopesSchema.safeParse(Object.keys(scopes)).success) {
    throw new SpecError(
      `A connector's sign-in can't ask for these ${count} OAuth scopes.`
    );
  }
  return { ...auth, scopes };
};

/** `tools` without those of a method not among `methods`, which are skipped. */
const ofMethods = (
  tools: readonly SpecOperation[],
  methods: readonly HttpMethod[] | undefined,
  skipped: SkippedOperation[]
): readonly SpecOperation[] =>
  methods === undefined
    ? tools
    : tools.filter(({ method, path }) => {
        const asked = methods.includes(method);
        if (!asked) {
          skipped.push({
            method,
            path,
            reason: `Only ${methods.join(", ")} operations were asked for.`,
          });
        }
        return asked;
      });

/**
 * Reads a spec as tools: what both the generator and the mirror check work
 * from. `url` is where the spec is published, and `reading` what it is
 * read with. `methods`, the generator's alone, are those it makes tools
 * of: each tool is named as among all of the spec's, so the mirror check,
 * which reads every one, names it the same. `reach` is the generator's
 * too, whom its tools are said to reach: the mirror check gives none, as a
 * connector's own declarations are checked with its manifest. Throws `SpecError` for a spec
 * that can't be read as OpenAPI (openapi-document.ts) or names no plain
 * HTTPS server.
 */
export const readSpec = async (
  input: string,
  url: string,
  { scheme, server, list: listed }: SpecReading = {},
  {
    methods,
    reach = "own",
  }: { methods?: readonly HttpMethod[]; reach?: ToolReach } = {}
): Promise<Spec> => {
  const document = documentOf(
    input,
    specMethods.map((method) => method.toLowerCase())
  );
  const { host, base } = serverOf(document, url, server);
  const paths = Object.entries(record(document.paths)).filter(
    // An extension, not a path (OpenAPI's Paths Object).
    ([key]) => !key.startsWith("x-")
  );
  // A spec may put the API's path in front of each of its paths, not in
  // its server: a server given with it is the base of them all.
  const based =
    server !== undefined &&
    base !== "" &&
    paths.every(([key]) => key.startsWith(`${base}/`));
  const global = list(document.security);
  const skipped: SkippedOperation[] = [];
  const operations: {
    key: string;
    method: HttpMethod;
    item: Node;
    operation: Node;
  }[] = [];
  for (const [written, item] of paths) {
    const key = based ? written.slice(base.length) : written;
    for (const method of specMethods) {
      const operation = record(item)[method.toLowerCase()];
      if (!isRecord(operation)) {
        continue;
      }
      if (!isRouteMethod(method)) {
        skipped.push({
          method,
          path: key,
          reason: "Its method isn't one a connector may call.",
        });
      } else if (
        routeSchema.safeParse({ method, host, path: `${base}${key}` }).success
      ) {
        operations.push({ key, method, item: record(item), operation });
      } else {
        skipped.push({
          method,
          path: key,
          reason: "Its path isn't one a route may take.",
        });
      }
    }
  }
  const security = (operation: Node): readonly unknown[] =>
    Array.isArray(operation.security) ? operation.security : global;
  const chosen = chosenScheme(
    document,
    operations.flatMap(({ operation }) => security(operation)),
    scheme
  );
  const candidates: Candidate[] = [];
  for (const { key, method, item, operation } of operations) {
    try {
      candidates.push(
        candidateOf({
          method,
          key,
          base,
          item,
          operation,
          security: security(operation),
          scheme: chosen,
          list: listed,
        })
      );
    } catch (error) {
      if (!(error instanceof OperationError)) {
        throw error;
      }
      skipped.push({ method, path: key, reason: error.message });
    }
  }
  const tools = ofMethods(
    named(candidates, base, reach, skipped),
    methods,
    skipped
  );
  return {
    sha256: await sha256(input),
    host,
    base,
    auth:
      chosen?.auth === undefined ? undefined : neededAuth(chosen.auth, tools),
    operations: tools,
    skipped,
  };
};
