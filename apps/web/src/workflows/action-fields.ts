import { isRecord } from "@grasp-os/shared/json";

import { humanized } from "./canvas/step-words.ts";
import { stepWithId } from "./draft-document.ts";
import type { ShownData } from "./insert-data.tsx";
import { shapeOfSchema } from "./sample-values.ts";

// What an action asks for, as fields a person fills in, read from the JSON
// Schema core gives of it (`workflowResources.actionInput`). A detail
// inside another is a field beside the rest, and a list whose items wrap
// one value (`{ emailAddress: { address } }`) is a list of that value:
// how a vendor nests its request says nothing to a builder. What is
// written is the request as the vendor has it. Pure.

type JsonRecord = Record<string, unknown>;

/** What fills a field in. */
export type FieldKind =
  | "text"
  | "number"
  | "yes"
  | "choice"
  | "list"
  /** A file of the run, by its ID. */
  | "file"
  | "files"
  /** What no control of its own shows. */
  | "any";

export interface ActionField {
  /** Where its value stands in what the action is given. */
  readonly path: readonly string[];
  readonly label: string;
  readonly about: string | undefined;
  /** The action can't do without it. */
  readonly required: boolean;
  /** Whether what holds it can't do without it, for each part of its path: one inside a detail that may be left out is needed once that is there. */
  readonly needs: readonly boolean[];
  readonly kind: FieldKind;
  /** A choice's values. */
  readonly values: readonly string[];
  /** The details each item of a list wraps its value in. */
  readonly wrap: readonly string[];
  /** What each item of a list is. */
  readonly item: FieldKind | undefined;
}

const own = (value: unknown, key: string): unknown =>
  isRecord(value) && Object.hasOwn(value, key) ? value[key] : undefined;

const isExpression = (value: unknown): boolean =>
  typeof own(value, "$expr") === "string";

/** Whether `value` is details by name, no expression in their place. */
const isDetails = (value: unknown): value is JsonRecord =>
  isRecord(value) && !isExpression(value);

/** Whether `schema` takes the ID of a file of the run: core's own form of one, an ID under the name `file`. */
const takesFile = (name: string, schema: unknown): boolean => {
  const pattern = own(schema, "pattern");
  return (
    name === "file" &&
    own(schema, "type") === "string" &&
    (own(schema, "format") === "uuid" ||
      (typeof pattern === "string" && pattern.includes("[0-9a-f]{8}-")))
  );
};

/** The details that alone wrap what `schema` holds, from the outside in, and what they wrap. */
const unwrapped = (schema: unknown): { wrap: string[]; inner: unknown } => {
  const wrap: string[] = [];
  let inner = schema;
  for (;;) {
    const properties = own(inner, "properties");
    const [only, ...others] = isRecord(properties)
      ? Object.entries(properties)
      : [];
    if (only === undefined || others.length > 0) {
      return { wrap, inner };
    }
    wrap.push(only[0]);
    [, inner] = only;
  }
};

const kindOf = (
  name: string,
  schema: unknown
): Pick<ActionField, "kind" | "values" | "wrap" | "item"> => {
  const plain = { values: [], wrap: [], item: undefined };
  if (takesFile(name, schema)) {
    return { ...plain, kind: "file" };
  }
  const shape = shapeOfSchema(schema);
  switch (shape.kind) {
    case "text":
    case "number":
    case "yes": {
      return { ...plain, kind: shape.kind };
    }
    case "date": {
      return { ...plain, kind: shape.as === "milliseconds" ? "any" : "text" };
    }
    case "choice": {
      return { ...plain, kind: "choice", values: shape.values };
    }
    case "list": {
      const { wrap, inner } = unwrapped(own(schema, "items"));
      return {
        ...plain,
        kind: takesFile(wrap.at(-1) ?? "", inner) ? "files" : "list",
        wrap,
        item: kindOf("", inner).kind,
      };
    }
    case "any":
    case "fixed":
    case "group":
    case "money":
    case "person": {
      return { ...plain, kind: "any" };
    }
    default: {
      return shape satisfies never;
    }
  }
};

const fieldsIn = (
  schema: unknown,
  path: readonly string[],
  needed: readonly boolean[]
): ActionField[] => {
  const properties = own(schema, "properties");
  const required = own(schema, "required");
  const must: readonly unknown[] = Array.isArray(required) ? required : [];
  return Object.entries(isRecord(properties) ? properties : {}).flatMap(
    ([name, property]): ActionField[] => {
      const here = [...path, name];
      const needs = [...needed, must.includes(name)];
      const inside = own(property, "properties");
      // A value core marks as one kind (an amount of money) is one field.
      const marked = own(property, "x-grasp-value") !== undefined;
      if (isRecord(inside) && Object.keys(inside).length > 0 && !marked) {
        return fieldsIn(property, here, needs);
      }
      const title = own(property, "title");
      const about = own(property, "description");
      // The one a detail can't do without goes by that detail's name: a
      // message's `body.content` is its body.
      const [only, ...others] = must;
      const parent = path.at(-1);
      const called =
        parent !== undefined && only === name && others.length === 0
          ? parent
          : name;
      return [
        {
          path: here,
          label: typeof title === "string" ? title : humanized(called),
          about: typeof about === "string" ? about : undefined,
          required: needs.every(Boolean),
          needs,
          ...kindOf(name, property),
        },
      ];
    }
  );
};

/** The fields an action asks for, those it needs first; none where its input isn't named details. */
export const actionFieldsOf = (input: unknown): ActionField[] | undefined => {
  if (own(input, "type") !== "object") {
    return undefined;
  }
  const fields = fieldsIn(input, [], []);
  return [
    ...fields.filter(({ required }) => required),
    ...fields.filter(({ required }) => !required),
  ];
};

/** What `args` hold at `path`. */
export const valueAt = (args: unknown, path: readonly string[]): unknown => {
  let value = args;
  for (const key of path) {
    value = own(value, key);
  }
  return value;
};

/** `args` with `value` at `path`; without it, and the details it leaves empty, for none. */
export const withValueAt = (
  args: unknown,
  [key = "", ...rest]: readonly string[],
  value?: unknown
): JsonRecord => {
  const held = isRecord(args) ? args : {};
  const next =
    rest.length === 0 ? value : withValueAt(own(held, key), rest, value);
  const gone =
    next === undefined ||
    (rest.length > 0 && isRecord(next) && Object.keys(next).length === 0);
  if (!gone) {
    return { ...held, [key]: next };
  }
  return Object.fromEntries(
    Object.entries(held).filter(([name]) => name !== key)
  );
};

/**
 * The items of `list` out of what wraps each; none where one isn't
 * wrapped so, which is then shown as it is rather than changed.
 */
export const itemsOf = (
  list: unknown,
  wrap: readonly string[]
): unknown[] | undefined => {
  if (!Array.isArray(list)) {
    return undefined;
  }
  const alone = (item: unknown): boolean => {
    let value = item;
    return wrap.every((key) => {
      const only =
        isDetails(value) &&
        Object.keys(value).length === 1 &&
        Object.hasOwn(value, key);
      value = own(value, key);
      return only;
    });
  };
  return list.every(alone)
    ? list.map((item: unknown) => valueAt(item, wrap))
    : undefined;
};

/** `items`, each in what wraps it. */
export const wrapped = (
  items: readonly unknown[],
  wrap: readonly string[]
): unknown[] =>
  items.map((item) => {
    let value = item;
    for (const key of wrap.toReversed()) {
      value = { [key]: value };
    }
    return value;
  });

/** Whether `fields` show all `args` hold: nothing under a name the action doesn't take, nor details worked out as a whole. */
export const showAll = (
  fields: readonly ActionField[],
  args: unknown,
  path: readonly string[] = []
): boolean => {
  if (args === undefined) {
    return true;
  }
  if (!isDetails(args)) {
    return false;
  }
  return Object.entries(args).every(([name, value]) => {
    const here = [...path, name];
    const within = fields.filter((field) =>
      here.every((key, index) => field.path[index] === key)
    );
    return (
      within.length > 0 &&
      (within.some((field) => field.path.length === here.length) ||
        showAll(within, value, here))
    );
  });
};

/** Whether `value` says nothing yet. */
const isBlank = (value: unknown): boolean =>
  value === undefined ||
  value === "" ||
  (Array.isArray(value) && value.every(isBlank)) ||
  (isDetails(value) && Object.values(value).every(isBlank));

/** The fields of `fields` the action needs and `args` don't fill in, as core asks for them (`call.missing_input`). */
export const missingIn = (
  fields: readonly ActionField[],
  args: unknown
): ActionField[] =>
  fields.filter(
    ({ needs, path }) =>
      isBlank(valueAt(args, path)) &&
      needs.every(
        (need, index) =>
          need ||
          (index < path.length - 1 &&
            valueAt(args, path.slice(0, index + 1)) !== undefined)
      )
  );

/**
 * The files of the run a step may be given, each read by its ID: one the
 * run started with (`args.invoice.id`), one a step wrote, or one an app's
 * action answered and the run kept.
 */
export const filesIn = (
  data: readonly ShownData[],
  document: Readonly<Record<string, unknown>>
): ShownData[] =>
  data.flatMap((item): ShownData[] => {
    const read = (path: string): ShownData => ({
      ...item,
      expression: `${item.expression}${item.maybe ? "?" : ""}.${path}`,
      also: [],
      kind: "string",
    });
    if (item.kind === "file") {
      return [read("id")];
    }
    if (item.source.kind !== "step" || item.name !== undefined) {
      return [];
    }
    const step = stepWithId(document, item.source.id);
    if (step?.files !== undefined && step.action === "write") {
      return [read("file")];
    }
    return step?.into === undefined ? [] : [read("file.file")];
  });
