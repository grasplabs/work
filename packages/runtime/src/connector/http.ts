import { canonicalText, isRecord } from "@grasp-os/shared/json";

import { indexBase } from "../common/schema-fields.ts";
import type { ValueDescriptor } from "../common/value-descriptor.ts";
import { readDescriptor } from "../common/value-read.ts";
import { schemaOf } from "../common/value-schema.ts";
import type { AnySchema } from "../common/value-schema.ts";
import { v } from "../common/values.ts";
import type { Api, QueryValue } from "./api.ts";
import type { ActionManifest } from "./manifest.ts";
import { pageIn } from "./names.ts";
import { pathParameters } from "./protocol.ts";
import { isResourceField, toolContractOf } from "./tool-contract.ts";

type Options = { query?: readonly string[] } & (
  | { items: string; next: string }
  | { items?: never; next?: never }
);
export type HttpGet = Options & { path: string };

/** One provider GET. Path parameters and query fields take their values from like-named arguments. */
export const http = {
  get: (path: string, options: Options = {}): HttpGet => ({ ...options, path }),
};

// A leading host may itself be a template. Only the path takes arguments.
const pathKeys = (target: string) =>
  pathParameters(target.slice(target.indexOf("/")));
const scalar = (field: ValueDescriptor): boolean =>
  field.kind === "string" ||
  field.kind === "number" ||
  field.kind === "boolean";
const fieldOf = (schema: ValueDescriptor, key: string) =>
  schema.kind === "object" && Object.hasOwn(schema.fields, key)
    ? schema.fields[key]
    : undefined;

const bindings = (input: ValueDescriptor, get: HttpGet) => {
  if (input.kind !== "object") {
    throw new Error("A GET takes an object");
  }
  const path = pathKeys(get.path);
  const query = [...(get.query ?? [])];
  const bound = new Set(path);
  for (const key of path) {
    const field = fieldOf(input, key);
    if (
      !field ||
      field.nullable ||
      field.presence === "optional" ||
      (field.kind !== "string" && field.kind !== "number")
    ) {
      throw new Error(
        `GET path needs a required string or number argument for "${key}"`
      );
    }
  }
  for (const key of query) {
    const field = fieldOf(input, key);
    if (
      bound.has(key) ||
      !field ||
      !(
        scalar(field) ||
        (field.kind === "array" && !field.item.nullable && scalar(field.item))
      )
    ) {
      throw new Error(`Invalid GET query argument "${key}"`);
    }
    bound.add(key);
  }
  if (Object.keys(input.fields).some((key) => !bound.has(key))) {
    throw new Error("Every GET argument must be used in the path or query");
  }
  return query;
};
// Defaults can multiply nested values as a schema is sealed. Keep these
// declarations in their original sandbox, and reject them before sealing
// any descriptor supplied by an untrusted manifest.
const hasDefault = (field: ValueDescriptor): boolean =>
  field.presence === "default" ||
  (field.kind === "object" && Object.values(field.fields).some(hasDefault)) ||
  (field.kind === "union" && field.members.some(hasDefault)) ||
  (field.kind === "array" && hasDefault(field.item)) ||
  (field.kind === "record" && hasDefault(field.value));

export const planDescriptor = (text: string): ValueDescriptor =>
  readDescriptor(JSON.parse(text), 1, { nodes: 0, rejectDefaults: true });
export const httpDescriptorLimit = 256 * 1024;
const pageSchema = (item: ValueDescriptor, items: string, next: string) =>
  v.object({
    [items]: v.array(schemaOf(item)),
    [next]: v.string().nullable().optional(),
  });

// A union or arbitrary JSON can still supply an ID. The call checks
// the actual value against the same provenance rules as a custom tool.
const canIdentify = (field: ValueDescriptor): boolean => {
  if (field.kind === "json") {
    return true;
  }
  if (field.kind === "union") {
    return field.members.some(canIdentify);
  }
  const type = indexBase(field);
  return type === "string" || type === "number";
};

export const httpRead = (
  get: HttpGet,
  input: ValueDescriptor,
  output: ValueDescriptor,
  idField: string | undefined,
  answersItem: boolean
): NonNullable<ActionManifest["http"]> | undefined => {
  const query = bindings(input, get);
  if (answersItem) {
    const field = fieldOf(output, idField ?? "id");
    if (!field || !canIdentify(field)) {
      throw new Error(
        "An item GET must return a string or numeric identifier at the top level"
      );
    }
  }
  const page = pageIn(output);
  if (
    get.items !== undefined &&
    (page?.counted !== false || get.items === get.next)
  ) {
    throw new Error(
      "A mapped GET needs page(item) and distinct items and next fields"
    );
  }
  if (get.items !== undefined && page) {
    pageSchema(page.item, get.items, get.next);
  }
  const inputText = JSON.stringify(input);
  const outputText = JSON.stringify(output);
  if (
    output.presence !== "required" ||
    inputText.length > httpDescriptorLimit ||
    outputText.length > httpDescriptorLimit ||
    hasDefault(input) ||
    hasDefault(output) ||
    query.length > 128 ||
    query.some((key) => key.length > 128)
  ) {
    return undefined;
  }
  return {
    input: inputText,
    output: outputText,
    query,
    ...(get.items === undefined
      ? {}
      : { page: { items: get.items, next: get.next } }),
    ...(idField === undefined ? {} : { idField }),
  };
};

const queryValue = (value: unknown): QueryValue => {
  if (
    value === undefined ||
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    Array.isArray(value)
  ) {
    return value;
  }
  throw new Error("Invalid GET query value");
};

export const runGet = async (
  api: Api,
  get: HttpGet,
  args: Readonly<Record<string, unknown>>,
  returns: AnySchema
): Promise<unknown> => {
  const path: Record<string, string | number> = {};
  for (const key of pathKeys(get.path)) {
    const value = args[key];
    if (typeof value !== "string" && typeof value !== "number") {
      throw new TypeError("Missing GET path value");
    }
    path[key] = value;
  }
  const query = Object.fromEntries(
    (get.query ?? []).map((key) => [
      key,
      queryValue(Object.hasOwn(args, key) ? args[key] : undefined),
    ])
  );
  if (get.items === undefined) {
    return await api.get(get.path, { path, query, returns });
  }
  const page = pageIn(returns.descriptor);
  if (!page) {
    throw new Error("Invalid GET page");
  }
  const result = await api.get(get.path, {
    path,
    query,
    returns: pageSchema(page.item, get.items, get.next),
  });
  const next = Object.hasOwn(result, get.next)
    ? (result[get.next] ?? null)
    : null;
  if (typeof next === "string" && !next.isWellFormed()) {
    throw new Error("Invalid GET pagination cursor");
  }
  return { items: result[get.items], next };
};

export const getFromPlan = (
  target: string,
  plan: NonNullable<ActionManifest["http"]>
): HttpGet =>
  http.get(
    target,
    plan.page === undefined
      ? { query: plan.query }
      : { query: plan.query, ...plan.page }
  );

const requiredObject = (
  schema: ValueDescriptor
): schema is Extract<ValueDescriptor, { kind: "object" }> =>
  schema.kind === "object" &&
  !schema.nullable &&
  schema.presence === "required";

const validResource = ({ contract, resource }: ActionManifest): boolean => {
  const { properties } = contract.input;
  return (
    resource === null ||
    (isRecord(properties) && isResourceField(properties[resource]))
  );
};

/** Check an untrusted manifest independently of the module that emitted it.
 * A plan never supplies a second route, a caller identity or a credential. */
export const httpProblem = (action: ActionManifest): string | undefined => {
  const plan = action.http;
  if (plan === undefined) {
    return undefined;
  }
  const [route] = action.routes;
  if (!route || route.redirects !== undefined) {
    return "A declarative GET cannot follow redirects";
  }
  try {
    const input = planDescriptor(plan.input);
    const output = planDescriptor(plan.output);
    if (
      !requiredObject(input) ||
      !requiredObject(output) ||
      (plan.idField !== undefined &&
        fieldOf(output, plan.idField)?.kind !== "string")
    ) {
      return "Invalid GET argument, result or identifier";
    }
    if (!validResource(action)) {
      return "A GET resource must be a string argument";
    }
    if (action.answersFile) {
      return "File responses require a function handler";
    }
    if (
      !httpRead(
        getFromPlan(route.path, plan),
        input,
        output,
        plan.idField,
        action.answersItem === true
      )
    ) {
      return "Unsupported GET descriptor";
    }
    if (
      canonicalText(toolContractOf(input.fields, output, false)) !==
        canonicalText(action.contract) ||
      canonicalText(Object.keys(input.fields).toSorted()) !==
        canonicalText(action.input.toSorted())
    ) {
      return "GET arguments or result differ from the approved contract";
    }
  } catch {
    return "Invalid declarative GET";
  }
  return undefined;
};
