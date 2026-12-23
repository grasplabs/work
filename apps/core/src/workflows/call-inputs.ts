import { descriptorFromText, jsonSchemaOf } from "@grasp-os/runtime/host";
import { isRecord } from "@grasp-os/shared/json";
import { pointerJoin } from "@grasp-os/workflow-schema/format";

import { envelopedSchema } from "./connector-schemas.ts";

// What a call step must be given, read from the JSON Schema of what it
// calls, so a step that lacks something says so while it is written and
// not once a run reaches it. It names what is missing alone: whether each
// value given is right is the contract's exact check, as the call is made
// (resource-calls.ts), as most are known only then.

/** An operation's stored input or output, a connector's own schema or a descriptor's, as JSON Schema. */
export const storedJsonSchema = (text: string): unknown =>
  envelopedSchema(text) ??
  jsonSchemaOf(descriptorFromText(text), { exact: true });

/** A field a call must be given and isn't: its name, and where it would be. */
export interface MissingInput {
  name: string;
  pointer: string;
}

/**
 * The fields `schema` requires that `value`, a step's `args` as written at
 * `pointer`, lacks, at any depth of the objects and lists it writes out.
 * An expression may give anything, and a choice of shapes (`anyOf`) any of
 * them, so neither is looked into.
 */
export const missingInputs = (
  schema: unknown,
  value: unknown,
  pointer: string
): MissingInput[] => {
  if (!isRecord(schema)) {
    return [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item, index) =>
      missingInputs(schema.items, item, pointerJoin(pointer, index))
    );
  }
  if (!isRecord(value) || Object.hasOwn(value, "$expr")) {
    return [];
  }
  const { required, properties } = schema;
  const missing = Array.isArray(required)
    ? required.flatMap((name) =>
        typeof name === "string" && !Object.hasOwn(value, name)
          ? [{ name, pointer: pointerJoin(pointer, name) }]
          : []
      )
    : [];
  const inner = isRecord(properties)
    ? Object.entries(value).flatMap(([name, given]) =>
        Object.hasOwn(properties, name)
          ? missingInputs(properties[name], given, pointerJoin(pointer, name))
          : []
      )
    : [];
  return [...missing, ...inner];
};
