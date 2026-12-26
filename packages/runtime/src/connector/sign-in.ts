import { companyToolClassSchema } from "@grasp-os/shared/connect";
import { toBase64 } from "@grasp-os/shared/encoding";
import { isRoutingHeader } from "@grasp-os/shared/request-headers";
import { z } from "zod";

import { namePattern } from "../common/declaration.ts";
import { hostPattern, hostTemplateOf } from "./hosts.ts";

// How a person signs in to an app that isn't one of the suites whose
// sign-in connect handles itself: its provider record.
// A native connector for such an app carries the record in its manifest,
// so a new app is one connector package, its record included, and never a
// change to connect: connect runs one generic OAuth 2.0 flow, and one
// API-key sign-in, for every record.
//
// A record is data only, checked here at build time and again by connect
// when it loads the release: nothing in it is code connect runs, and it
// can't name anything of connect's (a secret, a binding, another app's
// record). What it can't be trusted with, connect decides itself (threat
// model AP1 to AP9, in connect's test/app-sign-in.test.ts):
//
// - Every endpoint is HTTPS on a DNS name, on its default port, with no
//   credentials or fragment in the URL: the client secret, a code or a
//   token never goes out in the clear, or to an address a name hides.
// - The redirect URI, the state, the PKCE challenge, the client ID and the
//   scope are connect's to set: the authorization parameters a record adds
//   may not name them (nor may its authorization endpoint carry a query),
//   so it can't send the code elsewhere, weaken PKCE or ask for more than
//   its scopes.
// - Its client credentials are found by its provider's name in the
//   deployment's `APP_OAUTH_CLIENTS`, never by a name the record gives.
// - The account lookup, which carries the token or key, goes only to one
//   of the connector's own hosts, as its calls do.
// - An API key goes in the one header the record names, never in the URL,
//   and never in a header that would carry it somewhere else.
// - A fields sign-in's go only in the headers its record names, each the
//   whole of one or inside base64, so none can end a header or start
//   another, and never in a header a key can't go in.
// - A login's fields go only in its one POST, each the whole of a value
//   in its body, never spliced into text; the session it answers with goes
//   in one header, or as its one cookie, as an API key does (the threat
//   model on GRA-2306, section 6, LG1 to LG9; its attacks are SL1 to SL8
//   in connect's test/session-login.test.ts).
//
// A record may also say what the suites' sign-ins need (AP10 to AP18, in
// connect's test/declared-sign-in.test.ts):
//
// - A tenant, of one of the kinds connect knows (`tenantKinds`): the flow
//   is pinned to the organization's own, which fills `{tenant}` in its
//   endpoints' paths, its parameters, its issuer and its claims. A tenant
//   is a GUID or a DNS name, nothing else, and `{tenant}` is never in an
//   endpoint's host: it can't name another host, a path segment of its
//   own, a query or a fragment.
// - The account from the OpenID ID token the token endpoint answers with,
//   instead of a lookup: its issuer, exactly, for Grasp's client, and the
//   claims the record names. A pinned record's check always names the
//   tenant (in a claim, or in every issuer), so an account of another
//   tenant is never taken.
// - Its scopes by tool class: every one of its `scopes` asked for by
//   some class, its sign-in or a shared mailbox, and nothing else, and a
//   renewal requiring only what every consent asks for.
// - A prefix a token answer may put on its scopes, stripped from its start
//   only, and never one of its own scopes' starts.
// - Extra grants, by the platform's names for them (`extraGrantNames`):
//   read-only admin connections apart from the suite's own, each with a
//   client of its own that connect finds by the grant's provider ID, never
//   by a name the record gives. Each asks for exactly its scopes, keeps
//   only a token granted no more, is shared only and takes no calls; only
//   the directory's signs in for any organization (EG1 to EG7, here in
//   test/connector/sign-in.node.test.ts and in connect's
//   test/directory.test.ts).

/** Where a pinned sign-in puts the organization's tenant. */
const tenantPlaceholder = "{tenant}";

/**
 * The kinds of tenant a sign-in may be pinned to, as connect gets them
 * (lowercase): a tenant ID that is a GUID, or a hosted domain (a DNS
 * name). Neither holds a `/`, `?`, `#`, `@`, `:` or `%`, or is a dot
 * segment, so filled into a path or a parameter it stays one segment, or
 * one value.
 */
export const tenantKinds = {
  guid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u,
  domain: /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/u,
} as const;
export type TenantKind = keyof typeof tenantKinds;

// SAFETY: the keys of `tenantKinds`, a constant with two, as its type has them.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
const tenantKindNames = Object.keys(tenantKinds) as [
  TenantKind,
  ...TenantKind[],
];

/** `value` with `tenant` for each `{tenant}`. */
export const withTenant = (value: string, tenant: string): string =>
  value.replaceAll(tenantPlaceholder, tenant);

/** Two tenants a template is checked with: what changes between them is the tenant's. */
const checkedTenants = ["tenant", "other-tenant"] as const;

/** `value` as a URL, if it is one. */
const urlOf = (value: string): URL | undefined => {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
};

/**
 * Whether `value` is an HTTPS URL on a DNS name, as an endpoint must be,
 * or on a host template too where `templates` says so.
 */
const isEndpoint = (value: string, templates = false): boolean => {
  const url = urlOf(value);
  return (
    url !== undefined &&
    url.protocol === "https:" &&
    url.username === "" &&
    url.password === "" &&
    url.port === "" &&
    // Not even an empty fragment, which the parser gives as no `hash`.
    !value.includes("#") &&
    (hostPattern.test(url.hostname) ||
      (templates && hostTemplateOf(url.hostname) !== undefined)) &&
    // As written: no case, escapes or dot segments the parser would change.
    url.href === value
  );
};

const endpointSchema = z
  .string()
  .max(512)
  .refine((value) => isEndpoint(value), "Not an HTTPS endpoint on a DNS name");

/**
 * An endpoint that may hold `{tenant}`, past its host: filled with any
 * tenant it is an endpoint, always on the same origin.
 */
const isEndpointTemplate = (value: string): boolean => {
  const filled = checkedTenants.map((tenant) => withTenant(value, tenant));
  const origins = new Set(filled.map((each) => urlOf(each)?.origin));
  return filled.every((each) => isEndpoint(each)) && origins.size === 1;
};

const endpointTemplateSchema = z
  .string()
  .max(512)
  .refine(isEndpointTemplate, "Not an HTTPS endpoint on a DNS name");

/**
 * Whether `value` is its origin and path alone, as the URL parser writes
 * them: no query or fragment, not even an empty one, which the parser
 * keeps in `href` but gives as no `search` or `hash`.
 */
const isOriginAndPath = (value: string): boolean => {
  const url = urlOf(value);
  return url !== undefined && value === `${url.origin}${url.pathname}`;
};

/**
 * An endpoint without a query string: one connect posts a secret to, with
 * nothing to mix it into, or the authorization endpoint, whose parameters
 * are connect's and the record's `authorizationParams`, every one checked.
 */
export const plainEndpointSchema = endpointSchema.refine(
  isOriginAndPath,
  "An endpoint without a query string or fragment"
);

/** A plain endpoint that may hold `{tenant}` (`isEndpointTemplate`). */
const plainEndpointTemplateSchema = endpointTemplateSchema.refine(
  (value) => isOriginAndPath(withTenant(value, checkedTenants[0])),
  "An endpoint without a query string or fragment"
);

/**
 * Authorization request parameters connect sets itself, and a record may
 * not add or change, in any case: where the code goes, the state and PKCE
 * that bind it to the flow, the client, the scopes, and the request object
 * forms that could carry any of those past connect.
 */
export const reservedAuthorizationParams: ReadonlySet<string> = new Set([
  "response_type",
  "client_id",
  "client_secret",
  "redirect_uri",
  "scope",
  "state",
  "code_challenge",
  "code_challenge_method",
  "code_verifier",
  "nonce",
  "request",
  "request_uri",
  "response_mode",
  // What could ask for more than the record's scopes (RFC 9396, RFC 8707,
  // OpenID Connect's claims).
  "authorization_details",
  "resource",
  "claims",
]);

const paramNameSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,63}$/u)
  .refine(
    (name) => !reservedAuthorizationParams.has(name),
    "A parameter connect sets itself"
  );

/**
 * Parameters a sign-in's authorization request adds to connect's own, by
 * name: none connect sets itself (`reservedAuthorizationParams`), each value
 * from 1 to 256 printable ASCII characters, spaces only between others.
 * Connect writes each with `URLSearchParams.set`, which escapes what the
 * query would read as its own, and its own values after them, so a value
 * adds no second parameter and none replaces one of connect's.
 */
export const authorizationParamsSchema = z.record(
  paramNameSchema,
  z.string().regex(/^[!-~](?:[ -~]{0,254}[!-~])?$/u)
);

/** A scope token (RFC 6749 §3.3): `1*NQCHAR`. */
export const scopeToken = /^[!#-[\]-~]+$/u;

/** An OAuth scope: a scope token. */
const scopeSchema = z.string().max(256).regex(scopeToken);

/**
 * An RFC 6901 JSON pointer into the account lookup's answer, such as
 * `/data/id`: plain property names and array indexes only.
 */
const pointerSchema = z.string().regex(/^(?:\/[\w.-]{1,64}){1,8}$/u);

/**
 * How connect learns which account a token or key is for: one GET, with
 * the token or key, to a URL on one of the connector's hosts, whose JSON
 * answer names the account's stable ID, and maybe its name and email
 * address. The email address, as the app vouches for it, is what makes a
 * personal connection the person's own: without one, the app's accounts
 * are connected only as shared ones, by an admin.
 */
export const accountLookupSchema = z.strictObject({
  /** On a host template too, filled as the connection's calls are. */
  url: z
    .string()
    .max(512)
    .refine(
      (value) => isEndpoint(value, true),
      "Not an HTTPS endpoint on a DNS name or a host template"
    ),
  id: pointerSchema,
  name: pointerSchema.optional(),
  email: pointerSchema.optional(),
});
export type AccountLookup = z.infer<typeof accountLookupSchema>;

/**
 * How the account a sign-in signs in is named among the readers of the
 * Brain items its connector's syncs read (brain-item.ts `brainItemReader`):
 * by the address the sign-in reads and the vendor vouches for (`address`),
 * or by its stable ID (`subject`: the lookup's `id`, the ID token's
 * `subject`). Required of a connector that carries Brain items.
 */
const ownReaderSchema = z.enum(["address", "subject"]);
export type OwnReaderInput = z.infer<typeof ownReaderSchema>;

/**
 * The host of issuer `value`, if it is an HTTPS URL on a DNS name, with no
 * query or fragment, as written but for the closing slash of a URL with
 * no path, which the URL parser adds.
 */
const issuerUrlHost = (value: string): string | undefined => {
  const url = urlOf(value);
  const plain =
    url !== undefined &&
    url.protocol === "https:" &&
    url.username === "" &&
    url.password === "" &&
    url.port === "" &&
    hostPattern.test(url.hostname) &&
    (isOriginAndPath(value) || (url.pathname === "/" && value === url.origin));
  return plain ? url.hostname : undefined;
};

/** An issuer that is an HTTPS URL (`issuerUrlHost`), compared exactly. */
export const issuerUrlSchema = z
  .string()
  .max(512)
  .refine(
    (value) => issuerUrlHost(value) !== undefined,
    "Not an issuer: an HTTPS URL on a DNS name"
  );

/**
 * An OpenID issuer: an HTTPS URL on a DNS name, with no query or fragment,
 * or a bare DNS name (as some issuers also name themselves), compared
 * exactly.
 * `{tenant}` may stand in its path, never in its host.
 */
const isIssuer = (value: string): boolean => {
  const hosts = checkedTenants.map((tenant) => {
    const filled = withTenant(value, tenant);
    return hostPattern.test(filled) ? filled : issuerUrlHost(filled);
  });
  return hosts[0] !== undefined && hosts[0] === hosts[1];
};

const issuerSchema = z
  .string()
  .max(512)
  .refine(isIssuer, "Not an issuer: an HTTPS URL or a DNS name");

/**
 * An ID token's claim, by name. `iss` and `aud` are connect's to check:
 * the record's issuer, and Grasp's client.
 */
const claimNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/u)
  .refine((name) => name !== "iss" && name !== "aud", "A claim connect checks");

/**
 * How connect learns which account a token is for from the OpenID ID token
 * the token endpoint answers with (OpenID Connect Core §3.1.3.7): issued by
 * `issuer` (one of them, exactly) for Grasp's client, with each of
 * `claims` as it says (a string, compared without case, or `true`), and
 * each of `sameIssuer` absent or the issuer itself. `subject` names the
 * account's stable ID; `name` and `email` the claims its name and its
 * address are read from, the first that is there.
 *
 * With `userinfo`, the address counts as the account's only while each
 * renewal confirms it again: the renewal's ID token, checked as at
 * connecting, or else the OpenID userinfo endpoint (OpenID Connect Core
 * §5.3) for the token just renewed, whose answer must name the same
 * subject and hold the same `claims`. Core counts a connection's address
 * as proved only while the last renewal confirmed it, which matters where
 * people are named by address rather than by a stable ID.
 */
const idTokenSchema = z.strictObject({
  issuer: z.union([issuerSchema, z.array(issuerSchema).min(1).max(8)]),
  subject: claimNameSchema,
  name: z.array(claimNameSchema).min(1).max(4).optional(),
  email: z.array(claimNameSchema).min(1).max(4).optional(),
  claims: z
    .record(
      claimNameSchema,
      z.union([z.string().min(1).max(256), z.literal(true)])
    )
    .optional(),
  sameIssuer: z.array(claimNameSchema).min(1).max(4).optional(),
  userinfo: plainEndpointSchema.optional(),
});
export type IdTokenCheck = z.infer<typeof idTokenSchema>;

/**
 * The OpenID scopes (OpenID Connect Core §5.4, §11), which a token
 * answer may leave out, or name otherwise (`scopeAliases`).
 */
export const openIdScopes: readonly string[] = [
  "openid",
  "profile",
  "email",
  "offline_access",
];

/** Scopes, each once. */
export const scopeListSchema = z
  .array(scopeSchema)
  .max(64)
  .refine((scopes) => new Set(scopes).size === scopes.length, "A scope twice");

/**
 * What a consent asks for by the tool classes a company has on: the
 * sign-in's always, and each class's while it is on; `implied`, what each
 * scope takes in besides itself; `sharedMailbox`, what a shared mailbox
 * asks for while one is pointed at, to read it, and to send from it with
 * Reach others on.
 */
const rightsSchema = z
  .strictObject({
    signIn: scopeListSchema,
    classes: z.record(companyToolClassSchema, scopeListSchema),
    implied: z.record(scopeSchema, scopeListSchema).optional(),
    sharedMailbox: z
      .strictObject({ read: scopeListSchema, reach: scopeListSchema })
      .optional(),
  })
  .refine(
    ({ implied = {} }) => {
      const takesIn = new Map(
        Object.entries(implied).map(([scope, each]) => [
          scope.toLowerCase(),
          new Set(each.map((one) => one.toLowerCase())),
        ])
      );
      return [...takesIn].every(
        ([scope, own]) =>
          !own.has(scope) &&
          [...own].every((each) =>
            [...(takesIn.get(each) ?? [])].every((further) => own.has(further))
          )
      );
    },
    // Connect follows one step of it: closed, that step is the whole of
    // what a scope takes in, and no scope reaches itself.
    "A scope lists everything it takes in, through the scopes it takes in, and never itself"
  );
export type DeclaredRights = z.infer<typeof rightsSchema>;

/** Every scope `rights` names. */
const rightsScopes = ({
  signIn,
  classes,
  implied = {},
  sharedMailbox,
}: DeclaredRights): string[] => [
  ...signIn,
  ...Object.values(classes).flat(),
  ...Object.entries(implied).flatMap(([scope, takesIn]) => [scope, ...takesIn]),
  ...(sharedMailbox === undefined
    ? []
    : [...sharedMailbox.read, ...sharedMailbox.reach]),
];

/**
 * The extra grants a suite's sign-in may declare, by the platform's name
 * for what reads with them: the organization's directory, and the
 * documents its admin picks from. Connect knows them by these names alone,
 * and which suites' grants core reads is the platform's to say.
 */
const extraGrantNames = ["directory", "documents"] as const;
export type ExtraGrantName = (typeof extraGrantNames)[number];

/** A tenant a flow for any organization signs in at: a fixed path segment, or none. */
const openTenantSchema = z.string().regex(/^[a-z0-9-]{0,63}$/u);

/**
 * An extra grant of a suite's sign-in: a read-only admin connection apart
 * from the suite's own, with a client of its own, signing in as the suite
 * does (its endpoints, tenant, account check and scope names). It asks for
 * `scopes`, exactly, and a token granted anything beyond them, or short of
 * `requires`, is refused. Its connections are shared ones only, and take
 * no connector calls: only the platform's own reads use them.
 *
 * `anyTenant`, the directory's only: how a flow for any organization signs
 * in, at the tenant `at` of the suite's endpoints, with `params`, when it
 * names them, as the whole of its parameters in place of the suite's (none
 * of the suite's is kept); the organization its tokens are then for is the
 * ID token's `claim`, a tenant of the suite's kind.
 */
const extraGrantSchema = z
  .strictObject({
    scopes: z
      .array(scopeSchema)
      .min(1)
      .max(64)
      .refine(
        (scopes) =>
          new Set(scopes.map((scope) => scope.toLowerCase())).size ===
          scopes.length,
        "A scope twice"
      ),
    requires: scopeListSchema.min(1),
    anyTenant: z
      .strictObject({
        at: openTenantSchema,
        claim: claimNameSchema,
        authorizationParams: authorizationParamsSchema.optional(),
      })
      .optional(),
  })
  .refine(
    ({ scopes, requires }) => requires.every((scope) => scopes.includes(scope)),
    "What a grant requires is among its scopes"
  );

/** A display name, as the catalog will show it. */
const appNameSchema = z.string().min(1).max(64);

/** Exactly what connect asks for: the connector's scopes are among them. */
export const signInScopesSchema = z.array(scopeSchema).min(1).max(64);

/**
 * OAuth 2.0's authorization code grant with PKCE (S256) and refresh
 * tokens, with Grasp's own app at the provider (its credentials are the
 * deployment's, by the provider's name).
 */
const oauth2SignInSchema = z
  .strictObject({
    kind: z.literal("oauth2"),
    name: appNameSchema,
    authorizationEndpoint: plainEndpointTemplateSchema,
    tokenEndpoint: plainEndpointTemplateSchema,
    /** RFC 7009; without one, disconnecting deletes the tokens only. */
    revocationEndpoint: plainEndpointSchema.optional(),
    /**
     * Where an account's owner removes Grasp's access by hand, where the
     * app has one place for it: shown to admins with a revoke connect
     * couldn't make. Without one, it is in the app's own settings.
     */
    revokeByHand: plainEndpointSchema.optional(),
    scopes: signInScopesSchema,
    /** How the scopes are joined: RFC 6749 says a space; some apps a comma. */
    scopeSeparator: z.enum([" ", ","]).default(" "),
    /** Parameters the authorization request adds to connect's own. */
    authorizationParams: authorizationParamsSchema.default({}),
    /** How the client authenticates at the token endpoint (RFC 6749 §2.3.1). */
    clientAuthentication: z
      .enum(["client_secret_post", "client_secret_basic"])
      .default("client_secret_post"),
    /** Whose account a token is for: a lookup's, or the ID token's. */
    account: accountLookupSchema.optional(),
    idToken: idTokenSchema.optional(),
    ownReader: ownReaderSchema.optional(),
    /** The kind of the organization's own tenant, which pins the flow to it. */
    tenant: z.enum(tenantKindNames).optional(),
    /**
     * Tenants of that kind that are no organization's, which no flow is
     * pinned to or held to: neither a pinned flow at one nor a token for
     * one from a flow for any organization connects.
     */
    refusedTenants: z.array(z.string()).min(1).max(16).optional(),
    /** What a consent asks for by tool class; without it, all of `scopes`. */
    rights: rightsSchema.optional(),
    /** A prefix a token answer may put on a scope, stripped as they're compared. */
    scopePrefix: endpointSchema.optional(),
    /**
     * Other names a token answer may give an OpenID scope among its
     * scopes (`openIdScopes`), as a vendor may name `email` by a URI of its
     * own: connect reads them where an answer may leave the scope out.
     */
    scopeAliases: z.record(scopeSchema, scopeListSchema).optional(),
    /** Scopes a renewal must hold, or its connection is asked to reconnect. */
    renewalRequires: scopeListSchema.optional(),
    /** `account`: revoking one token revokes the account's whole grant. */
    grant: z.literal("account").optional(),
    /**
     * Each of the connector's host templates (`{company}.example.com`),
     * and where the token response names its host: a pointer to a host,
     * or to an HTTPS origin. A sign-in whose response names one that
     * doesn't fit its template connects nothing.
     */
    hostsFrom: z.record(z.string().max(253), pointerSchema).optional(),
    /** A suite's extra grants, by name (`extraGrantSchema`). */
    extraGrants: z
      .partialRecord(z.enum(extraGrantNames), extraGrantSchema)
      .optional(),
  })
  .refine(
    ({ scopes, scopeSeparator, extraGrants = {} }) =>
      [
        ...scopes,
        ...Object.values(extraGrants).flatMap((each) => each.scopes),
      ].every((scope) => !scope.includes(scopeSeparator)),
    // Joined, it would be two scopes at the app, and not the ones checked.
    "A scope can't hold the separator it is joined with"
  )
  .refine(
    ({ tenant, extraGrants }) =>
      extraGrants === undefined || tenant !== undefined,
    // An admin's grant of the organization's own: only a suite has one.
    "Only a pinned sign-in has extra grants"
  )
  .refine(
    ({ extraGrants = {} }) =>
      Object.values(extraGrants).every(({ scopes }) =>
        scopes.includes("openid")
      ),
    // Its account is read from the ID token, as the suite's.
    "An extra grant asks for the openid scope"
  )
  .refine(
    ({ extraGrants = {} }) =>
      Object.entries(extraGrants).every(
        ([name, { anyTenant }]) =>
          anyTenant === undefined || name === "directory"
      ),
    // The directory reads another company's people for that company; the
    // documents are only ever the organization's own.
    "Only the directory's grant signs in for any organization"
  )
  .refine(
    ({ tenant, authorizationEndpoint, tokenEndpoint, extraGrants = {} }) =>
      Object.values(extraGrants).every(
        ({ anyTenant }) =>
          anyTenant === undefined ||
          // Refused above, but zod runs every refine: without a tenant
          // there is no kind to test `at` against.
          tenant === undefined ||
          (!tenantKinds[tenant].test(anyTenant.at) &&
            [authorizationEndpoint, tokenEndpoint].every((each) =>
              isEndpoint(withTenant(each, anyTenant.at))
            ))
      ),
    // Never an organization's tenant, which a pinned flow names.
    "A flow for any organization signs in at no organization's tenant, on the same endpoints"
  )
  .refine(
    ({ tenant, refusedTenants }) =>
      refusedTenants === undefined ||
      (tenant !== undefined &&
        refusedTenants.every((each) => tenantKinds[tenant].test(each))),
    // As connect gets a tenant, lowercase: one written otherwise would
    // never match, and refuse nothing.
    "A refused tenant is a tenant of the pinned sign-in's kind"
  )
  .refine(
    ({ idToken, hostsFrom }) =>
      idToken === undefined || hostsFrom === undefined,
    // An ID token's subject is the vendor's, whatever host the response
    // names: only a lookup at the filled host reads the account there.
    "A sign-in with hostsFrom reads its account with a lookup, not an ID token"
  )
  .refine(
    ({ account, idToken }) =>
      (account === undefined) !== (idToken === undefined),
    "An account lookup or an ID token, one of them"
  )
  .refine(
    ({ ownReader, account, idToken }) =>
      ownReader !== "address" ||
      account?.email !== undefined ||
      idToken?.email !== undefined,
    "Its own account is named by its address only where the sign-in reads one"
  )
  .refine(
    ({ idToken }) =>
      idToken?.userinfo === undefined || idToken.email !== undefined,
    // Else there is no address to confirm.
    "A userinfo endpoint confirms an address the ID token names"
  )
  .refine(
    ({ scopes }) =>
      new Set(scopes.map((scope) => scope.toLowerCase())).size ===
      scopes.length,
    // Compared without case, they would be one.
    "A scope twice, in another case"
  )
  .refine(
    ({ idToken, scopes, rights }) =>
      idToken === undefined || (rights?.signIn ?? scopes).includes("openid"),
    // Asked by class, every consent asks for its sign-in.
    "An ID token is asked for with the openid scope, in every consent"
  )
  .refine(
    ({ tenant, idToken }) =>
      tenant === undefined ||
      (idToken !== undefined &&
        (Object.values(idToken.claims ?? {}).some(
          (each) => typeof each === "string" && each.includes(tenantPlaceholder)
        ) ||
          [idToken.issuer]
            .flat()
            .every((each) => each.includes(tenantPlaceholder)))),
    // Else an account of any tenant would do: one issuer without the
    // tenant takes every tenant's tokens.
    "A pinned sign-in checks its tenant in a claim, or in every issuer"
  )
  .refine(
    ({
      tenant,
      authorizationEndpoint,
      tokenEndpoint,
      authorizationParams,
      idToken,
    }) =>
      tenant !== undefined ||
      ![
        authorizationEndpoint,
        tokenEndpoint,
        ...Object.values(authorizationParams),
        ...[idToken?.issuer ?? []].flat(),
        ...Object.values(idToken?.claims ?? {}),
      ].some(
        (each) => typeof each === "string" && each.includes(tenantPlaceholder)
      ),
    "Only a pinned sign-in has a tenant to fill"
  )
  .refine(
    ({ scopes, rights, renewalRequires = [] }) =>
      [
        ...(rights === undefined ? [] : rightsScopes(rights)),
        ...renewalRequires,
      ].every((scope) => scopes.includes(scope)),
    "Its rights and what a renewal requires are among its scopes"
  )
  .refine(
    ({ scopes, rights }) => {
      if (rights === undefined) {
        return true;
      }
      const { signIn, classes, sharedMailbox } = rights;
      const asked = new Set([
        ...signIn,
        ...Object.values(classes).flat(),
        ...(sharedMailbox === undefined
          ? []
          : [...sharedMailbox.read, ...sharedMailbox.reach]),
      ]);
      return scopes.every((scope) => asked.has(scope));
    },
    // Else it is never asked for.
    "Every scope is asked for by its sign-in, a class or a shared mailbox"
  )
  .refine(
    ({ rights, renewalRequires = [] }) =>
      rights === undefined ||
      renewalRequires.every((scope) => rights.signIn.includes(scope)),
    // A class turned off leaves its scopes out of the consent: required at
    // each renewal, connecting again could never give them.
    "With rights, a renewal requires only what its sign-in asks for"
  )
  .refine(
    ({ scopes, scopePrefix, extraGrants = {} }) =>
      scopePrefix === undefined ||
      (scopePrefix.endsWith("/") &&
        [
          ...scopes,
          ...Object.values(extraGrants).flatMap((each) => each.scopes),
        ].every(
          (scope) => !scope.toLowerCase().startsWith(scopePrefix.toLowerCase())
        )),
    // Stripped, it would make one scope another's name.
    "A scope prefix is a URL ending in /, which no scope starts with"
  )
  .refine(
    ({ scopes, scopeAliases = {} }) =>
      Object.keys(scopeAliases).every(
        (scope) => openIdScopes.includes(scope) && scopes.includes(scope)
      ),
    // Connect reads them where an answer may leave a scope out: OpenID's.
    "Only an OpenID scope among its scopes has aliases"
  )
  .refine(
    ({ scopes, scopeAliases = {}, scopePrefix = "", extraGrants = {} }) => {
      // An extra grant reads the suite's aliases too: none may name its
      // scopes either.
      const own = new Set(
        [
          ...scopes,
          ...Object.values(extraGrants).flatMap((each) => each.scopes),
        ].map((scope) => scope.toLowerCase())
      );
      // As connect compares them: without case, and without the prefix.
      const prefix = scopePrefix.toLowerCase();
      const aliases = Object.values(scopeAliases)
        .flat()
        .map((alias) => {
          const key = alias.toLowerCase();
          return prefix !== "" && key.startsWith(prefix)
            ? key.slice(prefix.length)
            : key;
        });
      return (
        aliases.every((alias) => !own.has(alias)) &&
        new Set(aliases).size === aliases.length
      );
    },
    // Else one name would stand for two scopes.
    "A scope's aliases are other names of one of its scopes, each for that one only"
  );

/** Headers that describe a request's body, which is the connector's. */
const bodyHeaders: ReadonlySet<string> = new Set([
  "content-length",
  "content-type",
]);

/**
 * A header a sign-in may put a value in. The egress strips the headers
 * that route a request (`isRoutingHeader`) from what connector code sends
 * and adds the sign-in's after: one of them here would be back on the
 * request.
 */
export const keyHeaderSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,63}$/u)
  .refine(
    (name) => !bodyHeaders.has(name) && !isRoutingHeader(name),
    "Not a header a sign-in may set"
  );

/** Text before a key or token in its header, such as `Bearer `. */
const keyPrefixSchema = z
  .string()
  .regex(/^[!-~]{1,32} ?$/u)
  .optional();

/**
 * An API key the person gives, sent on every request in one header:
 * `authorization` with a `Bearer ` prefix, say, or `x-api-key` alone.
 */
const apiKeySignInSchema = z
  .strictObject({
    kind: z.literal("api_key"),
    name: appNameSchema,
    header: keyHeaderSchema,
    prefix: keyPrefixSchema,
    account: accountLookupSchema,
    ownReader: ownReaderSchema.optional(),
  })
  .refine(
    ({ ownReader, account }) =>
      ownReader !== "address" || account.email !== undefined,
    "Its own account is named by its address only where the sign-in reads one"
  );

/** A login field's name, as its placeholder (`{name}`) names it too. */
const fieldNameSchema = z.string().regex(namePattern);

/** The field `value` stands for, when it is a placeholder (`{name}`). */
export const loginPlaceholderOf = (value: unknown): string | undefined =>
  typeof value === "string" && value.startsWith("{") && value.endsWith("}")
    ? value.slice(1, -1)
    : undefined;

/** A name in a login request's body. */
const bodyNameSchema = z.string().min(1).max(64);

/**
 * A value in a login request's body: a field's placeholder, which is
 * replaced by the whole of what the person gave, or a constant without
 * braces, so nothing is ever spliced into a string.
 */
const bodyTextSchema = z
  .string()
  .max(256)
  .refine(
    (value) =>
      loginPlaceholderOf(value) !== undefined ||
      !(value.includes("{") || value.includes("}")),
    "A field's whole placeholder ({name}), or text without braces"
  );

/** The fields a sign-in asks for, by name. */
const fieldNamesSchema = z
  .array(fieldNameSchema)
  .min(1)
  .max(8)
  .refine((names) => new Set(names).size === names.length, "A field twice");

/** A cookie's name (RFC 6265 §4.1.1, a token of RFC 7230). */
const cookieNameSchema = z.string().regex(/^[!#$%&'*+.^`|~\w-]{1,64}$/u);

/**
 * A sign-in with a call: the fields the person gives (a user name and a
 * password, say), sent in one POST, as JSON or a form, to an endpoint on
 * one of the hosts the credential goes to, whose answer holds the session
 * the connection's calls carry: a token at a pointer, sent in a header, or
 * a cookie, sent as that cookie alone. Connect makes the call and holds
 * the fields and the session; a connector's code sees neither.
 */
const loginSignInSchema = z
  .strictObject({
    kind: z.literal("login"),
    name: appNameSchema,
    fields: fieldNamesSchema,
    /** The field that names the account, which is shown; every other is secret. */
    account: fieldNameSchema,
    request: z
      .strictObject({
        /** On a host template too, filled as the connection's calls are. */
        url: z
          .string()
          .max(512)
          .refine(
            (value) => isEndpoint(value, true) && isOriginAndPath(value),
            "Not an HTTPS endpoint on a DNS name or a host template, without a query string or fragment"
          ),
        json: z
          .record(
            bodyNameSchema,
            z.union([bodyTextSchema, z.number(), z.boolean(), z.null()])
          )
          .optional(),
        form: z.record(bodyNameSchema, bodyTextSchema).optional(),
      })
      .refine(
        ({ json, form }) => (json === undefined) !== (form === undefined),
        "A body as JSON or as a form, one of them"
      ),
    token: z.union([
      z.strictObject({
        /** Where the answer's JSON holds it. */
        from: pointerSchema,
        header: keyHeaderSchema,
        prefix: keyPrefixSchema,
      }),
      z.strictObject({ cookie: cookieNameSchema }),
    ]),
    /** Where the answer's JSON says, in seconds, how long the session lasts. */
    expiresIn: pointerSchema.optional(),
  })
  .refine(
    ({ fields, account }) => fields.includes(account),
    "The account is one of the fields"
  )
  .refine(({ fields, request }) => {
    const used = Object.values(request.json ?? request.form ?? {}).flatMap(
      (value) => loginPlaceholderOf(value) ?? []
    );
    return (
      used.every((name) => fields.includes(name)) &&
      fields.every((name) => used.includes(name))
    );
  }, "The login request sends each field, and nothing it doesn't declare");

/** Each placeholder (`{name}`) in a text. */
const placeholders = /\{(?<name>[^{}]*)\}/gu;

/** The fields named by the placeholders in `template`. */
const fieldsIn = (template: string): string[] =>
  [...template.matchAll(placeholders)].map(({ groups }) => groups?.name ?? "");

/**
 * What one header of a fields sign-in holds: a field's one placeholder or
 * a constant, never both; or text with fields in it, in base64
 * (HTTP's Basic is `{user}:{password}` after `Basic `), where nothing a
 * person gives can end the header or start another.
 */
const signInHeaderSchema = z.union([
  z
    .string()
    .max(256)
    .regex(
      /^(?:\{[^{}]*\}|[!-z|~](?:[ -z|~]*[!-z|~])?)$/u,
      "A field's whole placeholder ({name}), or printable ASCII without braces or a space at either end"
    ),
  z.strictObject({
    prefix: keyPrefixSchema,
    base64: z
      .string()
      .min(1)
      .max(256)
      .refine(
        (value) => !/[{}]/u.test(value.replaceAll(placeholders, "")),
        "A brace stands only around a field's name"
      ),
  }),
]);
type SignInHeader = z.output<typeof signInHeaderSchema>;

/** The fields one header of a fields sign-in holds. */
const headerFields = (header: SignInHeader): string[] =>
  fieldsIn(typeof header === "string" ? header : header.base64);

/** Most headers a fields sign-in may put on a request. */
const maxSignInHeaders = 16;

/**
 * A sign-in with several fields the person gives (a key and its secret,
 * say), which go on every request in the headers the record names, with
 * any constant the vendor asks for beside them. `check` is the one GET
 * connect makes to learn whether the vendor takes them: its answer holds
 * text or a number at `holds` only for someone signed in. The account is
 * the field that names it, so its connections are the company's alone.
 */
const fieldsSignInSchema = z
  .strictObject({
    kind: z.literal("fields"),
    name: appNameSchema,
    fields: fieldNamesSchema,
    /** The field that names the account, which is shown; every other is secret. */
    account: fieldNameSchema,
    headers: z
      .record(keyHeaderSchema, signInHeaderSchema)
      .refine(
        (headers) => Object.keys(headers).length <= maxSignInHeaders,
        `At most ${maxSignInHeaders} headers`
      ),
    check: z.strictObject({
      /** On a host template too, filled as the connection's calls are. */
      url: accountLookupSchema.shape.url,
      holds: pointerSchema,
    }),
  })
  .refine(
    ({ fields, account }) => fields.includes(account) && fields.length > 1,
    "The account is one of the fields, and another is secret"
  )
  .refine(({ fields, headers }) => {
    const used = Object.values(headers).flatMap(headerFields);
    return (
      used.every((name) => fields.includes(name)) &&
      fields.every((name) => used.includes(name))
    );
  }, "The headers hold each field, and nothing the sign-in doesn't declare");

/**
 * Text that goes into a header, and names an account, as it was typed:
 * visible ASCII with spaces only inside it. A header's value loses the
 * spaces around it on its way, so one account could be typed as two; a
 * line break can't be sent at all.
 */
const headerText = /^[!-~](?:[ -~]*[!-~])?$/u;

/** Whether `fields` are the ones the sign-in asks for, each by name, and no other. */
export const areItsFields = (
  { fields: names }: { readonly fields: readonly string[] },
  fields: Readonly<Record<string, string>>
): boolean =>
  Object.keys(fields).length === names.length &&
  names.every((name) => Object.hasOwn(fields, name));

/**
 * Whether each of `fields` can go where a fields sign-in puts it: one that
 * is a header as it is, and the one that names the account, only as text a
 * header carries unchanged. One only ever sent in base64 may be any text.
 */
export const fieldsFit = (
  { headers, account }: FieldsSignIn,
  fields: Readonly<Record<string, string>>
): boolean =>
  [
    account,
    ...Object.values(headers).flatMap((header) =>
      typeof header === "string" ? fieldsIn(header) : []
    ),
  ].every((name) => headerText.test(fields[name] ?? ""));

/**
 * The headers a fields sign-in's requests carry, each field's placeholder
 * replaced by what the person gave, and every text among them an answer
 * may not echo: each secret field, as given and as a header carries it,
 * with its prefix and without.
 */
export const signInHeaders = (
  { headers, account }: FieldsSignIn,
  fields: Readonly<Record<string, string>>
): { headers: Record<string, string>; secrets: string[] } => {
  const filled = (template: string): string =>
    template.replaceAll(
      placeholders,
      (_placeholder, name: string) => fields[name] ?? ""
    );
  const entries = Object.entries(headers).map(([name, header]) => ({
    name,
    prefix: typeof header === "string" ? "" : (header.prefix ?? ""),
    value:
      typeof header === "string"
        ? filled(header)
        : toBase64(new TextEncoder().encode(filled(header.base64))),
    secret: headerFields(header).some((field) => field !== account),
  }));
  return {
    headers: Object.fromEntries(
      entries.map(({ name, prefix, value }) => [name, `${prefix}${value}`])
    ),
    secrets: [
      ...entries.flatMap(({ prefix, value, secret }) =>
        secret ? [`${prefix}${value}`, value] : []
      ),
      ...Object.entries(fields).flatMap(([name, value]) =>
        name === account ? [] : [value]
      ),
    ],
  };
};

/** The host an endpoint names, once it is one (`isEndpoint`). */
export const endpointHost = (value: string): string | undefined =>
  urlOf(value)?.hostname;

/**
 * Whether `url` is at the vendor whose sign-in is at `issuer`: on the
 * issuer's own host or a name under it (`api.vendor.com` for
 * `vendor.com`), which only whoever holds the issuer's name can serve.
 */
export const atIssuersHost = (url: string, issuer: string): boolean => {
  const host = endpointHost(url);
  const issuerHost = endpointHost(issuer);
  return (
    host !== undefined &&
    issuerHost !== undefined &&
    (host === issuerHost || host.endsWith(`.${issuerHost}`))
  );
};

/** An app's provider record: how a person signs in to it. */
export const signInSchema = z.discriminatedUnion("kind", [
  oauth2SignInSchema,
  apiKeySignInSchema,
  loginSignInSchema,
  fieldsSignInSchema,
]);
export type FieldsSignIn = z.output<typeof fieldsSignInSchema>;
export type LoginSignIn = z.output<typeof loginSignInSchema>;
export type SignIn = z.output<typeof signInSchema>;
export type SignInInput = z.input<typeof signInSchema>;
