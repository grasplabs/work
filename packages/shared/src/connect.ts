import { z } from "zod";

import type { AgentsApi } from "./agents.ts";
import type { AiProviderConnectApi } from "./ai-providers.ts";
import type { WebhookOutcome, WebhookPost } from "./app-webhooks.ts";
import type { OutboxedAuditEvent, OutboxRejected } from "./audit.ts";
import type { HeldBinding } from "./capability.ts";
import { chatPlatformSchema } from "./chat.ts";
import {
  companyToolClasses,
  companyToolClassSchema,
} from "./company-tool-classes.ts";
import type { CompanyToolClass } from "./company-tool-classes.ts";
import type { CatalogGroup } from "./connect-names.ts";
import { attachmentBytesSchema } from "./connector-attachments.ts";
import type { AttachmentEntry } from "./connector-attachments.ts";
import { directoryProviderSchema } from "./directory.ts";
import { placesProviderSchema } from "./document-places.ts";
import { defineErrorFamily, isExpectedError } from "./errors.ts";
import type { CodedError } from "./errors.ts";
import { hrProviderSchema } from "./hr.ts";
import {
  chatIdSchema,
  connectionIdSchema,
  identifierSchema,
  workspaceIdSchema,
} from "./ids.ts";
import type { PackageRegistryApi } from "./packages.ts";
import { codeSubjectSchema, permissionActionSchema } from "./permissions.ts";
import type { CodeSubject, HeldContext, WorkContext } from "./permissions.ts";
import { isAdmin, roleSchema } from "./roles.ts";
import type { StephenReachApi } from "./stephen-reach.ts";
import { eventTypeSchema, recordsChangedSchema } from "./workflows.ts";

export {
  companyToolClasses,
  companyToolClassSchema,
} from "./company-tool-classes.ts";
export type { CompanyToolClass } from "./company-tool-classes.ts";
export { catalogGroups } from "./connect-names.ts";
export type { CatalogGroup } from "./connect-names.ts";

/**
 * One call from core to connect, over the service binding: an action on a
 * connection, with the capability core made for exactly this call.
 */
export const connectCallSchema = z.strictObject({
  /** Checked on its own, so a call without one is refused for that. */
  capability: z.unknown().optional(),
  connectionId: connectionIdSchema,
  resource: identifierSchema.optional(),
  action: permissionActionSchema,
  input: z.json(),
  /**
   * Required for a workflow run's side effects: a repeat returns the
   * stored result. A side effect a person is there for (from chat, or from
   * a person using an App) needs none: connect makes one as it holds it.
   */
  idempotencyKey: identifierSchema.optional(),
  /**
   * The stamp core recorded for a workflow run's mail (core's
   * workflows/mail-stamps.ts), never in the input App code writes: connect
   * gives it to a native connector's side effect (`stampMetaKey`), whose
   * mail carries it as a header, so the copy a watched mailbox receives
   * names the run that sent it. Kept with a held action, so it goes out
   * with it once its person confirms.
   */
  stamp: z
    .string()
    .regex(/^[0-9a-f]{32}$/u)
    .optional(),
  /**
   * The bytes of the files the input attaches, by SHA-256 (GRA-887): core
   * resolves a workflow's files and sends them here, beside an input that
   * names each by digest only. Connect checks them against the input's
   * digests, hands them to the connector's tool, and keeps none: a held
   * action stores the digests, and its bytes are sent again with the
   * confirmation (`confirmActionSchema`). Never in App or agent code's
   * hands: only core's workflow host sets it.
   */
  attachments: attachmentBytesSchema.optional(),
  /**
   * Of the web addresses `input` names (the runtime's `webAddressesIn`),
   * those the chat's person typed in the chat, as core finds them: on a
   * call of a chat's agent whose input names any, empty when they typed
   * none. Connect holds a read of a remote server that names any other for
   * the person, as a visit (call.ts `visitsOf`).
   */
  typedAddresses: z.array(z.string().min(1)).optional(),
});
export type ConnectCall = z.infer<typeof connectCallSchema>;

/**
 * The tenant a directory's connection starts with to be connected for any
 * organization: the one the admin signs in to, which its ID token names.
 */
export const anyTenant = "any";

/** What an action returns. */
export interface ConnectResult {
  /**
   * The action's output, as JSON text: a type for any JSON value is too deep
   * for the RPC types to follow.
   */
  output: string;
  /**
   * The IDs of the resources the action read (messages, files, events), as
   * its connector names them, so callers can label what they build from the
   * output. Empty when a native connector names none; a Composio tool that
   * names none is known by its toolkit and tool instead
   * (`hubspot/HUBSPOT_LIST_CONTACTS`).
   */
  provenance: string[];
  /**
   * Set when core may keep `output` as a source in the Brain: a native
   * connector's as the source of the one item `provenance` names
   * (GRA-1730), a toolkit's as the whole answer of the call (GRA-1845).
   * Only on a read connect carried out just now (no side effect, never
   * held, never a stored answer), from a connection whose provider's
   * terms allow copies; for any but a toolkit, only when its server named
   * the items it read. Absent, nothing of the call is kept.
   */
  keep?: true;
  /**
   * Set when connect held the call for the person it acts for to confirm
   * (a side effect from chat, from a person using an App, or from a turn
   * nobody was there for): nothing was done yet, so `output` is the
   * JSON text `"null"` and `provenance` is empty. A repeat with the same
   * idempotency key finds the same held action until it is decided, and
   * the action's answer once it ran; a repeat of a call without a key
   * finds the same held action while it waits, and is held as a new one
   * once that is decided.
   */
  pending?: PendingReference;
}

/** A held action, as the call connect held returns it. */
export interface PendingReference {
  id: string;
}

// Connecting accounts. A person starts and finishes the OAuth flow in their
// own browser, signed in to core; core says who they are, and connect keeps
// everything else: the flow's state and PKCE verifier, and the tokens, which
// never leave it (threat model R1).

/**
 * Names no app may take: the directory's, the documents' and the HR
 * platform's admin connections (`./directory.ts`, `./document-places.ts`,
 * `./hr.ts`), which no connector's calls may use; and Composio, whose
 * connections are another kind.
 */
const reservedProviderIds: ReadonlySet<string> = new Set([
  ...directoryProviderSchema.options,
  ...placesProviderSchema.options,
  ...hrProviderSchema.options,
  "composio",
]);

/**
 * An app a person signs in to, with OAuth 2.0, an API key or a login, as
 * its native connector's provider record describes it (runtime/connector's
 * `signInSchema`): `hubspot`, `sample-crm`. A suite is one too, whose
 * record pins its sign-in to the organization's tenant (runtime/connector's
 * `isSuite`): which names are suites is the release's to say. Whose token
 * a native connector's calls get.
 */
export const appProviderSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]{1,62}$/u)
  .refine((id) => !reservedProviderIds.has(id), "A reserved provider name");
export type AppProvider = z.infer<typeof appProviderSchema>;

/**
 * Personal: the person's own account, used only for them. Shared: an
 * account the organization uses (a service mailbox, say), connected by an
 * admin; permissions decide who uses it.
 */
export const connectionScopeSchema = z.enum(["personal", "shared"]);
export type ConnectionScope = z.infer<typeof connectionScopeSchema>;

/** Where the provider sends the browser back to, on the client's origin. */
export const connectionCallbackPath = "/api/connections/callback";

/** Longest path a flow may send the browser back to. */
export const returnPathMaxLength = 512;

/** The signed-in person a request comes from, as core read them just now. */
export const connectionPersonSchema = z.strictObject({
  userId: identifierSchema,
  role: roleSchema,
  /** Grasp staff, signed in through Grasp's own Workspace. */
  staff: z.boolean(),
  /** The email they signed in with, verified by their IdP. */
  email: identifierSchema,
  /**
   * The IdP accounts they sign in with, by their subject at that provider
   * (the Entra object ID, the Google subject): a personal connection must
   * be to one of these, where they have one at that provider.
   */
  accounts: z
    .array(
      z.strictObject({
        provider: appProviderSchema,
        subject: identifierSchema,
      })
    )
    .max(8),
});
export type ConnectionPerson = z.infer<typeof connectionPersonSchema>;

/**
 * A connector made from an MCP server's URL (connect's
 * src/mcp-connectors.ts): `mcp_` and 32 random hex digits, which core
 * makes as it generates the connector's source, and which that source
 * names it by. Never a release connector's name, which takes no
 * underscore.
 */
export const urlConnectorIdSchema = z.string().regex(/^mcp_[0-9a-f]{32}$/u);

/** A client connector's ID as a pattern's part: `clientConnectorIdSchema`, and a contract's connector. */
const clientConnectorIdPattern = "cc_[0-9a-f]{32}";

/**
 * A connector a client builds in Grasp (GRA-1378): `cc_` and 32 random
 * hex digits, which core makes for its draft. Its manifest's name and
 * provider are this ID, so it never takes a suite's, a built-in's or a
 * URL-made connector's name: none of those has this form.
 */
export const clientConnectorIdSchema = z
  .string()
  .regex(new RegExp(`^${clientConnectorIdPattern}$`, "u"));

/**
 * A connector served through its vendor's MCP server: one made from a
 * URL (`urlConnectorIdSchema`), or a built-in of the release by its name
 * (`tracker`). Which names are built-ins is connect's to say; a native
 * connector's provider never is one (runtime/connector's
 * `shadowingConnectors`).
 */
export const connectorIdSchema = z.union([
  urlConnectorIdSchema,
  appProviderSchema,
]);

/**
 * Where a deployment serves its client metadata document (the client ID
 * an MCP server's authorization server reads, where it takes one), on its
 * own origin.
 */
export const connectorClientMetadataPath =
  "/api/connections/client-metadata.json";

/** Longest server URL an admin may enter. */
export const connectorUrlMaxLength = 2048;

/** Headers a connector's key may not go in: connect and HTTP set them. */
const forbiddenKeyHeaders: ReadonlySet<string> = new Set([
  "accept",
  "connection",
  "content-length",
  "content-type",
  "cookie",
  "host",
  "mcp-method",
  "mcp-name",
  "mcp-protocol-version",
  "transfer-encoding",
]);

/**
 * A connector's title, as people read it: an admin names a connector made
 * from a URL by it, and its manifest holds it. Shown as one line wherever
 * its connections are named (the Connectors page, a chat's sources): no
 * controls, no line or paragraph separators, and no invisible formatting
 * (Cf: bidi controls that turn the text around it, zero-width and tag
 * characters).
 */
export const connectorTitleSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u);

/** The header a connector's key goes in, in lower case. */
export const connectorKeyHeaderSchema = z
  .string()
  .regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/u)
  .transform((header) => header.toLowerCase())
  .refine(
    (header) => !forbiddenKeyHeaders.has(header) && !header.startsWith("mcp-"),
    "A header connect sets itself"
  );

/** The client a server's vendor issued for Grasp, as an admin enters it. */
const connectorClientSchema = z.strictObject({
  id: z.string().min(1).max(512),
  secret: z.string().min(1).max(4096).optional(),
});

/**
 * The client a company registered at a built-in's vendor, as an admin
 * enters it: its ID and its secret, which such a client always has.
 */
export const builtInClientSchema = z.strictObject({
  id: z.string().trim().min(1).max(512),
  secret: z.string().trim().min(1).max(4096),
});

/**
 * An admin adding a connector by its MCP server's URL: what core
 * generates its one-line `defineConnector({ name, title, mcp })` from,
 * and how its server signs in.
 * OAuth (MCP's authorization), with the client ID and secret its vendor
 * issued where the server registers no clients itself; or a fixed key in
 * a header, which each connection then gives.
 */
export const addConnectorSchema = z.strictObject({
  name: z.string().trim().pipe(connectorTitleSchema),
  /**
   * The server's own address: nothing but its origin and path, so no
   * query, fragment or credentials, not even empty ones. One that isn't a
   * URL at all is `z.url`'s to refuse. Plain HTTP only for a server
   * reached through the company network, which its connector's manifest
   * holds it to (`network: "company"`).
   */
  url: z
    .url({ protocol: /^https?$/u })
    .max(connectorUrlMaxLength)
    .refine((value) => {
      const parsed = URL.parse(value);
      return (
        parsed === null || parsed.href === `${parsed.origin}${parsed.pathname}`
      );
    }),
  /**
   * Whether the server sits inside the company's own network, reached
   * through the deployment's company network (GRA-2327): its URL's host
   * and port are then the one address that route takes, plain HTTP is
   * taken, its connections are shared ones only, and it signs in with a
   * key in a header.
   */
  companyNetwork: z.boolean().optional(),
  auth: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("oauth"),
      client: connectorClientSchema.optional(),
    }),
    z.strictObject({
      kind: z.literal("header"),
      header: connectorKeyHeaderSchema,
    }),
  ]),
});
export type AddConnector = z.input<typeof addConnectorSchema>;

/**
 * A tool name a connector's server may list: MCP's own rule for names (1
 * to 128 of letters, digits, `_`, `-` and `.`).
 */
export const connectorToolNameSchema = z
  .string()
  .regex(/^[A-Za-z0-9_.-]{1,128}$/u);

/** An admin reading a connector's tools (`ConnectApi.connectorTools`). */
export const connectorToolsRequestSchema = z.strictObject({
  person: connectionPersonSchema,
  connector: connectorIdSchema,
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
 * shared connection (on a personal one a `-company` class is `-own`), and
 * whether an admin blocked it. A blocked name no connection's list holds
 * now has neither description nor class.
 */
export interface ConnectorToolView {
  name: string;
  description: string | null;
  class: ToolClass | null;
  blocked: boolean;
}

/**
 * What one tool of a connection to a connector or a native suite may do
 * when the chat's agent calls it (GRA-2383): nothing (`never`), read
 * (`read`, only for a tool that only reads), or change, each time held
 * for its person (`write`). A tool with no choice is refused, as `never`
 * is. Composio's tools keep theirs in the connection until GRA-2329.
 */
export const toolChoices = ["never", "read", "write"] as const;
export const toolChoiceSchema = z.enum(toolChoices);
export type ToolChoice = z.infer<typeof toolChoiceSchema>;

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
});

/**
 * The connection whose read-only tools nobody chose for yet a person
 * allows as Read in one go (`ConnectApi.allowReadTools`), but those core
 * leaves out (`except`): a suite's tools whose class is off for everyone,
 * of a suite's own fixed list. Connect finds the rest itself.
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
   * Set by core on a suite's tool whose class is off for everyone: the
   * class. Grasp asks the suite for none of its rights, so it can't be
   * allowed until that class is on (`connection.tool_class_off`).
   */
  classOff?: CompanyToolClass;
}

/** Longest source core generates for a connector made from a URL. */
const generatedSourceMaxLength = 16 * 1024;

/** Most bytes of a connector's built code, kept whole in one D1 row. */
export const connectorCodeMaxLength = 1024 * 1024;

/**
 * A connector core generated from what an admin entered (`addConnector`)
 * and built with the compiler's `connector` target, as connect takes it
 * to add: its ID, its source, its code, the compiler that built it, and
 * the client the admin entered, if they did, which is state and never in
 * the source. Connect reads the rest from the code (GRA-2325).
 */
export const addBuiltConnectorSchema = z.strictObject({
  person: connectionPersonSchema,
  /** The deployment's origin, from its config: its sign-in returns there. */
  origin: z.url(),
  id: urlConnectorIdSchema,
  source: z.string().min(1).max(generatedSourceMaxLength),
  code: z.string().min(1).max(connectorCodeMaxLength),
  /** The compiler's version (`compilerVersion`). */
  compiler: z.string().min(1).max(64),
  client: connectorClientSchema.optional(),
});
export type AddBuiltConnector = z.input<typeof addBuiltConnectorSchema>;

/**
 * A version of a client connector core proposes (`ConnectApi.
 * proposeConnectorVersion`): its connector's ID, the one ES module the
 * compiler's `connector` target built, and that compiler's version. No
 * source: the draft in core keeps it, and what an admin approves is what
 * the code declares, which connect reads from it itself.
 */
export const proposeConnectorVersionSchema = z.strictObject({
  person: connectionPersonSchema,
  id: clientConnectorIdSchema,
  code: z.string().min(1).max(connectorCodeMaxLength),
  /** The compiler's version (`compilerVersion`). */
  compiler: z.string().min(1).max(64),
});
export type ProposeConnectorVersion = z.input<
  typeof proposeConnectorVersionSchema
>;

/** The states a client connector's version can be in. */
export const connectorVersionStatuses = [
  "proposed",
  "approved",
  "withdrawn",
] as const;

/**
 * A proposed version as connect numbered it, with its code's SHA-256
 * (hex), and its status: `proposed` for a new one, and whatever it is now
 * for the same person's code proposed again.
 */
export interface ProposedConnectorVersion {
  id: string;
  number: number;
  codeSha256: string;
  status: (typeof connectorVersionStatuses)[number];
}

/**
 * A client connector's version, by its connector and number, and the
 * connector's revision the person's page showed: how many approvals and
 * withdrawals it had then. An act on a connector at another revision is
 * not made: it changed since the page was loaded.
 */
const connectorVersionRefSchema = z.strictObject({
  person: connectionPersonSchema,
  id: clientConnectorIdSchema,
  number: z.int().min(1).max(Number.MAX_SAFE_INTEGER),
  revision: z.int().min(0).max(Number.MAX_SAFE_INTEGER),
});

/**
 * An admin approving a client connector's version, named by its number
 * and the SHA-256 of the code they were shown, at the revision their page
 * showed: a version whose code isn't that one, or a connector changed
 * since, is not approved.
 */
export const approveConnectorVersionSchema = connectorVersionRefSchema.extend({
  codeSha256: z.string().regex(/^[0-9a-f]{64}$/u),
});
export type ApproveConnectorVersion = z.input<
  typeof approveConnectorVersionSchema
>;

/** Withdrawing a client connector's version. */
export const withdrawConnectorVersionSchema = connectorVersionRefSchema;
export type WithdrawConnectorVersion = z.input<
  typeof withdrawConnectorVersionSchema
>;

/** Starts connecting an account through OAuth. */
export const startConnectionSchema = z.strictObject({
  person: connectionPersonSchema,
  /**
   * A connector's provider (an app's, a suite's among them, or a URL-made
   * connector's ID), or a read-only admin connection of a suite (the
   * directory's, the documents'), which no connector's calls use.
   */
  provider: z.union([
    directoryProviderSchema,
    placesProviderSchema,
    connectorIdSchema,
  ]),
  scope: connectionScopeSchema,
  /** The deployment's origin, from its config: the provider returns there. */
  origin: z.url(),
  /**
   * Relay mode: the OAuth relay's origin, from the deployment's sign-in
   * config (`callbackOrigin`, @grasp-os/shared/oauth-relay). The provider
   * then returns to the relay's connections path instead of `origin`, and
   * the code is exchanged with that same redirect URI; core puts the
   * state through the relay on the URL it gets back. Connect takes only a
   * stage's relay origin.
   */
  callbackOrigin: z.url().optional(),
  /**
   * The organization at the provider, from the deployment's sign-in config:
   * its Entra tenant ID, or its Google Workspace domain. Only accounts in
   * it can be connected. Required for those suites; an app has none. For a
   * directory's connection only, `anyTenant`: whichever organization the
   * admin signs in to, read from the sign-in itself.
   */
  tenant: identifierSchema.optional(),
  /** A path on the deployment's origin; core checks it. */
  returnTo: z.string().startsWith("/").max(returnPathMaxLength),
  /**
   * The classes the company turned on for anyone (core's tool-classes.ts):
   * a suite asks its provider only for their rights (connect's
   * provider-rights.ts). Absent from a core that predates them, which
   * gets the rights of the classes on by default.
   */
  classes: z
    .array(companyToolClassSchema)
    .max(companyToolClasses.length)
    .optional(),
  /**
   * Whether the company pointed Stephen at a shared mailbox for anyone
   * (core's shared-mailboxes.ts): Microsoft 365 is then asked for shared
   * mailboxes' rights too. Absent from a core that predates it: not asked.
   */
  sharedMailbox: z.boolean().optional(),
  /**
   * For a built-in that signs in with a client each company registers
   * (`registration: "client"`), the one an admin entered: on its first
   * connection in the deployment, once a release moved its server
   * (`CatalogEntry.companyClient` "needed"), or in place of the one it
   * holds, when everyone signed in through that one signs in again. Kept
   * as the connector's state, its secret sealed. Only an admin gives one;
   * any other start takes none.
   */
  client: builtInClientSchema.optional(),
});
export type StartConnection = z.input<typeof startConnectionSchema>;

/**
 * What a suite's consent asks for now (core's tool-classes.ts), whose
 * rights its grant must hold (connect's provider-rights.ts).
 */
export const consentAskedSchema = z.strictObject({
  /** The classes the company has on for anyone. */
  classes: z.array(companyToolClassSchema).max(companyToolClasses.length),
  /**
   * Whether the company points Stephen at a shared mailbox for anyone:
   * Microsoft 365's grant must then hold shared mailboxes' rights too.
   */
  sharedMailbox: z.boolean(),
});
export type ConsentAsked = z.infer<typeof consentAskedSchema>;

/** The provider's answer, as the browser brought it back to core. */
export const finishConnectionSchema = z.strictObject({
  person: connectionPersonSchema,
  state: z.string().min(1).max(512),
  code: z.string().min(1).max(4096).optional(),
  /** The provider's error code, when it sent one instead of a code. */
  error: z.string().min(1).max(256).optional(),
  /**
   * The authorization server's `iss` on its answer (RFC 9207), as the
   * browser brought it: an MCP server's sign-in checks it against the
   * issuer it recorded before the code is redeemed.
   */
  iss: z.string().min(1).max(2048).optional(),
  /**
   * Composio's `status` on its redirect, `success` or `failed`: a hint
   * only, never proof the account is connected (connect reads it at
   * Composio).
   */
  status: z.string().min(1).max(64).optional(),
  /**
   * The connected account Composio's redirect names
   * (`connected_account_id`): it must be the one the flow made.
   */
  connectedAccountId: identifierSchema.optional(),
  /**
   * What a consent asks for now, as it comes back: a suite's grant must
   * hold its rights, or nothing is connected (connect's oauth.ts).
   */
  ...consentAskedSchema.shape,
});
export type FinishConnection = z.input<typeof finishConnectionSchema>;

/** Which flow's start page to ask for, as `flowReturn` takes it: the person and the flow's state. */
export const flowReturnSchema = finishConnectionSchema.pick({
  person: true,
  state: true,
});
export type FlowReturn = z.input<typeof flowReturnSchema>;
/**
 * Why a Composio connection didn't start or finish, for support: one word of a
 * fixed set, never Composio's text, an ID or anything from the browser.
 * Connect gives it with the refusal (its `details.reason`) and in the
 * audit log (`why`); core's callback passes it on as `connectionReason`,
 * and the Connectors page shows it under the refusal.
 *
 * - `redirect_said_failed`: Composio's redirect said `status=failed`.
 * - `pending`: Composio was still completing the account at the end of
 *   the wait.
 * - `status:<word>`: Composio holds the account in that status
 *   (`other` for one not listed).
 * - `mismatch:<part>`: the account Composio holds isn't the flow's: its
 *   ID, toolkit or auth config differs.
 * - `<step>:<how>`: a request failed. The step is making the auth config
 *   (`auth_config`), the hosted link (`link`) or, with a key, the
 *   connected account (`account`), all while starting; or, finishing,
 *   reading the account (`read`) or making its Composio session
 *   (`session`). How is `unanswered` (no answer in time), `unreadable`
 *   (an answer connect can't read) or `http_<status>`, with Composio's
 *   number for the error after it when its answer gave one
 *   (`http_403:1234`): a stable code, never its message.
 * - `session:config`: the session Composio made isn't the one asked for:
 *   for another user or account, or with Composio's own tools for
 *   connecting or searching switched on.
 * - `url:<problem>`: the session's MCP URL isn't one connect calls: not
 *   Composio's API host (`host`), not this session's path (`path`), or
 *   naming a user or account of its own (`user`).
 */
export const composioReasonSchema = z.union([
  z.enum([
    "redirect_said_failed",
    "pending",
    "status:FAILED",
    "status:EXPIRED",
    "status:INACTIVE",
    "status:REVOKED",
    "status:other",
    "mismatch:id",
    "mismatch:toolkit",
    "mismatch:auth_config",
    "session:config",
    "url:host",
    "url:path",
    "url:user",
  ]),
  z
    .string()
    .regex(
      /^(?:auth_config|link|account|read|session):(?:unanswered|unreadable|http_[1-5]\d\d(?::\d{1,6})?)$/u
    ),
]);
export type ComposioReason = z.infer<typeof composioReasonSchema>;

/**
 * The release a deployment runs, as core's callback names it beside a
 * refusal (`connectionRelease`) to the person who started the flow: for
 * support, to see which code answered. Only a release's own form,
 * `YY.MM.N` (as CI publishes them, such as `26.11.827`), so a crafted link
 * can put no words of its own on the page.
 */
export const releaseNameSchema = z.string().regex(/^\d{2}\.\d{2}\.\d{1,6}$/u);

/**
 * The first eight hex digits of connect's version ID, as core's callback
 * names it beside a Composio refusal (`connectionVersion`).
 */
export const connectVersionSchema = z.string().regex(/^[0-9a-f]{8}$/u);

/** Longest API key connect takes. */
export const apiKeyMaxLength = 4096;

/** Longest value a person gives a login's field (a user name, a password). */
export const loginFieldMaxLength = 1024;

/**
 * Connects an app that signs in with what the person typed: an API key,
 * which connect checks with the app (its provider record's account
 * lookup), or a login's fields, which connect logs in with. Either is
 * sealed in the token vault, as OAuth tokens are, never comes back out,
 * and never reaches the connector's code.
 */
export const connectWithKeySchema = z
  .strictObject({
    person: connectionPersonSchema,
    /**
     * An app's provider, a client's connector by its ID (its own
     * provider), or an HR platform's read-only admin connection, which no
     * connector's calls use.
     */
    provider: z.union([
      appProviderSchema,
      clientConnectorIdSchema,
      hrProviderSchema,
      connectorIdSchema,
    ]),
    scope: connectionScopeSchema,
    /** Printable ASCII only: it goes into a request header as it is. */
    key: z
      .string()
      .min(1)
      .max(apiKeyMaxLength)
      .regex(/^[\u0021-\u007E]+$/u, "Not an API key")
      .optional(),
    /**
     * For an app that signs in with a call (`auth.login`), in place of a
     * key: each field its login asks for, by name, as the person gave it.
     * Sealed, and sent only in its login.
     */
    fields: z
      .record(z.string().max(64), z.string().min(1).max(loginFieldMaxLength))
      .optional(),
    /**
     * For an app's shared connection to a system inside the company's own
     * network: the one address its requests go to, through the
     * deployment's company network, as an http or https origin with its
     * port (`http://10.0.0.8:8080`). Sealed with the key or fields, so
     * another address takes them again (GRA-2327). A connector made from a
     * URL names its own (`AddConnector.companyNetwork`).
     */
    companyNetwork: z.string().max(connectorUrlMaxLength).optional(),
    /**
     * The host for each of the app's connector's host templates, such as
     * `{ "{host}": "erp.example.com" }`: sealed with the key or fields, so
     * another host takes signing in again. Connect checks each against its
     * template.
     */
    // A host as long as the URL it may be typed as: one that is no host,
    // or too long for one, is refused as such (`connection.host_invalid`).
    hosts: z
      .record(z.string().max(253), z.string().max(connectorUrlMaxLength))
      .optional(),
  })
  .refine(
    ({ key, fields }) => (key === undefined) !== (fields === undefined),
    "A key or a login's fields, one of them"
  );
export type ConnectWithKey = z.input<typeof connectWithKeySchema>;

export const disconnectSchema = z.strictObject({
  person: connectionPersonSchema,
  connectionId: connectionIdSchema,
});
export type Disconnect = z.input<typeof disconnectSchema>;

/**
 * How long a person has to finish an OAuth flow at the provider. Core also
 * keeps retrying a removed person's disconnect this long after the
 * removal, for a flow that was already finishing when it ran.
 */
export const oauthFlowLifetimeMs = 10 * 60 * 1000;

/** Most people one `disconnectPersonal` call takes. */
export const disconnectPersonalMaxOwners = 100;

/**
 * Disconnects every personal connection of the people `ownerUserIds`, who
 * were removed from the organization: for the admin `person` who removed
 * them, or, with `person` null, for core itself, which retries for people
 * whose disconnect hasn't completed yet.
 */
export const disconnectPersonalSchema = z.strictObject({
  person: connectionPersonSchema.nullable(),
  ownerUserIds: z.array(identifierSchema).max(disconnectPersonalMaxOwners),
});
export type DisconnectPersonal = z.input<typeof disconnectPersonalSchema>;

/**
 * Erases everything of `ownerUserId`'s in connect (GRA-903): for core
 * only, once an admin erased someone they removed.
 */
export const erasePersonalSchema = z.strictObject({
  ownerUserId: identifierSchema,
});
export type ErasePersonal = z.input<typeof erasePersonalSchema>;

/** Asks for the revokes to make by hand (`ConnectionsApi.revocationsByHand`). */
export const revocationsByHandSchema = z.strictObject({
  person: connectionPersonSchema,
});
export type RevocationsByHand = z.input<typeof revocationsByHandSchema>;

/**
 * A revoke at a provider connect couldn't make, for the company's admins
 * to make by hand (GRA-1197): one still retried but stuck (`stuck`), or
 * one connect gave up on (`given_up`), whose grant may be live at the
 * provider. Never a token, an address or what the connection read: the
 * connection by its ID, a shared one by its account's name, a personal
 * one by its owner.
 */
export interface RevocationByHand {
  id: string;
  connectionId: string;
  provider: string;
  scope: ConnectionScope;
  state: "stuck" | "given_up";
  /** Why it was owed: a disconnect, or the connection asked to connect again. */
  owedFor: "disconnected" | "needs_reauth";
  /** When it was owed (ISO 8601). */
  since: string;
  attempts: number;
  /** When connect gave up (ISO 8601), and why; null while it still tries. */
  givenUpAt: string | null;
  reason: "expired" | "unreadable" | "moved" | null;
  /** A shared connection's account, as the provider named it. */
  accountName: string | null;
  /** A personal connection's owner, by ID (core adds their name). */
  ownerUserId: string | null;
  /**
   * Where the account's owner removes Grasp's access by hand, as the
   * provider's sign-in declares it; absent where that is in the app's own
   * settings (and from a connect from before it was sent).
   */
  revokeByHand?: string;
}

/** As people see it: a personal connection's owner by name too. */
export interface RevocationToDo extends RevocationByHand {
  ownerName: string | null;
  /**
   * Whether a personal connection's owner is a member now: one removed
   * keeps their name, but is no longer here to remove the access.
   */
  ownerIsMember: boolean;
}

/** One connection, as people see it: never its tokens. */
export interface ConnectionSummary {
  id: string;
  /**
   * Who holds its tokens and carries out its actions: connect (a native
   * connector, or a connector made from a URL), or Composio.
   */
  source: CatalogSource;
  /** A native provider (`microsoft`), a Composio toolkit's slug, or a connector's ID. */
  provider: string;
  /**
   * Set on a native connection to one of the release's suites, a provider
   * whose connector pins its sign-in to the organization's tenant
   * (runtime/connector's `isSuite`): a person signs in to it again here.
   * Absent on any other, such as a suite's read-only admin connection.
   */
  suite?: true;
  /**
   * What it reaches, as people know it (connect's `reachedName`): its
   * connector's name, a native suite's catalog name, or a Composio
   * toolkit's slug. Never its account: `accountName`.
   */
  name: string;
  scope: ConnectionScope;
  status: "active" | "needs_reauth" | "disconnected";
  /** A personal connection's owner; `null` for a shared one. */
  ownerUserId: string | null;
  /** Who connected it. */
  connectedBy: string | null;
  /** The account at the provider, such as its email address. */
  accountName: string | null;
  /** ISO 8601. */
  createdAt: string;
  /**
   * For a shared connection reached through the company network, the one
   * address its requests go to, as an origin.
   */
  companyNetwork?: string;
  /**
   * How a Composio connection was made, and so which consent was given:
   * signing in (`managed`, {@link composioConsentText}) or with a key
   * (`key`, {@link composioKeyConsentText}). Absent for a native
   * connection, and for one where it wasn't recorded.
   */
  composioAuth?: "managed" | "key";
  /**
   * A Composio connection's allowed tools, by name, as the admin who
   * connected it consented to them. Absent for a native connection, and
   * from a connect that predates it.
   */
  tools?: string[];
  /**
   * Those of `tools` on offer: all the admin allowed, but for what Grasp
   * never runs (by name, as for every connection). Absent for a native
   * connection.
   */
  offeredTools?: string[];
  /**
   * Those of `tools` the admin marked as only reading, which run without
   * asking. Absent for a native connection.
   */
  readTools?: string[];
  /**
   * The input property naming the one resource a call of each tool acts
   * on, for the tools the admin gave one, by tool name: kept by whatever
   * changes the tools. Absent for a native connection.
   */
  toolResources?: Record<string, string>;
}

/**
 * Whether Composio says a Composio connection's account still works:
 * `stopped` once its account there isn't active (expired, failed, or gone),
 * which connect's own status never shows, as Composio holds the tokens;
 * `unread` when Composio couldn't be asked now.
 */
export type ComposioAccountState = "active" | "stopped" | "unread";

/**
 * One of the organization's connections, as Grasp's staff read it through
 * core's admin snapshot (`ConnectApi.organizationConnections`): what it is
 * and whether it works, never its tokens, its server's URL or what
 * Composio knows it by. A personal one says nothing of its owner or
 * account: only that someone connected their own.
 */
export interface OrganizationConnection {
  id: string;
  source: CatalogSource;
  provider: string;
  scope: ConnectionScope;
  status: "active" | "needs_reauth";
  /** Composio's word on a Composio connection; null for a native one. */
  composio: ComposioAccountState | null;
  /** Who connected a shared one; null for a personal one. */
  connectedBy: string | null;
  /** A shared one's account at the provider; null for a personal one. */
  accountName: string | null;
  /** ISO 8601. */
  createdAt: string;
  /** A shared Composio connection's allowed tools, by name; null otherwise. */
  tools: string[] | null;
}

/** A connection as core lists it to people: who connected it, by name too. */
export interface ListedConnection extends ConnectionSummary {
  /** `connectedBy`'s name, while core knows them. */
  connectedByName: string | null;
  /**
   * The Brain may keep some of what agents read for the person through
   * it (core's connection-capture.ts): it is their own connection of a
   * kind capture keeps reads from. Disconnecting it erases what was kept.
   */
  keepsReads?: true;
}

/**
 * Whether Grasp signs in to `connection` again itself: a native suite's
 * (`suite`), a native app's whose catalog entry signs in with what an
 * admin or person types (`entry.auth` `key`: a key, or a login), or a
 * connector's made from a URL. Any other is connected anew, or not here
 * at all.
 *
 * Not yet one at an address of the company's own (`entry.hosts`): nothing
 * shows the address a connection uses, so signing in again would start
 * from empty address fields, and a mistyped one would make a second
 * connection while this one kept waiting. It is disconnected and
 * connected anew until connection lists show each connection's host.
 */
export const signsInAgainHere = (
  connection: Pick<ListedConnection, "source" | "suite">,
  entry:
    | {
        auth?: CatalogAuth | undefined;
        hosts?: readonly CatalogHost[] | undefined;
      }
    | undefined
): boolean =>
  (connection.source === "native" &&
    (connection.suite === true ||
      (entry?.auth === "key" && entry.hosts === undefined))) ||
  connection.source === "connector";

/**
 * Whether a person can sign in again to `connection`: whoever may
 * disconnect it (its owner, or an admin for a shared one), only one Grasp
 * signs in to again itself (`signsInAgainHere`), and only while its
 * catalog entry, `entry`, is offered. While a built-in waits for the
 * company's client (`companyClient` "needed"), only an admin, who enters
 * it as they sign in: anyone else's sign-in can only be refused.
 */
export const canSignInAgain = (
  connection: Pick<ListedConnection, "source" | "scope" | "suite">,
  entry:
    | {
        auth?: CatalogAuth | undefined;
        hosts?: readonly CatalogHost[] | undefined;
        companyClient?: CatalogEntry["companyClient"];
        offered: boolean;
      }
    | undefined,
  person: { role: string }
): boolean =>
  signsInAgainHere(connection, entry) &&
  entry?.offered === true &&
  (connection.scope === "personal" || isAdmin(person.role)) &&
  (entry.companyClient !== "needed" || isAdmin(person.role));

/**
 * An account at a suite a person connected as their own: the provider,
 * the company's tenant there, the account's stable subject (an Entra
 * object ID in the tenant, a Google `sub` under its hosted domain), its
 * address as the provider last confirmed it (Google's; null otherwise)
 * and when (milliseconds since the epoch), and whether it is still
 * connected (a disconnected one is listed for its person's erasure).
 */
export interface PersonalAccount {
  provider: string;
  tenant: string;
  accountId: string;
  verifiedEmail: string | null;
  verifiedEmailAt: number | null;
  /** Addresses it was confirmed under before, for its person's erasure alone. */
  pastVerifiedEmails: string[];
  /**
   * The groups the account is in at the provider, nested ones included,
   * as the last whole read with its own token said (connect's
   * reader-groups.ts); none until one was. Each by the ID a reader list
   * names it by: an Entra object ID, a Google group's address.
   */
  groups: string[];
  /** When that read was (milliseconds); null when there was none. */
  groupsReadAt: number | null;
  connected: boolean;
}

/** Most connections one `connectionOwners` call takes. */
export const connectionOwnersMax = 100;

/** The connections whose owners core asks for, by ID. */
export const connectionOwnersSchema = z
  .array(identifierSchema)
  .max(connectionOwnersMax);

/**
 * Whose a connection is: a personal connection's owner, the only person
 * who may read what it holds, or `null` for a shared one, which everyone
 * in the organization may use.
 */
export interface ConnectionOwner {
  id: string;
  ownerUserId: string | null;
  /**
   * Whether it takes calls (`active`), waits to be signed in again
   * (`needs_reauth`), or was disconnected: its owner is kept either way.
   */
  status: "active" | "needs_reauth" | "disconnected";
  /**
   * Who carries out its actions: a native connector, a connector made from
   * a URL, or Composio.
   */
  source: CatalogSource;
  /** A native provider (`microsoft`), or a Composio toolkit's slug. */
  provider: string;
  /** The account's ID at the provider (Microsoft: its Entra object ID). */
  accountId: string | null;
  /** The account at the provider, such as its email address. */
  accountName: string | null;
  /**
   * The account's own email address, as its provider's sign-in said: for
   * Microsoft 365 the primary address it sends from, which may differ from
   * its sign-in name (`accountName`). Null when the provider didn't say.
   */
  accountEmail: string | null;
  /**
   * The other addresses the account's mailbox receives mail at, its
   * primary address and SMTP aliases, as its provider said when it was
   * connected; none if that wasn't read.
   */
  accountAddresses: string[];
  /**
   * The addresses the account may send as besides those (Google's
   * verified send-as addresses), as its provider said when it was
   * connected: a run's senders, never its mailbox's addresses, since such
   * an address may receive in another mailbox.
   */
  accountSenders: string[];
  /**
   * For a Composio connection: the class connect takes each tool it
   * offers to be (its review's, and the admin's rule: connect's
   * `allowedTool`), by the tool's name. For a connection to a connector
   * made from a URL: each tool's class by the rules, from its server's
   * tool list as connect last read it. Core's gate reads them beside each
   * tool's choice (tool-classes.ts). Absent for a native connection, whose
   * classes core reads from the release.
   */
  toolClasses?: Record<string, Exclude<ToolClass, "never">>;
}

/**
 * A person's request for an app the catalog doesn't have, as they type
 * it: its name, what Grasp should do in it, and where it lives.
 */
export const appRequestSchema = z.strictObject({
  name: z.string().trim().min(1).max(128),
  why: z.string().trim().max(2000).optional(),
  url: z
    .url({ protocol: /^https?$/u })
    .max(2048)
    .optional(),
});
export type AppRequestInput = z.input<typeof appRequestSchema>;

/** An app someone asked Grasp to add, as the catalog doesn't have it. */
export interface AppRequest {
  id: string;
  /** As the first person to ask for it typed it. */
  name: string;
  /** What Grasp should do in it, in their words. */
  why: string | null;
  /** Where the app lives, as they gave it. */
  url: string | null;
  /** Who asked first; `name` is null once they are gone. */
  requestedBy: { userId: string; name: string | null };
  requestedAt: string;
  /**
   * Everyone who asked for it, once each, the first to ask first: who,
   * and when they asked.
   */
  askers: { userId: string; askedAt: string }[];
}

/** Most app requests listed at once: the latest. */
export const appRequestsListed = 200;

/** Most revokes to make by hand listed at once: the oldest first. */
export const revocationsListed = 200;

/**
 * A signed-in person's connections, over `/rpc`. Starting one returns the
 * provider URL to send the browser to; the provider sends it back to
 * core's callback, which returns it to `returnTo` (a path on this origin)
 * with `connection=<id>` once it finished, or to the Integrations page with
 * `connectionError=<code>` when it didn't. Reconnecting a connection that
 * needs it (`needs_reauth`) is starting one for its provider and scope:
 * finished with the account it holds, it is that connection again.
 */
export interface ConnectionsApi extends StephenReachApi, AgentsApi {
  /**
   * Starts signing in to a native suite, by its provider, or to a
   * connector made from a URL whose server signs in with OAuth, by its ID:
   * the provider's URL to send the browser to.
   */
  start: (request: {
    provider: string;
    scope: ConnectionScope;
    returnTo?: string;
    /**
     * An admin's client for a built-in that signs in with the company's
     * own (`CatalogEntry.companyClient`): the ID its vendor issued the
     * company, and its secret.
     */
    client?: { id: string; secret: string };
  }) => Promise<{ url: string }>;
  /**
   * Connects what signs in with what the person typed, one of them: a
   * connector whose server takes a key in a header, or a native app that
   * signs in with an API key, with the `key`; or a native app that signs
   * in with a login (`CatalogEntry.login`), with each of its `fields` by
   * name; a native app's `hosts` with either. Core passes them on to
   * connect and keeps,
   * logs and audits nothing of them. The answer is where to send the
   * browser next, the app's page by default, with the connection.
   */
  connectWithKey: (
    request: {
      /**
       * Where the catalog lists it: a native app (a key or a login's
       * fields) or a connector (a key).
       */
      source: "native" | "connector";
      provider: string;
      scope: ConnectionScope;
      /**
       * A native app's host for each of its host templates
       * (`CatalogEntry.hosts`), by template: connect checks each against
       * its template and seals it with the key or fields.
       */
      hosts?: Readonly<Record<string, string>>;
      returnTo?: string;
    } & (
      | { key: string; fields?: never }
      | { fields: Readonly<Record<string, string>>; key?: never }
    )
  ) => Promise<{ url: string }>;
  /**
   * Adds a connector by its MCP server's URL (GRA-1375): connect learns
   * how it signs in and registers there, and it is in the catalog,
   * offered, from then on. Admins only; audited.
   */
  addConnector: (request: AddConnector) => Promise<{ id: string }>;
  /**
   * A connector's tools as its server lists them to its connections now,
   * with their classes, and the names an admin blocked
   * (`ConnectorToolView`). Admins only.
   */
  connectorTools: (connector: string) => Promise<ConnectorToolView[]>;
  /**
   * Blocks some of a connector's tools by their names, or lets them
   * through again, all or none: a blocked tool is offered to nobody and
   * refused at the call, before anything goes out. Admins only; audited
   * once.
   */
  blockConnectorTools: (request: {
    connector: string;
    changes: { tool: string; blocked: boolean }[];
  }) => Promise<void>;
  /**
   * Each tool of a connection to a connector or a native suite with what
   * it may do in chats (`ConnectionToolChoice`): an admin's for a shared
   * connection, its owner's for a personal one.
   */
  connectionToolChoices: (
    connectionId: string
  ) => Promise<ConnectionToolChoice[]>;
  /**
   * Sets what some tools of such a connection may do in chats, all or
   * none: Never, Read (a tool that only reads) or Write (held for its
   * person each time). An admin for a shared connection, its owner for a
   * personal one; audited once. A Google Workspace or
   * Microsoft 365 tool is allowed only while the class carrying its right
   * is on (`connection.tool_class_off`).
   */
  setToolChoices: (request: {
    connectionId: string;
    choices: { tool: string; choice: ToolChoice }[];
  }) => Promise<void>;
  /**
   * Allows as Read, in one go, every tool of such a connection that only
   * reads and nobody chose for yet: what its admin (or, for a personal
   * one, its owner) does first, as nothing is allowed until someone
   * chooses. A choice made, Never included, stays. Audited once.
   */
  allowReadTools: (connectionId: string) => Promise<{ allowed: number }>;
  /**
   * Google Workspace's or Microsoft 365's tools (`provider`), with their
   * classes and whether an admin blocked them. Admins only.
   */
  suiteTools: (provider: string) => Promise<ConnectorToolView[]>;
  /**
   * Blocks some of a suite's tools by their names for every connection to
   * it, or lets them through again, all or none: no choice on any
   * connection, an owner's included, allows a blocked one. Admins only;
   * audited once.
   */
  blockSuiteTools: (request: {
    provider: string;
    changes: { tool: string; blocked: boolean }[];
  }) => Promise<void>;
  list: () => Promise<ListedConnection[]>;
  disconnect: (connectionId: string) => Promise<{ revoked: boolean }>;
  /**
   * What can be connected: the native providers, and Composio's
   * toolkits while connect has a Composio key. Admins see every entry,
   * each saying whether it is offered; everyone else only the offered ones.
   */
  catalog: () => Promise<OfferedCatalog>;
  /**
   * Offers a catalog entry, or stops offering it: nobody starts connecting
   * an entry that isn't offered (`connection.not_offered`), admins
   * included, while connections already made go on, and permissions on
   * them are still requested and granted (blueprint copies' too). One that
   * needs reconnecting (`needs_reauth`) can't be until the entry is offered
   * again. Hiding a Composio toolkit needs Composio to list it, so it is
   * `connection.provider_unavailable` while Composio isn't listed.
   * Every entry is offered until an admin says otherwise. Admins only;
   * audited.
   */
  setOffered: (
    source: CatalogSource,
    id: string,
    offered: boolean
  ) => Promise<void>;
  /**
   * The tools of one catalog entry, as `catalog` lists it: an entry that
   * isn't offered has none but for admins (`connect.catalog_entry_not_found`,
   * as for an entry there isn't).
   */
  catalogTools: (source: CatalogSource, id: string) => Promise<CatalogTool[]>;
  /**
   * Starts connecting a Composio toolkit, for an admin who consented: the
   * Composio URL to send their browser to. Composio sends it back to the
   * same callback as a provider's OAuth flow. A toolkit whose `auth` is
   * `own` is refused (`connection.own_auth_required`), and recorded.
   */
  connectToolkit: (request: {
    toolkit: string;
    /** The tools the admin allows, each by name or with its rule. */
    tools: (string | ComposioToolRule)[];
    /** Exactly {@link composioConsentText}, as the admin was shown it. */
    consent: string;
    returnTo?: string;
  }) => Promise<{ url: string }>;
  /**
   * What an admin types to connect a toolkit whose `auth` is `key`, as
   * Composio describes it now: admins only.
   */
  keyFields: (toolkit: string) => Promise<ToolkitKeyField[]>;
  /**
   * Connects a toolkit whose `auth` is `key` with what the admin typed
   * (`values`, by field name), for an admin who consented to
   * {@link composioKeyConsentText}: connect passes the values to Composio
   * once and keeps none of them. No browser leaves Grasp: the answer is
   * where to send it next, the integration's page by default. A key the
   * provider rejects is `connection.key_rejected`.
   */
  connectToolkitWithKey: (request: {
    toolkit: string;
    tools: (string | ComposioToolRule)[];
    /** Exactly {@link composioKeyConsentText}, as the admin was shown it. */
    consent: string;
    values: Record<string, string>;
    returnTo?: string;
  }) => Promise<{ url: string }>;
  /**
   * Changes which tools a shared Composio connection allows, and which of
   * them only read, for an admin, audited (GRA-993): only tools the
   * toolkit has. A held action of a tool taken away is dropped. Someone
   * changing them at the same moment makes it `connection.tools_changed`.
   * The tools it allows now.
   */
  changeTools: (request: {
    connectionId: string;
    /** The tools to allow, each by name or with its rule. */
    tools: (string | ComposioToolRule)[];
    /** The tools the page showed allowed, which the change was made from. */
    expected: (string | ComposioToolRule)[];
  }) => Promise<{ tools: string[] }>;
  /**
   * Asks for an app the catalog doesn't have, audited. An app asked for
   * already, by its name in any case, isn't asked for again: that
   * request is returned.
   */
  requestApp: (request: AppRequestInput) => Promise<AppRequest>;
  /** The apps people asked for, latest first, at most {@link appRequestsListed}. */
  appRequests: () => Promise<AppRequest[]>;
  /**
   * The revokes at a provider connect couldn't make (stuck, or given up),
   * for the company's admins to make by hand. Admins only, each read by
   * Grasp staff on record. At most {@link revocationsListed}.
   */
  revocationsByHand: () => Promise<RevocationToDo[]>;
  /** Every class the company turns on or off, and for whom. Admins only. */
  toolClasses: () => Promise<ToolClassSetting[]>;
  /**
   * Turns a class on for everyone or for some teams, or off. Admins only;
   * audited.
   */
  setToolClass: (
    toolClass: CompanyToolClass,
    audience: ToolClassAudience
  ) => Promise<void>;
  /** The company apps Stephen is pointed at, and for whom. Admins only. */
  appPointers: () => Promise<AppPointerSetting[]>;
  /**
   * Points Stephen at a company app's connection (a Composio one), for
   * everyone or some teams, or for nobody: its reads there, only within
   * `resources` when it names any. Admins only; audited.
   */
  pointApp: (request: PointApp) => Promise<void>;
  /** The shared mailboxes Stephen is pointed at, and for whom. Admins only. */
  sharedMailboxes: () => Promise<SharedMailboxSetting[]>;
  /**
   * Points Stephen at a shared mailbox for everyone or some teams, or for
   * nobody. Admins only; audited.
   */
  pointSharedMailbox: (
    mailbox: string,
    audience: ToolClassAudience
  ) => Promise<void>;
  /**
   * The shared connections an admin chose an audience for (GRA-2322), and
   * which, and those whose kept reads are being erased. Admins only.
   */
  audiences: () => Promise<ConnectionAudienceSetting[]>;
  /**
   * Chooses the audience of the shared connection `connectionId`, the one
   * group that may use it and read what came from it, in chat, through the
   * Apps that hold it and in the Brain: one team, everyone, or nobody.
   * Admins only; audited. Refused (`connection.brain_erasing`) while
   * what the Brain kept of it is being erased. `from` is the audience the
   * admin was looking at: refused (`connection.audience_changed`),
   * with nothing changed, once another is held. A change that lets anyone
   * read who couldn't before is refused (`sync.unacknowledged`) unless
   * `acknowledged` is `audience`: the admin confirmed it reads everything
   * the connection brings, whatever the source's permissions (GRA-2207).
   */
  setAudience: (
    connectionId: string,
    audience: ConnectionAudience,
    from: ConnectionAudience,
    acknowledged?: ConnectionAudience
  ) => Promise<void>;
  /**
   * Erases everything the Brain kept from the shared connection
   * `connectionId`, for good, and its audience with it (GRA-1831): what
   * agents read through it afterwards is kept again once an admin chooses
   * an audience. Admins only; audited when asked and when done. Asking again while it runs changes nothing.
   */
  eraseBrainReads: (connectionId: string) => Promise<void>;
  /**
   * The places of the shared connection `connectionId` an admin may pick
   * to sync into the Brain (its shared drives or SharePoint libraries, as
   * the connected account sees them), every one, with whether it is
   * picked; null when the connection syncs no picked places. Admins only.
   */
  syncPlaces: (connectionId: string) => Promise<SharedSyncPlaces | null>;
  /**
   * Sets which places of the shared connection the sync `feed` reads: the
   * whole set, replacing the one before, from the picks the page started
   * from. Admins only; audited, refusals too.
   */
  pickSyncPlaces: (request: {
    connectionId: string;
    feed: string;
    /**
     * The picks the page started from (`SharedSyncPlaces.picks`): refused
     * (`sync.picks_changed`), with nothing changed, once another change
     * landed meanwhile.
     */
    from: string[];
    places: string[];
    /**
     * The connection's audience the admin confirmed will read
     * everything in the places picked, whatever the source's permissions
     * (GRA-2207). Needed when the save picks a place `from` doesn't hold,
     * and it must be the audience held now: else refused
     * (`sync.unacknowledged`), with nothing changed.
     */
    acknowledged?: ConnectionAudience;
  }) => Promise<void>;
}

/**
 * Every place of a shared connection an admin may pick to sync, as its
 * connector lists them: the sync they are of, and each place.
 */
export interface SharedSyncPlaces {
  feed: string;
  /**
   * Each place: its ID, its own name, what it is in (a library's site;
   * null for a shared drive), and whether it is picked. Names are whole.
   */
  choices: {
    place: string;
    title: string;
    within: string | null;
    picked: boolean;
  }[];
  /**
   * Every place picked now, those the listing doesn't show too: what a
   * save starts from, so it never drops a pick the page didn't show.
   */
  picks: string[];
}

// The catalog: everything an admin can connect, in one list. Native
// providers (our own connectors, whose tokens connect holds), the
// connectors an admin made from an MCP server's URL (GRA-1375, whose
// tokens connect holds too) and Composio's toolkits, whose tokens sit in
// Composio's cloud. Each entry says which it is, so people can tell who
// holds the tokens before they connect anything.

/**
 * Who carries out a catalog entry's actions: our connector, a connector
 * made from an MCP server's URL, or Composio.
 */
export const catalogSourceSchema = z.enum(["native", "composio", "connector"]);
export type CatalogSource = z.infer<typeof catalogSourceSchema>;

/**
 * A connection or custom MCP server the chat's agent proposed to add or
 * connect (`proposeAddMcp` / `proposeConnectApp`), verified by core against
 * the catalog:
 * - `add_mcp`: an admin adding a new custom MCP server by URL — never
 *   auto-registered; only added once the admin reviews the exact URL and
 *   sign-in method and clicks Add MCP on the card (via
 *   `session.connections.addConnector`).
 * - `existing_mcp`: the MCP server URL is already in the catalog — links
 *   straight to its connector page to connect it.
 * - `connect_app`: a catalog app to connect — links straight to its
 *   connector page. Offered, except that an admin's may be one hidden from
 *   everyone else (`offered: false`), as admins see those in the catalog.
 */
export const chatConnectionProposalSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("add_mcp"),
    name: connectorTitleSchema,
    url: z.url({ protocol: /^https?$/u }).max(connectorUrlMaxLength),
    companyNetwork: z.boolean().optional(),
    auth: z.discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("oauth"),
        clientId: z.string().min(1).max(512).optional(),
      }),
      z.strictObject({
        kind: z.literal("header"),
        header: connectorKeyHeaderSchema,
      }),
    ]),
  }),
  z.strictObject({
    kind: z.literal("existing_mcp"),
    id: connectorIdSchema,
    name: z.string().min(1).max(128),
    url: z.url({ protocol: /^https?$/u }).max(connectorUrlMaxLength),
    offered: z.boolean(),
    connected: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal("connect_app"),
    source: catalogSourceSchema,
    id: z.string().min(1).max(128),
    name: z.string().min(1).max(128),
    offered: z.boolean(),
    connected: z.boolean(),
    canConnect: z.boolean(),
  }),
]);
export type ChatConnectionProposal = z.infer<
  typeof chatConnectionProposalSchema
>;

/** A Composio toolkit's slug, such as `hubspot`. */
export const composioToolkitSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/u);

/**
 * A catalog entry by its source and its ID there, as something other than
 * a connection names it (an App's integrations): a native provider, a
 * Composio toolkit's slug, or a connector's ID. Checked for form only, so
 * it stays valid while the catalog doesn't list it (Composio not
 * answering, say).
 */
export const catalogEntryRefSchema = z.discriminatedUnion("source", [
  z.strictObject({ source: z.literal("native"), id: appProviderSchema }),
  z.strictObject({ source: z.literal("composio"), id: composioToolkitSchema }),
  z.strictObject({ source: z.literal("connector"), id: connectorIdSchema }),
]);
export type CatalogEntryRef = z.infer<typeof catalogEntryRefSchema>;

/** One thing that can be connected. */
export interface CatalogEntry {
  source: CatalogSource;
  /** A native provider (`microsoft`), or a Composio toolkit's slug. */
  id: string;
  /**
   * Set on a native entry of one of the release's suites (runtime/connector's
   * `isSuite`), which anyone may connect as their own: connect sets it from
   * the suite's connector, never from the entry's source.
   */
  suite?: true;
  name: string;
  categories: string[];
  /**
   * How many tools it has; `catalogTools` lists them. `null` for a
   * connector made from a URL, whose server lists its tools only to a
   * connection.
   */
  toolCount: number | null;
  /**
   * Where its logo is, on the deployment's own origin
   * ({@link catalogLogoUrl}), or `null` when it has none: the page draws its
   * first letter. Never its provider's address: a browser loading that
   * would call outside connect, and tell the provider who looks.
   */
  logo: string | null;
  /**
   * What it is for, in its provider's words: the first sentence of its
   * description ({@link firstSentence}), or `null` when it has none. Always
   * `null` for a connector of the release, native or serving its vendor's
   * MCP server: the web words those in each of its languages, by their
   * source and id.
   */
  description: string | null;
  /**
   * The products a connector of the release reaches, as its manifest names
   * them, by their own names, which are never translated: a routine naming
   * one of them is in it. A Composio toolkit or a connector made from a URL
   * has none; its name is all it is known by.
   */
  products?: string[];
  /** Which of Grasp's kinds of app it is ({@link catalogGroupOf}). */
  group: CatalogGroup;
  /** Whose sign-in app connecting it takes ({@link CatalogAuth}). */
  auth: CatalogAuth;
  /**
   * For a connector whose server sits inside the company's own network,
   * the one address it is reached at through the company network, as an
   * origin: only an admin connects it, as a shared connection.
   */
  companyNetwork?: string;

  /**
   * For a built-in that signs in with a client each company registers at
   * its vendor (`registration: "client"`): "needed" while the deployment
   * has none for the server it names now, when an admin enters it as they
   * connect it (`ConnectionsApi.start`'s `client`) and nobody else can
   * connect it before that; "entered" once one is kept, which an admin can
   * enter again in its place.
   */
  companyClient?: "needed" | "entered";
  /**
   * For a native one, or a connector whose server signs in with OAuth,
   * the host its sign-in page is on (its authorization endpoint's), shown
   * where people connect it: any public host can draw a sign-in page.
   */
  signInHost?: string;
  /**
   * For a native app that signs in with a login (`auth.login`), the fields
   * it asks for, by the names its connector declares, and the one of them
   * that names the account, which is shown as it is typed; every other is
   * secret. Only an admin connects it, as a shared connection, with
   * `ConnectionsApi.connectWithKey`'s `fields`.
   */
  login?: CatalogLogin;
  /**
   * For a native app whose connector declares host templates, each of
   * them, given a host as it is connected (`ConnectionsApi.connectWithKey`'s
   * `hosts`): many business systems live at a company's own address.
   */
  hosts?: CatalogHost[];
  /**
   * Set where only an admin connects it, as a shared connection: a native
   * app that signs in with a login, or whose host is a whole one
   * (`CatalogHost.under` null), which could name any server.
   */
  sharedOnly?: true;
}

/**
 * One of an app's host templates (runtime/connector's `hostTemplateOf`):
 * `template` as `hosts` names it, and the fixed name the host goes under
 * (`{company}.example.com` → `example.com`), or null for a whole host
 * (`{host}`), which only an admin gives.
 */
export interface CatalogHost {
  template: string;
  under: string | null;
}

/** A login's fields, by name, and the one that names the account. */
export interface CatalogLogin {
  fields: string[];
  account: string;
}

/**
 * What connecting an entry takes. `managed`: signing in, with an app Grasp
 * or Composio holds, or one a connector's server registered, so connecting
 * needs nothing but consent; every native suite is. `key`: a Composio
 * toolkit Composio connects with a key, a token or a username and password,
 * which an admin types into Grasp's own form (`ConnectionsApi.keyFields`),
 * a connector whose server takes a key in a header, which each person
 * types as they connect it, or a native app that signs in with a login,
 * whose fields an admin types (`CatalogEntry.login`), both with
 * `ConnectionsApi.connectWithKey`. `own`: a Composio toolkit that only
 * signs in with an OAuth app nobody registered for this deployment, which
 * Grasp can't take yet, so connecting it is refused
 * (`connection.own_auth_required`).
 */
export type CatalogAuth = "managed" | "key" | "own";

/**
 * One thing an admin types to connect a toolkit with a key, as Composio
 * describes it: its `name` is what Composio takes it as, its `label` and
 * `description` are Composio's text, rendered as text. A `secret` one is
 * never shown as it is typed; one Composio doesn't say of counts as
 * secret.
 */
export interface ToolkitKeyField {
  name: string;
  label: string;
  description: string | null;
  required: boolean;
  secret: boolean;
}

/**
 * Which group a category is in, by its words in lower case. The first
 * group that fits wins, so the order is the precedence: "payroll" is HR
 * before it is finance, "e-signature" signing before documents. These are
 * the design prototype's words for Composio's categories.
 */
const groupWords: readonly (readonly [CatalogGroup, RegExp])[] = [
  ["Signing", /signature/u],
  ["HR", /human resources|hr talent|recruit|payroll/u],
  [
    "Finance and accounting",
    /accounting|payment|invoic|tax|fundraising|banking|finance|proposal & invoice/u,
  ],
  ["CRM", /crm|contact management|sales/u],
  ["Support", /customer support|help ?desk|customer appreciation|reviews/u],
  [
    "Marketing",
    /marketing|newsletter|social media|ads|url shortener|seo|drip email|webinar/u,
  ],
  ["Email and calendar", /email|calendar|scheduling/u],
  [
    "Chat",
    /chat|communication|phone|sms|notification|video conferencing|team collaboration/u,
  ],
  ["Forms and surveys", /form|survey/u],
  [
    "Projects and tasks",
    /project|task|productivity|time tracking|event management|notes|bookmark/u,
  ],
  [
    "Files and documents",
    /document|file|spreadsheet|content|transcription|pdf/u,
  ],
  ["Data and analytics", /analytics|business intelligence|database|dashboard/u],
  ["AI", /artificial intelligence|^ai |ai$|model context protocol/u],
  ["Commerce", /commerce|fulfil|shipping|inventory/u],
  [
    "Design and media",
    /image|design|video|audio|website builder|photo|music|gaming/u,
  ],
  [
    "Developer tools",
    /developer|server|it operations|security|internet of things|devops|app builder|cloud/u,
  ],
];

/** The group one category is in, if any fits it. */
const groupOfCategory = (category: string): CatalogGroup | undefined => {
  const words = category.trim().toLowerCase();
  return groupWords.find(([, pattern]) => pattern.test(words))?.[0];
};

/**
 * The group of an app with these categories, as its provider names them
 * (Composio's, its main one first): that of the first category a group
 * fits, or `Other` when none does.
 */
export const catalogGroupOf = (categories: readonly string[]): CatalogGroup => {
  for (const category of categories) {
    const group = groupOfCategory(category);
    if (group !== undefined) {
      return group;
    }
  }
  return "Other";
};

/** Longest description a catalog entry carries: one line a row can show. */
const descriptionMaxLength = 140;

const whitespace = /\s+/gu;
/**
 * Up to the first sentence's end: a stop, possibly inside closing quotes,
 * followed by a space or the end, but not the stop of a common
 * abbreviation ("Acme Inc. makes…").
 */
const firstSentenceOf =
  /^.*?(?<!\b(?:Inc|Ltd|Co|Corp|LLC|etc|vs|e\.g|i\.e|approx|St|Dr|Mr|Mrs|Ms|No))[.!?]["'”’)]?(?= |$)/u;
const lastWord = /\s+\S*$/u;
const trailingPause = /[,;:]$/u;

/**
 * A description as a catalog entry carries it: its first sentence, its
 * whitespace collapsed, cut at a word with an ellipsis where it is longer
 * than {@link descriptionMaxLength}; `null` when nothing is left.
 */
export const firstSentence = (text: string): string | null => {
  const clean = text.replaceAll(whitespace, " ").trim();
  if (clean === "") {
    return null;
  }
  const sentence = firstSentenceOf.exec(clean)?.[0] ?? clean;
  if (sentence.length <= descriptionMaxLength) {
    return sentence;
  }
  const cut = sentence
    .slice(0, descriptionMaxLength - 2)
    .replace(lastWord, "")
    .replace(trailingPause, "");
  return `${cut}…`;
};

/**
 * Where core serves catalog entries' logos, which connect fetches from
 * their provider and checks (`ConnectApi.catalogLogo`).
 */
export const catalogLogoPath = "/api/catalog/logos";

/** Where one catalog entry's logo is served. */
export const catalogLogoUrl = (source: CatalogSource, id: string): string =>
  `${catalogLogoPath}/${source}/${encodeURIComponent(id)}`;

/**
 * A catalog entry's logo, as connect hands it to core: an image, of
 * `contentType`, which connect has checked is what its bytes are.
 */
export interface CatalogLogo {
  contentType: CatalogLogoType;
  bytes: Uint8Array;
}

/** The image types a catalog logo may be. */
export const catalogLogoTypes = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/x-icon",
  "image/svg+xml",
] as const;
export type CatalogLogoType = (typeof catalogLogoTypes)[number];

/**
 * The catalog, native entries first. `composio` says whether Composio's
 * toolkits are in it: `listed`, `off` (connect has no Composio key), or `unavailable` (Composio didn't answer,
 * or not completely: the native entries are listed all the same). Listed
 * are the toolkits that have tools and take an account, whether Composio
 * holds an app for them or not (`auth`).
 */
export interface Catalog {
  entries: CatalogEntry[];
  composio: "listed" | "off" | "unavailable";
}

/** The catalog as core hands it out: each entry says whether it is offered. */
export interface OfferedCatalog extends Catalog {
  entries: (CatalogEntry & { offered: boolean })[];
}

/**
 * Whether this person can start connecting `entry`: never an entry
 * that isn't offered (core refuses admins too), never one that needs the
 * organization's own sign-in app (connect refuses it);
 * a native suite's (`suite`), a native app that signs in with a key or a
 * connector made from a URL for anyone, a Composio toolkit, a connector
 * reached through the company network and a native app that connects
 * shared only (`sharedOnly`: a login, or a whole host) for admins
 * (connect takes only a shared connection there, which only admins make),
 * and a built-in that needs the company's client for admins, who enter it.
 */
export const canConnect = (
  entry: Pick<
    OfferedCatalog["entries"][number],
    | "source"
    | "offered"
    | "suite"
    | "companyNetwork"
    | "sharedOnly"
    | "companyClient"
  > & { auth?: CatalogAuth | undefined },
  person: { role: string }
): boolean => {
  if (!entry.offered || entry.auth === "own") {
    return false;
  }
  if (
    entry.companyNetwork !== undefined ||
    entry.sharedOnly === true ||
    entry.companyClient === "needed"
  ) {
    return isAdmin(person.role);
  }
  if (entry.source === "native") {
    return entry.suite === true || entry.auth === "key";
  }
  return entry.source === "connector" || isAdmin(person.role);
};

/** One tool of a catalog entry. */
export interface CatalogTool {
  /** The action a call names, exactly. */
  name: string;
  description: string | null;
  /**
   * The properties its input takes, as its provider declares them: the
   * input property that names a Composio tool's resource is one of these.
   */
  inputs: string[];
  /**
   * Whether its provider declares that it only reads. A native tool's
   * manifest says so and connect goes by it. A Composio tool's is only a
   * hint (its `readOnlyHint` tag), the default for the admin's own choice
   * (`ComposioToolRule.read`): a tool without the hint counts as one that
   * changes things.
   */
  readOnly: boolean;
}

/**
 * Whom a tool reaches: only the person it acts for (`own`: their mail,
 * their calendar, a draft in their mailbox), what the company keeps
 * together (`company`: a SharePoint library, a shared drive), or other
 * people (`others`: anything that reaches someone else, such as sending
 * an email), or what other people said where the person was
 * (`conversations`: their Teams chats, the transcripts of meetings they
 * were in). A tool that can reach further than its usual call says the
 * furthest: a drive tool that takes a person's OneDrive or a SharePoint
 * library is `company`.
 */
export const toolReaches = [
  "own",
  "company",
  "others",
  "conversations",
] as const;
export const toolReachSchema = z.enum(toolReaches);
export type ToolReach = z.infer<typeof toolReachSchema>;

/** The longest address a connector's spec may be read from. */
export const specUrlMaxLength = 2048;

/** The longest name of a spec's security scheme. */
export const specSchemeMaxLength = 256;

/** Printable ASCII without spaces: a spec scheme's name. */
export const specSchemePattern = /^[!-~]+$/u;

/**
 * Where a connector's OpenAPI spec was read from: an absolute HTTPS URL,
 * which a relative server in it is read against and its generated tools
 * record (connect's build holds them to it).
 */
export const specUrlSchema = z
  .url({ protocol: /^https$/u })
  .max(specUrlMaxLength);

/** The name of the security scheme a connector's spec was read for, as its generated tools record it. */
export const specSchemeSchema = z
  .string()
  .max(specSchemeMaxLength)
  .regex(specSchemePattern);

/**
 * The classes a company turns on or off, rather than tool by tool. `never`
 * is the platform's own rule, for what Grasp never does whatever a company
 * turns on: no tool's reach makes one.
 */
export const toolClasses = [
  "read-own",
  "read-company",
  "change-own",
  "change-company",
  "reach-others",
  "read-others",
  "never",
] as const;
export type ToolClass = (typeof toolClasses)[number];

/**
 * A tool's class, from what it declares. Reaching others is its own class
 * whatever the flags say: a read that reaches someone (a read receipt, a
 * meeting's attendees told) still reaches them. Otherwise a read-only tool
 * reads and any other changes something. Whether a change destroys
 * anything doesn't move it to another class: it decides how a held call
 * reads, not whether the class is on. Reading what others said in the
 * person's own chats and meetings is a class of its own, off until a
 * company turns it on: their words are someone else's, even where the
 * person may read them. Writing there reaches the people in them.
 */
export const toolClassOf = ({
  readOnly,
  reach,
}: {
  readOnly: boolean;
  reach: ToolReach;
}): Exclude<ToolClass, "never"> => {
  if (reach === "others") {
    return "reach-others";
  }
  if (reach === "conversations") {
    return readOnly ? "read-others" : "reach-others";
  }
  if (readOnly) {
    return reach === "own" ? "read-own" : "read-company";
  }
  return reach === "own" ? "change-own" : "change-company";
};

/** Most teams one class may be on for. */
export const toolClassTeamsMax = 20;

/**
 * For whom a class is on: nobody, everyone, or the people in any of some
 * teams. It binds the chat's agent, for the person it acts for, wherever
 * it works (the web chat, a chat app): its calls of a class that is off
 * for that person are refused before core signs them for connect.
 */
export const toolClassAudienceSchema = z.discriminatedUnion("who", [
  z.strictObject({ who: z.literal("nobody") }),
  z.strictObject({ who: z.literal("everyone") }),
  z.strictObject({
    who: z.literal("teams"),
    teams: z.array(identifierSchema).min(1).max(toolClassTeamsMax),
  }),
]);
export type ToolClassAudience = z.infer<typeof toolClassAudienceSchema>;

/**
 * Each class as it is until an admin changes it: reading and changing
 * what is the person's own on for everyone, the rest off.
 */
export const defaultToolClassAudiences: Readonly<
  Record<CompanyToolClass, ToolClassAudience>
> = {
  "read-own": { who: "everyone" },
  "read-company": { who: "nobody" },
  "change-own": { who: "everyone" },
  "change-company": { who: "nobody" },
  "reach-others": { who: "nobody" },
  "read-others": { who: "nobody" },
};

/** The classes an admin just turned on, for `ConnectApi.requireClassRights`. */
export const requireClassRightsSchema = z.strictObject({
  classes: z.array(companyToolClassSchema).max(companyToolClasses.length),
  /**
   * Whether shared mailboxes' rights are needed too: an admin just pointed
   * Stephen at one, or turned a class on while one is pointed at.
   */
  sharedMailbox: z.boolean().optional(),
});
export type RequireClassRights = z.input<typeof requireClassRightsSchema>;

/** Most shared mailboxes one company points Stephen at. */
export const sharedMailboxesMax = 50;

/** A shared mailbox's address, as an admin names it: kept in lower case. */
export const sharedMailboxSchema = z
  .email()
  .max(254)
  .transform((mailbox) => mailbox.toLowerCase());

/**
 * A shared connection's audience (GRA-2322), as an admin chooses it: the
 * one group that may use the connection and read what came from it, in
 * chat, through the Apps that hold it and in the Brain. Nobody, which it is until
 * one chooses, one team, or everyone in the company. The choice an
 * uploaded document has, but never one person: the connection is the
 * company's.
 */
export const connectionAudienceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("nobody") }),
  z.strictObject({ kind: z.literal("team"), teamId: identifierSchema }),
  z.strictObject({ kind: z.literal("everyone") }),
]);
export type ConnectionAudience = z.infer<typeof connectionAudienceSchema>;

/** A shared connection's audience, as an admin last chose it. */
export interface ConnectionAudienceSetting {
  connectionId: string;
  /** Who may use it now: nobody while an erasure is under way. */
  audience: ConnectionAudience;
  /**
   * Whether what the Brain kept of it is being erased: no audience can
   * be chosen until that has ended.
   */
  erasing: boolean;
  /** The admin who last chose its audience: null while it is nobody. */
  changedBy: string | null;
  /** When (ISO 8601): null while it is nobody. */
  changedAt: string | null;
}

/**
 * A shared connection's ID, as the Brain's groups and keys take it
 * (GRA-1831): well-formed, never "/" nor ":", and at most 170 characters,
 * so every key of what is kept of it fits a Brain source's id: the kind
 * `connected:` (10) and `<id>/<generation>/<SHA-256 in hex>` within 256,
 * a generation of up to 10 digits. Its group (`connection:` and it) fits
 * a Brain principal (256) too. Connect's IDs are far shorter.
 */
export const brainConnectionIdSchema = z
  .string()
  .min(1)
  .max(170)
  .refine(
    (id) => id.isWellFormed() && !(id.includes("/") || id.includes(":")),
    { message: "Not a connection's ID" }
  );

/**
 * A shared mailbox Stephen is pointed at, and for whom (`audience`): the
 * chat's agent reaches a mailbox other than its person's own only when
 * pointed at it for them, whatever classes are on.
 */
export interface SharedMailboxSetting {
  mailbox: string;
  audience: ToolClassAudience;
  /** The admin who last changed it. */
  changedBy: string;
  /** ISO 8601. */
  changedAt: string;
}

/** Most resources one app pointer names. */
export const appPointerResourcesMax = 50;

/** What an admin points Stephen at in a company app (`pointApp`). */
export const pointAppSchema = z.strictObject({
  connectionId: identifierSchema,
  /**
   * The resources his reads there may name, as the admin's rule for a
   * tool names its resource property (a pipeline, a ticket queue, a
   * register); none is the whole app.
   */
  resources: z.array(identifierSchema).max(appPointerResourcesMax),
  audience: toolClassAudienceSchema,
});
export type PointApp = z.input<typeof pointAppSchema>;

/**
 * A company app Stephen is pointed at: he reads there (Read company) for
 * the people `audience` takes in, within `resources` when it names any.
 */
export interface AppPointerSetting {
  connectionId: string;
  resources: string[];
  audience: ToolClassAudience;
  /** The admin who last changed it. */
  changedBy: string;
  /** ISO 8601. */
  changedAt: string;
}

/** One class, as the company has it now. */
export interface ToolClassSetting {
  toolClass: CompanyToolClass;
  audience: ToolClassAudience;
  /** The admin who last changed it; `null` while it is the default. */
  changedBy: string | null;
  /** ISO 8601; `null` while it is the default. */
  changedAt: string | null;
}

/**
 * What an admin consents to before connecting a Composio toolkit: shown to
 * them word for word, sent back with the request, and recorded (as its
 * SHA-256) with who consented, in the audit log. Changing it changes what
 * the next consent records.
 */
export const composioConsentText =
  "Composio, a third party, will hold this connection's tokens in its own cloud, outside this deployment, and Grasp won't see them. Grasp calls only the tools you allow, through Composio, which acts for your organization with those tokens. Disconnecting deletes the account at Composio.";

/**
 * What an admin consents to before connecting a Composio toolkit with a
 * key they type in: as {@link composioConsentText}, shown word for word,
 * sent back and recorded as its SHA-256. Deleting a key at Composio doesn't
 * revoke it at its provider, so it says so.
 */
export const composioKeyConsentText =
  "Composio, a third party, will hold the key you enter in its own cloud, outside this deployment. Grasp passes it on once and keeps no copy. Grasp calls only the tools you allow, through Composio, which acts for your organization with that key. Disconnecting deletes the key at Composio, but doesn't revoke it: revoke it at its provider too. Use a key made for Grasp alone, with no more access than it needs.";

/** Most tools an admin may allow on one Composio connection. */
export const composioToolsMax = 1000;

/**
 * What the admin says about one tool they allow on a Composio connection,
 * in place of anything its server declares (threat model CN16): whether a
 * call of it only reads (`read`; otherwise it is a side effect, held for
 * its person as every write is), and which input property names the one
 * resource a call of it acts on (`resource`; otherwise it can't be called
 * for one resource).
 */
export const composioToolRuleSchema = z.strictObject({
  name: permissionActionSchema,
  read: z.boolean().optional(),
  /** A plain property name, one the tool's input takes. */
  resource: z
    .string()
    .regex(/^[A-Za-z_]\w{0,127}$/u)
    .optional(),
});
export type ComposioToolRule = z.infer<typeof composioToolRuleSchema>;

/** One allowed tool: by name alone (a side effect, no resource), or its rule. */
const composioToolSchema = z.union([
  permissionActionSchema,
  composioToolRuleSchema,
]);

/** The name of an allowed tool, however it was given. */
export const composioToolName = (
  tool: z.infer<typeof composioToolSchema>
): string => (typeof tool === "string" ? tool : tool.name);

/**
 * The tools an admin allows on a Composio connection, once each: names a
 * call can name as its action, each alone or with its rule.
 */
export const composioToolsSchema = z
  .array(composioToolSchema)
  .min(1)
  .max(composioToolsMax)
  .refine(
    (tools) => new Set(tools.map(composioToolName)).size === tools.length,
    { message: "Each tool once" }
  );

/**
 * Starts connecting a Composio toolkit as a shared connection, for an
 * admin who consented to Composio holding its tokens.
 */
export const startToolkitConnectionSchema = z.strictObject({
  person: connectionPersonSchema,
  toolkit: composioToolkitSchema,
  tools: composioToolsSchema,
  /** Exactly {@link composioConsentText}, as the admin was shown it. */
  consent: z.string().refine((text) => text === composioConsentText),
  /** The deployment's origin, from its config: Composio returns there. */
  origin: z.url(),
  /** A path on the deployment's origin; core checks it. */
  returnTo: z.string().startsWith("/").max(returnPathMaxLength),
});
export type StartToolkitConnection = z.input<
  typeof startToolkitConnectionSchema
>;

/** Asks for what an admin types to connect a toolkit with a key. */
export const toolkitKeyFieldsSchema = z.strictObject({
  person: connectionPersonSchema,
  toolkit: composioToolkitSchema,
});
export type ToolkitKeyFieldsRequest = z.input<typeof toolkitKeyFieldsSchema>;

/**
 * Connects a toolkit with a key, for an admin who consented to Composio
 * holding it. `values` are what they typed, by field name: connect takes
 * only the names Composio lists for the toolkit, and passes the values on
 * to Composio without keeping, logging or answering any of them.
 */
export const connectToolkitWithKeySchema = z.strictObject({
  person: connectionPersonSchema,
  toolkit: composioToolkitSchema,
  tools: composioToolsSchema,
  /** Exactly {@link composioKeyConsentText}, as the admin was shown it. */
  consent: z.string().refine((text) => text === composioKeyConsentText),
  values: z.record(z.string(), z.string()),
  /** The deployment's origin, from its config: its Composio user. */
  origin: z.url(),
});
export type ConnectToolkitWithKey = z.input<typeof connectToolkitWithKeySchema>;

/** Changes the tools a shared Composio connection allows (GRA-993). */
export const changeToolkitToolsSchema = z.strictObject({
  person: connectionPersonSchema,
  connectionId: identifierSchema,
  tools: composioToolsSchema,
  /**
   * The tools the admin's page showed allowed: a change made from a page
   * another change made stale is refused (`connection.tools_changed`).
   */
  expected: composioToolsSchema,
});
export type ChangeToolkitTools = z.input<typeof changeToolkitToolsSchema>;

/** Lists one entry's tools. */
export const catalogToolsRequestSchema = z.strictObject({
  source: catalogSourceSchema,
  id: identifierSchema,
});
export type CatalogToolsRequest = z.input<typeof catalogToolsRequestSchema>;

export const catalogLogoRequestSchema = catalogToolsRequestSchema;
export type CatalogLogoRequest = CatalogToolsRequest;

// Side effects held for their person (threat model R7). Connect holds a
// side effect from chat, from a person using an App, or from a turn nobody
// was there for, until the person it acts for confirms
// it on a view of the exact input it will run with; confirming runs that
// input, once; declining drops it. Core names the person from their
// session, as for connecting accounts, and signs the confirmed call's
// capability after checking the permission and the context again.

/**
 * A held action as its tool describes it (a native connector's `describe`),
 * for the person to read before they decide: what it does, and the parts
 * of its input that matter. Nothing here is summarised or reworded: each
 * value is the input's own.
 */
export interface ActionDescription {
  /** What the action does, such as "Send an email". */
  title: string;
  /**
   * The input's properties the tool shows, those the input holds, each
   * (`input`, once) under its label: a string as it is, a list of strings
   * as it is, any other value as its JSON text.
   */
  fields: { input: string; label: string; value: string | string[] }[];
  /**
   * Whether `fields` show every property the input holds. When not, say
   * so: the exact input (`PendingAction.input`) holds more.
   */
  complete: boolean;
  /**
   * What the call makes, as its tool declares (`ActionShows`): its card
   * shows it as that. A card reads it with `actionShowsSchema`: connect of
   * another release may say it otherwise.
   */
  shows?: ActionShows;
}

/**
 * Where a value sits in a tool's input, as its tool declares it: the
 * property names from the input's top, `Top` being its own, each list on
 * the way read item by item. `["subject"]` is the input's `subject`;
 * `["message", "toRecipients", "emailAddress", "address"]` the address of
 * each of its message's recipients.
 */
export type InputPath<Top extends string = string> = readonly [
  Top,
  ...string[],
];

/**
 * What a held call makes, when its tool says a person knows it by its
 * look, and where its input holds each of its values (`InputPath`): an
 * email it sends, an event it puts in a calendar, a task it adds. Its card
 * shows it as that thing, read from those values alone, whatever the
 * vendor names them. What each value means (which is the subject, who is
 * copied) is trusted to the declaration; the card guarantees only that
 * every text of a property it shows is on it. Only the values a kind
 * has several of (`to`, `cc`, `bcc`, `attendees`) are read through lists.
 */
export type ActionShows<Path extends readonly string[] = readonly string[]> =
  | {
      kind: "email";
      /** Its addresses, each a text: a list of them, or one in each item of lists. */
      to: Path;
      cc?: Path;
      bcc?: Path;
      subject: Path;
      body: Path;
    }
  | {
      kind: "event";
      title: Path;
      /**
       * When it starts and ends: a wall-clock time (`2026-12-04T14:30`,
       * seconds and their fraction allowed) in the zone its `…TimeZone`
       * names, a time with its offset (RFC 3339), or, all day, a day
       * (`2026-12-04`). Both ends are times or both days, in one zone
       * with one offset. An end day is the input's own, which some
       * vendors count as the first day after the event.
       */
      start: Path;
      end: Path;
      /**
       * Where a vendor that keeps an all-day event's day apart from a time
       * holds it, a day only: each end of a call holds its time or its
       * day, never both.
       */
      startDay?: Path;
      endDay?: Path;
      /** The time zone the input names for `start` (an IANA name), shown apart from any offset its time carries. */
      startTimeZone?: Path;
      endTimeZone?: Path;
      /** The addresses it invites, as an email's `to`. */
      attendees?: Path;
      location?: Path;
      notes?: Path;
    }
  | {
      kind: "task";
      title: Path;
      /** The day it is due (`2026-12-07`), or a time on that day as `start` takes one. */
      due?: Path;
      notes?: Path;
    };

/** Most property names in one `InputPath`. */
const maxInputPath = 16;

const inputPathSchema = z
  .array(z.string().min(1).max(128))
  .min(1)
  .max(maxInputPath)
  .readonly();

/** An `ActionShows`, as a manifest holds it and a card reads it. */
export const actionShowsSchema: z.ZodType<ActionShows> = z.discriminatedUnion(
  "kind",
  [
    z.strictObject({
      kind: z.literal("email"),
      to: inputPathSchema,
      cc: inputPathSchema.optional(),
      bcc: inputPathSchema.optional(),
      subject: inputPathSchema,
      body: inputPathSchema,
    }),
    z.strictObject({
      kind: z.literal("event"),
      title: inputPathSchema,
      start: inputPathSchema,
      end: inputPathSchema,
      startDay: inputPathSchema.optional(),
      endDay: inputPathSchema.optional(),
      startTimeZone: inputPathSchema.optional(),
      endTimeZone: inputPathSchema.optional(),
      attendees: inputPathSchema.optional(),
      location: inputPathSchema.optional(),
      notes: inputPathSchema.optional(),
    }),
    z.strictObject({
      kind: z.literal("task"),
      title: inputPathSchema,
      due: inputPathSchema.optional(),
      notes: inputPathSchema.optional(),
    }),
  ]
);

/**
 * Where a held action was held: in Grasp (a chat in Grasp, an App, a
 * run), or in a chat app's conversation, which Grasp never shows as a
 * chat and whose held actions are decided on their card there.
 */
export const heldInSchema = z.enum(["grasp", "chat_app"]);
export type HeldIn = z.infer<typeof heldInSchema>;

/**
 * Why an unknown outcome's input isn't shown (`UnknownOutcome.withheld`):
 * `revoked` once the run that made the call
 * may no longer read what it read; `unchecked` while that can't be checked
 * (Grasp can't reach what it needs right now), until a later read shows
 * it.
 */
export type InputWithheld = "revoked" | "unchecked";

/** A text that starts with a URL scheme. */
const schemed = /^[A-Za-z][A-Za-z0-9+.-]*:/u;

/**
 * The host a web address names, as a URL parser reads the whole of it; one
 * without a scheme as if it had `https://`. Empty when none reads.
 */
export const hostOf = (address: string): string =>
  URL.parse(schemed.test(address) ? address : `https://${address}`)?.host ?? "";

/**
 * The hosts a held visit's addresses (`PendingAction.visits`) name, each
 * once: an address no host reads from as it is.
 */
export const visitedHosts = (visits: readonly string[]): string[] => [
  ...new Set(
    visits.map((address) => {
      const host = hostOf(address);
      return host === "" ? address : host;
    })
  ),
];

/** A held action, as the person it waits for sees it. */
export interface PendingAction {
  id: string;
  /** The App or agent that asked for it. */
  subject: CodeSubject;
  /** For an App's code: the version that asked. */
  appVersion: number | null;
  /** Asked for with the person there, or by a workflow run. */
  mode: "interactive" | "workflow";
  /** The chat or App it came from (`heldContextSchema`). */
  context: HeldContext;
  /**
   * Only as core lists it, what to warn the person of before they confirm
   * it: `privateRead`, it comes from a chat that read what only its person
   * may read by now (core's private-reads.ts), so what it sends out may
   * carry that; `unknown`, where it comes from couldn't be checked (a
   * context that can't be read, an App's action naming no version).
   */
  warning?: "privateRead" | "unknown";
  /**
   * The permission that allowed it; null for a read that needs no grant
   * (core's ungranted-reads.ts), held because it would visit a web address.
   */
  permissionId: string | null;
  /**
   * The web addresses a read held for its person would visit, none of them
   * typed by the person (`ConnectCall.typedAddresses`): it is shown as a visit
   * to their hosts. Absent for any other held call.
   */
  visits?: string[];
  connectionId: string;
  /**
   * The connection as people know it, by what it reaches and its account,
   * such as "Microsoft 365 (anna@acme.test)"; a Composio connection by its
   * toolkit's slug, whatever that is, never by a native connector's name.
   * `null` when connect no longer has the connection.
   */
  connectionName: string | null;
  resource: string | null;
  action: string;
  /**
   * The call as its tool describes it. Absent for a tool that describes
   * none (every Composio tool): show the action's name and `input`.
   */
  description?: ActionDescription;
  /** The key its answer is kept under: a repeat of the call gets it. */
  idempotencyKey: string;
  /**
   * The exact input it runs with once confirmed, as JSON text: there for
   * the person to see, whatever `description` shows.
   */
  input: string;
  /**
   * SHA-256 of its resource and input: confirming names it, so only what
   * the person was shown runs.
   */
  inputHash: string;
  /**
   * The files it attaches, each by name, type, size and digest (GRA-887):
   * only a native action that takes files has any. Confirming it needs
   * their bytes again, read from the run by these digests.
   */
  attachments?: AttachmentEntry[];
  /** ISO 8601. */
  requestedAt: string;
  /**
   * When it ends unconfirmed (ISO 8601): one asked for in a chat on a chat
   * platform, such as Teams, ends at midnight of the company's day it was
   * asked on, and is declined as expired after. Absent for one that waits
   * until it is decided.
   */
  endsAt?: string;
  /**
   * The App's approved resource binding it came through, as it served then
   * (`HeldBinding`); null for any other call; `unreadable` when what connect
   * stored no longer reads as one, which core never confirms.
   */
  binding: HeldBinding | "unreadable" | null;
}

const inputHashSchema = z.string().regex(/^[0-9a-f]{64}$/u);

/** Runs a held action its person confirmed, with core's capability for it. */
export const confirmActionSchema = z.strictObject({
  capability: z.unknown(),
  person: connectionPersonSchema,
  id: z.uuid(),
  inputHash: inputHashSchema,
  /**
   * The chat platform the person decided on (a press on a Teams card), as
   * core verified it: its events name it. None in Grasp's own app.
   */
  via: chatPlatformSchema.optional(),
  /**
   * The bytes of the files the held input attaches, read again from the
   * run by their digests (GRA-887); connect accepts only bytes that match
   * the digests the person was shown.
   */
  attachments: attachmentBytesSchema.optional(),
});
export type ConfirmAction = z.input<typeof confirmActionSchema>;

/** Drops a held action its person declined. */
export const declineActionSchema = z.strictObject({
  person: connectionPersonSchema,
  id: z.uuid(),
  /** As `ConfirmAction.via`. */
  via: chatPlatformSchema.optional(),
});
export type DeclineAction = z.input<typeof declineActionSchema>;

/** Every held action of one chat, for the person it waits for. */
export const declineChatActionsSchema = z.strictObject({
  person: connectionPersonSchema,
  /** The Workspace object that holds the chat, as its context names it. */
  workspaceId: workspaceIdSchema,
  chatId: chatIdSchema,
});
export type DeclineChatActions = z.input<typeof declineChatActionsSchema>;

/** One held action, for the person it waits for. */
export const heldRequestSchema = z.strictObject({
  person: connectionPersonSchema,
  id: z.uuid(),
});
export type HeldRequest = z.input<typeof heldRequestSchema>;

/**
 * One held action core declines for the person it waits for, as nothing
 * of core's waits on it any more: by their ID alone, as one who left is
 * no member to name.
 */
export const unwaitedRequestSchema = z.strictObject({
  userId: identifierSchema,
  id: z.uuid(),
});
export type UnwaitedRequest = z.input<typeof unwaitedRequestSchema>;

/**
 * Which call a held action of a chat was, for the chat's agent, which has
 * only the ID the call was answered with: core names the agent, its person
 * and the chat from the chat's own scope.
 */
export const heldCallRequestSchema = z.strictObject({
  agentId: identifierSchema,
  onBehalfOf: identifierSchema,
  /** The Workspace object that holds the chat, as its context names it. */
  workspaceId: workspaceIdSchema,
  chatId: chatIdSchema,
  id: z.uuid(),
});
export type HeldCallRequest = z.input<typeof heldCallRequestSchema>;

/**
 * The call a held action was, as far as authorising it again takes: the
 * connection, the one resource its capability named (`null` for the whole
 * connection), the action, and the key connect made for it; and how it
 * stands (`HeldOutcome`'s state), which needs no capability, as it says
 * nothing the call read. Never its input. Its card is drawn from it once
 * it no longer waits, so it says what was decided however it is read
 * again: the connection's name (`PendingAction.connectionName`), its
 * tool's own title (`ActionDescription.title`, the same for every call
 * of it), and, for one that ended so, why it failed (an error's code).
 */
export interface HeldCall {
  connectionId: string;
  /** The connection's name for people; null once connect no longer has it. */
  connectionName: string | null;
  resource: string | null;
  action: string;
  /** Its tool's own title, where its tool describes itself. */
  title?: string;
  idempotencyKey: string;
  state: HeldOutcome["state"];
  /** For one that `failed`: why, as an error's code. */
  reason?: string;
  /**
   * For one that waits, when its day ends, in ms since the epoch: a chat
   * app's (`CapabilityClaims.heldUntil`), which can't be confirmed after.
   * None for one that waits until it is decided.
   */
  endsAt?: number;
}

/**
 * Reads how a held call ended: the call as `HeldCall` names it, with the
 * capability core made for exactly that call, as for carrying it out.
 */
export const heldOutcomeRequestSchema = connectCallSchema
  .omit({ input: true, stamp: true, attachments: true })
  .required({ idempotencyKey: true });
export type HeldOutcomeRequest = z.input<typeof heldOutcomeRequestSchema>;

/**
 * What became of a held action, from connect's one record of it, which a
 * confirmation moves from waiting to being sent in one write: it still
 * waits for its person (`waiting`); they confirmed it, and it is being
 * sent now (`sending`); they declined it (`declined`); its day ended first
 * (`expired`); it ran and answered (`done`); it was sent and nobody can
 * tell whether it took effect (`unknown`: it may have been carried out,
 * and is never sent again blindly under its key); its person said what
 * became of such a call (`resolved`: `connect.resolved_done`, it took
 * effect and is never sent again; `connect.resolved_not_done`, it didn't,
 * and may be sent once more); or it didn't end well (`failed`: `reason` is
 * the error's code, or why it was dropped unsent, and `output` what the
 * tool said, for a tool's own error). One connect has no record of at all
 * is answered `connect.pending_not_found`.
 */
export type HeldOutcome =
  | { state: "waiting" }
  | { state: "sending" }
  | { state: "declined" }
  | { state: "expired" }
  | { state: "done"; result: ConnectResult }
  | { state: "unknown"; reason: "connect.outcome_unknown" }
  | {
      state: "resolved";
      reason: "connect.resolved_done" | "connect.resolved_not_done";
    }
  | { state: "failed"; reason: string; output: string | null };

/** Workflow runs that have ended, each with its workflow: at most 50. */
export const endedRunsSchema = z.strictObject({
  runs: z
    .array(
      z.strictObject({
        workflowId: identifierSchema,
        runId: identifierSchema,
      })
    )
    .max(50),
});
export type EndedRuns = z.input<typeof endedRunsSchema>;

/** A confirmation core refused, with why, for the audit log. */
export const refuseConfirmationSchema = z.strictObject({
  person: connectionPersonSchema,
  id: z.uuid(),
  /** An error code, such as `permission.denied`: never free text. */
  reason: z
    .string()
    .regex(/^[a-z][a-z_]*(?:\.[a-z][a-z_]*)+$/u)
    .max(64),
});
export type RefuseConfirmation = z.input<typeof refuseConfirmationSchema>;

/**
 * The held actions waiting for a signed-in person, over `/rpc`: only
 * their own.
 */
export interface PendingActionsApi {
  /**
   * Runs the held action `id`, with the input whose hash is `inputHash`,
   * once: its answer, as the call would have had it. A chat's agent is
   * told, on its next turn, that its action ran, or failed once confirmed.
   */
  confirm: (id: string, inputHash: string) => Promise<ConnectResult>;
  /**
   * Drops the held action `id`: it never runs. A chat's agent is told so
   * on its next turn.
   */
  decline: (id: string) => Promise<void>;
}

// Calls of unknown outcome (spec 14.3). A side effect sent whose answer
// was lost, and that connect couldn't recover, is an open obligation of
// the person it acted for: connect lists it for them, with what was sent,
// and they say what became of it, once they have looked. "It happened"
// keeps its key spent for good, answering every repeat with
// `connect.resolved_done`; "it didn't happen" frees its key for exactly one
// more send of the same input. Core signs the resolution's capability only
// while the call's permission still holds, as for confirming a held
// action; connect records it, and never says anything was undone.

/** What the person a call acted for says became of its unknown outcome. */
export const resolutionChoiceSchema = z.enum(["happened", "not_happened"]);
export type ResolutionChoice = z.infer<typeof resolutionChoiceSchema>;

/** The call of unknown outcome: whose, where, and the key it was sent under. */
export const unknownOutcomeKeySchema = z.strictObject({
  subject: codeSubjectSchema,
  connectionId: connectionIdSchema,
  action: permissionActionSchema,
  idempotencyKey: identifierSchema,
});
export type UnknownOutcomeKey = z.infer<typeof unknownOutcomeKeySchema>;

/** One call of unknown outcome, for the person it acted for. */
export const unknownOutcomeRequestSchema = z.strictObject({
  person: connectionPersonSchema,
  key: unknownOutcomeKeySchema,
});
export type UnknownOutcomeRequest = z.input<typeof unknownOutcomeRequestSchema>;

/** Resolves a call of unknown outcome, with core's capability for it. */
export const resolveOutcomeSchema = z.strictObject({
  capability: z.unknown(),
  person: connectionPersonSchema,
  key: unknownOutcomeKeySchema,
  choice: resolutionChoiceSchema,
});
export type ResolveOutcome = z.input<typeof resolveOutcomeSchema>;

/** A resolution core refused, with why, for the audit log. */
export const refuseResolutionSchema = z.strictObject({
  person: connectionPersonSchema,
  key: unknownOutcomeKeySchema,
  choice: resolutionChoiceSchema,
  /** An error code, such as `permission.denied`: never free text. */
  reason: z
    .string()
    .regex(/^[a-z][a-z_]*(?:\.[a-z][a-z_]*)+$/u)
    .max(64),
});
export type RefuseResolution = z.input<typeof refuseResolutionSchema>;

/**
 * Where a call of unknown outcome came from, as its capability said: what
 * core checks again before it signs a resolution of it.
 */
export interface UnknownOutcomeOrigin {
  mode: "interactive" | "workflow";
  appVersion: number | null;
  /** As `PendingAction.permissionId`. */
  permissionId: string | null;
  context: WorkContext;
  /** The App's resource binding it came through, as `PendingAction.binding`. */
  binding?: HeldBinding;
}

/** A call of unknown outcome, as the person it acted for sees it. */
export interface UnknownOutcome {
  key: UnknownOutcomeKey;
  /** As `PendingAction.connectionName`. */
  connectionName: string | null;
  resource: string | null;
  /** As `PendingAction.description`, of the input it was sent with. */
  description?: ActionDescription;
  /**
   * The exact input it was sent with, as JSON text, while connect has it;
   * null while `withheld` too.
   */
  input: string | null;
  /**
   * Present when what was sent isn't shown (no `description` or `input`
   * with it), as `PendingAction.withheld`: only "it happened", which sends
   * nothing, is taken.
   */
  withheld?: InputWithheld;
  /** When it was first sent, ISO 8601. */
  sentAt: string;
  /**
   * Which claim of its key this is, in milliseconds: a resolution names it,
   * so it applies to this send only, never to one sent again since.
   */
  claim: number;
  /** Null for a call whose origin connect doesn't have: it can't be resolved. */
  origin: UnknownOutcomeOrigin | null;
  /** Where the list goes on after it: the next page is `before` it. */
  cursor: UnknownOutcomeCursor;
}

/** Most calls of unknown outcome one list answers: the newest. */
export const unknownOutcomeListLimit = 200;

/**
 * Where a list of calls of unknown outcome goes on: when the call was
 * first sent, in milliseconds, and its random list ID; never its key,
 * which App code chooses, nor anything counting other calls. A list
 * `before` one answers the calls listed after it, newest first.
 */
export const unknownOutcomeCursorSchema = z
  .string()
  .regex(/^\d{1,15}\.[0-9a-f-]{0,36}$/u);
export type UnknownOutcomeCursor = z.infer<typeof unknownOutcomeCursorSchema>;

/**
 * A call of unknown outcome as an organization's admin sees it, to follow
 * up with the person it acted for: whose it is, what and where, and when.
 * Never what was sent, nor its key (App code chooses keys), its claim or
 * its origin: only that person resolves it, and only they see its input.
 */
export interface UnknownOutcomeListing {
  /**
   * Its receipt, as the audit log's events of the call and of its
   * resolution name it: a SHA-256 of its effect key, never the key.
   */
  effectKeyHash: string;
  /**
   * For telling rows apart, unique across every page: a digest of what
   * the listing shows anyway and the call's random list ID, never of its
   * key.
   */
  id: string;
  /** The person it acted for: theirs to resolve. */
  onBehalfOf: string;
  subject: CodeSubject;
  connectionId: string;
  /** As `PendingAction.connectionName`. */
  connectionName: string | null;
  action: string;
  /** What the action does, as its tool names it, such as "Send an email". */
  title?: string;
  resource: string | null;
  /** When it was first sent, ISO 8601. */
  sentAt: string;
  /** As `UnknownOutcome.cursor`. */
  cursor: UnknownOutcomeCursor;
}

/**
 * The calls of unknown outcome of a signed-in person, over `/rpc`: only
 * their own.
 */
export interface UnknownOutcomesApi {
  /**
   * The person's own, newest first, at most {@link unknownOutcomeListLimit}
   * a page: a full page goes on `before` its last one's `cursor`.
   */
  list: (before?: UnknownOutcomeCursor) => Promise<UnknownOutcome[]>;
  /**
   * Every person's open calls of unknown outcome, newest first, paged as
   * `list` is, for the organization's admins only, to follow up with
   * each call's person: read only, as `UnknownOutcomeListing` shows them. An admin resolves only their own,
   * with `resolve`.
   */
  listAll: (before?: UnknownOutcomeCursor) => Promise<UnknownOutcomeListing[]>;
  /**
   * Says what became of the call `key` names: `happened` keeps it from
   * ever being sent again; `not_happened` lets it be sent once more, with
   * the same input, under the same key. Refused once the call's permission
   * is gone. `claim` is the call's `UnknownOutcome.claim`, as shown: one
   * sent again since, and lost again, is another call to decide on.
   */
  resolve: (
    key: UnknownOutcomeKey,
    choice: ResolutionChoice,
    claim: number
  ) => Promise<void>;
}

/**
 * An event a connection reports (`ConnectApi.connectionEvents`): its type,
 * one of connect's own (`m365.mail.received`) or one its connector
 * declares (`<connector>/<event>`); what it says happened, in English, as
 * connect or the connector's manifest words it; the read action whose
 * data it carries, which whoever hears it must be allowed; and whether a
 * trigger on it names a part of the connection (a mailbox, a drive, a
 * pipeline): never, either way, or always.
 */
export interface ConnectionEvent {
  type: string;
  description: string;
  action: string;
  resource: "none" | "optional" | "required";
}

/**
 * The event types the release's own connections report: connect's own
 * (`m365.mail.received`) and any a connector of the release declares
 * (`<connector>/<event>`). The web words each in the page's language (its
 * connections/event-names.ts), keyed by type, where a connection's own
 * English (`ConnectionEvent.description`) would read as the one English
 * phrase on the page; connect reports exactly its own types of these, and
 * its build refuses a release connector declaring an event not here.
 */
export const ownEventTypes = [
  "m365.mail.received",
  "m365.file.created",
  "google.mail.received",
  "google.file.created",
] as const;

/** One of the release's own event types (`ownEventTypes`). */
export type OwnEventType = (typeof ownEventTypes)[number];

/** Most listeners core sends connect at once (`syncEventSources`). */
export const eventListenersMax = 5000;

/**
 * Who listens for events of `type` on a connection: an independent
 * workflow's connector trigger, live and enabled, holding an active
 * permission on the connection that allows `action`, the read action the
 * trigger keeps for its event, as the connection reported it when the
 * trigger was created (`ConnectionEvent.action`); or a workflow's event
 * binding, its approval naming the workflow's own such permission, the
 * action as the connection reported it when the binding was approved
 * (core's workflows/event-waits.ts). The permission is on the whole
 * connection (`resource` null) or on one resource of it (a mailbox, a
 * drive). `owner` is the person the trigger's runs act for, or, for a
 * binding, the personal connection's owner, whose runs alone it wakes;
 * null for a binding on a shared connection, which is no one person's.
 * On a personal connection connect listens only for its owner's;
 * core checks each event again as it delivers it.
 *
 * Connect listens only where `action` is the read action of the type as
 * connect itself knows it (its own types' or the declaring connector's
 * manifest), never by core's word alone.
 */
export const eventListenerSchema = z.strictObject({
  type: eventTypeSchema,
  connection: connectionIdSchema,
  resource: identifierSchema.nullable(),
  owner: identifierSchema.nullable(),
  action: permissionActionSchema,
});
export type EventListener = z.infer<typeof eventListenerSchema>;

export const eventListenersSchema = z
  .array(eventListenerSchema)
  .max(eventListenersMax);

/** Most connections core names for the Brain at once (`syncBrainSources`). */
export const brainConnectionsMax = eventListenersMax;

/** Most syncs core names for the Brain at once (`syncBrainSources`). */
export const brainSyncsMax = 100;

/** Most places core names as dropped at once (`syncBrainSources`). */
export const brainDroppedMax = eventListenersMax;

/**
 * A place of a sync of a connection the Brain reads, as core keeps it: the
 * sync by its name (`feed`, as its picks are kept), not its type.
 */
export const brainPlaceSchema = z.strictObject({
  connectionId: connectionIdSchema,
  feed: z.string().min(1).max(64),
  place: z.string().max(256),
});

/** A place of a sync of the Brain's (`brainPlaceSchema`). */
export type BrainPlace = z.infer<typeof brainPlaceSchema>;

/**
 * What the Brain reads, as core names it, all of it each time
 * (`syncBrainSources`): the connections it reads into the Brain, by its
 * own rules (an audience, no erasure under way, not closed by a
 * disconnect), and the release syncs of Brain items it takes, each by its
 * type (`<connector>/<sync>`), the syncs it can apply. Connect reads only
 * those syncs on those connections, each only where its own rules let it
 * (its events.ts): a sync core no longer names stops as one the release no
 * longer declares as the Brain's does. And the places core dropped and
 * hasn't erased yet (`dropped`): connect reads none of them at this call,
 * picked again or not, and stops its source there, its index erased, so
 * core erases a place only once connect reads it no more, and a place
 * picked again is read from nothing.
 */
export const brainSourcesSchema = z.strictObject({
  connections: z.array(connectionIdSchema).max(brainConnectionsMax),
  syncs: z.array(eventTypeSchema).max(brainSyncsMax),
  dropped: z.array(brainPlaceSchema).max(brainDroppedMax),
});

/** What core names for the Brain (`brainSourcesSchema`). */
export type BrainSources = z.infer<typeof brainSourcesSchema>;

/** Most connections core may ask to delta-sync on demand (`syncBrainDelta`). */
export const brainDeltaConnectionsMax = 20;

/**
 * An on-demand delta poll of one person's personal mail and calendar Brain
 * sources (`syncBrainDelta`), e.g. when they ask Home to look again: wakes
 * quiet sources for those connections (never rate-limited or failing ones),
 * polls up to one page per eligible source within a tight time and request
 * budget, and returns the waiting Brain pages for those connections so core
 * can apply them immediately without touching any other person's or shared
 * sources.
 */
export const brainDeltaRequestSchema = z.strictObject({
  ownerUserId: z.string().min(1).max(128),
  connections: z.array(connectionIdSchema).max(brainDeltaConnectionsMax),
  syncs: z.array(eventTypeSchema).max(16),
});

/** What core names for an on-demand personal Brain delta sync (`brainDeltaRequestSchema`). */
export type BrainDeltaRequest = z.infer<typeof brainDeltaRequestSchema>;

/** What connect answers `syncBrainDelta`: how many sources were polled and the waiting pages for those connections. */
export interface BrainDeltaResult {
  polled: number;
  pages: OutboxedConnectorEvent[];
}

/**
 * The places connect says the Brain may read of one connection's sync
 * (`BrainSourcesHeld`), with their version, which only grows: a copy
 * follows only a version newer than its own.
 */
export interface BrainSyncPlaces {
  connectionId: string;
  feed: string;
  version: number;
  places: string[];
}

/**
 * What connect answers core's `syncBrainSources`, as it holds it once the
 * call's sources are started and stopped: the picks of each sync of picked
 * places core takes on each shared connection it names (`picks`, the
 * version of the connection's picks with them, connect's fact that core's
 * copy follows); the places of each sync of listed places core takes (a
 * mailbox's folders) on each personal connection it names, as connect's
 * last whole listing of them found them (`listed`, with that listing's
 * version; none before the first); and of the places core named as
 * dropped, those connect still reads (`held`: a stop that failed, tried
 * again at the next call).
 */
export interface BrainSourcesHeld {
  picks: BrainSyncPlaces[];
  listed: BrainSyncPlaces[];
  held: { connectionId: string; feed: string; place: string }[];
}

/**
 * Which stream of its source a page of the Brain's was read from, as its
 * parts say (`brainPagePartSchema`): a listing from the start
 * (`listing`), the daily relist included, which reads the source in full
 * again; the changes since the last page (`changes`); or what a finished
 * listing or relist didn't see, deleted (`deletions`). Connect deletes
 * what a listing didn't see itself, as `deletions` pages, so no listing's
 * end asks core to take out what it didn't name.
 */
export const brainPageStreams = ["listing", "changes", "deletions"] as const;

/**
 * The payload of an event of a page of the Brain's sources
 * (`takeBrainPages`): a part of the page (`records.changed`), with the
 * stream it was read from (`stream`), whether that stream has more
 * pages after this one (`more`), whether it ends a listing that saw
 * every record of its place, and some (`complete`: connect's index deletes
 * what it didn't see; never an empty listing, as an outage answers one,
 * nor a relist that left out a record it couldn't name), and the source
 * that read it (`source`, connect's ID of it): a source started again at
 * a place, its index erased, is another, whose first listing names all
 * the place holds. A listing's end is always told: its last page, `more`
 * false, has at least one part, with no records where nothing it saw
 * changed.
 */
export const brainPagePartSchema = recordsChangedSchema.extend({
  stream: z.enum(brainPageStreams),
  more: z.boolean(),
  complete: z.boolean(),
  source: z.uuid(),
});

/** A part of a page of the Brain's sources, as its event carries it. */
export type BrainPagePart = z.infer<typeof brainPagePartSchema>;

/**
 * What core tells connect each minute (`ConnectApi.syncEventSources`):
 * who listens for events where, and the classes on for anyone, as a
 * call's capability carries them (capability.ts `classesOn`). A poll the
 * vendor refuses is weighed by them as a refused call is: connect marks
 * its connection for connecting again only where the grant lacks a right
 * of a class that is on, which connecting again would give.
 */
export const syncEventSourcesSchema = z.strictObject({
  listeners: eventListenersSchema,
  classesOn: z.array(companyToolClassSchema).max(companyToolClasses.length),
});
export type SyncEventSources = z.input<typeof syncEventSourcesSchema>;

/**
 * Most connector events of each queue connect hands core at once: those
 * whose triggers haven't started, and those whose triggers started and
 * whose routing to waiting runs core put off (`triggered`).
 */
export const connectorEventsTakeMax = 100;

/**
 * How long after connect first read it a connector event is routed to
 * waiting runs: a day. Core routes one no more after that, and acks one it
 * put off as expired; connect drops one put off that core can't take
 * meanwhile (its connection not active) itself.
 */
export const connectorEventDayMs = 24 * 60 * 60 * 1000;

/** A connector event waiting in connect's outbox. */
export interface OutboxedConnectorEvent {
  id: string;
  /** The event as JSON. */
  event: string;
  /** When connect first read it, in milliseconds since the epoch. */
  createdAt: number;
  /**
   * Its triggers started, and core put off its routing to waiting runs
   * (`ConnectorEventsAck.triggered`): core routes it, and starts nothing.
   */
  triggered: boolean;
}

/**
 * What core settles of the events it took: those it delivered (`done`,
 * removed), those whose delivery failed (`failed`, tried again later,
 * each an attempt), those whose triggers started and whose routing core
 * put off (`triggered`: kept, no attempt counted, taken again from the
 * second queue), those whose routing it put off too long to route now
 * (`expired`: removed, recorded in the audit log with how many), and
 * those that will never be taken (`rejected`: not an event core takes,
 * removed and recorded in the audit log).
 */
export const connectorEventsAckSchema = z
  .strictObject({
    done: z.array(z.uuid()),
    failed: z.array(z.uuid()),
    triggered: z.array(z.uuid()),
    expired: z.array(z.uuid()),
    rejected: z.array(z.uuid()),
  })
  .refine(
    ({ done, failed, triggered, expired, rejected }) =>
      done.length +
        failed.length +
        triggered.length +
        expired.length +
        rejected.length <=
      2 * connectorEventsTakeMax,
    { message: `At most ${2 * connectorEventsTakeMax} events` }
  );
export type ConnectorEventsAck = z.input<typeof connectorEventsAckSchema>;

/**
 * The chat platforms connect sends to as a client's own bot
 * (`ChannelApi.channelFetch`). Each is added with its hosts and its
 * credential in connect's src/channels.ts when it is switched on.
 */
export const channelPlatformSchema = z.enum(["teams", "slack"]);
export type ChannelPlatform = z.infer<typeof channelPlatformSchema>;

/**
 * The credential core builds every chat adapter with, in place of the
 * bot's real one, which only connect holds: as Teams' app password, and as
 * the bearer token connect hands back when the adapter asks Microsoft for
 * one. Connect swaps it for the real credential on the way out and refuses
 * a request that carries anything else. Shaped as a JWT without a
 * signature or an expiry, because Microsoft's Teams SDK decodes the token
 * it is given and refreshes it once it expires: this one never does, and
 * connect refreshes the real one.
 */
export const channelCredentialPlaceholder =
  "eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJpc3MiOiJncmFzcC1vcy1jb25uZWN0Iiwic3ViIjoiY2hhbm5lbC1jcmVkZW50aWFsLXBsYWNlaG9sZGVyIn0.placeholder";

/**
 * The header on connect's own answers to a channel request, saying what
 * kind it is (`channelAnswer`). It is dropped from every platform response,
 * so a platform can't pass one off.
 */
export const channelHeader = "grasp-channel";

/**
 * Connect's own answers to a channel request, as `channelHeader` says:
 * refused before it left (a host off the platform's list, a credential
 * other than the placeholder), refused because the client's bot isn't set
 * up yet, failed on the way, or the platform's answer that the bot was
 * removed for that person or conversation (Teams' 403), passed on as it
 * came, marked.
 */
export const channelAnswer = {
  refused: "refused",
  unconfigured: "unconfigured",
  failed: "failed",
  removed: "removed",
} as const;
export type ChannelAnswer = (typeof channelAnswer)[keyof typeof channelAnswer];

/**
 * How core's chat adapters reach their platforms: every request an
 * adapter sends, its token request included, handed to connect as it is.
 */
export interface ChannelApi {
  /**
   * Sends `request` to `platform` as the client's own bot: only to that
   * platform's hosts, and only carrying `channelCredentialPlaceholder`
   * where the credential goes, which connect replaces with the real one.
   * The platform's response, or connect's own answer (`channelHeader`).
   * Throttled and failed sends are retried by connect before it answers.
   */
  channelFetch: (
    platform: ChannelPlatform,
    request: Request
  ) => Promise<Response>;
}

/** Sending an App's events to a company's webhooks (connect's webhooks.ts). */
export interface WebhookApi {
  /**
   * POSTs one delivery core signed (`WebhookPost`) to its URL, checked
   * again (`webhookTargetOf`), following no redirect, within
   * `appWebhookLimits.timeoutMs`; audited, by its origin and status only.
   */
  webhookPost: (post: WebhookPost) => Promise<WebhookOutcome>;
}

/**
 * What core reaches in connect, over the `CONNECT` service binding: the
 * npm registry among the rest (`PackageRegistryApi`), the chat platforms
 * (`ChannelApi`) and company webhooks (`WebhookApi`).
 */
export interface ConnectApi
  extends PackageRegistryApi, ChannelApi, AiProviderConnectApi, WebhookApi {
  call: (call: ConnectCall) => Promise<ConnectResult>;
  /**
   * The provider URL to send the person's browser to, and whether connect
   * sent its provider back through the relay (`callbackOrigin`), whose
   * state core then relays: never for a connector served by an MCP
   * server, whose client is registered with the origin's own callback.
   */
  startConnection: (
    request: StartConnection
  ) => Promise<{ url: string; relayed: boolean }>;
  /**
   * Finishes a flow the same person started: the new connection, or the
   * one that needed connecting again (`needs_reauth`) and holds the account
   * the flow came back with, which keeps its ID and its permissions. That
   * one only for its owner, or, if shared, an admin; anyone else, or any
   * other connection holding the account, is `connection.already_connected`.
   */
  finishConnection: (
    request: FinishConnection
  ) => Promise<{ connectionId: string; returnTo: string }>;
  /**
   * Connects an app that signs in with an API key, once the app accepted
   * the key: the new connection, or the one that needed connecting again
   * and holds the same account, as `finishConnection` has it.
   */
  connectWithKey: (
    request: ConnectWithKey
  ) => Promise<{ connectionId: string }>;
  /** The person's own connections and the shared ones. */
  listConnections: (person: ConnectionPerson) => Promise<ConnectionSummary[]>;
  /**
   * Every connection that isn't disconnected, for core's staff-only admin
   * snapshot, with Composio asked whether each Composio account still
   * works: nothing in it is a token or a URL.
   */
  organizationConnections: () => Promise<OrganizationConnection[]>;
  /**
   * Whose each of the connections `connectionIds` names is, disconnected
   * ones too: those that were ever registered, in no particular order.
   * Core checks against it that sharing an App reaches nobody who can't
   * read what the App read.
   */
  connectionOwners: (
    connectionIds: readonly string[]
  ) => Promise<ConnectionOwner[]>;
  /**
   * The classes of the tools of a connection to a connector made from a
   * URL, by the rules, from its server's tool list as it is now (read
   * again once the last read is stale): what core's class gate checks a
   * chat agent's call by. Empty for any other connection;
   * `connect.server_unavailable` when the list can't be read.
   */
  connectorToolClasses: (
    connectionId: string
  ) => Promise<Record<string, Exclude<ToolClass, "never">>>;
  /**
   * The tools each connection to a connector in `connectionIds` (at most
   * `connectionOwnersMax`) offers to ask for, by ID: those of its list as
   * connect keeps it that the rules class, answered at once. A list gone
   * stale or never read is read again after the answer, for the next ask.
   * Any other connection, an inactive one or an unknown ID is left out.
   */
  offeredConnectorTools: (
    connectionIds: readonly string[]
  ) => Promise<Record<string, string[]>>;
  /**
   * The connector serving the MCP server at `url` (`mcpServerKey`), if any:
   * a built-in of this release, else one made from a URL; `null` when none
   * serves it or `url` is not a valid HTTP/HTTPS URL.
   */
  connectorAt: (url: string) => Promise<{ id: string; name: string } | null>;
  /**
   * A connector's tools for an admin (`ConnectorToolView`): each its
   * connections' lists hold now, by name, and each name blocked.
   */
  connectorTools: (
    request: ConnectorToolsRequest
  ) => Promise<ConnectorToolView[]>;
  /**
   * Blocks some of a connector's tools by name for every connection to it,
   * or lets them through again, for an admin, in one transaction; audited
   * once for the change, with how many it blocked and let through, never
   * for one that changes nothing.
   */
  blockConnectorTools: (request: BlockConnectorTools) => Promise<void>;
  /**
   * Keeps a version of a client connector a builder or an admin proposes,
   * numbered next among its connector's, once its code passes connect's
   * checks; audited. Nothing runs it until an admin approves it.
   */
  proposeConnectorVersion: (
    request: ProposeConnectorVersion
  ) => Promise<ProposedConnectorVersion>;
  /**
   * Approves a version that isn't live and makes it its connector's live
   * one, for an admin, while the connector is at the revision the page
   * showed; audited, with who proposed it and what it was approved from.
   */
  approveConnectorVersion: (request: ApproveConnectorVersion) => Promise<void>;
  /**
   * Withdraws a version: a proposed one by whoever proposed it or an
   * admin, an approved one by an admin, which leaves its connector with
   * no live version if it was the live one, while the connector is at the
   * revision the page showed; audited.
   */
  withdrawConnectorVersion: (
    request: WithdrawConnectorVersion
  ) => Promise<void>;
  /**
   * The stored choice of each tool of each connection to a connector or a
   * native suite in `connectionIds` (at most `connectionOwnersMax`), by
   * connection, then tool (GRA-2383); `blocked` for a tool an admin
   * blocked over it, whatever its choice. A tool with none is absent:
   * refused as Never is. Composio connections and unknown IDs are left out.
   */
  toolChoices: (
    connectionIds: readonly string[]
  ) => Promise<Record<string, Record<string, ToolChoice | "blocked">>>;
  /**
   * Each tool of a connection to a connector or a native suite with its
   * choice (`ConnectionToolChoice`), for whoever sets them: an admin for a
   * shared connection, its owner for a personal one.
   */
  connectionToolChoices: (
    request: ConnectionToolChoicesRequest
  ) => Promise<ConnectionToolChoice[]>;
  /**
   * Sets what some tools of a connection to a connector or a native suite
   * may do when the chat's agent calls them, all or none: an admin for a
   * shared connection, its owner for a personal one; audited once for a
   * change, with how many tools it changed, never for one that changes
   * nothing, and once for a refusal. Read only for a tool that only reads
   * (`connection.tool_not_read_only`); Read or Write never for one an
   * admin blocked (`connect.tool_blocked`), nor for a suite tool whose
   * class core found off (`connection.tool_class_off`).
   */
  setToolChoices: (request: SetToolChoices) => Promise<void>;
  /**
   * Allows as Read every tool of a connection to a connector or a native
   * suite that only reads, nobody chose for yet and no admin blocked, but
   * `except`, for whoever sets its choices; one audited change. How many
   * it wrote.
   */
  allowReadTools: (request: AllowReadTools) => Promise<{ allowed: number }>;
  /**
   * A native suite's tools for an admin (`ConnectorToolView`), as this
   * release declares them, each with its class and whether it is blocked.
   */
  suiteTools: (request: SuiteToolsRequest) => Promise<ConnectorToolView[]>;
  /**
   * Blocks some of a native suite's tools by name for every connection to
   * it, or lets them through again, for an admin, in one transaction: no
   * choice allows a blocked one, and every call of it is refused before
   * anything goes out. Audited once for the change, with how many it
   * blocked and let through, never for one that changes nothing.
   */
  blockSuiteTools: (request: BlockSuiteTools) => Promise<void>;
  /**
   * The suite accounts the person `userId` connected as their own,
   * disconnected ones too, as connect verified them (`PersonalAccount`):
   * what core counts them as a reader of where it copies who may read an
   * item, while connected and recently confirmed, and what their erasure
   * forgets (GRA-1761).
   */
  personalAccounts: (userId: string) => Promise<PersonalAccount[]>;
  /**
   * Reads, with each person's own token, the groups of the personal suite
   * connections whose token was minted since their last read, or whose
   * read is under way (connect's reader-groups.ts), sending at most
   * `requests` requests to the providers and starting no turn once it made
   * `queries` D1 queries: core's clock asks every minute, with its shares
   * of the platform's limits. Nothing of the connections `paused` people
   * own, core's suspended members (GRA-2143). How many reads became whole.
   */
  readReaderGroups: (request: {
    requests: number;
    queries: number;
    paused: string[];
  }) => Promise<{ read: number }>;
  /**
   * Asks the connections whose grant lacks the rights of `classes`, those
   * an admin just turned on, to be connected again (`needs_reauth`), in
   * place. How many it asked.
   */
  requireClassRights: (
    request: RequireClassRights
  ) => Promise<{ reconnect: number }>;
  /**
   * Deletes the connection's tokens, revoking them at the provider where it
   * can (`revoked`); the connection takes no more calls.
   */
  disconnect: (request: Disconnect) => Promise<{ revoked: boolean }>;
  /**
   * Disconnects every personal connection of someone an admin removed from
   * the organization, as `disconnect` does each one, and spends the flows
   * they still have open. Admins only, or core itself (`person` null); core
   * calls it only for people it removed. Returns how many it stopped.
   */
  disconnectPersonal: (
    request: DisconnectPersonal
  ) => Promise<{ disconnected: number }>;
  /**
   * Erases everything of a person's in connect, for core only, once an
   * admin erased someone they removed (GRA-903): their personal
   * connections disconnected again first, then emptied of who their
   * accounts were, with what calls through them returned and changed, and
   * their flows and held actions. Safe to ask again. Answers how many of
   * their connections it emptied.
   */
  erasePersonal: (request: ErasePersonal) => Promise<{ connections: number }>;
  /**
   * Marks a person's erasure begun in connect, and nothing else: from then
   * on connect makes nothing of theirs, a flow already under way included
   * (its insert refuses them). For core only, first of all in the erasure
   * (person-erasure.ts `identity`), before it reads their accounts.
   * `erasePersonal` marks it too. Safe to ask again.
   */
  beginErasure: (request: ErasePersonal) => Promise<void>;
  /**
   * Spends a flow that came back but can't finish (no session, say), so its
   * code can't be brought back to finish it later.
   */
  abandonFlow: (state: string) => Promise<void>;
  /**
   * Where a live flow the same person started was going back to (its
   * `returnTo`), read before finishing it: a flow that then fails still
   * returns them to the page they started from, with why. Nothing for a
   * flow that isn't theirs, isn't live, or isn't one; it is only read.
   */
  flowReturn: (request: FlowReturn) => Promise<string | undefined>;
  /**
   * The catalog: the native providers, the connectors admins made from a
   * URL, then Composio's toolkits if connect has a Composio key. Composio
   * failing to answer leaves the others listed.
   */
  catalog: () => Promise<Catalog>;
  /**
   * Starts connecting a Composio toolkit for an admin who consented, and
   * records their consent: the Composio URL to send their browser to.
   * `finishConnection` finishes it, as it does an OAuth flow, once
   * Composio sends the browser back. One whose `auth` is `own` is refused
   * and recorded before anything is made at Composio
   * (`connection.own_auth_required`).
   */
  startToolkitConnection: (
    request: StartToolkitConnection
  ) => Promise<{ url: string }>;
  /**
   * What an admin types to connect a toolkit whose `auth` is `key`, as
   * Composio describes it now. Admins only.
   */
  toolkitKeyFields: (
    request: ToolkitKeyFieldsRequest
  ) => Promise<ToolkitKeyField[]>;
  /**
   * Connects a toolkit whose `auth` is `key` with what the admin typed,
   * passed to Composio once and kept by connect nowhere: not stored, not
   * logged, not in an audit event or an error. Admins only; their consent
   * and the connection are recorded, the names of
   * the fields given but none of their values. A key the provider rejects
   * is `connection.key_rejected`, and nothing is left at Composio.
   */
  connectToolkitWithKey: (
    request: ConnectToolkitWithKey
  ) => Promise<{ connectionId: string }>;
  /**
   * Changes the tools a shared Composio connection allows, for an admin:
   * Composio's server first, then connect's own list, which every call
   * goes by, only if it is still the one read (`connection.tools_changed`
   * otherwise, Composio set back). Audited, failed attempts too.
   */
  changeToolkitTools: (
    request: ChangeToolkitTools
  ) => Promise<{ tools: string[] }>;
  /**
   * One catalog entry's tools, or `connect.catalog_entry_not_found` for
   * anything `catalog` doesn't list. Composio's toolkits are listed only if
   * `composio` and connect has a Composio key, and only those that have
   * tools and take an account. `connect.catalog_unavailable` when
   * Composio doesn't list the catalog or the toolkit's tools completely.
   */
  catalogTools: (request: CatalogToolsRequest) => Promise<CatalogTool[]>;
  /**
   * One catalog entry's logo, fetched and checked: a Composio toolkit's
   * from Composio's logo host, a connector made from a URL's from logo.dev
   * by its server's domain, else the icon that domain's website serves.
   * `null` when the catalog lists none for it, or
   * the one fetched isn't an image connect serves (`catalogLogoTypes`,
   * size-capped) or doesn't come.
   */
  catalogLogo: (request: CatalogLogoRequest) => Promise<CatalogLogo | null>;
  /**
   * The generated contract `contract` names as the connection
   * `connectionId` serves it now, each action with the JSON Schemas of its
   * input and output. A native connection serves `<connector>.<family>@1`,
   * its connector's actions of that family, read from the release's
   * manifests: nothing is loaded and no token is read. A Composio
   * connection serves `composio.<toolkit>@1`, its own toolkit's allowed
   * tools, as its server lists them now. `connect.contract_not_found` for
   * any other contract, or one with no actions it can serve;
   * `connect.server_unavailable` when a Composio server can't be reached
   * to read it.
   */
  connectorContract: (
    request: ConnectorContractRequest
  ) => Promise<ConnectorContract>;
  /**
   * The IDs of the generated contracts connection `connectionId` could
   * serve, by its kind alone: a native connection its connector's
   * families, a Composio connection its toolkit's, a connection to a
   * connector made from a URL its connector's; none for one that is gone.
   * Nothing is loaded and no server is asked: `connectorContract` reads
   * each as it is served now.
   */
  connectorContracts: (request: ConnectorContractsRequest) => Promise<string[]>;
  /**
   * The tools a call of connection `connectionId` may name, each with its
   * description and schemas: a native connection's as its connector's
   * manifest in this release has them; a connector's, in full for
   * `actions` alone, as its server lists them now, else as connect keeps
   * them, at once (a stale list is read again after). None for any other
   * connection, or one that is gone; `connect.server_unavailable` when a
   * connector's list can't be read for `actions`.
   */
  connectionTools: (
    request: ConnectionToolsRequest
  ) => Promise<ConnectionTool[]>;
  /**
   * Whether an action of a connection only reads, the input properties it
   * takes and the connection's provider (`ActionShape`), by the rules a
   * call of it goes by. `connect.action_not_found` for one the connection
   * doesn't allow; `connect.server_unavailable` when a Composio server
   * can't be reached to list its tools.
   */
  actionShape: (request: ActionShapeRequest) => Promise<ActionShape>;
  /**
   * The native connector action of this release whose tool is
   * `request.tool` and whose generated input and output JSON Schemas are
   * exactly `request`'s, canonically compared: what lets a host catalog
   * contract describe an operation by JSON Schema, every pattern in it
   * then one a connector reviewed in this repository makes (GRA-982).
   * Read from the release's manifests alone. `connect.contract_not_found`
   * when no native action is exactly that; never a Composio tool's.
   */
  nativeOperation: (
    request: NativeOperationRequest
  ) => Promise<NativeOperation>;
  /**
   * The held actions waiting for `person` that were held where `heldIn`
   * says, newest first (at most 200, of those alone): in Grasp, or in a
   * chat app's conversation (`chatApp` on the capability).
   */
  listPendingActions: (
    person: ConnectionPerson,
    heldIn: HeldIn
  ) => Promise<PendingAction[]>;
  /** One held action waiting for the person, or `null`. */
  pendingAction: (request: HeldRequest) => Promise<PendingAction | null>;
  /**
   * Which call a held action was, for the chat whose agent asked for it,
   * by the ID its call was answered with: `connect.pending_not_found` for
   * any other chat, agent or person, as for an ID there never was, and for
   * an action held under a key of its caller's.
   */
  heldCall: (request: HeldCallRequest) => Promise<HeldCall>;
  /**
   * How a held call ended, for a caller core authorised for that call as
   * it would be now: its capability is checked as any call's. Recorded as
   * a call.
   */
  heldOutcome: (request: HeldOutcomeRequest) => Promise<HeldOutcome>;
  /**
   * Drops the inputs connect keeps of the calls of unknown outcome of the
   * workflow runs `runs`, which have ended for their retention (core's
   * src/workflows/retention.ts). Dropping again drops nothing.
   */
  dropForEndedRuns: (request: EndedRuns) => Promise<void>;
  /**
   * Drops every held action an App's calls made through resource binding
   * `bindingId`, once core revoked or replaced it, or that any subject's
   * calls made under connection permission `permissionId`, once core
   * revoked it: none of them could run. Recorded as
   * `connection.action.dropped`, reason `binding.revoked` or
   * `permission.revoked`.
   */
  dropForBinding: (request: BindingDropRequest) => Promise<void>;
  /**
   * Drops one held action of `person`'s that came through a resource
   * binding core refused to confirm because the binding no longer serves
   * it. Its key stays free. Recorded, reason `binding.stale`.
   */
  dropStaleBinding: (request: HeldRequest) => Promise<void>;
  /**
   * Runs a held action its person confirmed: only with the capability core
   * signed for confirming it, and only for that person.
   */
  confirmAction: (request: ConfirmAction) => Promise<ConnectResult>;
  /** Drops a held action its person declined. */
  declineAction: (request: DeclineAction) => Promise<void>;
  /**
   * Declines a held action of the person `userId` names that nothing of
   * core's waits on any more (its turn ended, a hold core couldn't keep, a
   * press on a chat's card for a call no step holds), recorded as core's
   * own decline: whether this declined it. One already gone was decided,
   * and recorded, meanwhile: this records nothing of it. Another person's
   * is refused, and recorded as refused.
   */
  declineUnwaited: (request: UnwaitedRequest) => Promise<boolean>;
  /**
   * Declines every held action of one chat waiting for the person, each
   * recorded as `declineAction` records it, however many there are (a
   * chat being deleted): how many it declined.
   */
  declineChatActions: (request: DeclineChatActions) => Promise<number>;
  /**
   * The calls of unknown outcome that acted for `person`, newest first (at
   * most 200 a page, the next `before` the last one's cursor), those
   * connect may still recover on its own included.
   */
  listUnknownOutcomes: (
    person: ConnectionPerson,
    before?: UnknownOutcomeCursor
  ) => Promise<UnknownOutcome[]>;
  /**
   * Every person's calls of unknown outcome, newest first, paged as
   * `listUnknownOutcomes` is, as an admin sees them: for `admin`, one of
   * the organization's admins as core read them now; refused to anyone
   * else.
   */
  listAllUnknownOutcomes: (
    admin: ConnectionPerson,
    before?: UnknownOutcomeCursor
  ) => Promise<UnknownOutcomeListing[]>;
  /** One call of unknown outcome of the person's, or `null`. */
  unknownOutcome: (
    request: UnknownOutcomeRequest
  ) => Promise<UnknownOutcome | null>;
  /**
   * Resolves a call of unknown outcome its person resolved: only with the
   * capability core signed for that resolution, and only for that person.
   * Recorded as `connection.call.resolved`.
   */
  resolveOutcome: (request: ResolveOutcome) => Promise<void>;
  /** Records a resolution core refused before it reached connect. */
  refuseResolution: (request: RefuseResolution) => Promise<void>;
  /**
   * Records a confirmation core refused before it reached connect (the
   * permission is gone, the person has left, the context is invalid): the
   * held action keeps waiting.
   */
  refuseConfirmation: (request: RefuseConfirmation) => Promise<void>;
  /**
   * The oldest audit events connect recorded that core hasn't acknowledged,
   * but those `held` names by ID (those core holds within a drain: an
   * erasure it could not finish yet; none by default), in the order they
   * were stored, at most `auditOutboxTakeMax`. Taking removes nothing:
   * events core took but didn't acknowledge are taken again, so core
   * appends each at least once, and the log keeps it once.
   */
  takeAuditEvents: (held?: readonly string[]) => Promise<OutboxedAuditEvent[]>;
  /**
   * Settles taken events by ID: removes those core appended to the audit
   * log, and moves those the log can't take to `audit_outbox_rejected`,
   * with why. At most `auditOutboxTakeMax` in all; IDs already settled are
   * ignored.
   */
  ackAuditEvents: (
    appended: readonly string[],
    rejected?: readonly OutboxRejected[]
  ) => Promise<void>;
  /**
   * Listens for events where `listeners` say, and only there: starts
   * listening where it didn't, stops where no listener is left, then reads
   * what changed at the sources that are due, into the event outbox. Core
   * sends every listener each time, so a workflow removed, a version made
   * current without the trigger, or a permission revoked stops its
   * listening at the next call. A declared event's or sync's poll the
   * vendor refuses marks its connection for connecting again by the rule
   * of a refused call, weighed by `classesOn`.
   */
  syncEventSources: (request: SyncEventSources) => Promise<void>;
  /**
   * The events connection `connectionId` reports, by type: for a native
   * connection, connect's own types for its provider and those its
   * release connector declares; none for any other connection, or an
   * unknown ID. Core reads it as a connector trigger is created, and keeps
   * the event's action and description on the trigger.
   */
  connectionEvents: (connectionId: string) => Promise<ConnectionEvent[]>;
  /**
   * Whether connect would listen for event `type` on `part` of connection
   * `connectionId` (null: all of it): the connection reports the type,
   * and the type's events may come from that part, by connect's own rule
   * of what each type reads (a mailbox, a drive; for a sync, a place an
   * admin picked where its places are picked). Core asks it as a
   * trigger or an approval names a part, so neither is accepted where
   * connect would never listen.
   */
  listensOn: (
    connectionId: string,
    type: string,
    part: string | null
  ) => Promise<boolean>;
  /**
   * The connector events due for delivery to workflows, never one of the
   * Brain's pages (`takeBrainPages`): the oldest whose triggers haven't
   * started, at most `connectorEventsTakeMax`, then as many at most whose
   * routing core put off (`triggered`), each connection's oldest first.
   * Taking removes nothing: core settles them with
   * `ackConnectorEvents`.
   */
  takeConnectorEvents: () => Promise<OutboxedConnectorEvent[]>;
  /** Settles taken events; IDs already settled are ignored. */
  ackConnectorEvents: (ack: ConnectorEventsAck) => Promise<void>;
  /**
   * Reads the release syncs of Brain items core takes (`syncs`) on
   * `connections` for the Brain, and only there: starts a source of each
   * where connect's rules let it (a sync of the whole connection, or a
   * place an admin picked on a shared one), stops every other source of
   * the Brain's, then reads the pages due into the Brain's own lane of the
   * outbox, with reads, requests and time of its own. Core names every
   * connection and sync each time, so one it no longer names stops at this
   * call, its pages waiting in the outbox with it, as each place core names
   * as dropped does. Never a workflow's source, nor its events. Answers
   * the picks core's copy follows, and the dropped places it still reads.
   */
  syncBrainSources: (sources: BrainSources) => Promise<BrainSourcesHeld>;
  /**
   * Bounded on-demand delta poll of one person's own mail/calendar Brain
   * sources: wakes quiet sources (respecting rate limits and error backoff),
   * polls up to one page per eligible source, and returns the waiting Brain
   * pages for those connections and syncs alone.
   */
  syncBrainDelta: (request: BrainDeltaRequest) => Promise<BrainDeltaResult>;
  /**
   * The oldest events of the Brain's sources' pages that are due, at most
   * `connectorEventsTakeMax`, never a workflow's. Taking removes nothing:
   * core settles them with `ackBrainPages`, and the ack of a page's last
   * event commits the page.
   */
  takeBrainPages: () => Promise<OutboxedConnectorEvent[]>;
  /**
   * Settles taken events of the Brain's; IDs settled already, or a
   * workflow's, are ignored. The Brain puts no event off, so an ack naming
   * any `triggered` or `expired` is refused.
   */
  ackBrainPages: (ack: ConnectorEventsAck) => Promise<void>;
}

/** Why connecting or disconnecting an account didn't work. */
export const connectionErrors = defineErrorFamily({
  "connection.invalid": "That isn't a valid connection request.",
  "connection.audience_changed":
    "Someone else changed who can use this connection. Reload the page, then make your change.",
  "connection.brain_erasing":
    "The Brain is still erasing what it kept from this connection. Choose who can use it once that's finished.",
  /**
   * This deployment can't connect it, or change its tools, now: no
   * sign-in, client, vault or Composio key set up for it, a tenant it
   * doesn't serve, Composio's catalog not listed, or a login its service
   * didn't answer.
   */
  "connection.provider_unavailable":
    "Grasp can't connect or change this service right now. If it keeps happening, contact Grasp support.",
  /**
   * The flow expired, was already used, was started by someone else, or
   * was dropped as its person's erasure began.
   */
  "connection.flow_invalid":
    "This connection attempt can't be finished. Try connecting again.",
  /**
   * The provider or Composio didn't complete the connection or change: the
   * person cancelled at the provider, the answer came from another issuer,
   * the exchange failed, no refresh token came, or a key login was turned
   * away.
   */
  "connection.provider_refused":
    "This didn't finish at the service, so nothing changed. Try again.",
  /** Composio refused connect's own key (401 or 403): trying again won't help. */
  "connection.provider_forbidden":
    "Grasp couldn't finish this because its own access was refused, so nothing changed. Contact Grasp support.",
  "connection.provider_pending":
    "The service is still finishing the connection. Try connecting again in a minute.",
  "connection.provider_not_answering":
    "The service isn't responding, so nothing was connected. Try again in a minute.",
  "connection.wrong_account":
    "This account isn't from your company. Connect your work account.",
  "connection.refresh_failed":
    "The service didn't renew Grasp's access. Try again in a few minutes.",
  /**
   * The provider refused Grasp a token, at sign-in or at a renewal,
   * because the company's own settings there don't allow Grasp (a
   * Microsoft 365 tenant that disabled Grasp's app, or whose Conditional
   * Access rule blocks it: its sign-in's `orgBlockedCodes`). Not the
   * connection's, so never fixed by connecting again, and the connection
   * stays as it was: a sync read says `sync.org_blocked`.
   */
  "connection.org_blocked":
    "Your company's settings for this service don't allow Grasp to use it. Connecting again won't fix it. Ask whoever manages it at your company to allow Grasp.",
  /** The directory stays connected as it was. */
  "connection.directory_unreadable":
    "This account can't read your company directory, so nothing changed. Connect it again with an admin account.",
  "connection.directory_unchecked":
    "Grasp couldn't check this account just now, so nothing changed. Try again in a moment.",
  "connection.already_connected":
    "That account is already connected here. Disconnect it first to connect it again.",
  "connection.not_own_account":
    "This isn't the account you sign in to Grasp with. Connect that one.",
  "connection.not_offered":
    "Your company doesn't offer this connection. An admin can offer it.",
  /**
   * The consent granted less than the connection needs (connect's
   * oauth.ts): for Microsoft 365, Google Workspace and a connector whose
   * sign-in lists its rights by class, less than the classes on as the
   * consent came back need. Also a consent stored while a class was turned
   * on, which then waits to be given again (core's connections.ts), and a
   * connection already there, which stays as it was. Mostly a right left
   * unticked on the provider's consent screen, which the person can fix
   * by consenting again; where their company's policy at the provider
   * grants less, whoever manages it there can.
   */
  "connection.consent_partial":
    "The access given was less than Grasp needs, so it isn't connected yet. Connect again and allow all of it. If you can't, ask whoever manages that service at your company.",
  /**
   * The access granted wasn't exactly what the directory's or the
   * documents' connection asks for (providers.ts `grantedAsAsked`), or
   * less than the directory's connection held when connected again in
   * place, or the answer listed none: an admin consenting for the whole
   * company fixes it.
   */
  "connection.scopes_refused":
    "The access given didn't match what Grasp asked for, so nothing was connected. Ask your company's admin for this service to approve it, then connect again.",
  /** It signs in only with an app of its own, which nobody registered for Grasp yet. */
  "connection.own_auth_required":
    "This service can't be connected yet: Grasp still has to set it up. Contact Grasp support.",
  "connection.key_rejected":
    "The service didn't accept these details. Check them and try again.",
  /**
   * A host given for one of an app's host templates
   * (`connectWithKeySchema.hosts`) that isn't one it stands for: not a
   * name (an IP address, a port, a path, userinfo, http), a special-use
   * name, or not under the template's fixed name.
   */
  "connection.host_invalid":
    "Grasp can't use that address. Enter only the server's name, such as erp.example.com, without https://, a port or a path. An IP address can't be used.",
  /** Core's clock asks again until no revoke of theirs is owed. */
  "connection.erase_pending":
    "Some of their connections are still being disconnected. Grasp finishes erasing their data by itself once that's done.",
  "connection.tools_changed":
    "This connection changed while you were making your change, so nothing was saved. Reload the page to see how it is now, then try again.",
  "connection.no_tools":
    "Grasp can't use any of the tools you chose, so nothing changed. Allow at least one other tool.",
  "connection.tool_not_read_only":
    "This tool can change something, so it can't be set to Read. Set it to Write, where the person in the chat confirms each use, or to Never.",
  /** A read-only tool of a person's own connection set to Write. */
  "connection.tool_only_reads":
    "This tool only reads, so on your own connection it can be set to Read or Never.",
  /**
   * A Google Workspace or Microsoft 365 tool whose right belongs to a
   * class that is off for everyone: Grasp doesn't ask the provider for it.
   * Its details name the class (`toolClass`), whose switch is turned on
   * under Agents, on the company's first agent's page, under Access.
   */
  "connection.tool_class_off":
    "Your company hasn't turned on the kind of access this tool needs, so it can't be allowed yet. An admin can turn it on under Agents, on the company's first agent's page, under Access.",
  /**
   * Its address must be an https URL with a name, not an IP address, that
   * leads only to public internet addresses.
   */
  "connection.server_refused":
    "This address can't be added. Use a public web address that starts with https://, not an IP address.",
  /**
   * Its sign-in doesn't follow MCP's authorization (protected-resource and
   * authorization-server metadata, PKCE with S256).
   */
  "connection.sign_in_unsupported":
    "Grasp can't connect to this server safely: its sign-in doesn't meet the security standard Grasp needs. Only the server's vendor can change that.",
  "connection.client_required":
    "That server takes only clients registered with it. Enter the client ID its vendor issued for Grasp.",
  /** Another admin entered a built-in's client at the same time: theirs stands. */
  "connection.client_changed":
    "Another admin entered the client for this connector at the same time, so yours wasn't saved. Reload the page to see how it is now.",
  /**
   * A built-in's vendor turned down the client the company registered
   * (`invalid_client`, `unauthorized_client`, or scopes the app it
   * registered doesn't have): an admin enters it again.
   */
  "connection.client_refused":
    "The service didn't accept the app your company registered for it. An admin can check that app at the service and enter its client ID and secret again on the connector's page.",
  /** Which connector holds the server is in the details (`connectorExistsSchema`). */
  "connection.connector_exists": "This MCP server is already added.",
  "connection.company_network_unavailable":
    "Grasp can't reach your company's network yet, so this can't be connected. Contact Grasp support.",
  "connection.connector_built_in":
    "Grasp already has a connector for this server. Connect it from Connectors.",
  /**
   * Someone else already proposed the same code for this connector: that
   * version's number is in the details (`number`).
   */
  "connection.connector_version_exists":
    "This code is already a version of this connector, so it isn't proposed again. Look for that version among the connector's versions instead.",
  /**
   * The version asked about isn't there as the page showed it: no version
   * of that number has that code, or the connector was approved or
   * withdrawn from since the page was loaded (its revision moved on).
   */
  "connection.connector_version_stale":
    "This connector changed since the page was loaded. Look at its versions again, then decide.",
  /**
   * Client connectors run only where the runtime enforces their isolate's
   * limits (Cloudflare), not on plain workerd until GRA-2352.
   */
  "connection.client_connectors_unavailable":
    "Connectors built in Grasp can't be used in this installation yet. Contact Grasp support.",
});

/**
 * The details of `connection.connector_exists` when a connector is added
 * by URL, as the catalog shows the one in the way already: its ID and its
 * title, never its server's URL.
 */
export const connectorExistsSchema = z.object({
  connector: z.string(),
  name: z.string().optional(),
});
export type ConnectorExists = z.infer<typeof connectorExistsSchema>;

/**
 * Which held actions to drop: an App's through one resource binding, or
 * any subject's made under one connection permission.
 */
export const bindingDropRequestSchema = z.union([
  z.strictObject({ appId: identifierSchema, bindingId: identifierSchema }),
  z.strictObject({ permissionId: identifierSchema }),
]);
export type BindingDropRequest = z.input<typeof bindingDropRequestSchema>;

/** Which removed App's held actions to drop, as expired (app-removal.ts). */
export const appDropRequestSchema = z.strictObject({
  appId: identifierSchema,
});
export type AppDropRequest = z.input<typeof appDropRequestSchema>;

// Generated connector contracts (spec 12): what an App's connector
// resource is bound to. A native connector's actions of one family (its
// tools named `<family>.<action>`, such as `mail.send`) make the contract
// `<connector>.<family>@1`, whose shape is the tools' own input and output
// schemas. A Composio connection's allowed tools make `composio.<toolkit>@1`
// (a toolkit slug that starts with a letter), whose shape is what its
// server lists now. Core fingerprints what it gets, so a connector release,
// or Composio, changing any of it is a drifted contract an admin approves
// again.

/**
 * A generated contract's ID: `<connector>.<family>@<major>`, or
 * `composio.<toolkit>@1`. The connector is a release's by its name, or a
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

/** Which contract to read, and the connection that must serve it. */
export const connectorContractRequestSchema = z.strictObject({
  contract: connectorContractIdSchema,
  connectionId: connectionIdSchema,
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
  inputs: string[] | null;
  provider: string;
  /**
   * It reads or changes mail, which other people wrote: as a native
   * connector's manifest says (`mail`), or, for a read of a Composio tool
   * or of a server connected by its URL, by the rules (`readsMailByRules`).
   */
  mail?: true;
}

/** One action of a generated contract. */
export interface ConnectorContractAction {
  /** The tool a call of it names, e.g. `mail.send`. */
  tool: string;
  /**
   * Whether it only reads: as a native connector declares, or as the
   * admin's rule for a Composio tool says (never Composio's hint).
   */
  readOnly: boolean;
  /**
   * The class connect takes a Composio tool to be, as its admin allowed
   * it (a read or a change of what the connection holds). In the
   * contract, so an admin's change of it is a changed contract an admin
   * approves again. A native action's class is in its connector's
   * manifest, so its contract carries none: one more field would change
   * every native contract bound now.
   */
  class?: Exclude<ToolClass, "never">;
  /**
   * The JSON Schemas of its input and output, as the connector makes them
   * or a Composio server lists them (closed, composio-contracts.ts), each
   * as JSON text: a type for any JSON value is too deep for the RPC types
   * to follow.
   */
  input: string;
  output: string;
  /**
   * It reads a file and answers its content (the connector runtime's `contentAs`),
   * which a workflow action may have core keep as a file of its run
   * (GRA-886). Only a native connector's read declares it; never Composio's.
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

/** A generated contract, as connect serves it now. */
export interface ConnectorContract {
  contract: string;
  /**
   * Each action, by its name in the contract: `send`, not `mail.send`, for
   * a native one; its tool, such as `HUBSPOT_LIST_CONTACTS`, for Composio.
   */
  actions: Record<string, ConnectorContractAction>;
}

/** Why connect refused or couldn't finish a call, other than its capability. */
export const connectErrors = defineErrorFamily({
  "connect.invalid":
    "That isn't a valid call: an action name, JSON input and options.",
  /** A mail tool's mailbox named by an alias or an ID: only an address is one. */
  "connect.mailbox_not_address":
    "Name the mailbox by its email address, such as name@company.com, and call again: an alias such as me, or an ID, isn't taken, so nothing was done.",
  /** Or it can't be used here: not offered to this chat, or not its person's. */
  "connect.connection_not_found":
    "This connection no longer exists, or it can't be used here.",
  "connect.connection_inactive":
    "This connection stopped working and needs to be connected again.",
  "connect.not_owner":
    "This is someone's personal connection: only calls for its owner can use it.",
  "connect.action_not_found": "This connection has no such action.",
  "connect.contract_not_found":
    "This connection doesn't serve that contract: it isn't a connection of that connector or toolkit, or it has no such actions to serve.",
  "connect.input_too_large": "This call's input is too large.",
  "connect.answer_too_large":
    "This call's answer is larger than connect reads: ask for less, such as a smaller page or fewer fields.",
  "connect.resource_out_of_scope":
    "This call reaches beyond the one resource it may use.",
  "connect.idempotency_key_required":
    "This action has a side effect, so it needs an idempotency key.",
  "connect.read_only":
    "This call may only read, and this action may change something, so it wasn't run.",
  "connect.idempotency_conflict":
    "This idempotency key was already used with a different input.",
  "connect.answer_not_kept":
    "A call with this idempotency key already ran, but its answer is no longer kept, so it won't run again.",
  "connect.call_in_progress":
    "A call with this idempotency key is still running. Try again shortly.",
  "connect.outcome_unknown":
    "A call with this idempotency key was interrupted after it was sent, so it may or may not have taken effect. It won't be sent again blindly: where its connector can find what it did, or can't do it twice, trying again later (after `retryAfterSeconds`, when given) recovers it; otherwise check the outside system to see whether it did.",
  "connect.resolved_done":
    "A call with this idempotency key was interrupted after it was sent, and the person it acted for said it took effect: it won't be sent again, and what it returned isn't known.",
  "connect.resolved_not_done":
    "A call with this idempotency key was interrupted after it was sent, and the person it acted for said it didn't take effect: it may be sent once more, with the same input.",
  /**
   * What the call sent is no longer kept, so nobody can read what saying
   * it didn't happen would let go out again: only that it happened can be
   * said.
   */
  "connect.outcome_not_kept":
    "What was sent is no longer kept, so you can only confirm that it happened.",
  /** It was resolved or recovered, or it isn't the caller's. */
  "connect.outcome_not_found":
    "This no longer needs your answer: it was already sorted out.",
  /**
   * The tool said it failed (`details.output` holds what it said), or
   * connect failed unexpectedly once it took the call (`markTaken`, no
   * output). It may have done part of it.
   */
  "connect.action_failed": "This action didn't work.",
  /** It was confirmed or declined, or it isn't the caller's. */
  "connect.pending_not_found":
    "This is no longer waiting for you: it was already confirmed or declined.",
  /** It waited past the end of the day it was asked on. */
  "connect.pending_expired":
    "This action expired at the end of the day, so nothing was done. Ask for it again.",
  "connect.pending_changed":
    "This action changed since you saw it, so nothing was done. Look at it again.",
  /** A file it attaches was deleted, or isn't the same. */
  "connect.files_changed":
    "The attached files changed since you saw them, so nothing was done. Look at it again.",
  /**
   * The person it acts for declined it, or it was dropped when its
   * connection or person went.
   */
  "connect.declined": "This action was declined or dropped, so it won't run.",
  "connect.connection_changed":
    "This connection now uses a different account than when this was asked, so nothing was done. Ask for it again.",
  /** Its server didn't take the call, or no longer serves the connection. */
  "connect.server_unavailable":
    "The service couldn't take this, so nothing was done. Try again later, and contact Grasp support if it keeps happening.",
  /**
   * The connection is paused: its vendor asked Grasp to slow down, or a
   * login it keeps was turned away in a way the vendor doesn't call a
   * refusal, which waits longer each time, up to an hour. Its details
   * name the wait, `retryAfterSeconds`.
   */
  "connect.rate_limited":
    "This connection is paused for a while, so nothing was sent. Try again later, or connect it again if it keeps happening.",
  /**
   * A connector's server no longer speaks the protocol version its tool
   * was read in: the call isn't tried in another, and its tool list is
   * read again, so trying again works.
   */
  "connect.server_changed":
    "The service changed how it talks to Grasp, so nothing was done. Try again.",
  /** A connector's server speaks no version of MCP that Grasp does. */
  "connect.server_unsupported":
    "This service works in a way Grasp doesn't support yet, so nothing was done. Connecting it again won't help: contact Grasp support.",
  "connect.catalog_entry_not_found": "This connector isn't available.",
  /** Composio's toolkits can't be listed or described right now. */
  "connect.catalog_unavailable":
    "Some connectors can't be loaded right now. Try again in a few minutes.",
  /**
   * The class of action is off: for a Microsoft 365 or Google Workspace
   * tool, off for everyone, so Grasp asks the suite for none of its
   * rights. An admin turns it on under Agents, on the company's first
   * agent's Access, under What he may do: a change of the company's
   * things is Change the company's, a message to other people is Reach
   * others, and reading the company's mailboxes, calendars and files is
   * Read the company's; a turn nobody was there for never sends a message
   * to other people through them.
   */
  "connect.class_off":
    "Your company hasn't turned on this kind of action, so it wasn't done. An admin can turn it on under Agents, on the company's first agent's page, under Access.",
  /**
   * A tool of an app its admin didn't allow, or set to Never (each tool's
   * Never, Read or Write, on the app's page under Connectors), or one
   * Grasp doesn't know, which no admin can allow.
   */
  "connect.class_unknown":
    "This action isn't allowed in Grasp, so it wasn't done. An admin can choose which actions are allowed on the service's page under Connectors.",
  /**
   * The app now describes it as another kind than when it was checked, or
   * its choice on the connection changed while the call was on its way.
   */
  "connect.class_changed":
    "This action changed since Grasp checked it, so it wasn't done. Try again.",
  "connect.tool_blocked":
    "This action is blocked for your company, so it wasn't done.",
  /**
   * The chat's agent called a tool of a connection to a connector or a
   * native suite whose choice is Never, or that nobody chose yet
   * (GRA-2383): an admin chooses for a shared connection, its owner for a
   * personal one, on the connection's page under Connectors.
   */
  "connect.tool_off":
    "This action isn't allowed on this connection yet, so it wasn't done. Whoever manages the connection can allow it on its page under Connectors: an admin for a shared connection, its owner for a personal one.",
  /** It is set to Read, and it may change something now. */
  "connect.tool_not_read_only":
    "This action is set to Read, but it can change something, so it wasn't done. Whoever manages the connection can set it to Write on its page under Connectors.",
  /** Whatever is allowed. */
  "connect.never":
    "Grasp never deletes, shares, forwards, changes rules or settings, or makes payments, so this wasn't done.",
  "connect.app_reads_limited":
    "An admin has limited who can use this service through Grasp, and you aren't included, so nothing was read. An admin can add you on its page under Connectors.",
  "connect.resource_not_pointed":
    "You have access to other parts of this service, not this one, so nothing was read.",
  "connect.mailbox_not_pointed":
    "This isn't your mailbox and you haven't been given access to it through Grasp, so nothing was done. An admin can give you access.",
});

/**
 * An error of a held action's confirmation that came after connect took the
 * action (`confirmAction`), so it no longer waits and it failed: marked in
 * its details, which cross RPC with it. A refusal before connect took it,
 * which leaves it waiting, never is. Only a confirmation that took the
 * action tells anyone it failed, so a refused one racing it can't. An
 * unexpected error goes as `connect.action_failed`, marked too, so every
 * failure after the take reaches core marked; its internals stay with
 * connect, which logs them.
 */
export const markTaken = (error: unknown): CodedError => {
  const coded = isExpectedError(error)
    ? error
    : connectErrors.create("connect.action_failed");
  coded.details = { ...coded.details, taken: true };
  return coded;
};

/** Whether `error` is one `markTaken` marked. */
export const wasTaken = (error: unknown): boolean => {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const details: unknown = Reflect.get(error, "details");
  return (
    typeof details === "object" &&
    details !== null &&
    Reflect.get(details, "taken") === true
  );
};
