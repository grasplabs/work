import {
  connectionCallbackPath,
  connectionErrors,
  connectorClientMetadataPath,
} from "@grasp-os/shared/connect";
import { isRecord } from "@grasp-os/shared/json";
import { isPrivateHost } from "@grasp-os/shared/private-hosts";
import { z } from "zod";

import { modernRequest } from "./mcp.ts";
import { readCapped } from "./oauth-client.ts";

// How connect learns to sign in to an MCP server an admin adds by its URL
// (MCP 2026-07-28, basic/authorization), and registers itself there. All
// of it is read from servers connect doesn't trust (threat model on
// GRA-1375), so each answer is capped, read field by field, and refused
// unless it is exactly what the specification says:
// - the server's protected-resource metadata (RFC 9728) sits on the
//   server's own origin and names the server's own URL as its resource;
// - the authorization server's metadata (RFC 8414, or OpenID Connect's)
//   names the issuer the resource named, exactly, offers PKCE with S256,
//   and has HTTPS endpoints;
// - no request follows a redirect, and none carries anything secret but
//   a registration's client secret, which only goes to its issuer.
// Any refusal is `connection.sign_in_unsupported`: nothing is stored.

/** How long each request of the discovery may take. */
const discoveryTimeoutMs = 10_000;

/** What connect learned of a server's sign-in, all checked. */
export interface SignIn {
  /** The server's URL, as its protected-resource metadata names it. */
  resource: string;
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  revocationEndpoint: string | undefined;
  registrationEndpoint: string | undefined;
  /** The scopes to ask for, space-separated; null where none are named. */
  scopes: string | null;
  /** Whether the issuer puts `iss` on its answers (RFC 9207). */
  issParameter: boolean;
  /** Whether the issuer takes a client metadata document as a client ID. */
  metadataDocuments: boolean;
  /** How clients may authenticate at its token endpoint. */
  authMethods: readonly string[];
}

const unsupported = (): Error =>
  connectionErrors.create("connection.sign_in_unsupported");

const httpsUrlSchema = z.url({ protocol: /^https$/u });

/** A JSON object from `response`, read up to its cap, or undefined. */
const jsonOf = async (
  response: Response
): Promise<Record<string, unknown> | undefined> => {
  try {
    const value: unknown = JSON.parse(await readCapped(response));
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
};

/** GETs a metadata document; undefined unless it answers 200 with JSON. */
const metadata = async (
  url: string
): Promise<Record<string, unknown> | undefined> => {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(discoveryTimeoutMs),
    });
  } catch {
    return undefined;
  }
  if (response.status !== 200) {
    await response.body?.cancel();
    return undefined;
  }
  return await jsonOf(response);
};

/** RFC 9110's token, and the whitespace between a challenge's parts. */
const tokenPattern = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+/u;
const spacePattern = /^[ \t]*/u;

/** A token68 (RFC 9110 §11.2), the whole of a challenge that has one. */
const token68Pattern = /^[A-Za-z0-9\-._~+/]+=*(?=[ \t]*(?:,|$))/u;

/**
 * The parameters of the `Bearer` challenge in a WWW-Authenticate value,
 * by RFC 9110's grammar (§11.6.1): `challenge = auth-scheme [ 1*SP (
 * token68 / #auth-param ) ]`, each param `token BWS "=" BWS ( token /
 * quoted-string )`, challenges and params separated by commas. Names in
 * lower case; undefined when the value doesn't parse or has no Bearer.
 */
export const bearerChallenge = (
  header: string
): Record<string, string> | undefined => {
  let rest = header;
  const skip = (pattern: RegExp): string => {
    const found = pattern.exec(rest)?.[0] ?? "";
    rest = rest.slice(found.length);
    return found;
  };
  const challenges: { scheme: string; params: Record<string, string> }[] = [];
  while (rest.length > 0) {
    skip(/^[ \t,]*/u);
    if (rest.length === 0) {
      break;
    }
    const scheme = skip(tokenPattern);
    if (scheme === "") {
      return undefined;
    }
    const params: Record<string, string> = {};
    challenges.push({ scheme: scheme.toLowerCase(), params });
    // A challenge whose one value is a token68 (RFC 9110 §11.3) has no params.
    skip(spacePattern);
    if (skip(token68Pattern) !== "") {
      continue;
    }
    for (;;) {
      skip(spacePattern);
      // A name followed by "=" is a param; anything else ends the challenge.
      const save = rest;
      const name = skip(tokenPattern);
      skip(spacePattern);
      if (name === "" || !rest.startsWith("=")) {
        rest = save;
        break;
      }
      rest = rest.slice(1);
      skip(spacePattern);
      let value: string;
      if (rest.startsWith('"')) {
        const quoted = /^"(?<inner>(?:[^"\\]|\\.)*)"/u.exec(rest);
        if (quoted === null) {
          return undefined;
        }
        rest = rest.slice(quoted[0].length);
        value = (quoted.groups?.inner ?? "").replaceAll(
          /\\(?<escaped>.)/gu,
          "$<escaped>"
        );
      } else {
        value = skip(tokenPattern);
      }
      params[name.toLowerCase()] = value;
      skip(spacePattern);
      if (!rest.startsWith(",")) {
        break;
      }
      rest = rest.slice(1);
    }
  }
  return challenges.find(({ scheme }) => scheme === "bearer")?.params;
};

/**
 * Asks the server for its tools without a token, as MCP's discovery
 * starts: a server that signs in answers 401 with its challenge. The
 * request is the one connect sends a server it is signed in to, but for
 * the token: a strict server refuses one that lacks what the
 * specification requires, before it says how to sign in.
 */
const challengeOf = async (
  server: URL
): Promise<Record<string, string> | undefined> => {
  let response: Response;
  try {
    response = await fetch(
      modernRequest(
        server.href,
        { id: 1, method: "tools/list", params: {} },
        AbortSignal.timeout(discoveryTimeoutMs)
      )
    );
  } catch {
    throw unsupported();
  }
  await response.body?.cancel();
  if (response.status !== 401) {
    throw unsupported();
  }
  return bearerChallenge(response.headers.get("www-authenticate") ?? "") ?? {};
};

// Where a host an admin names, or a server's metadata names, leads. The
// threats, and how each is met:
// - Reaching inside a network (SSRF) by an address: a host that is an IP
//   address, in any spelling the URL parser reads, is refused outright
//   (`isPublicName`).
// - Reaching inside by a name: the name is looked up, and refused if any
//   address it has is outside the public internet (`isPrivateAddress`, by
//   the rules links and outbound webhooks go by), or if it has none. An
//   IPv6 address counts as much as an IPv4 one; a failed IPv6 lookup beside
//   a good IPv4 one counts as no IPv6 addresses.
// - A resolver that can't answer (it fails, times out, or answers
//   SERVFAIL or something unreadable): the name isn't known to be public,
//   so it is refused.
// - A name rebound between the lookup and the request, or split-horizon
//   DNS answering one resolver a public address and another a private one:
//   a lookup of ours can't stop either. What keeps every request on the
//   public internet is the network it goes out through, never this check:
//   on Cloudflare the platform's egress, which doesn't route a Worker's
//   subrequests to private, loopback or metadata addresses; on-prem,
//   connect's own outbound network (its `globalOutbound`), which allows
//   only `public` (scripts/workerd-connect-networks.ts). This lookup is
//   feedback when a server is added, so a name that leads inside is
//   refused then rather than failing on every call.

/** Where connect asks DNS: Cloudflare's resolver, over HTTPS. */
export const dnsResolver = "https://cloudflare-dns.com/dns-query";

/** How long one DNS lookup may take. */
const dnsTimeoutMs = 5000;

/** DNS record types: an IPv4 and an IPv6 address. */
const addressTypes = { A: 1, AAAA: 28 } as const;

/**
 * Whether resolved address `address` (an IPv4 or IPv6 address, as DNS
 * answers it) is outside the public internet, by the rules links and
 * webhooks go by (`isPrivateHost`). One that can't be read counts as
 * private.
 */
const isPrivateAddress = (address: string): boolean => {
  const host = address.includes(":") ? `[${address}]` : address;
  let hostname: string;
  try {
    ({ hostname } = new URL(`https://${host}/`));
  } catch {
    return true;
  }
  const literal =
    hostname.startsWith("[") || /^\d{1,3}(?:\.\d{1,3}){3}$/u.test(hostname);
  return !literal || isPrivateHost(hostname);
};

/**
 * The addresses DNS answers for `host` of `type` (none for a name that
 * doesn't exist), or undefined when the resolver couldn't answer: it
 * failed, timed out, or answered something else (SERVFAIL, bad JSON).
 */
const addressesOf = async (
  host: string,
  type: keyof typeof addressTypes
): Promise<string[] | undefined> => {
  let response: Response;
  try {
    response = await fetch(
      `${dnsResolver}?name=${encodeURIComponent(host)}&type=${type}`,
      {
        headers: { accept: "application/dns-json" },
        redirect: "manual",
        signal: AbortSignal.timeout(dnsTimeoutMs),
      }
    );
  } catch {
    return undefined;
  }
  if (!response.ok) {
    await response.body?.cancel();
    return undefined;
  }
  let answer: unknown;
  try {
    answer = await response.json();
  } catch {
    return undefined;
  }
  if (typeof answer !== "object" || answer === null) {
    return undefined;
  }
  const status: unknown = Reflect.get(answer, "Status");
  const records: unknown = Reflect.get(answer, "Answer");
  // 0 is an answer (NOERROR), 3 a name that doesn't exist (NXDOMAIN).
  if (status === 3) {
    return [];
  }
  if (status !== 0) {
    return undefined;
  }
  if (records === undefined) {
    return [];
  }
  if (!Array.isArray(records)) {
    return undefined;
  }
  return records.flatMap((record: unknown) => {
    if (typeof record !== "object" || record === null) {
      return [];
    }
    const recordType: unknown = Reflect.get(record, "type");
    const data: unknown = Reflect.get(record, "data");
    return recordType === addressTypes[type] && typeof data === "string"
      ? [data]
      : [];
  });
};

/**
 * Whether `host` leads only to public internet addresses, as DNS answers
 * now: not if any of its addresses is outside it, if it has none, or if
 * the resolver couldn't answer for its IPv4 addresses. A failed IPv6
 * lookup beside a good IPv4 one counts as none.
 */
const resolvesPublic = async (host: string): Promise<boolean> => {
  const [v4, v6] = await Promise.all([
    addressesOf(host, "A"),
    addressesOf(host, "AAAA"),
  ]);
  if (v4 === undefined) {
    return false;
  }
  const addresses = [...v4, ...(v6 ?? [])];
  return (
    addresses.length > 0 &&
    !addresses.some((address) => isPrivateAddress(address))
  );
};

/**
 * Whether `url`'s host is a name, not an address, that resolves to public
 * addresses only: what connect asks of every host a server's metadata
 * sends it or the person to, as of the server's own (mcp-connectors.ts).
 * The URL parser writes IPv4 in any spelling as dotted decimal, and IPv6
 * in brackets.
 */
export const isPublicName = async (url: URL): Promise<boolean> =>
  !/^[\d.]+$/u.test(url.hostname) &&
  !url.hostname.startsWith("[") &&
  (await resolvesPublic(url.hostname));

/** Where the protected-resource metadata of `server` may be (RFC 9728 §3). */
const resourceMetadataUrls = (server: URL): string[] => {
  const path = server.pathname === "/" ? "" : server.pathname;
  return [
    ...(path === ""
      ? []
      : [`${server.origin}/.well-known/oauth-protected-resource${path}`]),
    `${server.origin}/.well-known/oauth-protected-resource`,
  ];
};

/** Where the metadata of `issuer` may be (RFC 8414 §3, OpenID Connect). */
const issuerMetadataUrls = (issuer: URL): string[] => {
  const path = issuer.pathname === "/" ? "" : issuer.pathname;
  return path === ""
    ? [
        `${issuer.origin}/.well-known/oauth-authorization-server`,
        `${issuer.origin}/.well-known/openid-configuration`,
      ]
    : [
        `${issuer.origin}/.well-known/oauth-authorization-server${path}`,
        `${issuer.origin}/.well-known/openid-configuration${path}`,
        `${issuer.origin}${path}/.well-known/openid-configuration`,
      ];
};

const resourceMetadataSchema = z.object({
  resource: z.string(),
  authorization_servers: z.array(httpsUrlSchema).min(1),
  scopes_supported: z.array(z.string().regex(/^[\u0021-\u007E]+$/u)).optional(),
});

const issuerMetadataSchema = z.object({
  issuer: z.string(),
  authorization_endpoint: httpsUrlSchema,
  token_endpoint: httpsUrlSchema,
  revocation_endpoint: httpsUrlSchema.optional(),
  registration_endpoint: httpsUrlSchema.optional(),
  code_challenge_methods_supported: z.array(z.string()),
  token_endpoint_auth_methods_supported: z.array(z.string()).optional(),
  authorization_response_iss_parameter_supported: z.boolean().optional(),
  client_id_metadata_document_supported: z.boolean().optional(),
});

/** The first of `urls` that answers metadata `schema` reads. */
const firstOf = async <T>(
  urls: readonly string[],
  schema: z.ZodType<T>
): Promise<T | undefined> => {
  for (const url of urls) {
    // oxlint-disable-next-line no-await-in-loop -- in the specification's order
    const found = schema.safeParse(await metadata(url));
    if (found.success) {
      return found.data;
    }
  }
  return undefined;
};

/**
 * The protected-resource metadata of `server`: where its challenge
 * named it, which must be on the server's own origin (it is fetched with
 * nothing secret, but it decides where the person signs in), else where
 * RFC 9728 puts it. Its `resource` must be the server's URL exactly.
 */
const resourceOf = async (
  server: URL,
  named: string | undefined
): Promise<z.infer<typeof resourceMetadataSchema>> => {
  const pointed = named === undefined ? undefined : URL.parse(named);
  if (
    pointed !== undefined &&
    (pointed === null || pointed.origin !== server.origin)
  ) {
    throw unsupported();
  }
  const resource = await firstOf(
    pointed === undefined ? resourceMetadataUrls(server) : [pointed.href],
    resourceMetadataSchema
  );
  if (
    resource === undefined ||
    URL.parse(resource.resource)?.href !== server.href
  ) {
    throw unsupported();
  }
  return resource;
};

/**
 * How `server` signs in, as its metadata says, checked as above. Throws
 * `connection.sign_in_unsupported` for anything else.
 */
export const discoverSignIn = async (server: URL): Promise<SignIn> => {
  const challenge = await challengeOf(server);
  const resource = await resourceOf(server, challenge?.resource_metadata);
  const [issuer] = resource.authorization_servers;
  const issuerUrl = issuer === undefined ? null : URL.parse(issuer);
  const found =
    issuer === undefined ||
    issuerUrl === null ||
    !(await isPublicName(issuerUrl))
      ? undefined
      : await firstOf(issuerMetadataUrls(issuerUrl), issuerMetadataSchema);
  if (
    issuer === undefined ||
    found === undefined ||
    found.issuer !== issuer ||
    !found.code_challenge_methods_supported.includes("S256")
  ) {
    throw unsupported();
  }
  const endpoints = [
    found.authorization_endpoint,
    found.token_endpoint,
    found.revocation_endpoint,
    found.registration_endpoint,
  ].flatMap((each) => (each === undefined ? [] : [new URL(each)]));
  const reaches = await Promise.all(endpoints.map(isPublicName));
  if (reaches.includes(false)) {
    throw unsupported();
  }
  const scopes =
    challenge?.scope ?? resource.scopes_supported?.join(" ") ?? null;
  return {
    resource: resource.resource,
    issuer,
    authorizationEndpoint: found.authorization_endpoint,
    tokenEndpoint: found.token_endpoint,
    revocationEndpoint: found.revocation_endpoint,
    registrationEndpoint: found.registration_endpoint,
    scopes: scopes === "" ? null : scopes,
    issParameter: found.authorization_response_iss_parameter_supported === true,
    metadataDocuments: found.client_id_metadata_document_supported === true,
    // RFC 8414's default when it says nothing.
    authMethods: found.token_endpoint_auth_methods_supported ?? [
      "client_secret_basic",
    ],
  };
};

/** How connect authenticates at a token endpoint. */
export type ClientAuthentication =
  | "none"
  | "client_secret_post"
  | "client_secret_basic";

/**
 * The client connect signs in to a server's issuer as: `grasp` is Grasp's
 * own app, whose secret is the deployment's (connector-providers.ts
 * `graspClientOf`), never kept with it.
 */
export interface Client {
  registration: "dynamic" | "metadata_document" | "preregistered" | "grasp";
  id: string;
  /** Only for a confidential client; seal it before keeping it. */
  secret: string | undefined;
  authentication: ClientAuthentication;
}

/**
 * The vendor's sign-in as a built-in that signs in with Grasp's app names
 * it (`McpManifest["oauth"]`): the only issuer and endpoints Grasp's
 * client is used at.
 */
export interface PinnedSignIn {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  revocationEndpoint?: string | undefined;
}

/**
 * Whether `signIn`, learned from a server or kept in its row, is exactly
 * the one `pinned` names, revocation endpoint included: none where it
 * names none.
 */
export const isPinned = (
  signIn: {
    issuer: string | null;
    authorizationEndpoint: string | null;
    tokenEndpoint: string | null;
    revocationEndpoint: string | null | undefined;
  },
  pinned: PinnedSignIn
): boolean =>
  signIn.issuer === pinned.issuer &&
  signIn.authorizationEndpoint === pinned.authorizationEndpoint &&
  signIn.tokenEndpoint === pinned.tokenEndpoint &&
  (signIn.revocationEndpoint ?? undefined) === pinned.revocationEndpoint;

/**
 * A client connect was given rather than registered: one an admin
 * entered, its secret if it has one, or Grasp's own app, by its ID alone,
 * used only at the sign-in its built-in pins.
 */
export type GivenClient =
  | { registration: "preregistered"; id: string; secret?: string | undefined }
  | { registration: "grasp"; id: string; pinned: PinnedSignIn };

/** The client an admin `entered`, if they entered one, as given. */
export const enteredClient = (
  entered: { id: string; secret?: string | undefined } | undefined
): GivenClient | undefined =>
  entered === undefined
    ? undefined
    : { registration: "preregistered", ...entered };

const registrationAnswerSchema = z.object({
  client_id: z.string().min(1).max(512),
  client_secret: z.string().min(1).max(4096).optional(),
  token_endpoint_auth_method: z
    .enum(["none", "client_secret_post", "client_secret_basic"])
    .optional(),
});

/**
 * How a client with a secret authenticates at `signIn`'s issuer: HTTP
 * Basic where it takes it, else in the form; undefined if neither.
 */
const secretAuthentication = (
  signIn: Pick<SignIn, "authMethods">
): ClientAuthentication | undefined => {
  if (signIn.authMethods.includes("client_secret_basic")) {
    return "client_secret_basic";
  }
  return signIn.authMethods.includes("client_secret_post")
    ? "client_secret_post"
    : undefined;
};

/**
 * Registers connect at `signIn`'s issuer (RFC 7591), as a public client
 * where it takes one, for the deployment at `origin`.
 */
const registerDynamically = async (
  signIn: SignIn & { registrationEndpoint: string },
  origin: string
): Promise<Client> => {
  const asked: ClientAuthentication | undefined = signIn.authMethods.includes(
    "none"
  )
    ? "none"
    : secretAuthentication(signIn);
  if (asked === undefined) {
    throw unsupported();
  }
  let response: Response;
  try {
    response = await fetch(signIn.registrationEndpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({
        client_name: "Grasp",
        redirect_uris: [new URL(connectionCallbackPath, origin).href],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: asked,
        application_type: "web",
      }),
      redirect: "manual",
      signal: AbortSignal.timeout(discoveryTimeoutMs),
    });
  } catch {
    throw unsupported();
  }
  const answer = registrationAnswerSchema.safeParse(
    response.status === 200 || response.status === 201
      ? await jsonOf(response)
      : await response.body?.cancel()
  );
  if (!answer.success) {
    throw unsupported();
  }
  const authentication = answer.data.token_endpoint_auth_method ?? asked;
  const secret = answer.data.client_secret;
  if (authentication !== "none" && secret === undefined) {
    throw unsupported();
  }
  return {
    registration: "dynamic",
    id: answer.data.client_id,
    secret: authentication === "none" ? undefined : secret,
    authentication,
  };
};

/**
 * The client connect signs in to `signIn`'s issuer as: the one it was
 * `given`, an admin's or Grasp's app, which always has a secret, kept
 * elsewhere; else one it registers there, where the issuer takes that;
 * else the deployment's client metadata document, where it takes those.
 * Registering comes before a document, though 2026-07-28 prefers
 * documents: an issuer must fetch a document from the deployment, which
 * on-prem can't promise. Throws `connection.client_required` when the
 * issuer takes neither and the admin entered none.
 */
export const clientFor = async (
  signIn: SignIn,
  origin: string,
  given: GivenClient | undefined
): Promise<Client> => {
  if (given !== undefined) {
    // Grasp's app only at the vendor's own sign-in: a server naming
    // another issuer or endpoint gets nothing, Grasp's secret least.
    if (given.registration === "grasp" && !isPinned(signIn, given.pinned)) {
      throw unsupported();
    }
    const secret =
      given.registration === "preregistered" ? given.secret : undefined;
    const authentication =
      given.registration === "preregistered" && secret === undefined
        ? "none"
        : secretAuthentication(signIn);
    if (authentication === undefined) {
      throw unsupported();
    }
    return {
      registration: given.registration,
      id: given.id,
      secret,
      authentication,
    };
  }
  const { registrationEndpoint } = signIn;
  if (registrationEndpoint !== undefined) {
    return await registerDynamically(
      { ...signIn, registrationEndpoint },
      origin
    );
  }
  if (signIn.metadataDocuments && signIn.authMethods.includes("none")) {
    return {
      registration: "metadata_document",
      id: new URL(connectorClientMetadataPath, origin).href,
      secret: undefined,
      authentication: "none",
    };
  }
  throw connectionErrors.create("connection.client_required");
};
