import { connectorToolNameSchema } from "@grasp-os/shared/connect";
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

// What a vendor's MCP server says of itself, read as connect would read it
// (scripts/connector-entry-check.ts). Connect's own code decides: its
// discovery (mcp-discovery.ts) whether the sign-in can be used, its client
// (mcp.ts) which protocol version is spoken, and the runtime's rules which
// class a tool has. What is here sends their requests, keeps the answers,
// and says in words what they came to.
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

/** The name every request goes out under. */
const clientName = "probe";

/**
 * A deployment's address, as connect's code wants one to build a client
 * from. Nothing is sent to it, nor is it sent to anyone.
 */
const placeholderOrigin = "https://probe.example";

/** The most tools connect reads of one server (connector-providers.ts). */
const maxListedTools = 500;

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

/** A server's sign-in as its metadata has it, whatever connect makes of it. */
export interface SignInFacts {
  resource: string | undefined;
  issuer: string | undefined;
  authorizationEndpoint: string | undefined;
  tokenEndpoint: string | undefined;
  revocationEndpoint: string | undefined;
  /** Where clients register themselves (RFC 7591), if they may. */
  registrationEndpoint: string | undefined;
  clientIdMetadataDocuments: boolean;
  /** Sorted, so that two runs can be compared. */
  scopes: string[];
  pkceS256: boolean;
}

/** A tool by the rules: its class on a person's own and a shared connection. */
export interface CheckedTool {
  name: string;
  personal: ToolClass;
  shared: ToolClass;
  /** For one that does whatever its input says: the inputs that say it. */
  catchAll: string[];
}

/** A server's tool list by the rules, each list sorted by name. */
export interface CheckedTools {
  tools: CheckedTool[];
  /** Tools connect keeps out of its list, as it can't read them. */
  unreadable: string[];
}

export type Verdict =
  | { kind: "one-click" }
  | { kind: "own-app" }
  | { kind: "key" }
  | { kind: "refused"; why: string };

/** What the check found of one server. */
export interface Report {
  name: string | undefined;
  url: string;
  /** The status its address answered a request without a credential with. */
  status: number | undefined;
  /** The protocol version it was read in; undefined if none was. */
  protocolVersion: string | undefined;
  signIn: SignInFacts | undefined;
  /** Undefined without a credential; a string says why it has none. */
  tools: CheckedTools | string | undefined;
  verdict: Verdict;
}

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

/** The metadata documents among `exchanges`, as connect came to them last. */
const documentsOf = (exchanges: readonly Exchange[]) => {
  const documents = exchanges.filter(({ json }) => json !== undefined);
  const ofIssuer = ({ url }: Exchange) => issuerMetadataPath.test(url);
  return {
    resource: documents.findLast((each) => !ofIssuer(each))?.json,
    issuer: documents.findLast(ofIssuer)?.json,
  };
};

/** The sign-in `exchanges` found metadata of, if they found any. */
const signInFactsOf = (
  exchanges: readonly Exchange[]
): SignInFacts | undefined => {
  const { resource, issuer } = documentsOf(exchanges);
  if (resource === undefined && issuer === undefined) {
    return undefined;
  }
  // The challenge's scope goes before the metadata's, as connect has it.
  const asked = bearerChallenge(exchanges[0]?.challenge ?? "")?.scope;
  const scopes =
    asked === undefined
      ? textsOf(resource?.scopes_supported)
      : asked.split(" ");
  return {
    resource: textOf(resource?.resource),
    issuer:
      textOf(issuer?.issuer) ?? textsOf(resource?.authorization_servers)[0],
    authorizationEndpoint: textOf(issuer?.authorization_endpoint),
    tokenEndpoint: textOf(issuer?.token_endpoint),
    revocationEndpoint: textOf(issuer?.revocation_endpoint),
    registrationEndpoint: textOf(issuer?.registration_endpoint),
    clientIdMetadataDocuments:
      issuer?.client_id_metadata_document_supported === true,
    scopes: scopes.filter((scope) => scope !== "").toSorted(),
    pkceS256: textsOf(issuer?.code_challenge_methods_supported).includes(
      "S256"
    ),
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
  if (first.status === 200) {
    return "it answers without a sign-in, and connect learns how to sign in only from a server that asks for it";
  }
  return first.status === 401
    ? undefined
    : `it answers ${first.status} to a request without a sign-in, where connect needs a 401 to learn how to sign in`;
};

/**
 * Why a server that asks for a sign-in, and whose protected-resource
 * metadata wasn't found, can't be added; undefined when it has no OAuth at
 * all. No answer isn't a server without metadata, which would take a key.
 */
const missingMetadata = (
  named: boolean,
  hasIssuer: boolean,
  exchanges: readonly Exchange[]
): string | undefined => {
  if (named) {
    return "the protected-resource metadata it names can't be read";
  }
  if (
    exchanges.some(
      ({ method, status }) =>
        method === "GET" &&
        (status === undefined || status === 429 || status >= 500)
    )
  ) {
    return "its sign-in metadata couldn't be read just now: run the check again";
  }
  return hasIssuer
    ? "it has authorization-server metadata on its own origin but no protected-resource metadata, which connect needs (RFC 9728)"
    : undefined;
};

/**
 * Why connect's discovery turned down the sign-in `exchanges` show of
 * `server`, in the order it checks; undefined for a server that asks for a
 * credential and has no OAuth metadata, which takes a key. Connect says
 * only that it can't use a sign-in, so this reads its answers again to
 * name the cause: it never decides whether one can be used.
 */
const refusedSignIn = (
  server: URL,
  exchanges: readonly Exchange[]
): string | undefined => {
  const [first] = exchanges;
  const answer = refusedAnswer(first);
  if (answer !== undefined) {
    return answer;
  }
  const named = bearerChallenge(first?.challenge ?? "")?.resource_metadata;
  if (named !== undefined && URL.parse(named)?.origin !== server.origin) {
    return "it names protected-resource metadata that isn't on its own origin";
  }
  const { resource, issuer } = documentsOf(exchanges);
  if (resource === undefined) {
    return missingMetadata(
      named !== undefined,
      issuer !== undefined,
      exchanges
    );
  }
  if (URL.parse(textOf(resource.resource) ?? "")?.href !== server.href) {
    return `its protected-resource metadata is for ${textOf(resource.resource) ?? "no address"}, not for this one`;
  }
  const [issuerNamed] = textsOf(resource.authorization_servers);
  if (issuerNamed === undefined) {
    return "its protected-resource metadata names no authorization server";
  }
  if (issuer === undefined) {
    return "its authorization server has no metadata connect can read";
  }
  if (issuer.issuer !== issuerNamed) {
    return "its authorization server's metadata names another issuer";
  }
  if (!textsOf(issuer.code_challenge_methods_supported).includes("S256")) {
    return "its authorization server doesn't offer PKCE with S256";
  }
  return "connect refuses its sign-in metadata: a part of it is missing or malformed, or a host it names isn't on the public internet";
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

const signInVerdict = async (
  server: URL,
  signIn: SignIn | undefined,
  exchanges: readonly Exchange[]
): Promise<Verdict> => {
  if (signIn === undefined) {
    const why = refusedSignIn(server, exchanges);
    return why === undefined ? { kind: "key" } : { kind: "refused", why };
  }
  const client = await clientOf(signIn);
  if (client === undefined) {
    return {
      kind: "refused",
      why: "its authorization server takes no way of authenticating a client that connect has",
    };
  }
  return { kind: client === "registered" ? "own-app" : "one-click" };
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
export const checkTools = (
  listed: readonly ListedServerTool[]
): CheckedTools => {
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
): Promise<
  | { tools: ListedServerTool[]; speaks: string }
  | { failed: string; unsupported: boolean }
> => {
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
    // An McpError's message is connect's own, never the server's words.
    return {
      failed: error instanceof McpError ? error.message : "It can't be read",
      unsupported: error instanceof McpError && error.version === "unsupported",
    };
  } finally {
    await client.close();
  }
};

/** Checks one server through the global `fetch`, which `guardedFetch` is. */
const check = async (
  { name, url }: { name?: string | undefined; url: string },
  credential: Credential | undefined,
  exchanges: Exchange[]
): Promise<Report> => {
  const server = new URL(url);
  const report = { name, url };
  if (!(await isPublicName(server))) {
    return {
      ...report,
      status: undefined,
      protocolVersion: undefined,
      signIn: undefined,
      tools: undefined,
      verdict: {
        kind: "refused",
        why: "its host has no address on the public internet",
      },
    };
  }
  let signIn: SignIn | undefined;
  try {
    signIn = await discoverSignIn(server);
  } catch {
    signIn = undefined;
  }
  const [first] = exchanges;
  if (first?.status === 401 && documentsOf(exchanges).resource === undefined) {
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
  const found = [...exchanges];
  // Without a credential only a server that asks for none says what it
  // speaks: one that does answers 401 first.
  const list =
    first?.status === undefined ||
    (first.status === 401 && credential === undefined)
      ? undefined
      : await listOf(server, credential);
  const unsupported =
    list !== undefined && "failed" in list && list.unsupported;
  let tools: Report["tools"];
  if (credential !== undefined && list !== undefined) {
    tools = "failed" in list ? list.failed : checkTools(list.tools);
  }
  return {
    ...report,
    status: first?.status,
    protocolVersion:
      list !== undefined && "speaks" in list ? list.speaks : undefined,
    signIn: signInFactsOf(found),
    tools,
    verdict: unsupported
      ? { kind: "refused", why: "it speaks no protocol version connect does" }
      : await signInVerdict(server, signIn, found),
  };
};

/**
 * What the server at `url` says of itself, and how it could be added.
 * Connect's discovery sends through the global `fetch`, so that is the
 * guarded one while this runs: check servers one after another.
 */
export const checkServer = async (
  server: { name?: string | undefined; url: string },
  network: Network,
  credential?: Credential
): Promise<Report> => {
  const exchanges: Exchange[] = [];
  const before = globalThis.fetch;
  globalThis.fetch = guardedFetch(new URL(server.url), network, exchanges);
  try {
    return await check(server, credential, exchanges);
  } finally {
    globalThis.fetch = before;
  }
};

/** A verdict as one line. */
export const verdictText = (verdict: Verdict): string => {
  switch (verdict.kind) {
    case "one-click": {
      return "connects in one click";
    }
    case "own-app": {
      return "needs Grasp's own registered app";
    }
    case "key": {
      return "needs a key, in the header its vendor's documentation names";
    }
    case "refused": {
      return `cannot be added: ${verdict.why}`;
    }
    default: {
      return verdict satisfies never;
    }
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

const versionText = ({ status, protocolVersion, tools }: Report): string => {
  if (protocolVersion !== undefined) {
    return `${protocolVersion}, which connect speaks`;
  }
  return status === 401 && tools === undefined
    ? "not known, as it says so only once signed in"
    : "none that connect could read its tools in";
};

const registrationText = (signIn: SignInFacts): string => {
  const ways = [
    ...(signIn.registrationEndpoint === undefined
      ? []
      : [
          `registers clients by itself at ${signIn.registrationEndpoint} (its metadata offers it; not exercised)`,
        ]),
    ...(signIn.clientIdMetadataDocuments
      ? [
          "takes a client ID metadata document (its metadata says so; not exercised)",
        ]
      : []),
  ];
  return ways.length === 0
    ? "only one registered beforehand at the vendor"
    : ways.join("; ");
};

const signInLines = (signIn: SignInFacts | undefined): string[] => {
  if (signIn === undefined) {
    return ["Sign-in: no OAuth metadata found"];
  }
  return [
    `Issuer: ${signIn.issuer ?? "none named"}`,
    `Authorization endpoint: ${signIn.authorizationEndpoint ?? "none found"}`,
    `Token endpoint: ${signIn.tokenEndpoint ?? "none found"}`,
    `Revocation endpoint: ${signIn.revocationEndpoint ?? "none named"}`,
    `Client: ${registrationText(signIn)}`,
    `Scopes: ${signIn.scopes.length === 0 ? "none named" : signIn.scopes.join(" ")}`,
    `PKCE with S256: ${signIn.pkceS256 ? "yes" : "no"}`,
  ];
};

const names = (those: readonly string[]): string =>
  those.length === 0 ? "none" : those.join(", ");

const toolLines = (tools: Report["tools"]): string[] => {
  if (tools === undefined) {
    return ["Tools: not read, as no credential was given"];
  }
  if (typeof tools === "string") {
    return [`Tools: not read. ${tools}`];
  }
  return [
    `Tools: ${tools.tools.length}, with their class on a person's own connection and on a shared one`,
    ...tools.tools.map(
      ({ name, personal, shared }) =>
        `  ${name}: ${personal === shared ? personal : `${personal}, ${shared}`}`
    ),
    `Refused by name: ${names(tools.tools.filter(({ shared }) => shared === "never").map(({ name }) => name))}`,
    `Catch-all tools: ${names(tools.tools.filter(({ catchAll }) => catchAll.length > 0).map(({ name, catchAll }) => `${name} (takes any ${catchAll.join(" and ")})`))}`,
    `Left out, as connect can't read them: ${names(tools.unreadable)}`,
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

/** A report as a block of lines, its verdict last. */
export const reportText = (report: Report): string =>
  [
    report.name ?? report.url,
    ...[
      `Address: ${report.url}`,
      `Answers: ${answerText(report.status)}`,
      `Protocol version: ${versionText(report)}`,
      ...signInLines(report.signIn),
      ...toolLines(report.tools),
      `Verdict: ${verdictText(report.verdict)}`,
    ].map((line) => `  ${line}`),
  ]
    .map(printable)
    .join("\n");
