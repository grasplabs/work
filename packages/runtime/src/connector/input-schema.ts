import { isRecord } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";

// Reads a tool's input schema as JSON, whatever wrote it: a server's list
// or a declaration. What its properties mean is the rules' (tool-rules.ts).

/** A property's name and its schema, as a schema's `properties` hold it. */
export type Property = [name: string, schema: Json | undefined];

/** Whether `value` is a JSON array (`Array.isArray` says only `any[]`). */
export const isJsonArray = (
  value: Json | undefined
): value is readonly Json[] => Array.isArray(value);

/**
 * Every property `schema` declares, at any depth and under any keyword
 * (`$defs` and tuples too), with its schema: the entries of every
 * `properties` object in it, and of every `patternProperties`, whose
 * pattern names its properties (`^recipient`). Reading too many only ever
 * makes a tool count as reaching others. An `additionalProperties` map's
 * keys are values the caller picks, as any value is, and aren't read.
 * Walked with a stack of its own; a server's schema was checked for depth
 * and size when its list was read.
 */
export const allProperties = (schema: Json): Property[] => {
  const found: Property[] = [];
  const pending: Json[] = [schema];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (isJsonArray(next)) {
      pending.push(...next);
    } else if (isRecord(next)) {
      for (const named of [next.properties, next.patternProperties]) {
        if (isRecord(named)) {
          found.push(...Object.entries(named));
        }
      }
      for (const value of Object.values(next)) {
        if (value !== undefined) {
          pending.push(value);
        }
      }
    }
  }
  return found;
};

/**
 * What a schema's `$ref` names within `root`, the input's schema: a
 * JSON Pointer in the root's own document (`#/$defs/x`,
 * `#/properties/status`, RFC 6901, percent-decoded as a URI fragment), or
 * undefined for any other, an anchor (`#Flag`) included.
 */
export const referenced = (
  root: Json,
  ref: Json | undefined
): Json | undefined => {
  if (typeof ref !== "string" || !(ref === "#" || ref.startsWith("#/"))) {
    return undefined;
  }
  let tokens: string[];
  try {
    tokens = decodeURIComponent(ref.slice(1)).split("/").slice(1);
  } catch {
    return undefined;
  }
  let at: Json | undefined = root;
  for (const token of tokens) {
    const key = token.replaceAll("~1", "/").replaceAll("~0", "~");
    if (isJsonArray(at)) {
      at = /^(?:0|[1-9]\d*)$/u.test(key) ? at[Number(key)] : undefined;
    } else if (isRecord(at) && Object.hasOwn(at, key)) {
      at = at[key];
    } else {
      return undefined;
    }
  }
  return at;
};

/**
 * `schema`, within the input's `root`, and every schema it is made of: the
 * members of its `allOf`, `anyOf` and `oneOf`, what its `$ref` names, and
 * theirs. Each is read once, so a `$ref` that names one it is in ends:
 * those in `read` are passed over, and each one read is added to it.
 * @yields {Record} `schema`, then each schema it is made of.
 */
export const composedSchemas = function* composedSchemas(
  schema: Json | undefined,
  root: Json,
  read = new Set<Json>()
): Generator<Readonly<Record<string, Json | undefined>>> {
  const pending = [schema];
  while (pending.length > 0) {
    const next = pending.pop();
    if (!isRecord(next) || read.has(next)) {
      continue;
    }
    read.add(next);
    yield next;
    for (const members of [next.allOf, next.anyOf, next.oneOf]) {
      if (isJsonArray(members)) {
        pending.push(...members);
      }
    }
    pending.push(referenced(root, next.$ref));
  }
};

/**
 * The properties an input's schema `root` declares itself, not those
 * within them: its own `properties` and `patternProperties`, and those of
 * the schemas it is made
 * of (`allOf`, `anyOf`, `oneOf`, a `$ref`'s within it), as a generator
 * writes an input (`{$ref: "#/$defs/Input"}`). Each schema is read once,
 * so a `$ref` that names one it is in ends.
 */
export const topProperties = (root: Json): Property[] => {
  const found: Property[] = [];
  for (const { properties, patternProperties } of composedSchemas(root, root)) {
    for (const named of [properties, patternProperties]) {
      if (isRecord(named)) {
        found.push(...Object.entries(named));
      }
    }
  }
  return found;
};

/**
 * The values a property's `schema` offers, within the input's `root`:
 * its `enum` and `const`, and those of the schemas it is made of
 * (`allOf`, `anyOf`, `oneOf`, a `$ref`'s) and of its `items` and
 * `prefixItems`, as a
 * generator writes a choice (`{const: "send"}`, `anyOf: [{enum: [...]},
 * {type: "null"}]`). Not those of a property within it, which says what
 * a part of it is. Each schema is read once, so a `$ref` loop ends.
 */
export const offeredValues = (schema: Json | undefined, root: Json): Json[] => {
  const values: Json[] = [];
  const read = new Set<Json>();
  // Grows as it is walked, by the items of the schemas read.
  const starts = [schema];
  for (const start of starts) {
    for (const at of composedSchemas(start, root, read)) {
      if (isJsonArray(at.enum)) {
        values.push(...at.enum);
      }
      if (at.const !== undefined) {
        values.push(at.const);
      }
      starts.push(...(isJsonArray(at.items) ? at.items : [at.items]));
      if (isJsonArray(at.prefixItems)) {
        starts.push(...at.prefixItems);
      }
    }
  }
  return values;
};

/**
 * The names of the input's own properties: at its top, at the top
 * of every schema it is composed of (`anyOf`, `oneOf`, `allOf`), and at
 * the top of the root's definition a `$ref` there names (JSON Pointer,
 * RFC 6901).
 */
export const topNames = (schema: Json): string[] =>
  [...composedSchemas(schema, schema)].flatMap(({ properties }) =>
    isRecord(properties) ? Object.keys(properties) : []
  );
