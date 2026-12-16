import {
  connectionCallbackPath,
  connectionErrors,
  connectorClientMetadataPath,
  connectorTitleSchema,
} from "@grasp-os/shared/connect";
import type { ServerCheck } from "@grasp-os/shared/connect";
import { isRecord } from "@grasp-os/shared/json";
import { isPrivateHost } from "@grasp-os/shared/private-hosts";
import { parse } from "tldts";
import { z } from "zod";

import { modernMcpServer, modernRequest, readResponse } from "./mcp.ts";
import type { ServerInfo } from "./mcp.ts";
import { readCapped } from "./oauth-client.ts";

// How connect learns to sign in to an MCP server an admin adds by its URL
// (MCP 2026-07-28, basic/authorization), and registers itself there. All
// of it is read from servers connect doesn't trust (threat model on
// GRA-1375), so each answer is capped, read field by field, and refused
// unless it is exactly what the specification says:
// - the server's protected-resource metadata (RFC 9728) sits on the
//   server's own origin and names as its resource the server's own URL, or
//   a parent of it that the origin's own document names too (below);
// - the authorization server's metadata (RFC 8414, or OpenID Connect's)
//   names the issuer the resource named, exactly, offers PKCE with S256,
//   and has HTTPS endpoints;
// - no request follows a redirect, and none carries anything secret but
//   a registration's client secret, which only goes to its issuer.
// Any refusal is `connection.sign_in_unsupported`: nothing is stored.
//
// RFC 9728 (§3.3) takes only the server's own URL as its resource. Many
// servers at `https://host/mcp` name `https://host`, which MCP's own SDKs
// take, so connect takes a parent too, where the document at the origin's
// `/.well-known/oauth-protected-resource` names it. Tokens are then asked
// for that parent (RFC 8707), since it is the one the issuer knows, and are
// still sent to the server's own URL alone. What a server could gain by
// naming more than itself, and what stops it:
// - A token for somewhere else, to use there: another origin, scheme or
//   port, a path beside the server's or below it, and one that only starts
//   with the same letters are refused, as is any URL with credentials, a
//   query or a fragment (`resourceKind`).
// - On a host that serves many companies' servers, each at its own path,
//   one company's server names the whole host, so that a person's token
//   for it works at its neighbours'. Such a server may well answer for its
//   own path's metadata (`/.well-known/oauth-protected-resource/acme/mcp`),
//   and for any other address it points to. So a parent such a document
//   names is only a reason to read the origin's own, at exactly that path:
//   it must name the same parent, and the sign-in is taken from it alone
//   (`resourceOf`). A neighbour's own URL is a path beside it: refused.
// - One spelling read two ways: `https://host/globex/%2e%2e/acme/mcp` is
//   the server's URL to the parser and perhaps a neighbour's to its issuer.
//   Only a resource already spelled as the parser writes it is taken, with
//   no encoded dot or slash in its path, so what is compared is what is
//   sent.
// - A server guessed at from a website (`firstSignIn`) must name its exact
//   address: naming a parent says nothing of which path has the server, or
//   whether one has it at all.
// - Accepted: where the origin's own document says all of it is one
//   resource, a token given for one server there may work at the others,
//   with the scopes that server's challenge asks for. Whoever runs the
//   origin decided that, and connect can't tell whether several companies
//   share it: the admin who adds the server trusts the whole host. The same
//   holds wherever an issuer ignores `resource`, whatever is named.
//
// The same discovery also tells an admin what adding a server needs before
// they add it (`checkServer`). What that could be abused for, and what
// stops it:
// - Someone who may not add a connector makes connect call an address: only
//   an admin may ask, checked in core and again in connect
//   (mcp-connectors.ts `checkServer`), before anything goes out.
// - An address inside the platform's or a company's network: the check's
//   address passes what adding it would (https alone, a name and no IP
//   address, only public DNS answers), and what its metadata names is held
//   to the same here. A server inside the company's network is never
//   asked: nothing goes out over that route before it is added.
// - A redirect leads the check elsewhere: none is followed, and one at the
//   server's address is no MCP server there.
// - A huge or slow answer: each is read up to its cap, and everything the
//   check asks of the server and its sign-in shares one deadline. What
//   can't be an MCP server's answer by its status is never read.
// - Connect as a probe of the internet: the caller learns no status, body
//   or header, only one of `ServerCheck`'s words for what it found. The
//   check asks nothing adding the server wouldn't, but for what the server
//   calls itself, at the same address. Each check, and each one refused,
//   is in the audit log with who asked and the host.
// - A server that names a sign-in of someone else's choosing, to collect
//   the client an admin registered: the check names the host of the token
//   endpoint, where a client goes, and the page shows it first. A server
//   that names another one once the admin trusted that: the host they saw
//   comes with the client, and adding sends and keeps nothing unless the
//   sign-in discovered then is still there (mcp-connectors.ts
//   `signInWith`). A revocation endpoint gets the client too, with a
//   person's token: one on another host than they saw is not kept.
// - A server that names a trusted host for the client and a page of its own
//   for people to sign in at, to collect their passwords: the host of the
//   authorization endpoint is told, shown where it is another, and held to
//   the same way. No URL the metadata names may hold credentials, which
//   would put another host's name before the real one.
// - Accepted: hosts are what is compared, so another path on the same
//   host counts as the same sign-in service. Whoever runs the host
//   answers for all of it, and a host is what an admin can judge.
// - A name that is hostile text: it is kept only if it could be a
//   connector's title (one line of at most 80 characters that all show),
//   nothing else the server says is passed on, and the page shows it as
//   text, in a field the admin corrects.

/** How long each request of the discovery may take, or a whole check. */
const discoveryTimeoutMs = 10_000;

/**
 * What ends a request of the discovery: each gets its own time when a
 * server is added, and a check's share one (`serverCheck`).
 */
type Deadline = () => AbortSignal;

const ownTime: Deadline = () => AbortSignal.timeout(discoveryTimeoutMs);

/** What connect learned of a server's sign-in, all checked. */
export interface SignIn {
  /**
   * The server's URL or a parent of it (`resourceKind`), as its
   * protected-resource metadata names it: what tokens are asked for.
   */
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

/**
 * Whether `url` names nothing but a place: no credentials, which `fetch`
 * refuses and a browser shows before the host, so one host can pass for
 * another, and no fragment, which no endpoint has (RFC 6749 §3.1, §3.2).
 */
const isPlainUrl = (url: URL): boolean =>
  url.username === "" && url.password === "" && !url.href.includes("#");

const httpsUrlSchema = z.url({ protocol: /^https$/u }).refine((value) => {
  const url = URL.parse(value);
  return url !== null && isPlainUrl(url);
});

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
  url: string,
  deadline: Deadline
): Promise<Record<string, unknown> | undefined> => {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { accept: "application/json" },
      redirect: "manual",
      signal: deadline(),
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

/** The request the discovery starts with: the server's tools. */
const probeId = 1;

/**
 * Asks the server for its tools without a token, as MCP's discovery
 * starts: a server that signs in answers 401 with its challenge. The
 * request is the one connect sends a server it is signed in to, but for
 * the token: a strict server refuses one that lacks what the
 * specification requires, before it says how to sign in. Undefined when
 * it gives no answer.
 */
const probe = async (
  server: URL,
  deadline: Deadline
): Promise<Response | undefined> => {
  try {
    return await fetch(
      modernRequest(
        server.href,
        { id: probeId, method: "tools/list", params: {} },
        deadline()
      )
    );
  } catch {
    return undefined;
  }
};

/** The Bearer challenge of a 401; empty where it has none to read. */
const challengeOf = (response: Response): Record<string, string> =>
  bearerChallenge(response.headers.get("www-authenticate") ?? "") ?? {};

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
  type: keyof typeof addressTypes,
  deadline: Deadline
): Promise<string[] | undefined> => {
  let response: Response;
  try {
    response = await fetch(
      `${dnsResolver}?name=${encodeURIComponent(host)}&type=${type}`,
      {
        headers: { accept: "application/dns-json" },
        redirect: "manual",
        signal: AbortSignal.any([
          AbortSignal.timeout(dnsTimeoutMs),
          deadline(),
        ]),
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
const resolvesPublic = async (
  host: string,
  deadline: Deadline
): Promise<boolean> => {
  const [v4, v6] = await Promise.all([
    addressesOf(host, "A", deadline),
    addressesOf(host, "AAAA", deadline),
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
export const isPublicName = async (
  url: URL,
  deadline: Deadline = ownTime
): Promise<boolean> =>
  !/^[\d.]+$/u.test(url.hostname) &&
  !url.hostname.startsWith("[") &&
  (await resolvesPublic(url.hostname, deadline));

/** Where an origin's protected-resource metadata is (RFC 9728 §3). */
const resourceMetadataPath = "/.well-known/oauth-protected-resource";

/** Where the protected-resource metadata of `server` may be (RFC 9728 §3). */
const resourceMetadataUrls = (server: URL): string[] => {
  const path = server.pathname === "/" ? "" : server.pathname;
  return [
    ...(path === "" ? [] : [`${server.origin}${resourceMetadataPath}${path}`]),
    `${server.origin}${resourceMetadataPath}`,
  ];
};

/**
 * What a server's metadata may name as its resource: the server's own URL
 * alone, or a parent of it as well.
 */
type Nameable = "itself" | "itself_or_parent";

/** A dot, slash or backslash hidden in a path by percent-encoding. */
const encodedPathPattern = /%(?:2e|2f|5c)/iu;

/**
 * What `resource`, as metadata names it, is to `server`: its own URL, or a
 * parent of it by whole path segments; undefined for anything else, which
 * no server may name. It must be spelled as the URL parser writes it, an
 * origin without its slash too, so the string checked here is the string
 * tokens are asked for. `server` is an origin and a path alone, so no URL
 * with credentials, a query or a fragment equals or starts it.
 */
const resourceKind = (
  resource: string,
  server: URL
): "itself" | "parent" | undefined => {
  const url = URL.parse(resource);
  if (
    url === null ||
    (resource !== url.href && resource !== url.origin) ||
    encodedPathPattern.test(url.pathname)
  ) {
    return undefined;
  }
  if (url.href === server.href) {
    return "itself";
  }
  return server.href.startsWith(
    url.href.endsWith("/") ? url.href : `${url.href}/`
  )
    ? "parent"
    : undefined;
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
  /** The name it gives people (RFC 9728 §2), read by `nameOf` alone. */
  resource_name: z.unknown().optional(),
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

/** The first of `urls` that answers metadata `schema` reads, and which. */
const firstOf = async <T>(
  urls: readonly string[],
  schema: z.ZodType<T>,
  deadline: Deadline
): Promise<{ url: string; found: T } | undefined> => {
  for (const url of urls) {
    // oxlint-disable-next-line no-await-in-loop -- in the specification's order
    const found = schema.safeParse(await metadata(url, deadline));
    if (found.success) {
      return { url, found: found.data };
    }
  }
  return undefined;
};

/**
 * The protected-resource metadata of `server`: where its challenge
 * named it, which must be on the server's own origin (it is fetched with
 * nothing secret, but it decides where the person signs in), else where
 * RFC 9728 puts it: undefined when it named none and none is there. Its
 * `resource` must be `nameable` for the server.
 *
 * The challenge may name any path, as the specification lets it, but no
 * query: no address RFC 9728 gives a server has one. A document that isn't
 * the origin's own is believed only of the server itself: where it names a
 * parent, the origin's own is read instead, and must name the same one.
 */
const resourceOf = async (
  server: URL,
  named: string | undefined,
  nameable: Nameable,
  deadline: Deadline
): Promise<z.infer<typeof resourceMetadataSchema> | undefined> => {
  const pointed = named === undefined ? undefined : URL.parse(named);
  if (
    pointed !== undefined &&
    (pointed === null ||
      pointed.origin !== server.origin ||
      !isPlainUrl(pointed) ||
      pointed.href.includes("?"))
  ) {
    throw unsupported();
  }
  const answer = await firstOf(
    pointed === undefined ? resourceMetadataUrls(server) : [pointed.href],
    resourceMetadataSchema,
    deadline
  );
  if (answer === undefined) {
    if (pointed === undefined) {
      return undefined;
    }
    throw unsupported();
  }
  const { resource } = answer.found;
  const kind = resourceKind(resource, server);
  if (kind === "itself") {
    return answer.found;
  }
  if (kind === undefined || nameable === "itself") {
    throw unsupported();
  }
  const originsUrl = `${server.origin}${resourceMetadataPath}`;
  const origins =
    answer.url === originsUrl
      ? answer
      : await firstOf([originsUrl], resourceMetadataSchema, deadline);
  if (origins?.found.resource !== resource) {
    throw unsupported();
  }
  return origins.found;
};

/** How connect authenticates at a token endpoint. */
const clientAuthenticationSchema = z.enum([
  "none",
  "client_secret_post",
  "client_secret_basic",
]);
export type ClientAuthentication = z.infer<typeof clientAuthenticationSchema>;

/**
 * Throws `connection.sign_in_unsupported` where `signIn`'s issuer takes no
 * way of authenticating a client that connect has: no client of Grasp's,
 * whoever registered it, could sign in there.
 */
const requireClientAuthentication = ({
  authMethods,
}: Pick<SignIn, "authMethods">): void => {
  if (
    !authMethods.some(
      (method) => clientAuthenticationSchema.safeParse(method).success
    )
  ) {
    throw unsupported();
  }
};

/**
 * The sign-in `resource`, a server's metadata, names, its issuer's
 * metadata checked as above, asking for the scopes of the server's
 * `challenge` before its own. Throws `connection.sign_in_unsupported` for
 * anything else.
 */
const signInOf = async (
  challenge: Record<string, string>,
  resource: z.infer<typeof resourceMetadataSchema>,
  deadline: Deadline
): Promise<SignIn> => {
  const [issuer] = resource.authorization_servers;
  const issuerUrl = issuer === undefined ? null : URL.parse(issuer);
  const answer =
    issuer === undefined ||
    issuerUrl === null ||
    !(await isPublicName(issuerUrl, deadline))
      ? undefined
      : await firstOf(
          issuerMetadataUrls(issuerUrl),
          issuerMetadataSchema,
          deadline
        );
  const found = answer?.found;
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
  const reaches = await Promise.all(
    endpoints.map(async (url) => await isPublicName(url, deadline))
  );
  if (reaches.includes(false)) {
    throw unsupported();
  }
  const scopes =
    challenge.scope ?? resource.scopes_supported?.join(" ") ?? null;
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

/**
 * How `server` signs in, as its metadata says, checked as above. Throws
 * `connection.sign_in_unsupported` for anything else.
 */
export const discoverSignIn = async (server: URL): Promise<SignIn> => {
  const response = await probe(server, ownTime);
  await response?.body?.cancel();
  if (response?.status !== 401) {
    throw unsupported();
  }
  const challenge = challengeOf(response);
  const resource = await resourceOf(
    server,
    challenge.resource_metadata,
    "itself_or_parent",
    ownTime
  );
  if (resource === undefined) {
    throw unsupported();
  }
  return await signInOf(challenge, resource, ownTime);
};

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
  token_endpoint_auth_method: clientAuthenticationSchema.optional(),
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
 * How connect gets a client of its own at `signIn`'s issuer, where it can:
 * registering comes before a document, though 2026-07-28 prefers
 * documents: an issuer must fetch a document from the deployment, which
 * on-prem can't promise.
 */
const ownRegistration = (
  signIn: SignIn
):
  | { kind: "dynamic"; endpoint: string }
  | { kind: "metadata_document" }
  | undefined => {
  if (signIn.registrationEndpoint !== undefined) {
    return { kind: "dynamic", endpoint: signIn.registrationEndpoint };
  }
  return signIn.metadataDocuments && signIn.authMethods.includes("none")
    ? { kind: "metadata_document" }
    : undefined;
};

/**
 * The client connect signs in to `signIn`'s issuer as: the one it was
 * `given`, an admin's or Grasp's app, which always has a secret, kept
 * elsewhere; else one it registers there, where the issuer takes that;
 * else the deployment's client metadata document, where it takes those
 * (`ownRegistration`). Throws `connection.client_required` when the
 * issuer takes neither and the admin entered none, and
 * `connection.sign_in_unsupported` when no client could sign in there.
 */
export const clientFor = async (
  signIn: SignIn,
  origin: string,
  given: GivenClient | undefined
): Promise<Client> => {
  requireClientAuthentication(signIn);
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
  const own = ownRegistration(signIn);
  if (own?.kind === "dynamic") {
    return await registerDynamically(
      { ...signIn, registrationEndpoint: own.endpoint },
      origin
    );
  }
  if (own?.kind === "metadata_document") {
    return {
      registration: "metadata_document",
      id: new URL(connectorClientMetadataPath, origin).href,
      secret: undefined,
      authentication: "none",
    };
  }
  throw connectionErrors.create("connection.client_required");
};

/**
 * The first of `said`, what a server calls itself, that a connector could
 * be titled with, or else its site's name as its host reads:
 * `mcp.example.com` is "Example". The name is the one before the public
 * suffix, a host's customers' own names included (`notes.workers.dev` is
 * "Notes"); none where that is punycode, which no one reads.
 */
const nameOf = (server: URL, said: readonly unknown[]): string | null => {
  const site =
    parse(server.hostname, { allowPrivateDomains: true }).domainWithoutSuffix ??
    "";
  const words = site.startsWith("xn--") ? "" : site.replaceAll("-", " ");
  for (const each of [
    ...said,
    `${words.slice(0, 1).toUpperCase()}${words.slice(1)}`,
  ]) {
    const title = z.string().trim().pipe(connectorTitleSchema).safeParse(each);
    if (title.success) {
      return title.data;
    }
  }
  return null;
};

/**
 * Takes work that holds up no answer, for its caller to see to the end: a
 * Worker's `waitUntil`. Given rather than imported, as this module also
 * runs in plain Node (scripts/connector-entry-check.ts).
 */
type AfterAnswer = (work: Promise<void>) => void;

/**
 * What an MCP server that answers without sign-in calls itself, asked as
 * `modernMcpServer` asks until `deadline`, or undefined when it doesn't
 * answer as one by then. Ending its session is left to `afterAnswer`.
 */
const introduction = async (
  server: URL,
  deadline: AbortSignal,
  afterAnswer: AfterAnswer
): Promise<ServerInfo | undefined> => {
  const client = modernMcpServer(
    server.href,
    async (request) =>
      // Ending a session, which holds nothing up, has a limit of its own.
      await (request.method === "DELETE"
        ? fetch(request)
        : fetch(request, {
            signal: AbortSignal.any([request.signal, deadline]),
          }))
  );
  try {
    return (await client.about()) ?? {};
  } catch {
    return undefined;
  } finally {
    afterAnswer(client.close());
  }
};

/**
 * The hosts of `signIn` an admin is shown before they enter a client
 * (`ServerCheck`): where the client goes, and where people sign in.
 */
export const hostsOf = ({
  tokenEndpoint,
  authorizationEndpoint,
}: Pick<SignIn, "tokenEndpoint" | "authorizationEndpoint">) => ({
  tokenHost: new URL(tokenEndpoint).host,
  authorizationHost: new URL(authorizationEndpoint).host,
});

/**
 * What a server that answered 401 needs, by its sign-in's metadata, whose
 * resource must be `nameable` for it.
 */
const signInCheck = async (
  server: URL,
  challenge: Record<string, string>,
  nameable: Nameable,
  deadline: Deadline
): Promise<ServerCheck> => {
  let name = nameOf(server, []);
  try {
    const resource = await resourceOf(
      server,
      challenge.resource_metadata,
      nameable,
      deadline
    );
    if (resource === undefined) {
      return { name, signIn: "key", tokenHost: null, authorizationHost: null };
    }
    name = nameOf(server, [resource.resource_name]);
    const signIn = await signInOf(challenge, resource, deadline);
    requireClientAuthentication(signIn);
    return {
      name,
      signIn: ownRegistration(signIn) === undefined ? "client" : "registers",
      ...hostsOf(signIn),
    };
  } catch (error) {
    if (connectionErrors.codeOf(error) !== "connection.sign_in_unsupported") {
      throw error;
    }
    return {
      name,
      signIn: "unsupported",
      tokenHost: null,
      authorizationHost: null,
    };
  }
};

/**
 * What a server that answered without asking for a sign-in needs, by its
 * `response` and what it calls itself.
 */
const openCheck = async (
  server: URL,
  response: Response,
  deadline: AbortSignal,
  afterAnswer: AfterAnswer
): Promise<ServerCheck> => {
  let answer: unknown;
  try {
    answer = await readResponse(response, probeId);
  } catch {
    // Too large, or cut off: no answer to read.
  }
  // An older server turns the first request down with a 400, and only its
  // handshake tells it from any other.
  const info =
    answer !== undefined || response.status === 400
      ? await introduction(server, deadline, afterAnswer)
      : undefined;
  if (answer !== undefined || info !== undefined) {
    return {
      name: nameOf(server, [info?.title, info?.name]),
      signIn: "key",
      tokenHost: null,
      authorizationHost: null,
    };
  }
  if (deadline.aborted) {
    throw connectionErrors.create("connection.server_unreachable");
  }
  if (response.ok) {
    throw connectionErrors.create("connection.server_not_mcp");
  }
  // Any other refusal may be of a caller without the server's key.
  return {
    name: nameOf(server, []),
    signIn: "unknown",
    tokenHost: null,
    authorizationHost: null,
  };
};

/**
 * Why an answer's status alone says no MCP server can be added
 * there: a redirect, which is never followed, no such page or method, or a
 * server that failed.
 */
const refusalOf = (
  status: number
):
  | "connection.server_not_mcp"
  | "connection.server_unreachable"
  | undefined => {
  if (
    (status >= 300 && status < 400) ||
    [404, 405, 410, 501].includes(status)
  ) {
    return "connection.server_not_mcp";
  }
  return status >= 500 ? "connection.server_unreachable" : undefined;
};

/**
 * The first of `servers` that is an MCP server people sign in to with an
 * account: one that answers 401 and whose metadata names that exact address
 * as its resource and a sign-in Grasp can use, checked as adding it would
 * (`signInCheck`), but with no parent taken for its resource: nobody typed
 * these addresses, so only naming one exactly says that the server is there.
 * Asked in turn, all within one deadline; one whose name isn't public is
 * asked nothing. Why the others aren't one is never told.
 */
export const firstSignIn = async (
  servers: readonly URL[]
): Promise<(ServerCheck & { url: string }) | undefined> => {
  const signal = AbortSignal.timeout(discoveryTimeoutMs);
  const deadline: Deadline = () => signal;
  for (const server of servers) {
    // oxlint-disable no-await-in-loop -- one at a time, until one is found
    if (!(await isPublicName(server, deadline))) {
      continue;
    }
    const response = await probe(server, deadline);
    await response?.body?.cancel();
    if (response?.status !== 401) {
      continue;
    }
    const check = await signInCheck(
      server,
      challengeOf(response),
      "itself",
      deadline
    );
    // oxlint-enable no-await-in-loop
    if (check.tokenHost !== null) {
      return { ...check, url: server.href };
    }
  }
  return undefined;
};

/**
 * What adding the MCP server at `server`, an address connect may ask,
 * needs (`ServerCheck`), by the discovery adding it starts with, all of it
 * within one deadline. Throws `connection.server_unreachable` when nothing
 * answers there in time, and `connection.server_not_mcp` when what does is
 * no MCP server. What is left once it answers goes to `afterAnswer`.
 */
export const serverCheck = async (
  server: URL,
  afterAnswer: AfterAnswer
): Promise<ServerCheck> => {
  const deadline = AbortSignal.timeout(discoveryTimeoutMs);
  const response = await probe(server, () => deadline);
  if (response === undefined) {
    throw connectionErrors.create("connection.server_unreachable");
  }
  const refusal = refusalOf(response.status);
  if (refusal !== undefined) {
    await response.body?.cancel();
    throw connectionErrors.create(refusal);
  }
  if (response.status !== 401) {
    return await openCheck(server, response, deadline, afterAnswer);
  }
  await response.body?.cancel();
  const found = await signInCheck(
    server,
    challengeOf(response),
    "itself_or_parent",
    () => deadline
  );
  // Metadata cut off says nothing of how it signs in.
  if (deadline.aborted) {
    throw connectionErrors.create("connection.server_unreachable");
  }
  return found;
};
