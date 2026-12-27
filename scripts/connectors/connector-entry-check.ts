/**
 * Checks a vendor's own MCP server before it becomes a connector of the
 * release: whether it answers, how it signs in, how Grasp gets a client
 * there and, with a credential, what class Grasp's rules give each of its
 * tools. Each server gets one block, its verdict last. It only reads: it
 * registers no client, signs in nowhere and calls no tool.
 *
 *   node scripts/connectors/connector-entry-check.ts [<server URL>…]
 *
 * Without a URL it checks the release's own connectors that serve a
 * vendor's MCP server. To read one server's tools, put its credential in
 * the environment, never on the command line, which a shell keeps:
 * MCP_CHECK_TOKEN for a bearer token, or MCP_CHECK_HEADER for a key in a
 * header of its own, as `Name: value`.
 */
import { Resolver } from "node:dns/promises";
import process from "node:process";
import { parseArgs } from "node:util";

import {
  mcpManifestSchema,
  mcpServerAddress,
} from "@grasp-os/runtime/connector";
import { connectorKeyHeaderSchema } from "@grasp-os/shared/connectors";
import { isRecord } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import type { ToolClass } from "@grasp-os/shared/tool-classes";

import { readCapped } from "../../apps/connect/src/credentials/oauth-client.ts";
import {
  maxListedTools,
  readableTools,
} from "../../apps/connect/src/mcp/listed-tools.ts";
import {
  bearerChallenge,
  clientFor,
  discoverSignIn,
  dnsResolver,
  enteredClient,
  isPublicName,
} from "../../apps/connect/src/mcp/mcp-discovery.ts";
import type { SignIn } from "../../apps/connect/src/mcp/mcp-discovery.ts";
import { McpError, modernMcpServer } from "../../apps/connect/src/mcp/mcp.ts";
import type { ListedServerTool } from "../../apps/connect/src/mcp/mcp.ts";
import {
  offeredValues,
  topProperties,
} from "../../packages/runtime/src/connector/input-schema.ts";
import {
  classByRules,
  isDispatchKey,
} from "../../packages/runtime/src/connector/tool-rules.ts";

// Connect's own code decides: its discovery (mcp/mcp-discovery.ts) whether the
// sign-in can be used, its client (mcp/mcp.ts) whether the tools can be read,
// its list (mcp/listed-tools.ts) which of them it keeps, the manifest whether
// Grasp's app can be pinned there, and the runtime's rules which class a tool
// has. What is here sends their requests, keeps the answers, and says in words
// what they came to.
//
// Everything a server answers is untrusted, and so is what it makes this
// script do. `guardedFetch` is the one way out, and holds for each request,
// whichever code made it:
// - It says nothing of who asks: the client is called `probe` in its
//   User-Agent and in MCP's `clientInfo`.
// - It posts to the server's own address alone, so no metadata can have a
//   client registered or a token asked for.
// - The credential is added to the MCP client's requests alone, never to a
//   metadata document's, and is in nothing that is reported.
// - This machine's resolver doesn't protect against a name that resolves
//   differently between the check and the request. That is accepted here:
//   staff choose the URL, no redirect is followed, and no GET carries a
//   credential.

/** The name every request goes out under. */
const clientName = "probe";

/**
 * A deployment's address, as connect's code wants one to build a client
 * from. Nothing is sent to it, nor is it sent to anyone.
 */
const placeholderOrigin = "https://probe.example";

/** A server to check, by the name of its connector if it has one. */
interface Server {
  name?: string | undefined;
  url: string;
}

/** How the checks reach the world: the internet's, or a test's. */
export interface Network {
  fetch: (request: Request) => Promise<Response>;
  /** The addresses DNS has for `host`; throws when it can't answer. */
  addresses: (host: string, type: "A" | "AAAA") => Promise<string[]>;
}

/** A credential for one server: the header it goes in, and its value. */
export interface Credential {
  header: string;
  value: string;
}

/** A request that was sent, and what came back. */
interface Exchange {
  method: string;
  url: string;
  /** Undefined when nothing answered. */
  status: number | undefined;
  location: string | null;
  challenge: string | null;
  /** A metadata document's JSON object. */
  json: Record<string, unknown> | undefined;
}

/** A DNS lookup connect's code made, and how many addresses it got. */
interface Lookup {
  host: string;
  type: "A" | "AAAA";
  /** Undefined when DNS couldn't answer. */
  found: number | undefined;
}

/** What went over the network while a server was checked. */
interface Seen {
  exchanges: Exchange[];
  lookups: Lookup[];
}

/** Why connect has no sign-in it can use at a server. */
interface Refusal {
  why: string;
  /** Whether that is only something this run couldn't read. */
  unchecked?: boolean;
}

/** A tool by the rules: its class on a person's own and a shared connection. */
interface CheckedTool {
  name: string;
  personal: ToolClass;
  shared: ToolClass;
  /** For one that does whatever its input says: the inputs that say it. */
  catchAll: string[];
}

/** A server's tool list by the rules, each list sorted by name. */
interface CheckedTools {
  tools: CheckedTool[];
  /** Tools connect keeps out of its list, as it can't read them. */
  unreadable: string[];
}

/** A server's tool list as connect's client read it, or why it couldn't. */
type List =
  | { tools: ListedServerTool[]; speaks: string }
  | {
      failed: string;
      /** Whether the server speaks no protocol version connect does. */
      unsupported: boolean;
      /** Whether connect can never read it, whoever asks. */
      never: boolean;
    };

const jsonOf = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/**
 * An MCP request's `body` with the client called `probe`: in the `_meta`
 * each request of 2026-07-28 carries, and in the older revisions'
 * `initialize`.
 */
const anonymous = (body: string): string => {
  const message = jsonOf(body);
  if (!isRecord(message) || !isRecord(message.params)) {
    return body;
  }
  const clientInfo = { name: clientName, version: "1.0.0" };
  const { params } = message;
  const metaKey = "io.modelcontextprotocol/clientInfo";
  return JSON.stringify({
    ...message,
    params: {
      ...params,
      ...(Object.hasOwn(params, "clientInfo") ? { clientInfo } : {}),
      ...(isRecord(params._meta)
        ? { _meta: { ...params._meta, [metaKey]: clientInfo } }
        : {}),
    },
  });
};

/**
 * The answer connect's DNS lookup gets (DNS over HTTPS, in JSON), from
 * this machine's own resolver: a Worker has none, so connect asks one on
 * the internet, which needn't learn what is being looked at here.
 */
const dnsAnswer = async (
  url: URL,
  network: Network,
  lookups: Lookup[]
): Promise<Response> => {
  const type = url.searchParams.get("type") === "AAAA" ? "AAAA" : "A";
  const lookup: Lookup = {
    host: url.searchParams.get("name") ?? "",
    type,
    found: undefined,
  };
  lookups.push(lookup);
  try {
    const found = await network.addresses(lookup.host, type);
    lookup.found = found.length;
    const record = type === "A" ? 1 : 28;
    return Response.json({
      Status: 0,
      Answer: found.map((data) => ({ type: record, data })),
    });
  } catch {
    return Response.json({ Status: 2 });
  }
};

/**
 * The one way out to the network while `server` is checked (see above),
 * which keeps every exchange and every DNS lookup in `seen`.
 */
const guardedFetch =
  (server: URL, network: Network, seen: Seen): typeof fetch =>
  async (input, init) => {
    const asked = new Request(input, init);
    if (asked.url.startsWith(`${dnsResolver}?`)) {
      return await dnsAnswer(new URL(asked.url), network, seen.lookups);
    }
    const reads = asked.method === "GET";
    if (!reads && asked.url !== server.href) {
      throw new Error(`Refused to send a ${asked.method} to another address`);
    }
    const headers = new Headers(asked.headers);
    headers.set("user-agent", clientName);
    const body = asked.body === null ? undefined : await asked.text();
    const exchange: Exchange = {
      method: asked.method,
      url: asked.url,
      status: undefined,
      location: null,
      challenge: null,
      json: undefined,
    };
    seen.exchanges.push(exchange);
    const response = await network.fetch(
      new Request(asked.url, {
        method: asked.method,
        headers,
        body: body === undefined ? undefined : anonymous(body),
        redirect: "manual",
        signal: asked.signal,
      })
    );
    exchange.status = response.status;
    exchange.location = response.headers.get("location");
    exchange.challenge = response.headers.get("www-authenticate");
    if (!reads || response.status !== 200) {
      return response;
    }
    // Read up to connect's own cap: past it this throws, and connect takes
    // the document for none, as it does its own reading of it.
    const text = await readCapped(response);
    const json = jsonOf(text);
    exchange.json = isRecord(json) ? json : undefined;
    return new Response(text, { headers: response.headers });
  };

const textOf = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

const textsOf = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((each: unknown) => typeof each === "string")
    : [];

/** Where an authorization server's metadata sits (RFC 8414, OpenID Connect). */
const issuerMetadataPath =
  /\/\.well-known\/(?:oauth-authorization-server|openid-configuration)/u;

/** Whether an authorization server's metadata says anything of a sign-in. */
const describesIssuer = (json: Record<string, unknown>): boolean =>
  ["issuer", "authorization_endpoint", "token_endpoint"].some(
    (name) => textOf(json[name]) !== undefined
  );

/** Whether a server's protected-resource metadata says anything of one. */
const describesResource = (json: Record<string, unknown>): boolean =>
  textOf(json.resource) !== undefined ||
  Array.isArray(json.authorization_servers);

/** The statuses that say there is no such document. */
const notFound: ReadonlySet<number> = new Set([404, 405, 410]);

/**
 * What kept a metadata document from being read; undefined for one that
 * was, and for an answer that there is none.
 */
const missedText = ({ status, json }: Exchange): string | undefined => {
  if (json !== undefined) {
    return undefined;
  }
  if (status === undefined) {
    return "didn't answer";
  }
  if (status === 200) {
    return "couldn't be read";
  }
  return notFound.has(status) ? undefined : `answered ${status}`;
};

/**
 * The metadata asked for in `exchanges`: of the server (its
 * protected-resource metadata) and of its authorization server. Each has
 * whether it was asked for, the last document that answered, and what kept
 * any of the places it may be at from being read: connect might have used
 * what is there.
 */
const metadataOf = (exchanges: readonly Exchange[]) => {
  const of = (issuers: boolean) => {
    const describes = issuers ? describesIssuer : describesResource;
    const asked = exchanges.filter(
      ({ method, url }) =>
        method === "GET" && issuerMetadataPath.test(url) === issuers
    );
    return {
      asked: asked.length > 0,
      json: asked.findLast(({ json }) => json !== undefined && describes(json))
        ?.json,
      missed: asked.map(missedText).find((each) => each !== undefined),
    };
  };
  return { resource: of(false), issuer: of(true) };
};

/**
 * A sign-in connect refused, as its metadata has it: what a reviewer reads
 * to see why. Undefined where no metadata was read.
 */
const refusedFacts = (
  exchanges: readonly Exchange[]
): Partial<SignIn> | undefined => {
  const { issuer, resource } = metadataOf(exchanges);
  if (issuer.json === undefined && resource.json === undefined) {
    return undefined;
  }
  const { json: found } = issuer;
  const methods = found?.token_endpoint_auth_methods_supported;
  return {
    resource: textOf(resource.json?.resource),
    issuer:
      textOf(found?.issuer) ?? textsOf(resource.json?.authorization_servers)[0],
    authorizationEndpoint: textOf(found?.authorization_endpoint),
    tokenEndpoint: textOf(found?.token_endpoint),
    revocationEndpoint: textOf(found?.revocation_endpoint),
    registrationEndpoint: textOf(found?.registration_endpoint),
    metadataDocuments: found?.client_id_metadata_document_supported === true,
    // RFC 8414's default when it says nothing.
    authMethods:
      found &&
      (methods === undefined ? ["client_secret_basic"] : textsOf(methods)),
    scopes:
      bearerChallenge(exchanges[0]?.challenge ?? "")?.scope ??
      (resource.json && textsOf(resource.json.scopes_supported).join(" ")),
  };
};

/** Why a first answer other than a 401 leaves connect no sign-in to learn. */
const refusedAnswer = (
  first: Exchange | undefined,
  credential: Credential | undefined
): Refusal | undefined => {
  const status = first?.status;
  if (status === undefined) {
    return { why: "its address didn't answer", unchecked: true };
  }
  if (status === 429 || status >= 500) {
    return { why: `its address answered ${status}`, unchecked: true };
  }
  if (status >= 300 && status < 400) {
    return {
      why: `its address redirects to ${first?.location ?? "another"}, and connect follows no redirect: check the address it leads to`,
    };
  }
  return status === 401
    ? undefined
    : {
        why: `it answers ${status} to a request without a credential, and connect learns a sign-in only from a 401${credential === undefined ? ". If it takes a key, check it again with one" : ""}`,
      };
};

/**
 * The host whose addresses DNS couldn't give, if connect refused one for
 * that: it goes on without a host's IPv6 addresses when it has IPv4 ones.
 */
const failedLookup = (lookups: readonly Lookup[]): string | undefined =>
  lookups.find(
    ({ host, type, found }) =>
      found === undefined &&
      (type === "A" ||
        !lookups.some((other) => other.host === host && (other.found ?? 0) > 0))
  )?.host;

/**
 * What `seen` shows of a sign-in connect's discovery refused; undefined
 * for a server that asks for a credential and has no OAuth metadata, which
 * may take a key. Only how far connect got: which of its checks refused an
 * answer is connect's to know, and the metadata is in the report.
 */
const refusedSignIn = (
  { exchanges, lookups }: Seen,
  credential: Credential | undefined
): Refusal | undefined => {
  const [first] = exchanges;
  const answer = refusedAnswer(first, credential);
  if (answer !== undefined) {
    return answer;
  }
  const host = failedLookup(lookups);
  if (host !== undefined) {
    return { why: `the DNS lookup of ${host} failed`, unchecked: true };
  }
  const { issuer, resource } = metadataOf(exchanges);
  if (resource.missed !== undefined) {
    return {
      why: `its protected-resource metadata ${resource.missed}`,
      unchecked: true,
    };
  }
  if (
    resource.json === undefined &&
    bearerChallenge(first?.challenge ?? "")?.resource_metadata !== undefined
  ) {
    return {
      why: resource.asked
        ? "the address it names for its protected-resource metadata has none"
        : "connect refuses the address it names for its protected-resource metadata",
    };
  }
  if (issuer.missed !== undefined) {
    return {
      why: `its authorization server's metadata ${issuer.missed}`,
      unchecked: true,
    };
  }
  if (resource.json === undefined) {
    return issuer.json === undefined
      ? undefined
      : {
          why: "it has authorization-server metadata but no protected-resource metadata, which connect needs (RFC 9728)",
        };
  }
  if (!issuer.asked) {
    return { why: "connect refuses its protected-resource metadata" };
  }
  return {
    why:
      issuer.json === undefined
        ? "its authorization server has no metadata where connect looks for it"
        : "connect refuses its authorization server's metadata",
  };
};

/** How connect gets a client at a sign-in. */
type Client = "itself" | "document" | "registered";

/**
 * How connect would get a client at `signIn`'s issuer, by connect's own
 * order (`clientFor`), which is only ever asked without a registration
 * endpoint, as it would register there. Undefined when the issuer takes
 * no way of authenticating a client that connect has.
 */
const clientOf = async (signIn: SignIn): Promise<Client | undefined> => {
  const unregistered = { ...signIn, registrationEndpoint: undefined };
  /** Whether connect has a client there, with one an admin entered or none. */
  const has = async (entered?: {
    id: string;
    secret: string;
  }): Promise<boolean> => {
    try {
      await clientFor(unregistered, placeholderOrigin, enteredClient(entered));
      return true;
    } catch {
      return false;
    }
  };
  const withSecret = await has({ id: clientName, secret: clientName });
  if (signIn.registrationEndpoint !== undefined) {
    return signIn.authMethods.includes("none") || withSecret
      ? "itself"
      : undefined;
  }
  if (await has()) {
    return "document";
  }
  return withSecret ? "registered" : undefined;
};

/**
 * Server address `address` as an entry declares it: its URL, and the
 * settings in its query (`mcp.query`). A query that names a setting twice
 * is no entry's, so it stays in the URL, which the manifest then refuses.
 */
export const declaredAs = (
  address: string
): { url: string; query?: Record<string, string> } => {
  const parsed = URL.parse(address);
  // Credentials and a fragment stay in the URL too, for the manifest to
  // refuse them, never to be dropped from a suggestion.
  if (
    parsed === null ||
    parsed.search === "" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    address.includes("#")
  ) {
    return { url: address };
  }
  const query = Object.fromEntries(parsed.searchParams);
  return Object.keys(query).length === [...parsed.searchParams].length
    ? { url: `${parsed.origin}${parsed.pathname}`, query }
    : { url: address };
};

/**
 * Why Grasp's app can't be pinned to `signIn` by the manifest's own rules
 * for `registration: "grasp"`, which are stricter than discovery's;
 * undefined when it can.
 */
const unpinnable = (
  url: string,
  { issuer, authorizationEndpoint, tokenEndpoint, revocationEndpoint }: SignIn
): string | undefined =>
  mcpManifestSchema
    .safeParse({
      ...declaredAs(url),
      registration: "grasp",
      oauth: {
        issuer,
        authorizationEndpoint,
        tokenEndpoint,
        revocationEndpoint,
      },
    })
    .error?.issues.map(
      ({ path: at, message }) => `${at.slice(1).join(".")}: ${message}`
    )
    .join("; ");

/** What one check of a server came to. */
interface Found {
  url: string;
  first: Exchange | undefined;
  /** The sign-in connect can use, and how it gets a client there. */
  usable: { signIn: SignIn; client: Client } | undefined;
  /** Why there is none; undefined too for a server without OAuth. */
  refusal: Refusal | undefined;
  /** Its tools; undefined when they weren't asked for. */
  list: List | undefined;
  credential: Credential | undefined;
}

/** Input properties that hold where a request goes, not a file's path. */
const routeKeys: ReadonlySet<string> = new Set(["endpoint", "route"]);

/** Input properties that do only beside one that says what to do. */
const pathKeys: ReadonlySet<string> = new Set(["path", "uri", "url"]);

/** Whether a property takes any text: it isn't typed otherwise, nor a choice. */
const takesAnyText = (schema: Json | undefined, root: Json): boolean =>
  offeredValues(schema, root).length === 0 &&
  !(
    isRecord(schema) &&
    typeof schema.type === "string" &&
    schema.type !== "string"
  );

/**
 * The inputs that make a tool taking `inputSchema` a catch-all, sorted:
 * ones that take any action or method (the properties Grasp's rules hold
 * a server may dispatch on), or any path of an API. None for a tool whose
 * actions are a fixed choice.
 */
const catchAllInputs = (inputSchema: Json): string[] => {
  const properties = topProperties(inputSchema);
  const dispatches = properties.some(([name]) => isDispatchKey(name));
  const open = properties.filter(
    ([name, schema]) =>
      (isDispatchKey(name) ||
        routeKeys.has(name.toLowerCase()) ||
        (dispatches && pathKeys.has(name.toLowerCase()))) &&
      takesAnyText(schema, inputSchema)
  );
  return [...new Set(open.map(([name]) => name))].toSorted();
};

const byName = (a: { name: string }, b: { name: string }): number => {
  if (a.name === b.name) {
    return 0;
  }
  return a.name < b.name ? -1 : 1;
};

/** A server's tools `listed`, those connect keeps by the runtime's rules. */
const checkTools = (listed: readonly ListedServerTool[]): CheckedTools => {
  const kept = readableTools(listed);
  const keptNames = new Set(kept.map(({ name }) => name));
  return {
    tools: kept
      .map((tool) => ({
        name: tool.name,
        personal: classByRules(tool, "personal"),
        shared: classByRules(tool, "shared"),
        catchAll: catchAllInputs(tool.inputSchema),
      }))
      .toSorted(byName),
    unreadable: [...new Set(listed.map(({ name }) => name))]
      .filter((name) => !keptNames.has(name))
      .toSorted(),
  };
};

/** What connect's client reads of `server`'s tool list with `credential`. */
const listOf = async (
  server: URL,
  credential: Credential | undefined
): Promise<List> => {
  const client = modernMcpServer(server.href, async (request) => {
    const headers = new Headers(request.headers);
    if (credential !== undefined) {
      headers.set(credential.header, credential.value);
    }
    return await fetch(new Request(request, { headers, redirect: "manual" }));
  });
  try {
    return await client.list(maxListedTools);
  } catch (error) {
    if (!(error instanceof McpError)) {
      return {
        failed: "The read failed",
        unsupported: false,
        never: false,
      };
    }
    // An McpError's message is connect's own, never the server's words.
    // Only a version or a list connect doesn't take is for good: an error,
    // a page or half an answer may come of the credential or of the moment.
    // Without a credential the list may be another than with one.
    const unsupported = error.version === "unsupported";
    return {
      failed: error.message,
      unsupported,
      never:
        unsupported ||
        (credential !== undefined &&
          (error.answerTooLarge || error.listUnreadable)),
    };
  } finally {
    await client.close();
  }
};

const answerText = (status: number | undefined): string => {
  if (status === undefined) {
    return "no";
  }
  return status === 401
    ? "yes, and asks for a sign-in or a key (401)"
    : `yes, with ${status} to a request without a credential`;
};

const versionText = (list: List | undefined): string => {
  if (list === undefined) {
    return "not known, as no tools were read";
  }
  if ("speaks" in list) {
    return `${list.speaks}, which connect speaks`;
  }
  return list.unsupported
    ? "none that connect could read its tools in"
    : "not known, as its tools could not be read";
};

/** How a client is had at a sign-in, as its metadata says. */
const clientText = ({
  registrationEndpoint,
  metadataDocuments,
  authMethods,
}: Partial<SignIn>): string => {
  if (authMethods === undefined) {
    return "not known";
  }
  const ways: string[] = [];
  if (registrationEndpoint !== undefined) {
    ways.push(
      `registers clients by itself at ${registrationEndpoint} (its metadata offers it; not exercised)`
    );
  }
  if (metadataDocuments === true) {
    ways.push(
      authMethods.includes("none")
        ? "takes a client ID metadata document (its metadata says so; not exercised)"
        : "takes a client ID metadata document, but no client without a secret, which connect is with one"
    );
  }
  return ways.length === 0
    ? "only one registered beforehand at the vendor"
    : ways.join("; ");
};

/** Whether connect can use the sign-in, in words that fit the verdict. */
const signInText = ({ usable, refusal, list }: Found): string => {
  if (usable !== undefined) {
    return list !== undefined && "failed" in list && list.never
      ? "connect can use it, but can't read the server's tools"
      : "connect can use it";
  }
  if (refusal === undefined) {
    return "no OAuth metadata found";
  }
  return refusal.unchecked === true
    ? `could not check, as ${refusal.why}`
    : `connect can't use it, as ${refusal.why}`;
};

/**
 * The lines on the sign-in of the server `found`, whose metadata says
 * `facts`. What a document that was never read would say is not known.
 */
const signInLines = (
  found: Found,
  facts: Partial<SignIn> | undefined,
  { resource, issuer }: ReturnType<typeof metadataOf>
): string[] => {
  const line = `Sign-in: ${signInText(found)}`;
  if (facts === undefined) {
    return [line];
  }
  const inResource = resource.json === undefined ? "not known" : "none named";
  const inIssuer = issuer.json === undefined ? "not known" : "none named";
  const scopes = facts.scopes
    ?.split(" ")
    .filter((each) => each !== "")
    .toSorted()
    .join(" ");
  const pkce = textsOf(issuer.json?.code_challenge_methods_supported).includes(
    "S256"
  )
    ? "yes"
    : "no";
  return [
    line,
    `Resource: ${facts.resource ?? inResource}`,
    `Issuer: ${facts.issuer ?? "none named"}`,
    `Authorization endpoint: ${facts.authorizationEndpoint ?? inIssuer}`,
    `Token endpoint: ${facts.tokenEndpoint ?? inIssuer}`,
    `Revocation endpoint: ${facts.revocationEndpoint ?? inIssuer}`,
    `Client: ${clientText(facts)}`,
    `Scopes: ${scopes === undefined || scopes === "" ? inResource : scopes}`,
    `PKCE with S256: ${issuer.json === undefined ? "not known" : pkce}`,
  ];
};

const names = (those: readonly string[]): string =>
  those.length === 0 ? "none" : those.join(", ");

const toolLines = ({ first, list }: Found): string[] => {
  if (list === undefined) {
    return [
      first?.status === undefined
        ? "Tools: not read, as its address didn't answer"
        : "Tools: not read, as no credential was given",
    ];
  }
  if ("failed" in list) {
    return [`Tools: could not be read. ${list.failed}`];
  }
  const { tools, unreadable } = checkTools(list.tools);
  return [
    `Tools: ${tools.length}, with their class on a person's own connection and on a shared one`,
    ...tools.map(
      ({ name, personal, shared }) =>
        `  ${name}: ${personal === shared ? personal : `${personal}, ${shared}`}`
    ),
    `Refused by name: ${names(tools.filter(({ shared }) => shared === "never").map(({ name }) => name))}`,
    `Catch-all tools: ${names(tools.filter(({ catchAll }) => catchAll.length > 0).map(({ name, catchAll }) => `${name} (takes any ${catchAll.join(" and ")})`))}`,
    `Left out, as connect can't read them: ${names(unreadable)}`,
  ];
};

/**
 * `text` in plain printable ASCII: a server's words go to a terminal,
 * which would obey the control characters in them.
 */
const printable = (text: string): string =>
  text.replaceAll(
    /[^ -~]/gu,
    (character) => `\\u{${(character.codePointAt(0) ?? 0).toString(16)}}`
  );

/** How a server could be added, in words, and whether in one click. */
interface Verdict {
  text: string;
  /** Whether a connector names it with `registration: "dcr"` and nothing more. */
  oneClick: boolean;
  /** Whether it refuses the server, or can't tell: its tools change neither. */
  refuses: boolean;
}

/** A verdict that adds the server only with more than one click. */
const needs = (text: string): Verdict => ({
  text,
  oneClick: false,
  refuses: false,
});

/** A verdict that refuses the server, or can't tell how it could be added. */
const refused = (text: string): Verdict => ({
  text,
  oneClick: false,
  refuses: true,
});

/** How a server whose sign-in is `usable` could be added. */
const signInVerdict = (
  url: string,
  { signIn, client }: NonNullable<Found["usable"]>,
  toolsRead: boolean
): Verdict => {
  if (client !== "registered") {
    return {
      text: `connects in one click, by its metadata: no registration or sign-in was tried${toolsRead ? "" : ", and its tools were not read"}`,
      oneClick: true,
      refuses: false,
    };
  }
  const why = unpinnable(url, signIn);
  return needs(
    why === undefined
      ? "needs Grasp's own registered app"
      : `needs each company's own client, as Grasp's app can't be pinned to its sign-in (${why})`
  );
};

/** How the server could be added by how it connects, its tools aside. */
const connectionVerdict = ({
  url,
  first,
  usable,
  refusal,
  list,
  credential,
}: Found): Verdict => {
  if (list !== undefined && "failed" in list && list.never) {
    return refused(
      `cannot be added: connect can't read its tools. ${list.failed}`
    );
  }
  const toolsRead = list !== undefined && "tools" in list;
  if (usable !== undefined) {
    return signInVerdict(url, usable, toolsRead);
  }
  // A key goes in its header whatever a server answers without one.
  if (credential !== undefined && toolsRead) {
    return needs(
      "connects with a key in a header: its tools were read with the one given"
    );
  }
  // Without one, an answer that asks for none doesn't say it takes none.
  if (
    refusal !== undefined &&
    credential === undefined &&
    first?.status === 200
  ) {
    return refused(`may need a key: ${refusal.why}`);
  }
  if (refusal !== undefined) {
    return refused(
      refusal.unchecked === true
        ? `could not check: ${refusal.why}`
        : `cannot be added with a sign-in: ${refusal.why}`
    );
  }
  const challenge =
    bearerChallenge(first?.challenge ?? "") === undefined
      ? "401"
      : "401, with a Bearer challenge";
  return refused(
    `may need a key: it asks for a credential (${challenge}) and has no OAuth metadata${credential === undefined ? "" : ". Its tools couldn't be read with the one given"}`
  );
};

/**
 * How the server could be added, and whether in one click. Where its
 * tools were read they may keep it out, but never hide why it is refused
 * by how it connects: a server none of whose tools Grasp runs gives a
 * company nothing, and a catch-all tool does whatever its input says,
 * paying, deleting or reaching other people included, so it waits for a
 * person's judgement.
 */
const verdictOf = (found: Found): Verdict => {
  const connection = connectionVerdict(found);
  const { list, usable } = found;
  if (connection.refuses || list === undefined || !("tools" in list)) {
    return connection;
  }
  const { tools } = checkTools(list.tools);
  if (tools.every(({ shared }) => shared === "never")) {
    return refused("cannot be added: Grasp runs none of its tools");
  }
  // A tool Grasp never runs does nothing, whatever its input says.
  const catchAll = tools.filter(
    (tool) => tool.catchAll.length > 0 && tool.shared !== "never"
  );
  if (catchAll.length === 0) {
    return connection;
  }
  const judgement = `needs a person's judgement: ${names(catchAll.map(({ name }) => name))} ${catchAll.length === 1 ? "does" : "do"} whatever ${catchAll.length === 1 ? "its" : "their"} input says, which may pay, delete or reach other people`;
  // What else it needs, where that is more than a click or a key.
  return needs(
    connection.oneClick || usable === undefined
      ? judgement
      : `${judgement}. It also ${connection.text}`
  );
};

/** What a check of a server came to: its lines, and how it is added. */
interface Checked {
  lines: string[];
  oneClick: boolean;
  /** Whether its tools were read, and so judged by the verdict. */
  toolsRead: boolean;
}

/** Checks one server through the global `fetch`, which `guardedFetch` is. */
const check = async (
  url: string,
  credential: Credential | undefined,
  seen: Seen
): Promise<Checked> => {
  const server = new URL(url);
  const { exchanges } = seen;
  if (!(await isPublicName(server))) {
    const host = failedLookup(seen.lookups);
    return {
      lines: [
        host === undefined
          ? "Verdict: cannot be added: its host doesn't resolve to public internet addresses alone"
          : `Verdict: could not check: the DNS lookup of ${host} failed`,
      ],
      oneClick: false,
      toolsRead: false,
    };
  }
  let signIn: SignIn | undefined;
  try {
    signIn = await discoverSignIn(server);
  } catch {
    signIn = undefined;
  }
  const [first] = exchanges;
  const { resource } = metadataOf(exchanges);
  if (resource.asked && resource.json === undefined) {
    // MCP 2025-03-26 had the authorization server's metadata on the
    // server's own origin: connect doesn't read it, so a server with only
    // that isn't taken for one without OAuth.
    try {
      const response = await fetch(
        `${server.origin}/.well-known/oauth-authorization-server`,
        {
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(10_000),
        }
      );
      await response.body?.cancel();
    } catch {
      // What came of it is in `exchanges`.
    }
  }
  const metadata = metadataOf(exchanges);
  const facts = signIn ?? refusedFacts(exchanges);
  const client = signIn && (await clientOf(signIn));
  const usable = signIn && client && { signIn, client };
  const refusal =
    signIn === undefined
      ? refusedSignIn(seen, credential)
      : {
          why: "its authorization server takes no way of authenticating a client that connect has",
        };
  // Without a credential only a server that asks for none says what it
  // speaks: one that does answers 401 first.
  const list =
    first?.status === undefined ||
    (first.status === 401 && credential === undefined)
      ? undefined
      : await listOf(server, credential);
  const found: Found = {
    url,
    first,
    usable,
    refusal: usable === undefined ? refusal : undefined,
    list,
    credential,
  };
  const verdict = verdictOf(found);
  return {
    lines: [
      `Answers: ${answerText(first?.status)}`,
      `Protocol version: ${versionText(list)}`,
      ...signInLines(found, facts, metadata),
      ...toolLines(found),
      `Verdict: ${verdict.text}`,
    ],
    oneClick: verdict.oneClick,
    toolsRead: list !== undefined && "tools" in list,
  };
};

/** What a server says of itself, and how it could be added. */
export interface ServerReport {
  /** A block of lines, its verdict last. */
  block: string;
  /** The verdict alone. */
  verdict: string;
  /** Whether it connects in one click (`registration: "dcr"`). */
  oneClick: boolean;
  /**
   * Whether its tools were read, and so judged by the verdict: a server
   * that asks for a sign-in lists them only to one signed in.
   */
  toolsRead: boolean;
}

/**
 * What the server at `url` says of itself and how it could be added.
 * Connect's discovery sends through the global `fetch`, so that is the
 * guarded one while this runs: check servers one after another.
 */
export const checkServer = async (
  { name, url }: Server,
  network: Network,
  credential?: Credential
): Promise<ServerReport> => {
  const seen: Seen = { exchanges: [], lookups: [] };
  const before = globalThis.fetch;
  globalThis.fetch = guardedFetch(new URL(url), network, seen);
  try {
    const { lines, oneClick, toolsRead } = await check(url, credential, seen);
    const shown = lines.map(printable);
    return {
      block: [
        printable(name ?? url),
        ...[printable(`Address: ${url}`), ...shown].map((line) => `  ${line}`),
      ].join("\n"),
      verdict: (shown.at(-1) ?? "").replace(/^Verdict: /u, ""),
      oneClick,
      toolsRead,
    };
  } finally {
    globalThis.fetch = before;
  }
};

/**
 * The release's connectors that serve a vendor's MCP server, by name, each
 * at its address as connect reaches it, settings included.
 */
const builtIns = async (): Promise<Server[]> => {
  const { connectorManifests, connectorEntries } =
    await import("../../apps/connect/build.ts");
  const manifests = await connectorManifests(connectorEntries());
  return manifests.flatMap(({ name, title, mcp }) =>
    mcp === undefined
      ? []
      : [{ name: title ?? name, url: mcpServerAddress(mcp) }]
  );
};

/** The credential in the environment `env`; its value is in no error. */
export const credentialIn = (
  env: Readonly<Record<string, string | undefined>>
): Credential | undefined => {
  const { MCP_CHECK_TOKEN: token, MCP_CHECK_HEADER: header } = env;
  if (token === undefined && header === undefined) {
    return undefined;
  }
  if (token !== undefined && header !== undefined) {
    throw new Error("Set MCP_CHECK_TOKEN or MCP_CHECK_HEADER, not both.");
  }
  const [name = "", ...rest] = header?.split(":") ?? ["authorization", token];
  const value = rest.join(":").trim();
  const key = connectorKeyHeaderSchema.safeParse(name.trim());
  // What a header can hold (RFC 9110 §5.5), in ASCII: `Headers` would quote
  // the value in its own error.
  if (!key.success || !/^[!-~](?:[\t -~]*[!-~])?$/u.test(value)) {
    throw new Error(
      "The credential can't go in a header. Set MCP_CHECK_TOKEN to a token, or MCP_CHECK_HEADER to `Name: value`, its name one connect doesn't set itself."
    );
  }
  return {
    header: key.data,
    value: header === undefined ? `Bearer ${value}` : value,
  };
};

/**
 * Whether a connector can name its server by `address`, as connect
 * reaches it (`mcpServerAddress`): its URL as the manifest has it, and
 * any settings an entry may fix, written as connect writes them.
 */
const isAddress = (address: string): boolean => {
  const declared = declaredAs(address);
  return (
    mcpManifestSchema.safeParse({ ...declared, registration: "dcr" }).success &&
    mcpServerAddress(declared) === address
  );
};

/** Why `url` can't be a connector's server address, if it can't. */
export const addressProblem = (url: string): string | undefined => {
  if (isAddress(url)) {
    return undefined;
  }
  const parsed = URL.parse(url);
  const written =
    parsed === null ? undefined : mcpServerAddress(declaredAs(parsed.href));
  return written !== undefined && isAddress(written)
    ? `Write the address as ${written}, the slash after its host included and its settings in name order: a connector names its server exactly so.`
    : "A server's address is an https URL without credentials or fragment, with in its query only settings an entry may fix: plain names and values, each name once, none that signing in uses.";
};

const nodeFetch = globalThis.fetch;

/** This machine's resolver: each server it has gets five seconds, once. */
const resolver = new Resolver({ timeout: 5000, tries: 1 });

export const internet: Network = {
  fetch: async (request) => await nodeFetch(request),
  addresses: async (host, type) => {
    try {
      return await (type === "A"
        ? resolver.resolve4(host)
        : resolver.resolve6(host));
    } catch (error) {
      const code = isRecord(error) ? error.code : undefined;
      if (code === "ENOTFOUND" || code === "ENODATA") {
        return [];
      }
      throw error;
    }
  },
};

const main = async (): Promise<void> => {
  const { positionals } = parseArgs({ allowPositionals: true });
  for (const url of positionals) {
    const problem = addressProblem(url);
    if (problem !== undefined) {
      throw new Error(problem);
    }
  }
  const credential = credentialIn(process.env);
  if (credential !== undefined && positionals.length !== 1) {
    throw new Error(
      "A credential is for one server: give that server's address alone."
    );
  }
  const servers: Server[] =
    positionals.length === 0
      ? await builtIns()
      : positionals.map((url) => ({ url }));
  for (const server of servers) {
    // oxlint-disable-next-line no-await-in-loop -- one server after another (`checkServer`)
    const { block } = await checkServer(server, internet, credential);
    process.stdout.write(`${block}\n\n`);
  }
};

if (import.meta.main) {
  await main();
}
