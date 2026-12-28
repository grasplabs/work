import { z } from "zod";

import { appProviderSchema } from "./app-provider.ts";
import { chatSecretInputSchema } from "./chat-asks.ts";
import {
  companyToolClassSchema,
  companyToolClasses,
} from "./company-tool-classes.ts";
import { connectionPersonSchema } from "./connection-person.ts";
import type {
  CatalogSource,
  CatalogAuth,
  CatalogHost,
  CatalogEntry,
} from "./connector-catalog.ts";
import {
  connectorIdSchema,
  builtInClientSchema,
  clientConnectorIdSchema,
  connectorUrlMaxLength,
} from "./connectors.ts";
import { directoryProviderSchema } from "./directory.ts";
import { placesProviderSchema } from "./document-places.ts";
import { hrProviderSchema } from "./hr.ts";
import {
  identifierSchema,
  connectionIdSchema,
  identifierMaxLength,
} from "./ids.ts";
import { isAdmin } from "./roles.ts";
import type { ToolClass } from "./tool-classes.ts";
import { askLine } from "./visible-text.ts";

// Connecting accounts. A person starts and finishes the OAuth flow in their
// own browser, signed in to core; core says who they are, and connect keeps
// everything else: the flow's state and PKCE verifier, and the tokens, which
// never leave it (threat model R1).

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
   * The classes the company turned on for anyone (core's
   * connections/tool-classes.ts): a suite asks its provider only for their
   * rights (connect's credentials/provider-rights.ts). Absent from a core that
   * predates them, which gets the rights of the classes on by default.
   */
  classes: z
    .array(companyToolClassSchema)
    .max(companyToolClasses.length)
    .optional(),
  /**
   * Whether the company pointed Stephen at a shared mailbox for anyone
   * (core's connections/shared-mailboxes.ts): Microsoft 365 is then asked for
   * shared mailboxes' rights too. Absent from a core that predates it: not
   * asked.
   */
  sharedMailbox: z.boolean().optional(),
  /**
   * For a built-in that signs in with a client each company registers
   * (`registration: "client"`, or `"grasp"` where the deployment has no
   * app of Grasp's at its vendor or the admin prefers the company's own),
   * the one an admin entered: on its first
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
 * What a suite's consent asks for now (core's connections/tool-classes.ts),
 * whose rights its grant must hold (connect's credentials/provider-rights.ts).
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
   * What a consent asks for now, as it comes back: a suite's grant must
   * hold its rights, or nothing is connected (connect's credentials/oauth.ts).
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
 * How a flow's state starts when it sends the person to install Grasp's
 * app at its vendor, after they signed in with it, rather than to sign in:
 * no sign-in's state has a dot (connect's are random base64url), so core's
 * callback knows from the state alone which way the person comes back
 * (`isInstallState`).
 */
export const installStatePrefix = "install.";

/** Whether `state` sends a person to install Grasp's app and back. */
export const isInstallState = (state: string): boolean =>
  state.startsWith(installStatePrefix);

/**
 * `ConnectApi.finishInstall`'s request: the person, and the state they
 * came back from installing with.
 */
export const finishInstallSchema = flowReturnSchema;

export type FinishInstall = FlowReturn;

/**
 * `ConnectApi.installedAccounts`'s request: the person, and their
 * connection whose accounts to read.
 */
export const installedAccountsRequestSchema = z.strictObject({
  person: connectionPersonSchema,
  connectionId: connectionIdSchema,
});
export type InstalledAccountsRequest = z.input<
  typeof installedAccountsRequestSchema
>;

/**
 * `ConnectApi.startInstall`'s request: the person, their connection, and
 * where its sign-in went: the deployment's `origin` and its relay
 * (`callbackOrigin`), as `startConnectionSchema`'s, and the path to go
 * back to.
 */
export const startInstallSchema = startConnectionSchema
  .pick({ person: true, origin: true, returnTo: true })
  .extend({ connectionId: connectionIdSchema, callbackOrigin: z.url() });
export type StartInstall = z.input<typeof startInstallSchema>;

/**
 * One account at a vendor that Grasp's app is installed on, as the vendor
 * lists it to the person whose connection read it: its name, shown as
 * text alone; whether it is an organization or a person's own account,
 * where the vendor said one of the two; whether the app reaches all of
 * it or only what was selected there, likewise; and whether the vendor
 * suspended the app there.
 */
export interface InstalledAccount {
  name: string;
  kind?: "organization" | "personal";
  reach?: "all" | "selected";
  suspended: boolean;
}

/**
 * Where Grasp's app at a connection's vendor is installed, as the vendor
 * answered just now: the accounts of its first answer (`InstalledAccount`)
 * and how many more it counts than those (`more`); or that it couldn't be
 * read now (`read: false`).
 */
export type InstalledAccounts =
  | { read: true; accounts: InstalledAccount[]; more: number }
  | { read: false };

/**
 * What finishing a flow made: the connection, where its person goes back
 * to, and, where Grasp's app at the vendor they signed in with is
 * installed nowhere they can reach yet, its install page with the state
 * that brings them back (`install`), which core sends them to instead.
 */
export interface FlowFinished extends Connected {
  returnTo: string;
  install?: string;
}

/**
 * What coming back from installing Grasp's app found: the connection they
 * signed in with, where to go back to, and whether the vendor now counts
 * the app installed where they can reach it: `false` where it still
 * counts none (they could only ask an owner, or left), unknown where the
 * count couldn't be read.
 */
export interface InstallReturn {
  connectionId: string;
  returnTo: string;
  installed: boolean | undefined;
}

/**
 * The release a deployment runs, as core's callback names it beside a
 * refusal (`connectionRelease`) to the person who started the flow: for
 * support, to see which code answered. Only a release's own form,
 * `YY.MM.N` (as CI publishes them, such as `26.11.827`), so a crafted link
 * can put no words of its own on the page.
 */
export const releaseNameSchema = z.string().regex(/^\d{2}\.\d{2}\.\d{1,6}$/u);

/** Longest API key connect takes. */
export const apiKeyMaxLength = 4096;

/** Longest value a person gives a sign-in's field (a user name, a password). */
export const loginFieldMaxLength = 1024;

const apiKey = z
  .string()
  .min(1)
  .max(apiKeyMaxLength)
  .regex(/^[\u0021-\u007E]+$/u, "Not an API key");

const loginFields = z.record(
  z.string().max(64),
  z.string().min(1).max(loginFieldMaxLength)
);

// A lone key goes into a header. A catalog login uses its provider's fields.
export const isChatApiKey = (values: Record<string, string>) =>
  Object.keys(values).length === 1 && values.key !== undefined;

export const sealChatSecretSchema = z
  .strictObject({
    userId: identifierSchema,
    staff: z.boolean(),
    chatId: identifierSchema,
    callId: askLine(512),
    ...chatSecretInputSchema.pick({ target: true, fields: true }).shape,
    values: z
      .record(z.string(), z.string())
      .refine((values) =>
        isChatApiKey(values)
          ? apiKey.safeParse(values.key).success
          : loginFields.safeParse(values).success
      ),
  })
  .refine(
    ({ fields, values }) =>
      Object.keys(values).length === fields.length &&
      fields.every((f) => Object.hasOwn(values, f.name))
  );

export type SealChatSecret = z.infer<typeof sealChatSecretSchema>;

export interface SealedChatSecret {
  secretRef: string;
  masks: Record<string, string>;
  expiresAt: number;
}

const chatCredentialSchema = z.strictObject({
  secretRef: z.uuid(),
  chatId: identifierSchema,
  callId: askLine(512),
});

export type ChatCredential = z.infer<typeof chatCredentialSchema>;

/**
 * Connects an app that signs in with what the person typed: an API key,
 * which connect checks with the app (its provider record's account
 * lookup), or a sign-in's fields, which connect logs in with or sends in
 * headers as a key. Either is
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
    credential: chatCredentialSchema.optional(),
    /** Printable ASCII only: it goes into a request header as it is. */
    key: apiKey.optional(),
    /**
     * For an app that signs in with fields (`auth.login`, `auth.fields`),
     * in place of a key: each it asks for, by name, as the person gave it.
     * Sealed, and sent only in its login, or in the headers it names.
     */
    fields: loginFields.optional(),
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
    /**
     * The classes the company turned on for anyone (core's
     * connections/tool-classes.ts), as for a consent (`consentAskedSchema`):
     * which of a new native connection's tools that only read it starts
     * allowed.
     */
    classes: consentAskedSchema.shape.classes,
  })
  .refine(
    ({ key, fields, credential }) =>
      [key, fields, credential].filter((value) => value !== undefined)
        .length === 1,
    "Supply one key, login or saved credential reference"
  );

export type ConnectWithKey = z.input<typeof connectWithKeySchema>;

/**
 * A connection a flow or a key made or mended: its ID, and whether
 * connecting stored it new with Reads it starts allowed (connect's
 * credentials/oauth.ts `storeConnection`), which core takes back for a class
 * that changed meanwhile (`ConnectApi.withdrawStartedReads`). Never for one
 * signed in to again, reconnected, renewed in place or given a new key.
 */
export interface Connected {
  connectionId: string;
  startedReads: boolean;
}

/** `ConnectApi.withdrawStartedReads`'s request. */
export const withdrawStartedReadsSchema = z.strictObject({
  connectionId: connectionIdSchema,
  classes: z
    .array(companyToolClassSchema)
    .min(1)
    .max(companyToolClasses.length),
});

export type WithdrawStartedReads = z.input<typeof withdrawStartedReadsSchema>;

export const disconnectSchema = z.strictObject({
  person: connectionPersonSchema,
  connectionId: connectionIdSchema,
});

export type Disconnect = z.input<typeof disconnectSchema>;

/**
 * How long a person has to finish an OAuth flow at the provider. Core also
 * keeps retrying a removed person's disconnect this long after the
 * removal, for a connection being made with a key when it ran.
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
  reason: "expired" | "unreadable" | "moved" | "removed" | null;
  /**
   * The app's name, for a connector made from a URL: the catalog has none
   * for one that was removed.
   */
  name?: string;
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
   * What carries out its actions: a native connector, or a connector made
   * from a URL or serving its vendor's MCP server. Connect holds its
   * tokens either way.
   */
  source: CatalogSource;
  /** A native provider (`microsoft`), or a connector's ID. */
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
   * connector's name, or a native suite's catalog name. Never its
   * account: `accountName`.
   */
  name: string;
  /** Hostname from the configured MCP server URL alone, never its title. */
  host?: string;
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
}

/**
 * One of the organization's connections, as Grasp's staff read it through
 * core's admin snapshot (`ConnectApi.organizationConnections`): what it is
 * and whether it works, never its tokens or its server's URL. A personal
 * one says nothing of its owner or
 * account: only that someone connected their own.
 */
export interface OrganizationConnection {
  id: string;
  source: CatalogSource;
  provider: string;
  scope: ConnectionScope;
  status: "active" | "needs_reauth";
  /** Who connected a shared one; null for a personal one. */
  connectedBy: string | null;
  /** A shared one's account at the provider; null for a personal one. */
  accountName: string | null;
  /** ISO 8601. */
  createdAt: string;
}

/** A connection as core lists it to people: who connected it, by name too. */
export interface ListedConnection extends ConnectionSummary {
  /** `connectedBy`'s name, while they are a member. */
  connectedByName: string | null;
  /**
   * The Brain may keep some of what agents read for the person through
   * it (core's connections/captures/capture.ts): it is their own connection of
   * a kind capture keeps reads from. Disconnecting it erases what was kept.
   */
  keepsReads?: true;
  /**
   * A shared connection whose audience holds this person (core's
   * connections/audiences.ts `sharedFor`), so their chats may use it.
   */
  inAudience?: true;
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
  connectionId: string;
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
   * sync/reader-groups.ts); none until one was. Each by the ID a reader list
   * names it by: an Entra object ID, a Google group's address.
   */
  groups: string[];
  /** When that read was (milliseconds); null when there was none. */
  groupsReadAt: number | null;
  connected: boolean;
}

/**
 * Whose a connection is, whether it takes calls and what it is to, without
 * the classes of its tools: those take reading every tool of its connector,
 * so ask this wherever they decide nothing.
 */
export type ConnectionAccess = Pick<
  ConnectionOwner,
  "id" | "ownerUserId" | "status" | "source" | "provider"
>;

/**
 * One snapshot must span owner pages. D1 binds one JSON string of at most
 * 2 MB: six bytes per escaped code unit plus quotes, commas and brackets.
 */
export const connectionAccessMax = Math.floor(
  (2_000_000 - 1) / (6 * identifierMaxLength + 3)
);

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
   * Who carries out its actions: a native connector, or a connector made
   * from a URL or serving its vendor's MCP server.
   */
  source: CatalogSource;
  /** A native provider (`microsoft`), or a connector's ID. */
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
   * For a connection to a connector: each tool's class by the rules, from
   * its server's tool list as connect last read it, by the tool's name. Core's gate reads them beside each
   * tool's choice (tool-classes.ts). Undefined for a native connection, whose
   * classes core reads from the release: said, not left out, so a
   * `ConnectionAccess`, which says nothing of them, is never classed by.
   */
  toolClasses: Record<string, Exclude<ToolClass, "never">> | undefined;
  /**
   * Its tools that cost the company money on each call, by name, as this
   * release's connectors declare (`ConnectionToolChoice.paid`): the
   * person's Home uses none of them (home/calls.ts). Absent when it has
   * none, and for one of the organization's own connectors, whose tools
   * Home doesn't know.
   */
  paidTools?: string[];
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
