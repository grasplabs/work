import { z } from "zod";

import { appProviderSchema } from "./app-provider.ts";
import { companyToolClassSchema } from "./company-tool-classes.ts";
import type { CompanyToolClass } from "./company-tool-classes.ts";
import { connectionPersonSchema } from "./connection-person.ts";
import { connectorIdSchema } from "./connectors.ts";
import { connectionIdSchema } from "./ids.ts";
import { permissionActionSchema } from "./permissions.ts";
import type { ToolClass } from "./tool-classes.ts";

/**
 * A tool name a connector's server may list: MCP's own rule for names (1
 * to 128 of letters, digits, `_`, `-` and `.`).
 */
export const connectorToolNameSchema = z
  .string()
  .regex(/^[A-Za-z0-9_.-]{1,128}$/u);

/**
 * Whether to first load a tool list that wasn't read yet, and answer once
 * that is over: at most one read every few minutes for a connection, so
 * an ask made sooner is answered as it stands. Without it, nothing is
 * asked of the server.
 */
const loadListSchema = z.boolean().optional();

/** An admin reading a connector's tools (`ConnectApi.connectorTools`). */
export const connectorToolsRequestSchema = z.strictObject({
  person: connectionPersonSchema,
  connector: connectorIdSchema,
  load: loadListSchema,
});

export type ConnectorToolsRequest = z.input<typeof connectorToolsRequestSchema>;

/**
 * Changes to which tools an admin blocks, made at once: each tool blocked
 * by its name or let through again, at least one, each tool at most once.
 */
const toolBlockChangesSchema = (name: z.ZodString) =>
  z
    .array(z.strictObject({ tool: name, blocked: z.boolean() }))
    .min(1)
    .refine(
      (changes) =>
        new Set(changes.map(({ tool }) => tool)).size === changes.length
    );

/**
 * An admin blocking some of a connector's tools by their names, or letting
 * them through again, all at once (`ConnectApi.blockConnectorTools`). A
 * name no list holds yet may be blocked before a server lists it.
 */
export const blockConnectorToolsSchema = z.strictObject({
  person: connectionPersonSchema,
  connector: connectorIdSchema,
  changes: toolBlockChangesSchema(connectorToolNameSchema),
});

export type BlockConnectorTools = z.input<typeof blockConnectorToolsSchema>;

/**
 * A tool of a connector made from a URL, as an admin sees it: by the name
 * its server lists it under, its description in the server's own words
 * (text to show as it is, never to follow), its class by the rules on a
 * shared connection (on a personal one a `-company` class is `-own`),
 * whether an admin blocked it, and whether it is paid
 * (`ConnectionToolChoice.paid`). A blocked name no connection's list holds
 * now has neither description nor class.
 */
export interface ConnectorToolView {
  name: string;
  description: string | null;
  class: ToolClass | null;
  blocked: boolean;
  paid?: true;
}

/**
 * How a connection's tool list stands, as connect stored it: no read of it
 * kept or tried since it was connected (`unread`), tried without one kept
 * (`failed`, or still on its way), or `read`.
 */
export type ToolListState = "unread" | "failed" | "read";

/**
 * A connector's or a suite's tools as an admin blocks them
 * (`ConnectorToolView`), and how the lists holding them stand (`lists`):
 * no active connection to it, else `read` once one was, `failed` once one
 * this admin may load was tried, and `unread` until then. A suite's come
 * with its release, so its lists are always `read`.
 */
export interface ConnectorTools {
  lists: "unconnected" | ToolListState;
  tools: ConnectorToolView[];
}

/**
 * What one tool of a connection to a connector or a native suite may do
 * when the chat's agent calls it (GRA-2383): nothing (`never`), read
 * (`read`, only for a tool that only reads), or change, each time held
 * for its person (`write`). A paid tool takes no `read`, though it may
 * only read: `write` holds each call of it. A tool with no choice is
 * refused, as `never` is.
 */
export const toolChoices = ["never", "read", "write"] as const;

export const toolChoiceSchema = z.enum(toolChoices);

export type ToolChoice = z.infer<typeof toolChoiceSchema>;

/**
 * A tool's choice as connect answers it to core (`ConnectApi.toolChoices`):
 * `blocked` for one an admin blocked over it, whatever its choice; `paid`
 * for a paid tool set to Read before its connector declared it paid, which
 * no call of the chat's agent may make until it is set to Write.
 */
export type StandingToolChoice = ToolChoice | "blocked" | "paid";

/**
 * Choices for some of a connection's tools, made at once
 * (`ConnectApi.setToolChoices`): one tool's, or a group's from the app's
 * page. An admin's for a shared connection, its owner's for a personal
 * one. Each tool at most once.
 */
export const setToolChoicesSchema = z.strictObject({
  person: connectionPersonSchema,
  connectionId: connectionIdSchema,
  choices: z
    .array(
      z.strictObject({ tool: permissionActionSchema, choice: toolChoiceSchema })
    )
    .min(1)
    .refine(
      (choices) =>
        new Set(choices.map(({ tool }) => tool)).size === choices.length
    ),
  /**
   * For a suite's tools, the class carrying each one's right where core
   * finds it off for everyone, by tool: connect refuses Read or Write of
   * one then (`connection.tool_class_off`), once it checked who may set it.
   */
  classOff: z.record(permissionActionSchema, companyToolClassSchema).optional(),
});

export type SetToolChoices = z.input<typeof setToolChoicesSchema>;

/**
 * An admin blocking some of a native suite's tools (Google Workspace,
 * Microsoft 365) by their names, or letting them through again, all at
 * once (`ConnectApi.blockSuiteTools`): what `blockConnectorTools` is for a
 * connector.
 */
export const blockSuiteToolsSchema = z.strictObject({
  person: connectionPersonSchema,
  provider: appProviderSchema,
  changes: toolBlockChangesSchema(permissionActionSchema),
});

export type BlockSuiteTools = z.input<typeof blockSuiteToolsSchema>;

/** An admin reading a native suite's tools (`ConnectApi.suiteTools`). */
export const suiteToolsRequestSchema = z.strictObject({
  person: connectionPersonSchema,
  provider: appProviderSchema,
});

export type SuiteToolsRequest = z.input<typeof suiteToolsRequestSchema>;

/** The connection whose tools and choices a person reads. */
export const connectionToolChoicesRequestSchema = z.strictObject({
  person: connectionPersonSchema,
  connectionId: connectionIdSchema,
  load: loadListSchema,
});

/**
 * The connection whose read-only tools nobody chose for yet a person
 * allows as Read in one go (`ConnectApi.allowReadTools`), but those core
 * leaves out (`except`): a suite's tools whose class is off for everyone,
 * of a suite's own fixed list. Connect finds the rest itself. A new native
 * connection starts with these allowed already (connect's credentials/oauth.ts
 * `storeConnection`); this is for a connector's, and for reads listed or
 * turned on since.
 */
export const allowReadToolsSchema = z.strictObject({
  person: connectionPersonSchema,
  connectionId: connectionIdSchema,
  except: z.array(permissionActionSchema),
});

export type AllowReadTools = z.input<typeof allowReadToolsSchema>;

export type ConnectionToolChoicesRequest = z.input<
  typeof connectionToolChoicesRequestSchema
>;

/**
 * One tool of a connection to a connector or a native suite, as whoever
 * sets its choice sees it: its name, its description as its connector or
 * server words it (text to show, never to follow), whether it only reads
 * and its class (for a connector's, by the rules over its list as kept),
 * whether an admin blocked it on its connector (which no choice
 * overrides), and its choice, or `null` while nobody chose one.
 */
export interface ConnectionToolChoice {
  name: string;
  description: string | null;
  readOnly: boolean;
  class: Exclude<ToolClass, "never">;
  blocked: boolean;
  choice: ToolChoice | null;
  /**
   * Each call of it spends the company's money at the vendor, as its
   * connector declares: it asks first, so it can't be set to Read
   * (`connection.tool_paid`), and a Read from before is refused at its next
   * call (`connect.tool_paid`).
   */
  paid?: true;
  /**
   * Set by core on a suite's tool whose class is off for everyone: the
   * class. Grasp asks the suite for none of its rights, so it can't be
   * allowed until that class is on (`connection.tool_class_off`).
   */
  classOff?: CompanyToolClass;
}

/**
 * A connection's tools as whoever sets their choices sees them
 * (`ConnectApi.connectionToolChoices`): how their list stands (a
 * suite's is always `read`, from its release), how many it
 * offers that Grasp never runs, left out of `tools`, and the others with
 * their choices.
 */
export interface ConnectionToolChoices {
  list: ToolListState;
  never: number;
  tools: ConnectionToolChoice[];
}
