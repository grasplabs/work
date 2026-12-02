import { isRecord } from "@grasp-os/shared/json";

// Whether a JSON Schema is closed: what a connector's tool args, and an
// event's args and payload, must be, as their definition checks and the
// manifest connect decides by checks again. No import of the server or
// the manifest, so both can use it.

/** The keywords that say what a JSON Schema node allows. */
const typeKeywords = ["type", "anyOf", "oneOf", "allOf", "const", "enum"];

const typesOf = (schema: Readonly<Record<string, unknown>>): unknown[] =>
  Array.isArray(schema.type) ? schema.type : [schema.type];

/**
 * Whether a JSON Schema allows only what it spells out, at every depth and
 * in every branch: each node names its type (an empty schema, as
 * `z.unknown()` and `z.any()` make, allows anything), each object names
 * its properties and refuses any other (`additionalProperties: false`),
 * and each array says what its items are. References and patterns count
 * as open.
 */
export const isClosed = (schema: unknown): boolean => {
  if (schema === false) {
    return true;
  }
  if (
    !isRecord(schema) ||
    !typeKeywords.some((keyword) => keyword in schema) ||
    ["$ref", "patternProperties", "not", "if", "dependentSchemas"].some(
      (keyword) => keyword in schema
    )
  ) {
    return false;
  }
  const types = typesOf(schema);
  const branches = [schema.anyOf, schema.oneOf, schema.allOf].flatMap(
    (branch): unknown[] => (Array.isArray(branch) ? branch : [])
  );
  const isObjectSchema = types.includes("object") || "properties" in schema;
  const properties = isRecord(schema.properties) ? schema.properties : {};
  const objectClosed =
    !isObjectSchema ||
    (schema.additionalProperties === false &&
      Object.values(properties).every(isClosed));
  const prefixItems = Array.isArray(schema.prefixItems)
    ? schema.prefixItems
    : [];
  const arrayClosed =
    !(types.includes("array") || "items" in schema) ||
    ("items" in schema &&
      isClosed(schema.items) &&
      prefixItems.every(isClosed) &&
      (!("additionalItems" in schema) || isClosed(schema.additionalItems)));
  return branches.every(isClosed) && objectClosed && arrayClosed;
};
