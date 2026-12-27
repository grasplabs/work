import { z } from "zod";

import { appProviderSchema } from "./app-provider.ts";
import { connectionPersonSchema } from "./connection-person.ts";
import { sha256Schema } from "./ids.ts";
import { isRoutingHeader } from "./request-headers.ts";

/**
 * A connector made from an MCP server's URL (connect's
 * src/mcp/mcp-connectors.ts): `mcp_` and 32 random hex digits, which core
 * makes as it generates the connector's source, and which that source
 * names it by. Never a release connector's name, which takes no
 * underscore.
 */
export const urlConnectorIdSchema = z.string().regex(/^mcp_[0-9a-f]{32}$/u);

/** A client connector's ID as a pattern's part: `clientConnectorIdSchema`, and a contract's connector. */
export const clientConnectorIdPattern = "cc_[0-9a-f]{32}";

/**
 * A connector a client builds in Grasp (GRA-1378): `cc_` and 32 random
 * hex digits, which core makes for its draft. Its manifest's name and
 * provider are this ID, so it never takes a suite's, a built-in's or a
 * URL-made connector's name: none of those has this form.
 */
export const clientConnectorIdSchema = z
  .string()
  .regex(new RegExp(`^${clientConnectorIdPattern}$`, "u"));

/** Provider identifiers accepted by skill declarations and connector browsing. */
export const skillProviderSchema = z.union([
  appProviderSchema,
  urlConnectorIdSchema,
  clientConnectorIdSchema,
]);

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

/**
 * Headers a connector's key may not go in, beside those that route a
 * request (`isRoutingHeader`): connect sets them, as it does every `mcp-*`.
 */
const forbiddenKeyHeaders: ReadonlySet<string> = new Set([
  "accept",
  "content-length",
  "content-type",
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
    (header) =>
      !forbiddenKeyHeaders.has(header) &&
      !header.startsWith("mcp-") &&
      !isRoutingHeader(header),
    "A header connect sets itself"
  );

/** The ID of a client a server's vendor issued for Grasp. */
export const connectorClientIdSchema = z.string().min(1).max(512);

/**
 * The client a server's vendor issued for Grasp, as an admin enters it,
 * and the hosts they were shown: where it goes (`ServerCheck.tokenHost`),
 * and where people are sent to sign in (`ServerCheck.authorizationHost`).
 * Connect uses it at no others: a server may name another sign-in by the
 * time it is added.
 */
const connectorClientSchema = z.strictObject({
  id: connectorClientIdSchema,
  secret: z.string().min(1).max(4096).optional(),
  tokenHost: z.string().min(1).max(connectorUrlMaxLength),
  authorizationHost: z.string().min(1).max(connectorUrlMaxLength),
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
 * generates its one-line `defineConnector({ id, name, mcp })` from,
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
 * The address of an MCP server on the public internet, as an admin enters
 * it: what a connector made from it may hold (`addConnectorSchema`), and
 * never plain HTTP, which only a server inside the company's network is
 * reached by.
 */
export const publicServerUrlSchema = addConnectorSchema.shape.url.refine(
  (value) => URL.parse(value)?.protocol === "https:"
);

/** An admin asking about a server before adding it (`ConnectApi.checkServer`). */
export const checkServerSchema = z.strictObject({
  person: connectionPersonSchema,
  url: publicServerUrlSchema,
});

export type CheckServer = z.input<typeof checkServerSchema>;

/** The longest a host's name may be (RFC 1035 §2.3.4, as text). */
const hostMaxLength = 253;

/**
 * The host `website` names, as the URL parser writes it (lower case,
 * punycode): what someone types for a company's website, `acme.com` or
 * `https://www.acme.com/`. Undefined where it names more than a host: a
 * user name, a port, a path, a query or a fragment.
 */
export const websiteHostOf = (website: string): string | undefined => {
  const typed = website.trim().replace(/^https?:\/\//iu, "");
  const url = URL.parse(`https://${typed}`);
  return url !== null &&
    url.href === `https://${url.hostname}/` &&
    url.hostname.length <= hostMaxLength
    ? url.hostname
    : undefined;
};

/** A website an admin asks Grasp to look for an MCP server at. */
export const websiteSchema = z
  .string()
  .max(connectorUrlMaxLength)
  .refine((value) => websiteHostOf(value) !== undefined);

/** An admin asking for the server of an app by its website (`ConnectApi.findServer`). */
export const findServerSchema = z.strictObject({
  person: connectionPersonSchema,
  website: websiteSchema,
});

export type FindServer = z.input<typeof findServerSchema>;

/**
 * What a connector made from a server's URL needs from its admin, as the
 * server answers now, and what to call it. Nothing is kept of it, and
 * adding the server checks everything again.
 */
export interface ServerCheck {
  /**
   * What the server calls itself, or else its site's name: text of the
   * server's, for the admin to correct, held to what a connector's title
   * may be. `null` when neither gives one.
   */
  name: string | null;
  /**
   * How people sign in there:
   * - `registers`: with their account, and it takes Grasp as it is (it
   *   registers clients, or reads a client ID metadata document);
   * - `client`: with their account, once an admin registered an app for
   *   Grasp at the service and enters its client;
   * - `key`: it says nothing of signing in, so with a key in a header;
   * - `unsupported`: it signs people in, but not safely enough for Grasp,
   *   so only a key in a header is left;
   * - `unknown`: its answer doesn't say.
   */
  signIn: "registers" | "client" | "key" | "unsupported" | "unknown";
  /**
   * The host of its sign-in's token endpoint, for `registers` and
   * `client`: where the client an admin enters goes, so they see it first
   * and send it along (`addConnectorSchema`). `null` for the others, which
   * name none Grasp can use.
   */
  tokenHost: string | null;
  /**
   * The host of its sign-in's authorization endpoint, where everyone who
   * connects it is sent to sign in, which may be another: shown and sent
   * along as `tokenHost` is, and `null` where that is.
   */
  authorizationHost: string | null;
}

/** What came of looking for an app's server by its website. */
export interface ServerSearch {
  /** The registrable domain that was looked under, in punycode. */
  domain: string;
  /**
   * The server found, at exactly `url`, where people sign in with an
   * account; `null` when none of the usual addresses has one.
   */
  found: (ServerCheck & { url: string }) | null;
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
 * What an admin asks of a connector as a whole: how many accounts are
 * connected through it (`ConnectApi.connectorAccounts`), or that it is
 * removed (`ConnectApi.removeConnector`).
 */
export const connectorRequestSchema = z.strictObject({
  person: connectionPersonSchema,
  connector: connectorIdSchema,
});

export type ConnectorRequest = z.input<typeof connectorRequestSchema>;

/**
 * An admin suggesting a connector made from a URL to Grasp's catalog, or
 * withdrawing that (`ConnectApi.setConnectorSuggested`, GRA-2641).
 */
export const connectorSuggestionSchema = connectorRequestSchema.extend({
  suggested: z.boolean(),
});

export type ConnectorSuggestion = z.input<typeof connectorSuggestionSchema>;

/**
 * Whether a connector made from a URL is suggested to Grasp's catalog now:
 * when, as ISO 8601, or null.
 */
export interface SuggestionState {
  suggestedAt: string | null;
}

/**
 * A server the company suggested to Grasp's catalog, as Grasp's admin
 * reads it (`ConnectApi.suggestedServers`): its name and address as an
 * admin added it, and when it was suggested. Nothing else of it, of its
 * connections or of who suggested it. The name is what an admin typed:
 * untrusted wherever it is shown.
 */
export interface SuggestedServer {
  name: string;
  /** The server's stored address exactly: origin and path, nothing more. */
  address: string;
  /** ISO 8601. */
  suggestedAt: string;
}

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
  codeSha256: sha256Schema,
});

export type ApproveConnectorVersion = z.input<
  typeof approveConnectorVersionSchema
>;

/** Withdrawing a client connector's version. */
export const withdrawConnectorVersionSchema = connectorVersionRefSchema;

export type WithdrawConnectorVersion = z.input<
  typeof withdrawConnectorVersionSchema
>;
