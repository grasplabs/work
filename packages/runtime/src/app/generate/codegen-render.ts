import { canonicalText } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";

import type { ValueDescriptor } from "../../common/value-descriptor.ts";
import type { FunctionManifest } from "../app-types.ts";

const identifier = /^[A-Za-z_$][\w$]*$/u;

/** A property name as TypeScript and JavaScript take it. */
export const key = (name: string): string =>
  identifier.test(name) ? name : JSON.stringify(name);

/** What a caller passes (`input`), or what the value is once normalized. */
type Mode = "input" | "output";

/** Whether a value may be left out where `mode` reads it. */
const omittable = (descriptor: ValueDescriptor, mode: Mode): boolean =>
  descriptor.presence === "optional" ||
  (descriptor.presence === "default" && mode === "input");

/**
 * The TypeScript of each kind's type that takes nothing from its
 * descriptor; `never` for the kinds that hold others, typed aside.
 */
const kindTypes: Readonly<Record<ValueDescriptor["kind"], string>> = {
  string: "string",
  person: "string",
  model: "string",
  template: "string",
  number: "number",
  timestamp: "number",
  duration: "number",
  boolean: "boolean",
  null: "null",
  json: "JsonValue",
  file: "FileValue",
  money: "MoneyValue",
  schedule: "ScheduleValue",
  literal: "never",
  enum: "never",
  id: "never",
  object: "never",
  array: "never",
  union: "never",
  record: "never",
};

/** The TypeScript of a kind's type, the kinds that hold others aside. */
const scalarTypeOf = (descriptor: ValueDescriptor): string => {
  if (descriptor.kind === "literal") {
    return JSON.stringify(descriptor.value);
  }
  if (descriptor.kind === "enum") {
    return descriptor.values.map((value) => JSON.stringify(value)).join(" | ");
  }
  if (descriptor.kind === "id") {
    return `Id<${JSON.stringify(descriptor.tableName)}>`;
  }
  return kindTypes[descriptor.kind];
};

/**
 * The members of an object type whose fields are `fields`, each field's
 * type as `render` (`typeOf`) writes it for `mode`, in name order: a
 * descriptor's own order means nothing, and the same contract must make
 * the same text.
 */
const membersOf = (
  fields: Readonly<Record<string, ValueDescriptor>>,
  mode: Mode,
  render: (descriptor: ValueDescriptor, mode: Mode) => string
): string[] =>
  Object.entries(fields)
    .toSorted(([a], [b]) => (a < b ? -1 : 1))
    .map(
      ([name, field]) =>
        `${key(name)}${omittable(field, mode) ? "?" : ""}: ${render(field, mode)}`
    );

/**
 * The TypeScript type of the values `descriptor` accepts, as a caller
 * passes them (`input`: a field with a default may be left out) or as
 * they normalize (`output`): the same types `InferInput` and `Infer` give
 * the schema the descriptor came from. With `whole`, `undefined` too when
 * the value itself may be left out; an object field's presence is its
 * `?` instead.
 */
const typeOf = (
  descriptor: ValueDescriptor,
  mode: Mode,
  whole = false
): string => {
  let type: string;
  if (descriptor.kind === "object") {
    const fields = membersOf(descriptor.fields, mode, typeOf);
    type =
      fields.length === 0 ? "Record<never, never>" : `{ ${fields.join("; ")} }`;
  } else if (descriptor.kind === "array") {
    type = `Array<${typeOf(descriptor.item, mode)}>`;
  } else if (descriptor.kind === "union") {
    type = descriptor.members
      .map((member) => `(${typeOf(member, mode, true)})`)
      .join(" | ");
  } else if (descriptor.kind === "record") {
    type = `Record<string, ${typeOf(descriptor.value, mode)}>`;
  } else {
    type = scalarTypeOf(descriptor);
  }
  const nullable = descriptor.nullable ? `${type} | null` : type;
  return whole && omittable(descriptor, mode)
    ? `${nullable} | undefined`
    : nullable;
};

/**
 * The TypeScript type of a whole value `descriptor` accepts, as a caller
 * passes it (`input`) or as it normalizes (`output`): `typeOf`, with its
 * own presence.
 */
export const valueTypeOf = (descriptor: ValueDescriptor, mode: Mode): string =>
  typeOf(descriptor, mode, true);

/**
 * The members of the object type whose fields are `fields`, as a value
 * of it is passed (`input`) or normalizes (`output`), in name order.
 */
export const fieldTypesOf = (
  fields: Readonly<Record<string, ValueDescriptor>>,
  mode: Mode
): string[] => membersOf(fields, mode, typeOf);

/** A tree of entries, by the segments of their dotted paths. */
type Tree<Leaf> = Map<string, { leaf: Leaf } | { tree: Tree<Leaf> }>;

/** The entries of `paths` as a tree of `leaf`s, by their segments. */
export const treeOf = <Leaf>(
  entries: readonly (readonly [string, Leaf])[]
): Tree<Leaf> => {
  const root: Tree<Leaf> = new Map();
  for (const [path, leaf] of entries) {
    const segments = path.split(".");
    let node = root;
    for (const segment of segments.slice(0, -1)) {
      const existing = node.get(segment);
      if (existing !== undefined && "tree" in existing) {
        node = existing.tree;
      } else {
        const child: Tree<Leaf> = new Map();
        node.set(segment, { tree: child });
        node = child;
      }
    }
    node.set(segments.at(-1) ?? path, { leaf });
  }
  return root;
};

export const indent = (depth: number): string => "  ".repeat(depth);

/**
 * `tree` as TypeScript text, each leaf as `render` writes it, keys in
 * order: types (`readonly` members) or values.
 */
export const renderTree = <Leaf>(
  tree: Tree<Leaf>,
  render: (leaf: Leaf, depth: number) => string,
  member: (name: string) => string,
  separator: string,
  depth: number,
  empty = "{}"
): string => {
  const names = [...tree.keys()].toSorted();
  if (names.length === 0) {
    return empty;
  }
  const lines = names.map((name) => {
    const node = tree.get(name);
    let text = "";
    if (node !== undefined) {
      text =
        "leaf" in node
          ? render(node.leaf, depth + 1)
          : renderTree(node.tree, render, member, separator, depth + 1);
    }
    return `${indent(depth + 1)}${member(name)}: ${text}${separator}`;
  });
  return `{\n${lines.join("\n")}\n${indent(depth)}}`;
};

/** JSON data as a value in generated code: canonical, then indented. */
export const dataOf = (value: unknown, depth: number): string => {
  // SAFETY: canonical JSON text parses to JSON, keys in canonical order.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const canonical = JSON.parse(canonicalText(value)) as Json;
  return JSON.stringify(canonical, null, 2).replaceAll(
    "\n",
    `\n${indent(depth)}`
  );
};

/**
 * The reference to the App's function at `path` (`tasks.list`), as the
 * data a generated module holds: its name, nothing else. Core resolves
 * the name in the release that answers the call, and checks the call with
 * the function's own validator.
 */
export const referenceOf = (path: string) => ({ name: path });

/**
 * The type of the reference to a function from its descriptors: what a
 * function the host makes itself is typed with (a workflow reference's
 * queries and mutations, workflow-functions.ts), `unknown` where it
 * declares no `returns`, and an App function that declares one
 * (`appReferenceTypeOf`).
 */
export const descriptorReferenceTypeOf = (fn: FunctionManifest): string => {
  const parts = [
    JSON.stringify(fn.kind),
    JSON.stringify(fn.visibility),
    valueTypeOf(fn.args, "input"),
    fn.returns === null ? "unknown" : valueTypeOf(fn.returns, "output"),
  ];
  if (fn.stream !== null) {
    parts.push(valueTypeOf(fn.stream, "output"));
  }
  return `FunctionReference<${parts.join(", ")}>`;
};

/**
 * The type of the reference to the App's function at `path`
 * (`tasks.list` is `server/tasks.ts`'s `list`), `fn` as the release's
 * manifest holds it, if it does. One that declares `returns` is typed
 * from its descriptors (`descriptorReferenceTypeOf`), the types its
 * `args` and `returns` infer, so a check of what calls it never reads
 * the App's server code. Any other answers what its handler answers,
 * which only its code says: typed as its own export, as seen from
 * `server/_generated/` (`typeof import("../tasks.ts").list`), which
 * brings its module, and what that imports, into the check.
 */
export const appReferenceTypeOf = (
  path: string,
  fn: FunctionManifest | undefined
): string => {
  if (fn !== undefined && fn.returns !== null) {
    return descriptorReferenceTypeOf(fn);
  }
  const segments = path.split(".");
  const name = segments.pop() ?? path;
  return `FunctionReferenceFromExport<typeof import(${JSON.stringify(`../${segments.join("/")}.ts`)}).${name}>`;
};

export const banner =
  "// Generated by Grasp. Don't edit it: Grasp makes it again, and refuses\n// edits.\n";

/** Freezes generated data all the way down, inlined in each module. */
export const freezer = `const frozen = <Value>(value: Value): Value => {
  if (typeof value === "object" && value !== null) {
    Object.freeze(value);
    for (const entry of Object.values(value)) {
      frozen(entry);
    }
  }
  return value;
};
`;

/** The value types a generated module may name, imported from the SDK. */
export const valueTypes = [
  "FileValue",
  "Id",
  "JsonValue",
  "MoneyValue",
  "ScheduleValue",
] as const;

/** The SDK types `text` names, imported as types. */
export const typeImports = (text: string, names: readonly string[]): string => {
  const used = names.filter((name) =>
    new RegExp(`\\b${name}\\b`, "u").test(text)
  );
  return used.length === 0
    ? ""
    : `import type { ${used.toSorted().join(", ")} } from "@grasp-os/sdk/app";\n`;
};
