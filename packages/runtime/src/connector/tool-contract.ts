import {
  attachmentRefsJsonSchema,
  attachmentsProperty,
  runFileIdPattern,
} from "@grasp-os/shared/connector-attachment-rules";
import { isPlainObject, isRecord } from "@grasp-os/shared/json";

import { currencyPattern, jsonSchemaOf } from "../common/json-schema.ts";
import { descriptorVersion } from "../common/value-descriptor.ts";
import type { ValueDescriptor } from "../common/value-descriptor.ts";
import { schemaOf } from "../common/value-schema.ts";
import type { ActionManifest } from "./manifest.ts";
import { readAs } from "./protocol.ts";

/** The properties a tool that answers a file answers it with (`contentAs`). */
const fileAnswerFields = ["name", "contentType", "encoding", "content"];

/**
 * Whether a tool that answers a file has its shape: an `as` arg that
 * takes each of `readAs` (core keeps a file read as text, a run's
 * files one read as base64), and the file answer's fields among its
 * answer's.
 */
export const answersFileShape = (
  format: ValueDescriptor | undefined,
  descriptor: ValueDescriptor
): boolean => {
  if (!format) {
    return false;
  }
  const as = schemaOf(format);
  return (
    readAs.every(
      (each) => as["~standard"].validate(each).issues === undefined
    ) &&
    descriptor.kind === "object" &&
    fileAnswerFields.every((field) => Object.hasOwn(descriptor.fields, field))
  );
};

export const isResourceField = (schema: unknown): boolean =>
  isRecord(schema) && schema.type === "string";

/** A JSON Schema as a generated contract holds it: JSON data. */
type ContractSchema = ActionManifest["contract"]["input"];

/** Whether `value` is JSON data: what `JSON.parse` could have made. */
const isJsonData = (value: unknown): boolean => {
  if (Array.isArray(value)) {
    return value.every(isJsonData);
  }
  if (isPlainObject(value)) {
    return Object.values(value).every(isJsonData);
  }
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
};

/** Whether each of an object's values is JSON data. */
const isJsonObject = (
  value: Record<string, unknown>
): value is ContractSchema => Object.values(value).every(isJsonData);

/**
 * A tool's input or output schema as its generated contract holds it:
 * JSON data, without the `$schema` marker, which says nothing about the
 * values it allows.
 */
export const contractSchemaOf = (
  schema: Record<string, unknown>
): ContractSchema => {
  const { $schema: _marker, ...rest } = schema;
  const contract: Record<string, unknown> = structuredClone(rest);
  if (!isJsonObject(contract)) {
    throw new Error("A tool's schema must be JSON data");
  }
  return contract;
};

/**
 * Every `pattern` a contract holds: the SDK's own (`toolContractOf`), a
 * currency's and a run file's, each of a fixed length, as an author can
 * write none. A contract with another wasn't made by the SDK.
 */
export const contractPatterns: ReadonlySet<string> = new Set([
  currencyPattern,
  runFileIdPattern.source,
]);

/**
 * A tool's contract in its manifest (`ActionManifest["contract"]`), from
 * the descriptors of its arguments and its answer: the JSON Schemas they
 * make. Whoever reads a connector's declared shapes holds them to its
 * manifest by it (the compiler's `mirrorToolsOf`). What JSON Schema
 * doesn't say of a descriptor (a string's trim, a default, the table an
 * ID names) stays the descriptor's alone.
 */
export const toolContractOf = (
  args: Readonly<Record<string, ValueDescriptor>>,
  returns: ValueDescriptor,
  takesFiles: boolean
): ActionManifest["contract"] => {
  const input = jsonSchemaOf({
    descriptorVersion,
    nullable: false,
    presence: "required",
    kind: "object",
    fields: args,
  });
  return {
    // A workflow's action names the files by run file ID, which core
    // turns into the digests and bytes the tool itself takes.
    input: contractSchemaOf(
      takesFiles
        ? {
            ...input,
            properties: {
              ...(isRecord(input.properties) ? input.properties : {}),
              [attachmentsProperty]: attachmentRefsJsonSchema,
            },
          }
        : input
    ),
    output: contractSchemaOf(jsonSchemaOf(returns, { exact: true })),
  };
};
