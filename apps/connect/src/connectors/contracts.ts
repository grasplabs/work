import { generatedContracts } from "@grasp-os/runtime/connector";
import type { ContractAction } from "@grasp-os/runtime/connector";
import { connectErrors } from "@grasp-os/shared/connect";
import { attachmentsProperty } from "@grasp-os/shared/connector-attachments";
import {
  actionShapeRequestSchema,
  connectionToolsRequestSchema,
  connectorContractRequestSchema,
  connectorContractsRequestSchema,
  nativeOperationRequestSchema,
} from "@grasp-os/shared/connector-contracts";
import type {
  ActionShape,
  ConnectionTool,
  ConnectorContract,
  ConnectorContractAction,
  NativeOperation,
} from "@grasp-os/shared/connector-contracts";
import { canonicalJson, isRecord } from "@grasp-os/shared/json";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { connections } from "../db/schema.ts";
import {
  connectorActionShape,
  connectorContractId,
  connectorContract as connectorServedContract,
  keptToolsNow,
  offeredTools,
} from "../mcp/mcp-connectors.ts";
import { releaseManifests } from "./bundled-connectors.ts";
import type { Connection } from "./connections.ts";
import { manifestFor } from "./connector-lookup.ts";

// Generated connector contracts (spec 12). Which one a connection serves
// is decided by the connection's kind, never by the name alone, so a
// connector made from a URL named like one of ours never serves the
// other's contract:
//
// - a native connection serves its connector's actions of one family, such
//   as its `mail.*` tools, as `<connector>.<family>@1`, with the JSON
//   Schemas the connector's own schemas make of each action's input and
//   output (runtime/connector's manifest, `generatedContracts`). Read from the
//   release's manifests alone: nothing is loaded and no token is read;
// - a connection to a connector made from a URL serves
//   `connector.<connector>@1`, its server's tools as it lists them now,
//   each with its class by the rules (mcp/mcp-connectors.ts).
//
// Core binds an App's connector resource to one, checks every call's input
// and answer against it, and fingerprints it, so a change to any of it (a
// connector release, a server changing a tool) stops the binding until an
// admin approves it again. No contract describes what the connection
// can't do.
//
// An App's draft has no connection, and runs on sample data (core's
// apps/drafts/sample-resources.ts), checked against the contract the live App's
// answers are: asked with no connection, only a native contract is answered, as
// the release's manifests describe it. It tells nothing of the client's.

/** The contract `contract` as `actions`, its connector's own, describe it. */
const describedContract = (
  contract: string,
  served: ReadonlyMap<string, ContractAction>
): ConnectorContract => {
  const actions: Record<string, ConnectorContractAction> = {};
  for (const [action, { tool, declared }] of served) {
    actions[action] = {
      tool,
      readOnly: declared.readOnly,
      input: JSON.stringify(declared.contract.input),
      output: JSON.stringify(declared.contract.output),
      ...(declared.answersFile === true ? { answersFile: true as const } : {}),
      ...(declared.takesFiles === true ? { takesFiles: true as const } : {}),
    };
  }
  return { contract, actions };
};

/** The native contract `contract` as this release describes it, if it has one. */
const releasedContract = (contract: string): ConnectorContract | undefined => {
  for (const manifest of releaseManifests()) {
    const served = generatedContracts(manifest).get(contract);
    if (served !== undefined) {
      return describedContract(contract, served);
    }
  }
  return undefined;
};

/** A native connection's contract `contract`, if its connector serves it. */
const nativeContract = async (
  env: Env,
  connection: Connection,
  contract: string
): Promise<ConnectorContract | undefined> => {
  const name = contract.slice(0, contract.indexOf("."));
  // Only the connection's own connector is looked up, never one the
  // contract's name alone chose.
  if (connection.serverKind !== "native" || connection.server !== name) {
    return undefined;
  }
  const connector = await manifestFor(env, connection.server);
  const served =
    connector === undefined
      ? undefined
      : generatedContracts(connector.manifest).get(contract);
  if (
    served === undefined ||
    connector?.manifest.provider !== connection.provider
  ) {
    return undefined;
  }
  return describedContract(contract, served);
};

/**
 * The contract `request` names, as its connection serves it now, or, naming
 * none, as this release describes it (`releasedContract`); or
 * `connect.contract_not_found`, `connect.server_unavailable` when a
 * connector's server can't be reached to read it, or
 * `connect.connection_inactive` when its connection must be connected
 * again before it can be read.
 */
export const connectorContract = async (
  env: Env,
  request: unknown
): Promise<ConnectorContract> => {
  const parsed = connectorContractRequestSchema.safeParse(request);
  if (!parsed.success) {
    throw connectErrors.create("connect.invalid");
  }
  const { contract, connectionId } = parsed.data;
  if (connectionId === undefined) {
    const released = releasedContract(contract);
    if (released === undefined) {
      throw connectErrors.create("connect.contract_not_found");
    }
    return released;
  }
  const connection = await drizzle(env.DB)
    .select()
    .from(connections)
    .where(eq(connections.id, connectionId))
    .get();
  if (connection === undefined || connection.status === "disconnected") {
    throw connectErrors.create("connect.contract_not_found");
  }
  if (connection.serverKind === "connector") {
    if (contract !== connectorContractId(connection.server)) {
      throw connectErrors.create("connect.contract_not_found");
    }
    return await connectorServedContract(env, connection);
  }
  const served = await nativeContract(env, connection, contract);
  if (served === undefined) {
    throw connectErrors.create("connect.contract_not_found");
  }
  return served;
};

/**
 * The IDs of the contracts `request`'s connection could serve, by its kind
 * as `connectorContract` decides it: what an admin is offered to bind a
 * workflow's connector binding to, each read as it is served when it is
 * offered and again when it is approved.
 */
export const connectorContracts = async (
  env: Env,
  request: unknown
): Promise<string[]> => {
  const parsed = connectorContractsRequestSchema.safeParse(request);
  if (!parsed.success) {
    throw connectErrors.create("connect.invalid");
  }
  const connection = await drizzle(env.DB)
    .select()
    .from(connections)
    .where(eq(connections.id, parsed.data.connectionId))
    .get();
  if (connection === undefined || connection.status === "disconnected") {
    return [];
  }
  if (connection.serverKind === "connector") {
    return [connectorContractId(connection.server)];
  }
  const connector = await manifestFor(env, connection.server);
  if (
    connection.serverKind !== "native" ||
    connector?.manifest.provider !== connection.provider
  ) {
    return [];
  }
  return [...generatedContracts(connector.manifest).keys()];
};

/** Most characters of a tool's description a search reads: its start. */
const searchedChars = 500;

/** The keys of a JSON Schema a search's one-line input type is written from. */
const outlineKeys: ReadonlySet<string> = new Set([
  "type",
  "enum",
  "const",
  "required",
  "properties",
  "items",
  "additionalProperties",
  "anyOf",
  "oneOf",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "maxLength",
  "minItems",
  "maxItems",
  "format",
]);

/**
 * What a search shows of an input schema (core's
 * chat/assistant/tool-search.ts): its types and limits `levels` schemas deep,
 * without descriptions or anything else, so a connector of thousands of tools
 * hands each search a small answer.
 */
const outlineOf = (schema: unknown, levels: number): unknown => {
  if (!isRecord(schema)) {
    return schema;
  }
  if (levels === 0) {
    return {};
  }
  const inner = (each: unknown): unknown => outlineOf(each, levels - 1);
  const outlined: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (!outlineKeys.has(key)) {
      continue;
    }
    if (key === "properties" && isRecord(value)) {
      outlined[key] = Object.fromEntries(
        Object.entries(value).map(([name, property]) => [name, inner(property)])
      );
    } else if (key === "items" || key === "additionalProperties") {
      outlined[key] = inner(value);
    } else if ((key === "anyOf" || key === "oneOf") && Array.isArray(value)) {
      // A union's members are the schema's own level, as its type is.
      outlined[key] = value.map((each) => outlineOf(each, levels));
    } else {
      outlined[key] = value;
    }
  }
  return outlined;
};

/**
 * `input` without the place for a workflow's run files (`toolContractOf`):
 * whoever reads a tool here has none to name.
 */
const withoutFiles = (input: Record<string, unknown>) => {
  const { [attachmentsProperty]: _files, ...properties } = isRecord(
    input.properties
  )
    ? input.properties
    : {};
  return { ...input, properties };
};

/**
 * A connection's tools with their descriptions and schemas: a native
 * connection's from its connector's manifest, a connector's from its
 * server's list.
 */
const describedTools = async (
  env: Env,
  connection: Connection,
  searched: ((work: Promise<unknown>) => void) | undefined
): Promise<
  { name: string; description: string; input: unknown; output: unknown }[]
> => {
  if (connection.serverKind === "connector") {
    const listed =
      searched === undefined
        ? await offeredTools(env, connection)
        : await keptToolsNow(env, connection, searched);
    return listed.map(({ name, description, inputSchema, outputSchema }) => ({
      name,
      description: description ?? "",
      input: inputSchema,
      output: outputSchema,
    }));
  }
  const connector = await manifestFor(env, connection.server);
  const manifest = connector?.manifest;
  if (manifest?.provider !== connection.provider) {
    return [];
  }
  return Object.entries(manifest.actions).map(
    ([name, { description, contract, takesFiles }]) => ({
      name,
      description,
      input:
        takesFiles === true ? withoutFiles(contract.input) : contract.input,
      output: contract.output,
    })
  );
};

/**
 * The tools a call of `request`'s connection may name, with their
 * descriptions and schemas (`ConnectionTool`): a native connection's as
 * its connector's manifest in this release has them; a connector's, in
 * full for the `actions` named, as its server lists them now
 * (`offeredTools`), else every one as a search reads it, as kept and at
 * once, a stale list read again after (`later`); never one an admin
 * blocked on its connector. None for one that is gone. Throws
 * `connect.server_unavailable` when a connector's list can't be read for
 * the `actions` named.
 */
export const connectionTools = async (
  env: Env,
  request: unknown,
  later: (work: Promise<unknown>) => void
): Promise<ConnectionTool[]> => {
  const parsed = connectionToolsRequestSchema.safeParse(request);
  if (!parsed.success) {
    throw connectErrors.create("connect.invalid");
  }
  const connection = await drizzle(env.DB)
    .select()
    .from(connections)
    .where(eq(connections.id, parsed.data.connectionId))
    .get();
  if (connection === undefined || connection.status === "disconnected") {
    return [];
  }
  const { actions } = parsed.data;
  const tools = await describedTools(
    env,
    connection,
    actions === undefined ? later : undefined
  );
  if (actions !== undefined) {
    return tools
      .filter(({ name }) => actions.includes(name))
      .map(({ name, description, input, output }) => ({
        name,
        description,
        input: JSON.stringify(input),
        output: output === undefined ? null : JSON.stringify(output),
      }));
  }
  return tools.map(({ name, description, input }) => ({
    name,
    // A character the cut splits reads U+FFFD.
    description: description.slice(0, searchedChars).toWellFormed(),
    input: JSON.stringify(outlineOf(input, 3)),
    output: null,
  }));
};

/**
 * What core needs of `request`'s action before a chat's agent calls it
 * (`ActionShape`), by the same rules a call goes by: a connector's tool as
 * its server lists it now, a native one as its manifest says.
 * `connect.action_not_found` for an action the connection doesn't allow,
 * `connect.server_unavailable` when a connector's server can't be reached
 * to list its tools.
 */
export const actionShape = async (
  env: Env,
  request: unknown
): Promise<ActionShape> => {
  const parsed = actionShapeRequestSchema.safeParse(request);
  if (!parsed.success) {
    throw connectErrors.create("connect.invalid");
  }
  const { connectionId, action } = parsed.data;
  const connection = await drizzle(env.DB)
    .select()
    .from(connections)
    .where(eq(connections.id, connectionId))
    .get();
  if (connection === undefined || connection.status === "disconnected") {
    throw connectErrors.create("connect.connection_not_found");
  }
  const { provider } = connection;
  if (connection.serverKind === "connector") {
    return await connectorActionShape(env, connection, action);
  }
  const connector = await manifestFor(env, connection.server);
  const manifest = connector?.manifest;
  const declared =
    manifest !== undefined &&
    manifest.provider === provider &&
    Object.hasOwn(manifest.actions, action)
      ? manifest.actions[action]
      : undefined;
  if (declared === undefined) {
    throw connectErrors.create("connect.action_not_found");
  }
  return {
    readOnly: declared.readOnly,
    ...(declared.paid === true ? { paid: true as const } : {}),
    inputs: [...declared.input],
    provider,
    ...(declared.mail === undefined ? {} : { mail: true as const }),
  };
};

/** `text` (JSON) canonically, or undefined if it isn't JSON. */
const canonicalOf = (text: string): string | undefined => {
  try {
    const parsed = z.json().safeParse(JSON.parse(text));
    return parsed.success ? canonicalJson(parsed.data) : undefined;
  } catch {
    return undefined;
  }
};

/**
 * The native action of this release `request` describes exactly (GRA-982):
 * its tool, and the input and output JSON Schemas its connector generates,
 * canonically equal. What lets a host catalog contract carry a schema with
 * patterns: only ones a connector reviewed in this repository makes. Read
 * from the manifests alone; a connector's made from a URL never qualifies.
 */
export const nativeOperation = (request: unknown): NativeOperation => {
  const parsed = nativeOperationRequestSchema.safeParse(request);
  if (!parsed.success) {
    throw connectErrors.create("connect.invalid");
  }
  const { tool } = parsed.data;
  const input = canonicalOf(parsed.data.input);
  const output = canonicalOf(parsed.data.output);
  if (input !== undefined && output !== undefined) {
    for (const manifest of releaseManifests()) {
      for (const [contract, served] of generatedContracts(manifest)) {
        for (const action of served.values()) {
          if (
            action.tool === tool &&
            canonicalJson(action.declared.contract.input) === input &&
            canonicalJson(action.declared.contract.output) === output
          ) {
            return {
              contract,
              readOnly: action.declared.readOnly,
              ...(action.declared.answersFile === true
                ? { answersFile: true as const }
                : {}),
              ...(action.declared.takesFiles === true
                ? { takesFiles: true as const }
                : {}),
            };
          }
        }
      }
    }
  }
  throw connectErrors.create("connect.contract_not_found");
};
