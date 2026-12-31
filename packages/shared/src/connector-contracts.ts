import { z } from "zod";

import type { CatalogSource } from "./connector-catalog.ts";
import { clientConnectorIdPattern } from "./connectors.ts";
import { connectionIdSchema } from "./ids.ts";
import { permissionActionSchema } from "./permissions.ts";
import type { ToolClass } from "./tool-classes.ts";

// Generated connector contracts (spec 12): what an App's connector
// resource is bound to. A native connector's actions of one family (its
// tools named `<family>.<action>`, such as `mail.send`) make the contract
// `<connector>.<family>@1`, whose shape is the tools' own input and output
// schemas. A connection to a connector served through an MCP server makes
// `connector.<connector>@1`, whose shape is what its server lists now.
// Core fingerprints what it gets, so a connector release, or a server,
// changing any of it is a drifted contract an admin approves again.

/**
 * A generated contract's ID: `<connector>.<family>@<major>`. The
 * connector is a release's by its name, or a
 * client's by its ID (`clientConnectorIdSchema`), never any other name with
 * an underscore. A family is a tool's name but its last part, so it is
 * written as tool names are, and may have parts of its own
 * (`deals.followers` of `deals.followers.list`).
 */
export const connectorContractIdSchema = z
  .string()
  .max(256)
  .regex(
    new RegExp(
      `^(?:[a-z][a-z0-9-]{0,62}|${clientConnectorIdPattern})(?:\\.[A-Za-z][\\w-]*)+@[1-9]\\d{0,5}$`,
      "u"
    )
  );

/**
 * Which contract to read, and the connection that must serve it. Without
 * one, the native contract as this release's connectors describe it, for
 * an App's draft that has no connection (core's
 * apps/drafts/sample-resources.ts).
 */
export const connectorContractRequestSchema = z.strictObject({
  contract: connectorContractIdSchema,
  connectionId: connectionIdSchema.optional(),
});

export type ConnectorContractRequest = z.input<
  typeof connectorContractRequestSchema
>;

/** The connection whose generated contracts to list. */
export const connectorContractsRequestSchema = z.strictObject({
  connectionId: connectionIdSchema,
});

export type ConnectorContractsRequest = z.input<
  typeof connectorContractsRequestSchema
>;

/**
 * The connection whose tools `connectionTools` lists, and the tools to
 * describe in full, if only some.
 */
export const connectionToolsRequestSchema = z.strictObject({
  connectionId: connectionIdSchema,
  actions: z.array(permissionActionSchema).min(1).max(20).optional(),
});

export type ConnectionToolsRequest = z.input<
  typeof connectionToolsRequestSchema
>;

/**
 * One tool a call of a connection may name, as its connector or server
 * describes it: what core's tool search ranks and describes to the chat's
 * agent. Data only: a call is still checked as any other.
 */
export interface ConnectionTool {
  /** The action a call names, exactly. */
  name: string;
  /** What it does, as its connector or server says; empty if it says nothing. */
  description: string;
  /**
   * The JSON Schemas of its input and output, as JSON text. In full only
   * when it was named (`ConnectionToolsRequest.actions`): a search reads
   * the start of its description, its input's types alone and no output.
   */
  input: string;
  /** Null for a search, or a tool that lists no output schema. */
  output: string | null;
}

/** Which action of which connection `actionShape` describes. */
export const actionShapeRequestSchema = z.strictObject({
  connectionId: connectionIdSchema,
  action: permissionActionSchema,
});

export type ActionShapeRequest = z.input<typeof actionShapeRequestSchema>;

/**
 * What core needs to know of an action before a chat's agent calls it,
 * without calling it: whether it only reads (as connect decides whether
 * it holds a call), the input properties it takes (`null` when connect
 * can't read them now), the connection's provider, and whether it reads
 * or changes mail.
 */
export interface ActionShape {
  readOnly: boolean;
  /** A call of it costs the company money, so connect holds it though it reads. */
  paid?: true;
  inputs: string[] | null;
  provider: string;
  /**
   * It reads or changes mail, which other people wrote: as a native
   * connector's manifest says (`mail`), or, for a read of a server
   * connected by its URL, by the rules (`readsMailByRules`).
   */
  mail?: true;
}

/** One action of a generated contract. */
export interface ConnectorContractAction {
  /** The tool a call of it names, e.g. `mail.send`. */
  tool: string;
  /**
   * Whether it only reads: as a native connector declares, or as the
   * class connect takes a connector's tool to be.
   */
  readOnly: boolean;
  /**
   * The class connect takes a connector's tool to be (a read or a change
   * of what the connection holds). In the
   * contract, so an admin's change of it is a changed contract an admin
   * approves again. A native action's class is in its connector's
   * manifest, so its contract carries none: one more field would change
   * every native contract bound now.
   */
  class?: Exclude<ToolClass, "never">;
  /**
   * The JSON Schemas of its input and output, as the connector makes them
   * or a connector's server lists them (`servedSchema`), each
   * as JSON text: a type for any JSON value is too deep for the RPC types
   * to follow.
   */
  input: string;
  output: string;
  /**
   * It reads a file and answers its content (the connector runtime's `contentAs`),
   * which a workflow action may have core keep as a file of its run
   * (GRA-886). Only a native connector's read declares it.
   */
  answersFile?: true;
  /**
   * It attaches files (a native tool's `takesFiles`): its input has an
   * `attachments` property, which in this contract names run files by ID
   * and which core turns into digests and bytes for a workflow's call
   * (GRA-887). Only a native connector's write declares it.
   */
  takesFiles?: true;
}

/**
 * An operation a host catalog contract would describe by JSON Schema
 * (GRA-982): its tool and the exact JSON Schemas of its input and output,
 * as JSON text, for connect to confirm a native connector of this release
 * generates them. 256 KiB each, as a catalog contract's schemas.
 */
export const nativeOperationRequestSchema = z.strictObject({
  tool: z.string().min(1).max(256),
  input: z.string().max(256 * 1024),
  output: z.string().max(256 * 1024),
});

export type NativeOperationRequest = z.input<
  typeof nativeOperationRequestSchema
>;

/** A native connector's action an operation's schemas are exactly. */
export interface NativeOperation {
  /** The generated contract that serves it, e.g. `microsoft-365.users.messages@1`. */
  contract: string;
  /** Whether it only reads, as the connector declares. */
  readOnly: boolean;
  /** That it answers a file, as the connector declares (GRA-886). */
  answersFile?: true;
  /** That it attaches files, as the connector declares (GRA-887). */
  takesFiles?: true;
}

/**
 * An action a workflow's step could call, of an app the release has or a
 * connection reaches (`ConnectApi.offeredActions`): what it is, never its
 * schemas, which `connectorContract` answers exactly.
 */
export interface OfferedAction {
  source: CatalogSource;
  /** The app's catalog entry: a native provider, or a connector's ID. */
  connector: string;
  /** The app's name, as the catalog shows it. */
  app: string;
  /** The generated contract that serves it. */
  contract: string;
  /** The tool a call names, exactly. */
  action: string;
  /** The start of what its connector or server says it does. */
  description: string;
  readOnly: boolean;
  answersFile?: true;
  takesFiles?: true;
  /**
   * The active connections that offer it, newest first: for a native app
   * the shared ones and the person's own, for a connector the shared ones.
   */
  connections: string[];
  /** Whether its input and answer can be checked exactly (`readContractSchema`). */
  checkable: boolean;
}

/** A generated contract, as connect serves it now. */
export interface ConnectorContract {
  contract: string;
  /**
   * Each action, by its name in the contract: `send`, not `mail.send`, for
   * a native one; its tool, such as `list_issues`, for a connector's server.
   */
  actions: Record<string, ConnectorContractAction>;
}
