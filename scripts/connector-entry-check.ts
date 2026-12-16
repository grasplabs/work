/**
 * Checks a vendor's own MCP server before it becomes a connector of the
 * release: whether it answers, how it signs in, how Grasp gets a client
 * there and, with a credential, what class Grasp's rules give each of its
 * tools. Each server gets one block, its verdict last. It only reads: it
 * registers no client, signs in nowhere and calls no tool.
 *
 *   node scripts/connector-entry-check.ts [<server URL>…]
 *
 * Without a URL it checks the release's own connectors that serve a
 * vendor's MCP server. To read one server's tools, put its credential in
 * the environment, never on the command line, which a shell keeps:
 * MCP_CHECK_TOKEN for a bearer token, or MCP_CHECK_HEADER for a key in a
 * header of its own, as `Name: value`.
 */
import { resolve4, resolve6 } from "node:dns/promises";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import {
  connectorManifestSchema,
  mcpManifestSchema,
} from "@grasp-os/runtime/connector";
import {
  connectorKeyHeaderSchema,
  connectorToolNameSchema,
} from "@grasp-os/shared/connect";
import type { ToolClass } from "@grasp-os/shared/connect";
import { isRecord } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";

import {
  bearerChallenge,
  clientFor,
  discoverSignIn,
  dnsResolver,
  enteredClient,
  isPublicName,
} from "../apps/connect/src/mcp-discovery.ts";
import type { SignIn } from "../apps/connect/src/mcp-discovery.ts";
import { McpError, modernMcpServer } from "../apps/connect/src/mcp.ts";
import type { ListedServerTool } from "../apps/connect/src/mcp.ts";
import { readCapped } from "../apps/connect/src/oauth-client.ts";
import {
  isShallowJson,
  maxSchemaBytes,
} from "../apps/connect/src/served-schemas.ts";
import {
  classByRules,
  isDispatchKey,
  offeredValues,
  topProperties,
} from "../packages/runtime/src/connector/tool-rules.ts";

// Connect's own code decides: its discovery (mcp-discovery.ts) whether the
// sign-in can be used, its client (mcp.ts) whether the tools can be read,
// the manifest whether Grasp's app can be pinned there, and the runtime's
// rules which class a tool has. What is here sends their requests, keeps
// the answers, and says in words what they came to.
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

/** The most tools connect reads of one server (connector-providers.ts). */
const maxListedTools = 500;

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
const dnsAnswer = async (url: URL, network: Network): Promise<Response> => {
  const type = url.searchParams.get("type") === "AAAA" ? "AAAA" : "A";
  try {
    const found = await network.addresses(
      url.searchParams.get("name") ?? "",
      type
    );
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
 * which keeps every exchange in `exchanges`.
 */
const guardedFetch =
  (server: URL, network: Network, exchanges: Exchange[]): typeof fetch =>
  async (input, init) => {
    const asked = new Request(input, init);
    if (asked.url.startsWith(`${dnsResolver}?`)) {
      return await dnsAnswer(new URL(asked.url), network);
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
    exchanges.push(exchange);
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

/**
 * The metadata asked for in `exchanges`: of the server (its
 * protected-resource metadata) and of its authorization server, each
 * whether it was asked for and the last document that answered.
 */
const metadataOf = (exchanges: readonly Exchange[]) => {
  const of = (issuers: boolean) => {
    const asked = exchanges.filter(
      ({ method, url }) =>
        method === "GET" && issuerMetadataPath.test(url) === issuers
    );
    return {
      asked: asked.length > 0,
      json: asked.findLast(({ json }) => json !== undefined)?.json,
    };
  };
  return { resource: of(false), issuer: of(true) };
};

/**
 * A sign-in connect refused, as its metadata has it: what a reviewer reads
 * to see why. Undefined where no metadata answered.
 */
const refusedFacts = (
  exchanges: readonly Exchange[]
): Partial<SignIn> | undefined => {
  const { issuer, resource } = metadataOf(exchanges);
  if (issuer.json === undefined && resource.json === undefined) {
    return undefined;
  }
  const { json: found } = issuer;
  return {
    resource: textOf(resource.json?.resource),
    issuer:
      textOf(found?.issuer) ?? textsOf(resource.json?.authorization_servers)[0],
    authorizationEndpoint: textOf(found?.authorization_endpoint),
    tokenEndpoint: textOf(found?.token_endpoint),
    revocationEndpoint: textOf(found?.revocation_endpoint),
    registrationEndpoint: textOf(found?.registration_endpoint),
    metadataDocuments: found?.client_id_metadata_document_supported === true,
    authMethods: found && textsOf(found.token_endpoint_auth_methods_supported),
    scopes: textsOf(resource.json?.scopes_supported).join(" "),
  };
};

/** Why a first answer other than a 401 leaves connect no sign-in to learn. */
const refusedAnswer = (first: Exchange | undefined): string | undefined => {
  if (first?.status === undefined) {
    return "its address doesn't answer";
  }
  if (first.status >= 300 && first.status < 400) {
    return `its address redirects to ${first.location ?? "another"}, and connect follows no redirect: check the address it leads to`;
  }
  return first.status === 401
    ? undefined
    : `it answers ${first.status} to a request without a credential, and connect learns a sign-in only from a 401. If it takes a key, check it again with one`;
};

/**
 * What `exchanges` show of a sign-in connect's discovery refused; undefined
 * for a server that asks for a credential and has no OAuth metadata, which
 * takes a key. Only how far connect got: which of its checks refused an
 * answer is connect's to know, and the metadata is in the report.
 */
const refusedSignIn = (exchanges: readonly Exchange[]): string | undefined => {
  const [first] = exchanges;
  const answer = refusedAnswer(first);
  if (answer !== undefined) {
    return answer;
  }
  const { issuer, resource } = metadataOf(exchanges);
  if (resource.json === undefined) {
    if (
      bearerChallenge(first?.challenge ?? "")?.resource_metadata !== undefined
    ) {
      return resource.asked
        ? "the protected-resource metadata it names doesn't answer"
        : "connect refuses the address it names for its protected-resource metadata";
    }
    // No answer isn't a server without metadata, which would take a key.
    if (
      exchanges.some(
        ({ status }) => status === undefined || status === 429 || status >= 500
      )
    ) {
      return "its sign-in metadata couldn't be read just now: run the check again";
    }
    return issuer.json === undefined
      ? undefined
      : "it has authorization-server metadata but no protected-resource metadata, which connect needs (RFC 9728)";
  }
  if (!issuer.asked) {
    return "connect refuses its protected-resource metadata";
  }
  return issuer.json === undefined
    ? "its authorization server doesn't answer with its metadata"
    : "connect refuses its authorization server's metadata";
};

/**
 * How connect would get a client at `signIn`'s issuer, by connect's own
 * order (`clientFor`), which is only ever asked without a registration
 * endpoint, as it would register there. Undefined when the issuer takes
 * no way of authenticating a client that connect has.
 */
const clientOf = async (
  signIn: SignIn
): Promise<"itself" | "document" | "registered" | undefined> => {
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
      url,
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

/** How the server at `url` could be added, as one line. */
const verdictOf = async (
  url: string,
  signIn: SignIn | undefined,
  refusal: string | undefined,
  list: List | undefined,
  credential: Credential | undefined
): Promise<string> => {
  if (list !== undefined && "failed" in list && list.never) {
    return `cannot be added: connect can't read its tools. ${list.failed}`;
  }
  if (signIn === undefined) {
    // A key goes in its header whatever a server answers without one.
    const keyWorks =
      credential !== undefined && list !== undefined && "tools" in list;
    return refusal === undefined || keyWorks
      ? "needs a key, in the header its vendor's documentation names"
      : `cannot be added: ${refusal}`;
  }
  const client = await clientOf(signIn);
  if (client === undefined) {
    return "cannot be added: its authorization server takes no way of authenticating a client that connect has";
  }
  if (client !== "registered") {
    return "connects in one click";
  }
  const why = unpinnable(url, signIn);
  return why === undefined
    ? "needs Grasp's own registered app"
    : `needs each company's own client, as Grasp's app can't be pinned to its sign-in (${why})`;
};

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

/** `value` as a JSON Schema connect keeps: an object, shallow and small. */
const schemaOf = (value: unknown): Json | undefined =>
  isShallowJson(value) &&
  isRecord(value) &&
  new TextEncoder().encode(JSON.stringify(value)).byteLength <= maxSchemaBytes
    ? value
    : undefined;

/**
 * A server's tools `listed`, by the runtime's rules. A tool connect can't
 * read is left out as connect leaves it out (mcp-connectors.ts `toolOf`,
 * which runs only in a Worker): its name isn't one MCP allows or is there
 * twice, or a schema of it isn't of the depth and size connect reads.
 */
const checkTools = (listed: readonly ListedServerTool[]): CheckedTools => {
  const named = Map.groupBy(listed, ({ name }) => name);
  const tools: CheckedTool[] = [];
  const unreadable: string[] = [];
  for (const [name, [tool, ...others]] of named) {
    const schema = schemaOf(tool?.inputSchema);
    if (
      others.length > 0 ||
      !connectorToolNameSchema.safeParse(name).success ||
      schema === undefined ||
      (tool?.outputSchema !== undefined &&
        schemaOf(tool.outputSchema) === undefined)
    ) {
      unreadable.push(name);
      continue;
    }
    const hints = isRecord(tool?.annotations) ? tool.annotations : {};
    const ruled = {
      name,
      inputSchema: schema,
      annotations: {
        // The hints the rules read: only a change a server admits to.
        readOnlyHint: hints.readOnlyHint === false ? false : undefined,
        destructiveHint: hints.destructiveHint === true,
      },
    };
    tools.push({
      name,
      personal: classByRules(ruled, "personal"),
      shared: classByRules(ruled, "shared"),
      catchAll: catchAllInputs(schema),
    });
  }
  return { tools: tools.toSorted(byName), unreadable: unreadable.toSorted() };
};

/** What connect's client reads of `server`'s tool list with `credential`. */
const listOf = async (
  server: URL,
  credential: Credential | undefined
): Promise<List> => {
  let status: number | undefined;
  const client = modernMcpServer(server.href, async (request) => {
    const headers = new Headers(request.headers);
    if (credential !== undefined) {
      headers.set(credential.header, credential.value);
    }
    status = undefined;
    const response = await fetch(
      new Request(request, { headers, redirect: "manual" })
    );
    ({ status } = response);
    return response;
  });
  try {
    return await client.list(maxListedTools);
  } catch (error) {
    if (!(error instanceof McpError)) {
      return { failed: "It can't be read", never: false };
    }
    // An McpError's message is connect's own, never the server's words.
    // A list that was served and that connect still can't read is past one
    // of its limits, or malformed. Not so for a status or a JSON-RPC error
    // that turns the request down, as for a wrong credential, or a
    // connection that failed, which is the error's cause.
    return {
      failed: error.message,
      never:
        error.version === "unsupported" ||
        (status === 200 &&
          error.cause === undefined &&
          !error.message.startsWith("The server refused ")),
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
  return "speaks" in list
    ? `${list.speaks}, which connect speaks`
    : "none that connect could read its tools in";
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

const signInLines = (
  facts: Partial<SignIn> | undefined,
  refusal: string | undefined,
  pkce: boolean
): string[] => {
  const line = `Sign-in: ${refusal === undefined ? "connect can use it" : `connect can't use it, as ${refusal}`}`;
  if (facts === undefined) {
    return [refusal === undefined ? "Sign-in: no OAuth metadata found" : line];
  }
  const scopes = (facts.scopes ?? "").split(" ").filter((each) => each !== "");
  return [
    line,
    `Resource: ${facts.resource ?? "none named"}`,
    `Issuer: ${facts.issuer ?? "none named"}`,
    `Authorization endpoint: ${facts.authorizationEndpoint ?? "none found"}`,
    `Token endpoint: ${facts.tokenEndpoint ?? "none found"}`,
    `Revocation endpoint: ${facts.revocationEndpoint ?? "none named"}`,
    `Client: ${clientText(facts)}`,
    `Scopes: ${scopes.length === 0 ? "none named" : scopes.toSorted().join(" ")}`,
    `PKCE with S256: ${pkce ? "yes" : "no"}`,
  ];
};

const names = (those: readonly string[]): string =>
  those.length === 0 ? "none" : those.join(", ");

const toolLines = (
  list: List | undefined,
  credential: Credential | undefined
): string[] => {
  if (credential === undefined) {
    return ["Tools: not read, as no credential was given"];
  }
  if (list === undefined || "failed" in list) {
    return [`Tools: not read. ${list?.failed ?? "It doesn't answer"}`];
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

/** Checks one server through the global `fetch`, which `guardedFetch` is. */
const check = async (
  url: string,
  credential: Credential | undefined,
  exchanges: Exchange[]
): Promise<string[]> => {
  const server = new URL(url);
  if (!(await isPublicName(server))) {
    return [
      "Verdict: cannot be added: its host doesn't resolve to public internet addresses alone",
    ];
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
      await fetch(`${server.origin}/.well-known/oauth-authorization-server`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      // It has none.
    }
  }
  const asked = [...exchanges];
  const refusal = signIn === undefined ? refusedSignIn(asked) : undefined;
  // Without a credential only a server that asks for none says what it
  // speaks: one that does answers 401 first.
  const list =
    first?.status === undefined ||
    (first.status === 401 && credential === undefined)
      ? undefined
      : await listOf(server, credential);
  const pkce =
    // Connect uses no sign-in without it.
    signIn !== undefined ||
    textsOf(
      metadataOf(asked).issuer.json?.code_challenge_methods_supported
    ).includes("S256");
  return [
    `Answers: ${answerText(first?.status)}`,
    `Protocol version: ${versionText(list)}`,
    ...signInLines(signIn ?? refusedFacts(asked), refusal, pkce),
    ...toolLines(list, credential),
    `Verdict: ${await verdictOf(url, signIn, refusal, list, credential)}`,
  ];
};

/**
 * What the server at `url` says of itself and how it could be added, as a
 * block of lines, its verdict last. Connect's discovery sends through the
 * global `fetch`, so that is the guarded one while this runs: check servers
 * one after another.
 */
export const checkServer = async (
  { name, url }: Server,
  network: Network,
  credential?: Credential
): Promise<string> => {
  const exchanges: Exchange[] = [];
  const before = globalThis.fetch;
  globalThis.fetch = guardedFetch(new URL(url), network, exchanges);
  try {
    const lines = await check(url, credential, exchanges);
    return [
      name ?? url,
      ...[`Address: ${url}`, ...lines].map((line) => `  ${line}`),
    ]
      .map(printable)
      .join("\n");
  } finally {
    globalThis.fetch = before;
  }
};

/** The release's connectors that serve a vendor's MCP server, by name. */
const builtIns = async (): Promise<Server[]> => {
  const folder = path.join(import.meta.dirname, "../packages/connectors");
  const manifests = await Promise.all(
    readdirSync(folder)
      .toSorted()
      .map((name) => path.join(folder, name, "src/index.ts"))
      .filter((entry) => existsSync(entry))
      .map(async (entry) => {
        const module: unknown = await import(entry);
        const connector = isRecord(module) ? module.default : undefined;
        return connectorManifestSchema.parse(
          isRecord(connector) ? connector.manifest : undefined
        );
      })
  );
  return manifests.flatMap(({ title, mcp }) =>
    mcp === undefined ? [] : [{ name: title, url: mcp.url }]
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

/** Whether a connector can name its server by `url`, as the manifest has it. */
const isAddress = (url: string): boolean =>
  mcpManifestSchema.safeParse({ url, registration: "dcr" }).success;

/** Why `url` can't be a connector's server address, if it can't. */
export const addressProblem = (url: string): string | undefined => {
  if (isAddress(url)) {
    return undefined;
  }
  const written = URL.parse(url)?.href;
  return written !== undefined && isAddress(written)
    ? `Write the address as ${written}, the slash at its end included: a connector names its server exactly so.`
    : "A server's address is an https URL without credentials, query or fragment.";
};

const nodeFetch = globalThis.fetch;

const internet: Network = {
  fetch: async (request) => await nodeFetch(request),
  addresses: async (host, type) => {
    try {
      return await (type === "A" ? resolve4(host) : resolve6(host));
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
    const block = await checkServer(server, internet, credential);
    process.stdout.write(`${block}\n\n`);
  }
};

if (import.meta.main) {
  await main();
}
