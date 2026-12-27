import { isJsonArray } from "@grasp-os/runtime/connector";
import type { ToolHints } from "@grasp-os/runtime/connector";
import { connectorToolNameSchema } from "@grasp-os/shared/connector-tools";
import { isRecord } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";

import type { ListedServerTool } from "./mcp.ts";
import { isShallowJson, maxSchemaBytes } from "./served-schemas.ts";

// Which of the tools an MCP server lists connect keeps, and as what: the
// part of reading a list (mcp-connectors.ts `currentList`) that needs no
// Worker, so the check of a vendor's server before it becomes a connector
// (scripts/connectors/connector-entry-check.ts) runs the same rules in Node.

/** Most tools a server may list for connect to read the list at all. */
export const maxListedTools = 500;

/** Longest description kept, in characters: the rest is cut off. */
const maxDescriptionLength = 4096;

/** An `x-mcp-header` name: an HTTP token (RFC 9110). */
const paramHeaderPattern = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/u;

/** What may go in an `x-mcp-header` parameter. */
const paramHeaderTypes: ReadonlySet<unknown> = new Set([
  "string",
  "integer",
  "boolean",
]);

/** A tool of a connector's server, as connect keeps it. */
export interface ConnectorTool {
  name: string;
  description: string | null;
  inputSchema: Json;
  outputSchema: Json | undefined;
  annotations: ToolHints;
}

/** `value` as a JSON Schema connect keeps: an object, shallow and small. */
const schemaOf = (value: unknown): Json | undefined =>
  isShallowJson(value) &&
  isRecord(value) &&
  new TextEncoder().encode(JSON.stringify(value)).byteLength <= maxSchemaBytes
    ? value
    : undefined;

/** How many objects in `value` have `key` of their own, at any depth. */
const keyCount = (value: Json, key: string): number => {
  let count = 0;
  const pending: Json[] = [value];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (isJsonArray(next)) {
      for (const each of next) {
        pending.push(each);
      }
    } else if (isRecord(next)) {
      count += Object.hasOwn(next, key) ? 1 : 0;
      for (const each of Object.values(next)) {
        if (each !== undefined) {
          pending.push(each);
        }
      }
    }
  }
  return count;
};

/**
 * The `x-mcp-header` parameters of an input schema, by property: only on
 * its own properties, each a primitive, named as a header may be, and
 * each name once whatever its case. Undefined when the schema asks for
 * one anywhere else or any other way: connect couldn't send that tool's
 * calls as the server expects them.
 */
export const paramHeadersOf = (
  inputSchema: Json
): Map<string, string> | undefined => {
  const headers = new Map<string, string>();
  const names = new Set<string>();
  const properties =
    isRecord(inputSchema) && isRecord(inputSchema.properties)
      ? inputSchema.properties
      : {};
  for (const [property, schema] of Object.entries(properties)) {
    if (!isRecord(schema) || !Object.hasOwn(schema, "x-mcp-header")) {
      continue;
    }
    const header = schema["x-mcp-header"];
    if (
      typeof header !== "string" ||
      !paramHeaderPattern.test(header) ||
      names.has(header.toLowerCase()) ||
      !paramHeaderTypes.has(schema.type)
    ) {
      return undefined;
    }
    names.add(header.toLowerCase());
    headers.set(property, header);
  }
  return keyCount(inputSchema, "x-mcp-header") === headers.size
    ? headers
    : undefined;
};

/** A listed tool as connect keeps it, or undefined if it isn't kept. */
const toolOf = (listed: ListedServerTool): ConnectorTool | undefined => {
  const inputSchema = schemaOf(listed.inputSchema);
  const outputSchema =
    listed.outputSchema === undefined
      ? undefined
      : schemaOf(listed.outputSchema);
  if (
    !connectorToolNameSchema.safeParse(listed.name).success ||
    inputSchema === undefined ||
    (listed.outputSchema !== undefined && outputSchema === undefined) ||
    paramHeadersOf(inputSchema) === undefined
  ) {
    return undefined;
  }
  const hints = isRecord(listed.annotations) ? listed.annotations : {};
  return {
    name: listed.name,
    description:
      typeof listed.description === "string"
        ? listed.description.slice(0, maxDescriptionLength)
        : null,
    inputSchema,
    outputSchema,
    annotations: {
      ...(typeof hints.readOnlyHint === "boolean"
        ? { readOnlyHint: hints.readOnlyHint }
        : {}),
      ...(typeof hints.destructiveHint === "boolean"
        ? { destructiveHint: hints.destructiveHint }
        : {}),
    },
  };
};

/**
 * The tools of a server's list connect keeps, in its order: each it can
 * read (`toolOf`), and none whose name is listed twice.
 */
export const readableTools = (
  listed: readonly ListedServerTool[]
): ConnectorTool[] => {
  const counts = new Map<string, number>();
  for (const { name } of listed) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return listed.flatMap((each) => {
    const tool = counts.get(each.name) === 1 ? toolOf(each) : undefined;
    return tool === undefined ? [] : [tool];
  });
};
