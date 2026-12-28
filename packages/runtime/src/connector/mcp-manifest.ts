import { connectorToolNameSchema } from "@grasp-os/shared/connector-tools";
import {
  connectorKeyHeaderSchema,
  connectorUrlMaxLength,
} from "@grasp-os/shared/connectors";
import { z } from "zod";

import {
  atIssuersHost,
  authorizationParamsSchema,
  issuerUrlSchema,
  plainEndpointSchema,
  scopeListSchema,
} from "./sign-in.ts";

// The part of a connector's manifest that names the vendor's MCP server it
// serves: its address, how it is signed in to and what it costs.

/**
 * A vendor's sign-in pinned for Grasp's app or a company's, each URL as its
 * metadata names it, which connect compares exactly, and checked as a
 * native sign-in's are: on a DNS name, as written, with no credentials,
 * port, query or fragment. With no revocation endpoint pinned, one the
 * metadata names is never used. `invalidGrantErrors`: the vendor's own
 * error codes for a grant that is gone for good, where it answers one of
 * them rather than the standard's `invalid_grant`. `authorizationParams`:
 * parameters its authorization request adds to connect's own, held as a
 * native sign-in's are, and sent only there, whoever's client signs in:
 * only a built-in pins a sign-in, so only the release names them.
 */
const pinnedSignInSchema = z.strictObject({
  issuer: issuerUrlSchema,
  authorizationEndpoint: plainEndpointSchema,
  tokenEndpoint: plainEndpointSchema,
  revocationEndpoint: plainEndpointSchema.optional(),
  invalidGrantErrors: z
    .array(z.string().regex(/^[a-z0-9_]{1,64}$/u))
    .min(1)
    .optional(),
  authorizationParams: authorizationParamsSchema.optional(),
});

/**
 * Names a server's address never fixes, compared in lower case: those
 * signing in or the transport use themselves, or that would carry a
 * credential. A bearer token in the query (RFC 6750 §2.3), the parameters
 * of OAuth's and OpenID Connect's requests and answers (RFC 6749, 7009,
 * 7521, 7636, 8707, 9207), the session of MCP's transports, and an API
 * key's usual names.
 */
const reservedSettingNames: ReadonlySet<string> = new Set([
  "access_token",
  "api-key",
  "api_key",
  "apikey",
  "client_assertion",
  "client_assertion_type",
  "client_id",
  "client_secret",
  "code",
  "code_challenge",
  "code_challenge_method",
  "code_verifier",
  "error",
  "error_description",
  "error_uri",
  "grant_type",
  "id_token",
  "iss",
  "key",
  "mcp-session-id",
  "redirect_uri",
  "refresh_token",
  "resource",
  "response_mode",
  "response_type",
  "scope",
  "session-id",
  "session_id",
  "sessionid",
  "state",
  "token",
  "token_type_hint",
]);

/**
 * Settings a release fixes in its server's address (`McpManifest`'s
 * `query`): a few names, each with one value, every character one that
 * stands for itself in a URL's query (RFC 3986 §3.4), so neither can
 * end the pair, add another or leave the query.
 */
const addressSettingsSchema = z
  .record(
    z
      .string()
      .regex(/^[A-Za-z][\w.-]{0,63}$/u)
      .refine(
        (name) => !reservedSettingNames.has(name.toLowerCase()),
        "A setting can't be one signing in or the transport uses itself"
      ),
    z.string().regex(/^[\w.~,-]{1,256}$/u)
  )
  .refine((settings) => {
    const names = Object.keys(settings).map((name) => name.toLowerCase());
    return (
      names.length > 0 &&
      names.length <= 16 &&
      new Set(names).size === names.length
    );
  }, "From one to 16 settings, each name once, in any case");

/**
 * The address connect sends every request for `mcp`'s server to, and the
 * resource its sign-in is for (RFC 9728 §3.3, RFC 8707 §2): its URL, and
 * the settings its release fixes in the query, by name, as RFC 3986
 * writes them, which the URL parser writes as they are. Its URL alone
 * where it fixes none.
 */
export const mcpServerAddress = ({
  url,
  query,
}: {
  url: string;
  query?: Readonly<Record<string, string>> | undefined;
}): string =>
  query === undefined || Object.keys(query).length === 0
    ? url
    : `${url}?${Object.keys(query)
        .toSorted()
        .map((name) => `${name}=${query[name] ?? ""}`)
        .join("&")}`;

/**
 * A JSON pointer (RFC 6901) into a vendor's answer whose every token is a
 * name of letters, digits and `_`, so none needs escaping.
 */
const answerPointerSchema = z.string().regex(/^(?:\/\w{1,64}){1,8}$/u);

/** A value a vendor's answer holds at a pointer, as a release names it. */
const answerValueSchema = z.string().regex(/^[\w.-]{1,64}$/u);

/**
 * Whether an installed account is an organization or a person's own
 * account: the value each has at `at`; any other value there says neither.
 */
const accountKindSchema = z
  .strictObject({
    at: answerPointerSchema,
    organization: answerValueSchema,
    personal: answerValueSchema,
  })
  .refine(
    ({ organization, personal }) => organization !== personal,
    "An organization and a personal account have different values"
  );

/**
 * Whether Grasp's app reaches all of an account or only what was selected
 * there: the value each has at `at`; any other value there says neither.
 */
const accountReachSchema = z
  .strictObject({
    at: answerPointerSchema,
    all: answerValueSchema,
    selected: answerValueSchema,
  })
  .refine(
    ({ all, selected }) => all !== selected,
    "Reaching all and reaching what was selected have different values"
  );

/**
 * How the same answer lists the accounts Grasp's app is installed on
 * (`installationsSchema`'s `accounts`), each pointer but `at` read in
 * each item: `at`, the list; `name`, the account's name; `kind`, whether
 * it is an organization or a person's own account, by the value each has
 * there; `reach`, whether the app reaches all of it or only what was
 * selected; `suspended`, where a suspended installation says so, with
 * `true` or a time, and an installation that isn't with `null`, `false`
 * or nothing.
 */
const installedAccountsSchema = z.strictObject({
  at: answerPointerSchema,
  name: answerPointerSchema,
  kind: accountKindSchema.optional(),
  reach: accountReachSchema.optional(),
  suspended: answerPointerSchema.optional(),
});

/**
 * Where Grasp's own app at the vendor counts its installations that the
 * person who just signed in with it can reach (`McpManifest`'s
 * `installations`): connect GETs `url` with their token, and reads the
 * number at `count` (`answerPointerSchema`). Above zero, the app is
 * installed; any other answer is no count. `accounts`, where the same
 * answer lists them, says how to read which accounts it is installed on
 * (`installedAccountsSchema`), which a connection's page shows.
 */
const installationsSchema = z.strictObject({
  url: plainEndpointSchema,
  count: answerPointerSchema,
  accounts: installedAccountsSchema.optional(),
});

/**
 * The vendor's own MCP server a connector serves (`defineConnector`'s
 * `mcp`): its URL, as the URL parser writes it, with no credentials,
 * query or fragment; the settings its release fixes in its address
 * (`query`), which connect puts on every request to it
 * (`mcpServerAddress`) and nothing else adds, drops or changes: never
 * one made from a URL; how Grasp gets a client there; and where it sits.
 * `dcr`: the server registers it (RFC 7591, or a client metadata
 * document). `client`: an admin enters the client its vendor issued,
 * kept as the connector's state, never in its source. `grasp`: Grasp's
 * own app at the vendor, its secret the deployment's. `oauth` pins the
 * vendor's issuer, authorization, token and revocation endpoints, exactly
 * as its metadata names them: a client, Grasp's or a company's, is used
 * only there, and a server whose metadata names any other is refused
 * before anything is sent with it, so a server that names another host as
 * its sign-in never receives the client's secret. `grasp` always has it;
 * `client` wherever the vendor's endpoints are the same for every
 * company; no other does. `installations`, with `grasp` alone: where its
 * app's installations the person signing in can reach are counted, on
 * its issuer's host or a name under it (`installationsSchema`), so
 * connect sends them to the vendor's install page when there are none,
 * and, where it says how, which accounts it is installed on.
 * `{ header }`:
 * each person's key goes in that header. `network: "company"`: inside
 * the company's own network, reached through the deployment's company
 * network at its URL's origin alone, so plain http is taken there, and
 * only there; its sign-in can't be learned from the internet, so it
 * takes a key in a header. `paid`: its tools spend the company's money on
 * each call (an action's `paid`), `true` for every one, or every one
 * `except` those named, which cost nothing. Only the free ones are ever
 * named, so a tool the vendor adds or renames is paid until a release says
 * it isn't. `scopes`: what a sign-in there asks for, where its release
 * names it: those of them the server offers, never any other, and no
 * sign-in at all where it offers none of them (connect's `askedScopes`);
 * without it, what the server offers (its challenge's scopes, else every
 * one its metadata lists). Only a server signed in to with OAuth has it,
 * never one made from a URL.
 */
export const mcpManifestSchema = z
  .strictObject({
    url: z
      .url({ protocol: /^https?$/u })
      .max(connectorUrlMaxLength)
      .refine((url) => {
        const parsed = new URL(url);
        // Its origin and path alone: no credentials, query or fragment,
        // not even empty ones.
        return url === `${parsed.origin}${parsed.pathname}`;
      }, "Not a server URL: as the URL parser writes it, without credentials, query or fragment"),
    query: addressSettingsSchema.optional(),
    registration: z.union([
      z.literal("dcr"),
      z.literal("client"),
      z.literal("grasp"),
      z.strictObject({ header: connectorKeyHeaderSchema }),
    ]),
    oauth: pinnedSignInSchema.optional(),
    // Scope tokens (RFC 6749 §3.3), each once, at least one.
    scopes: scopeListSchema.min(1).optional(),
    installations: installationsSchema.optional(),
    network: z.literal("company").optional(),
    paid: z
      .union([
        z.literal(true),
        z.strictObject({
          except: z
            .array(connectorToolNameSchema)
            .min(1)
            .refine(
              (names) => new Set(names).size === names.length,
              "A tool that costs nothing is named once"
            ),
        }),
      ])
      .optional(),
  })
  .refine(
    ({ url, registration, network }) =>
      network === "company"
        ? typeof registration === "object"
        : new URL(url).protocol === "https:",
    'A server takes https, or plain http inside the company\'s network (`network: "company"`), where it takes a key in a header'
  )
  .refine(({ url, query }) => {
    const address = mcpServerAddress({ url, query });
    // Its URL's origin and path, its settings in the query alone.
    return (
      address.length <= connectorUrlMaxLength &&
      URL.parse(address)?.href === address
    );
  }, "Not a server address: its URL with its settings, as the URL parser writes it")
  .refine(
    ({ registration, oauth }) =>
      registration === "client" ||
      (registration === "grasp") === (oauth !== undefined),
    'A server signed in to with Grasp\'s app (`registration: "grasp"`) names its vendor\'s sign-in (`oauth`), one with a company\'s (`"client"`) may, and no other does'
  )
  .refine(
    ({ registration, scopes }) =>
      scopes === undefined || typeof registration !== "object",
    "Only a server signed in to with OAuth names the scopes its sign-in asks for: a key in a header has none"
  )
  .refine(
    ({ registration, oauth, installations }) =>
      installations === undefined ||
      (registration === "grasp" &&
        oauth !== undefined &&
        atIssuersHost(installations.url, oauth.issuer)),
    "Only a server signed in to with Grasp's app (`registration: \"grasp\"`) counts its installations (`installations`), on its issuer's host or a name under it"
  );
export type McpManifest = z.output<typeof mcpManifestSchema>;
export type McpManifestInput = z.input<typeof mcpManifestSchema>;

/**
 * An MCP server's URL as compared: its origin, which the parser lowercases,
 * and its path without a trailing slash. Two connectors at one server are
 * one: a release holds no two (connect's build.ts), and a URL a built-in
 * serves can't be added again (connect's `builtInAt`).
 */
export const mcpServerKey = (url: string): string => {
  const { origin, pathname } = new URL(url);
  return `${origin}${pathname.replace(/\/+$/u, "")}`;
};
