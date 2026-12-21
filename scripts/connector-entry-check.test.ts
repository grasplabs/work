import { isRecord } from "@grasp-os/shared/json";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import {
  addressProblem,
  checkServer,
  credentialIn,
} from "./connector-entry-check.ts";
import type { Credential } from "./connector-entry-check.ts";

// A made-up vendor, whole: its MCP server, its metadata and its DNS. What
// can go wrong, and what each test holds the check to:
// - It calls a sign-in usable that connect would refuse, or the reverse.
// - It reports as a fact what it couldn't read, or contradicts itself.
// - It registers a client, or asks a token endpoint for anything.
// - It says who asks.
// - It sends the credential anywhere but to the server, or prints it.
// - It prints a server's control characters to a terminal.

const url = "https://mcp.vendor.test/mcp";
const issuer = "https://login.vendor.test";
const resourceUrl =
  "https://mcp.vendor.test/.well-known/oauth-protected-resource/mcp";
const issuerUrl = `${issuer}/.well-known/oauth-authorization-server`;

const resource = {
  resource: url,
  authorization_servers: [issuer],
  scopes_supported: ["write", "read"],
};
const authorizationServer = {
  issuer,
  authorization_endpoint: `${issuer}/authorize`,
  token_endpoint: `${issuer}/token`,
  code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
};

const tools = [
  {
    name: "search_notes",
    inputSchema: { type: "object", properties: { query: { type: "string" } } },
  },
  { name: "delete_note", inputSchema: { type: "object" } },
  {
    name: "call_api",
    inputSchema: {
      type: "object",
      properties: {
        method: { type: "string", enum: ["GET", "POST"] },
        path: { type: "string" },
      },
    },
  },
  {
    name: "run",
    inputSchema: { type: "object", properties: { action: { type: "string" } } },
  },
  {
    name: "update_note",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["rename", "move"] },
        path: { type: "string", enum: ["/a", "/b"] },
      },
    },
  },
  { name: "no_schema", inputSchema: "text" },
  {
    name: "odd_header",
    inputSchema: {
      type: "object",
      properties: { a: { type: "string", "x-mcp-header": "not a token" } },
    },
  },
];

interface Sent {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
}

type Answer = (request: Request, body: string) => Response;

const json =
  (value: unknown): Answer =>
  () =>
    Response.json(value);

/** The JSON-RPC answer to the request `body` is. */
const rpc = (body: string, answer: object, init?: ResponseInit): Response => {
  const message: unknown = JSON.parse(body);
  return Response.json(
    { jsonrpc: "2.0", id: isRecord(message) ? message.id : null, ...answer },
    init
  );
};

const listing =
  (listed: readonly object[]): Answer =>
  (_request, body) =>
    rpc(body, { result: { resultType: "complete", tools: listed } });

const credential: Credential = { header: "x-api-key", value: "made-up-key" };

/**
 * The server: `status` without the credential, and with it what `answer`
 * says, its tools by default.
 */
const mcp =
  (answer: Answer = listing(tools), status = 401): Answer =>
  (request, body) =>
    request.headers.get(credential.header) === credential.value
      ? answer(request, body)
      : new Response(null, { status });

/**
 * A network of only `answers`, by address; anything else answers 404. A
 * host has `addresses`, unless it is `unresolved`: then its lookup fails.
 */
const networkOf = (
  answers: Readonly<Record<string, Answer>>,
  addresses = ["203.0.114.7"],
  unresolved?: string
) => {
  const sent: Sent[] = [];
  return {
    sent,
    addresses: async (host: string, type: "A" | "AAAA") =>
      host === unresolved
        ? await Promise.reject(new Error("queryA ETIMEOUT"))
        : await Promise.resolve(type === "A" ? addresses : []),
    fetch: async (request: Request) => {
      const body = await request.text();
      sent.push({
        method: request.method,
        url: request.url,
        headers: Object.fromEntries(request.headers),
        body,
      });
      return (
        answers[request.url]?.(request, body) ??
        new Response(null, { status: 404 })
      );
    },
  };
};

const vendor = (issuerMetadata: object, answer?: Answer) =>
  networkOf({
    [url]: mcp(answer),
    [resourceUrl]: json(resource),
    [issuerUrl]: json({ ...authorizationServer, ...issuerMetadata }),
  });

const challenged =
  (value: string): Answer =>
  () =>
    new Response(null, {
      status: 401,
      headers: { "www-authenticate": value },
    });

const status =
  (code: number): Answer =>
  () =>
    new Response(null, { status: code });

/** The address MCP 2025-03-26 had the authorization server's metadata at. */
const olderUrl =
  "https://mcp.vendor.test/.well-known/oauth-authorization-server";

const registers = { registration_endpoint: `${issuer}/register` };
const document = { client_id_metadata_document_supported: true };

/** Each server's verdict, without a credential. */
const verdicts = {
  // Its tools are read and a catch-all among them, but what it answers
  // without a credential decides first.
  "catch-all tools listed to anyone": [
    networkOf({ [url]: listing(tools) }),
    "may need a key: it answers 200 to a request without a credential",
  ],
  "a client ID metadata document": [
    vendor(document),
    "connects in one click, by its metadata: no registration or sign-in was tried, and its tools were not read",
  ],
  "no way for a client to register": [
    vendor({}),
    "needs Grasp's own registered app",
  ],
  "a sign-in Grasp's app can't be pinned to": [
    vendor({ token_endpoint: `${issuer}:8443/token?tenant=one` }),
    "needs each company's own client, as Grasp's app can't be pinned to its sign-in (tokenEndpoint: ",
  ],
  "authorization-server metadata connect refuses": [
    vendor({ issuer: "https://other.test" }),
    "cannot be added with a sign-in: connect refuses its authorization server's metadata",
  ],
  "an authorization server without metadata": [
    networkOf({ [url]: mcp(), [resourceUrl]: json(resource) }),
    "cannot be added with a sign-in: its authorization server has no metadata",
  ],
  // Its authorization server is never asked.
  "protected-resource metadata connect refuses": [
    networkOf({
      [url]: mcp(),
      [resourceUrl]: json({
        ...resource,
        authorization_servers: ["http://login.vendor.test"],
      }),
    }),
    "cannot be added with a sign-in: connect refuses its protected-resource metadata",
  ],
  "metadata on another origin": [
    networkOf({
      [url]: challenged('Bearer resource_metadata="https://other.test/meta"'),
    }),
    "cannot be added with a sign-in: connect refuses the address it names",
  ],
  "only the older authorization-server metadata": [
    networkOf({
      [url]: mcp(),
      [olderUrl]: json(authorizationServer),
    }),
    "cannot be added with a sign-in: it has authorization-server metadata but no protected-resource metadata",
  ],
  "JSON that isn't metadata": [
    networkOf({
      [url]: mcp(),
      [resourceUrl]: json({ status: "ok" }),
      [olderUrl]: json({ status: "ok" }),
    }),
    "may need a key: it asks for a credential (401) and has no OAuth metadata",
  ],
  "a Bearer challenge and no OAuth": [
    networkOf({ [url]: challenged('Bearer realm="vendor"') }),
    "may need a key: it asks for a credential (401, with a Bearer challenge) and has no OAuth metadata",
  ],
  "protected-resource metadata that is down": [
    networkOf({ [url]: mcp(), [resourceUrl]: status(503) }),
    "could not check: its protected-resource metadata answered 503",
  ],
  "protected-resource metadata that redirects": [
    networkOf({ [url]: mcp(), [resourceUrl]: status(302) }),
    "could not check: its protected-resource metadata answered 302",
  ],
  "protected-resource metadata that isn't JSON": [
    networkOf({ [url]: mcp(), [resourceUrl]: () => new Response("<html>") }),
    "could not check: its protected-resource metadata couldn't be read",
  ],
  "protected-resource metadata too large": [
    networkOf({
      [url]: mcp(),
      [resourceUrl]: json({ ...resource, more: "x".repeat(2 * 1024 * 1024) }),
    }),
    "could not check: its protected-resource metadata couldn't be read",
  ],
  "authorization-server metadata that doesn't answer": [
    networkOf({
      [url]: mcp(),
      [resourceUrl]: json(resource),
      [issuerUrl]: () => {
        throw new DOMException("Too slow", "TimeoutError");
      },
    }),
    "could not check: its authorization server's metadata didn't answer",
  ],
  "an authorization server whose DNS lookup fails": [
    networkOf(
      { [url]: mcp(), [resourceUrl]: json(resource) },
      undefined,
      "login.vendor.test"
    ),
    "could not check: the DNS lookup of login.vendor.test failed",
  ],
  "an address that is down": [
    networkOf({ [url]: status(503) }),
    "could not check: its address answered 503",
  ],
  "a 403 without a credential": [
    networkOf({ [url]: mcp(undefined, 403) }),
    "cannot be added with a sign-in: it answers 403",
  ],
  "a redirect": [
    networkOf({
      [url]: () =>
        new Response(null, {
          status: 308,
          headers: { location: "https://new.vendor.test/mcp" },
        }),
    }),
    "cannot be added with a sign-in: its address redirects to https://new.vendor.test/mcp",
  ],
  "a private address": [
    networkOf({ [url]: mcp() }, ["10.0.0.1"]),
    "cannot be added: its host doesn't resolve to public",
  ],
} as const;

/** `address` with `username` and `password` in it, as a URL writes them. */
const withUserInfo = (
  address: string,
  username: string,
  password: string
): string => {
  const built = new URL(address);
  built.username = username;
  built.password = password;
  return built.href;
};

const tool = { name: "get_note", inputSchema: { type: "object" } };

/** The report on a server whose authorization server's metadata wasn't read. */
const unreadIssuer = (signIn: string, verdict: string) => [
  "Answers: yes, and asks for a sign-in or a key (401)",
  "Protocol version: not known, as no tools were read",
  `Sign-in: ${signIn}`,
  `Resource: ${url}`,
  `Issuer: ${issuer}`,
  "Authorization endpoint: not known",
  "Token endpoint: not known",
  "Revocation endpoint: not known",
  "Client: not known",
  "Scopes: read write",
  "PKCE with S256: not known",
  "Tools: not read, as no credential was given",
  `Verdict: ${verdict}`,
];

/** Each server's verdict, with its credential. */
/** Its tools without the catch-alls, which leave a server to a person. */
const plainTools = tools.filter(
  ({ name }) => name !== "call_api" && name !== "run"
);

const judged =
  "needs a person's judgement: call_api, run do whatever their input says, which may pay, delete or reach other people";

const verdictsWithCredential = {
  "a 403 without its key": [
    networkOf({ [url]: mcp(listing(plainTools), 403) }),
    "connects with a key in a header: its tools were read with the one given",
  ],
  "a 400 without its key": [
    networkOf({ [url]: mcp(listing(plainTools), 400) }),
    "connects with a key in a header: its tools were read with the one given",
  ],
  "catch-all tools": [networkOf({ [url]: mcp() }), judged],
  "catch-all tools, behind a sign-in that takes one click": [
    vendor(registers),
    judged,
  ],
  "only tools Grasp never runs": [
    networkOf({
      [url]: mcp(listing([{ name: "delete_note", inputSchema: {} }])),
    }),
    "cannot be added: Grasp runs none of its tools",
  ],
  // Grasp runs none of its tools, whatever else the one it has does.
  "only tools Grasp never runs, a catch-all among them": [
    networkOf({
      [url]: mcp(
        listing([
          {
            name: "delete_items",
            inputSchema: {
              type: "object",
              properties: { action: { type: "string" } },
            },
          },
        ])
      ),
    }),
    "cannot be added: Grasp runs none of its tools",
  ],
  // A catch-all Grasp never runs leaves nothing to judge.
  "a catch-all Grasp never runs, among tools it runs": [
    networkOf({
      [url]: mcp(
        listing([
          ...plainTools,
          {
            name: "delete_items",
            inputSchema: {
              type: "object",
              properties: { action: { type: "string" } },
            },
          },
        ]),
        403
      ),
    }),
    "connects with a key in a header: its tools were read with the one given",
  ],
  // The judgement doesn't hide what its sign-in needs besides.
  "catch-all tools, behind a sign-in that needs Grasp's app": [
    vendor({}),
    `${judged}. It also needs Grasp's own registered app`,
  ],
  "more tools than connect reads": [
    vendor(
      registers,
      listing(
        Array.from({ length: 501 }, (_, at) => ({ ...tool, name: `t${at}` }))
      )
    ),
    "cannot be added: connect can't read its tools. The server lists more tools",
  ],
  "a list that never ends": [
    vendor(registers, (_request, body) =>
      rpc(body, { result: { tools: [], nextCursor: "more" } })
    ),
    "cannot be added: connect can't read its tools. The server lists more pages",
  ],
  "a list too large": [
    networkOf({
      [url]: mcp(listing([{ ...tool, description: "x".repeat(1024 * 1024) }])),
    }),
    "cannot be added: connect can't read its tools. The response is over",
  ],
  "a malformed list": [
    vendor(registers, (_request, body) => rpc(body, { result: { tools: 1 } })),
    "cannot be added: connect can't read its tools. The server's tool list isn't",
  ],
  "no version connect speaks": [
    vendor(registers, (_request, body) =>
      rpc(
        body,
        {
          error: {
            code: -32_022,
            message: "Unsupported protocol version",
            data: { supported: ["2024-11-05"] },
          },
        },
        { status: 400 }
      )
    ),
    "cannot be added: connect can't read its tools. The server speaks no protocol",
  ],
  "a tool list read": [
    vendor(registers, listing(plainTools)),
    "connects in one click, by its metadata: no registration or sign-in was tried",
  ],
  "a key it refuses, and no OAuth": [
    networkOf({ [url]: mcp(status(403)) }),
    "may need a key: it asks for a credential (401) and has no OAuth metadata. Its tools couldn't be read with the one given",
  ],
  "a page instead of its tools": [
    vendor(registers, () => new Response("<html>Sign in</html>")),
    "connects in one click, by its metadata: no registration or sign-in was tried, and its tools were not read",
  ],
  // What turns the credential down says nothing of the server.
  "a credential it refuses": [
    vendor(registers, status(403)),
    "connects in one click, by its metadata: no registration or sign-in was tried, and its tools were not read",
  ],
  "a credential it refuses in JSON-RPC": [
    vendor(registers, (_request, body) =>
      rpc(body, { error: { code: -32_001, message: "Unauthorized" } })
    ),
    "connects in one click, by its metadata: no registration or sign-in was tried, and its tools were not read",
  ],
} as const;

/** Whole reports, without a credential: the lines after the address. */
const reports = {
  "that asks for no credential": [
    networkOf({ [url]: listing([tool]) }),
    [
      "Answers: yes, with 200 to a request without a credential",
      "Protocol version: 2026-07-28, which connect speaks",
      "Sign-in: connect can't use it, as it answers 200 to a request without a credential, and connect learns a sign-in only from a 401. If it takes a key, check it again with one",
      "Tools: 1, with their class on a person's own connection and on a shared one",
      "  get_note: read-own, read-company",
      "Refused by name: none",
      "Catch-all tools: none",
      "Left out, as connect can't read them: none",
      "Verdict: may need a key: it answers 200 to a request without a credential, and connect learns a sign-in only from a 401. If it takes a key, check it again with one",
    ],
  ],
  "that answers with a page": [
    networkOf({ [url]: () => new Response("<html>Sign in</html>") }),
    [
      "Answers: yes, with 200 to a request without a credential",
      "Protocol version: not known, as its tools could not be read",
      "Sign-in: connect can't use it, as it answers 200 to a request without a credential, and connect learns a sign-in only from a 401. If it takes a key, check it again with one",
      "Tools: could not be read. No readable answer to tools/list",
      "Verdict: may need a key: it answers 200 to a request without a credential, and connect learns a sign-in only from a 401. If it takes a key, check it again with one",
    ],
  ],
  "whose other authorization-server metadata is down": [
    networkOf({
      [url]: mcp(),
      [resourceUrl]: json(resource),
      [issuerUrl]: json({ issuer }),
      [`${issuer}/.well-known/openid-configuration`]: status(503),
    }),
    [
      "Answers: yes, and asks for a sign-in or a key (401)",
      "Protocol version: not known, as no tools were read",
      "Sign-in: could not check, as its authorization server's metadata answered 503",
      `Resource: ${url}`,
      `Issuer: ${issuer}`,
      "Authorization endpoint: none named",
      "Token endpoint: none named",
      "Revocation endpoint: none named",
      "Client: only one registered beforehand at the vendor",
      "Scopes: read write",
      "PKCE with S256: no",
      "Tools: not read, as no credential was given",
      "Verdict: could not check: its authorization server's metadata answered 503",
    ],
  ],
  "whose metadata a firewall blocks": [
    networkOf({ [url]: mcp(), [resourceUrl]: status(403) }),
    [
      "Answers: yes, and asks for a sign-in or a key (401)",
      "Protocol version: not known, as no tools were read",
      "Sign-in: could not check, as its protected-resource metadata answered 403",
      "Tools: not read, as no credential was given",
      "Verdict: could not check: its protected-resource metadata answered 403",
    ],
  ],
  "whose tools can't be read without a credential": [
    networkOf({ [url]: status(403) }),
    [
      "Answers: yes, with 403 to a request without a credential",
      "Protocol version: not known, as its tools could not be read",
      "Sign-in: connect can't use it, as it answers 403 to a request without a credential, and connect learns a sign-in only from a 401. If it takes a key, check it again with one",
      "Tools: could not be read. The server answered 403",
      "Verdict: cannot be added with a sign-in: it answers 403 to a request without a credential, and connect learns a sign-in only from a 401. If it takes a key, check it again with one",
    ],
  ],
  "with no client authentication connect has": [
    vendor({
      ...registers,
      token_endpoint_auth_methods_supported: ["private_key_jwt"],
    }),
    [
      "Answers: yes, and asks for a sign-in or a key (401)",
      "Protocol version: not known, as no tools were read",
      "Sign-in: connect can't use it, as its authorization server takes no way of authenticating a client that connect has",
      `Resource: ${url}`,
      `Issuer: ${issuer}`,
      `Authorization endpoint: ${issuer}/authorize`,
      `Token endpoint: ${issuer}/token`,
      "Revocation endpoint: none named",
      `Client: registers clients by itself at ${issuer}/register (its metadata offers it; not exercised)`,
      "Scopes: read write",
      "PKCE with S256: yes",
      "Tools: not read, as no credential was given",
      "Verdict: cannot be added with a sign-in: its authorization server takes no way of authenticating a client that connect has",
    ],
  ],
  "whose authorization server has no metadata": [
    networkOf({ [url]: mcp(), [resourceUrl]: json(resource) }),
    unreadIssuer(
      "connect can't use it, as its authorization server has no metadata where connect looks for it",
      "cannot be added with a sign-in: its authorization server has no metadata where connect looks for it"
    ),
  ],
  "whose authorization server's metadata is down": [
    networkOf({
      [url]: mcp(),
      [resourceUrl]: json(resource),
      [issuerUrl]: status(503),
    }),
    unreadIssuer(
      "could not check, as its authorization server's metadata answered 503",
      "could not check: its authorization server's metadata answered 503"
    ),
  ],
  "whose DNS lookup fails": [
    networkOf({ [url]: mcp() }, undefined, "mcp.vendor.test"),
    ["Verdict: could not check: the DNS lookup of mcp.vendor.test failed"],
  ],
} as const;

/** The verdict on a server, which is the block's last line. */
const verdictOf = async (
  network: ReturnType<typeof networkOf>,
  key?: Credential
) => {
  const { block, verdict, oneClick } = await checkServer({ url }, network, key);
  expect(block.endsWith(`Verdict: ${verdict}`)).toBeTruthy();
  // A connector names a server added in one click with `registration: "dcr"`.
  expect(oneClick).toBe(verdict.startsWith("connects in one click"));
  return verdict;
};

describe(checkServer, () => {
  const realNetwork = vi.fn<typeof fetch>();

  beforeEach(() => {
    realNetwork.mockRejectedValue(new Error("A test reached the network"));
    vi.stubGlobal("fetch", realNetwork);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    // Connect's code takes a failed request for an answer, so a throw in
    // one alone wouldn't fail the test.
    const reached = realNetwork.mock.calls.length > 0;
    realNetwork.mockReset();
    if (reached) {
      throw new Error("A test reached the network");
    }
  });

  it("reports a server that registers clients, without registering one or saying who asks", async () => {
    const network = vendor(registers);

    await expect(
      checkServer({ name: "Vendor", url }, network)
    ).resolves.toMatchObject({
      block: [
        "Vendor",
        `  Address: ${url}`,
        "  Answers: yes, and asks for a sign-in or a key (401)",
        "  Protocol version: not known, as no tools were read",
        "  Sign-in: connect can use it",
        `  Resource: ${url}`,
        `  Issuer: ${issuer}`,
        `  Authorization endpoint: ${issuer}/authorize`,
        `  Token endpoint: ${issuer}/token`,
        "  Revocation endpoint: none named",
        `  Client: registers clients by itself at ${issuer}/register (its metadata offers it; not exercised)`,
        "  Scopes: read write",
        "  PKCE with S256: yes",
        "  Tools: not read, as no credential was given",
        "  Verdict: connects in one click, by its metadata: no registration or sign-in was tried, and its tools were not read",
      ].join("\n"),
      oneClick: true,
    });
    expect(
      network.sent.map((each) => `${each.method} ${each.url}`)
    ).toStrictEqual([`POST ${url}`, `GET ${resourceUrl}`, `GET ${issuerUrl}`]);
    expect(
      network.sent.every(({ headers }) => headers["user-agent"] === "probe")
    ).toBeTruthy();
    expect(network.sent[0]?.body).toContain('"name":"probe"');
    expect(JSON.stringify(network.sent)).not.toMatch(/grasp/iu);
  });

  it.each(Object.entries(reports))(
    "reports on a server %s",
    async (_what, [network, lines]) => {
      const { block } = await checkServer({ url }, network);

      expect(block).toBe(
        [url, ...[`Address: ${url}`, ...lines].map((line) => `  ${line}`)].join(
          "\n"
        )
      );
    }
  );

  it.each(Object.entries(verdicts))(
    "gives its verdict on a server with %s",
    async (_what, [network, verdict]) => {
      const given = await verdictOf(network);

      expect(given?.slice(0, verdict.length)).toBe(verdict);
    }
  );

  it.each(Object.entries(verdictsWithCredential))(
    "gives its verdict, with a credential, on a server with %s",
    async (_what, [network, verdict]) => {
      const given = await verdictOf(network, credential);

      expect(given?.slice(0, verdict.length)).toBe(verdict);
    }
  );

  it("asks for no key where one was given", async () => {
    await expect(
      verdictOf(networkOf({ [url]: status(403) }), credential)
    ).resolves.toBe(
      "cannot be added with a sign-in: it answers 403 to a request without a credential, and connect learns a sign-in only from a 401"
    );
  });

  it("shows the metadata of a sign-in connect refuses", async () => {
    const { block } = await checkServer(
      { url },
      networkOf({
        [url]: challenged(
          `Bearer resource_metadata="${resourceUrl}", scope="notes"`
        ),
        [resourceUrl]: json(resource),
        [issuerUrl]: json({
          ...authorizationServer,
          code_challenge_methods_supported: ["plain"],
          token_endpoint_auth_methods_supported: undefined,
        }),
      })
    );

    expect(block).toContain(`Issuer: ${issuer}`);
    expect(block).toContain(
      "Client: only one registered beforehand at the vendor"
    );
    expect(block).toContain("Scopes: notes");
    expect(block).toContain("PKCE with S256: no");
  });

  it("pins Grasp's app to the sign-in of a server whose address fixes settings", async () => {
    const fixed = `${url}?mode=tools&read_only=true`;
    const { block } = await checkServer(
      { url: fixed },
      networkOf({
        [fixed]: mcp(),
        [`${resourceUrl}?mode=tools&read_only=true`]: json({
          ...resource,
          resource: fixed,
        }),
        [issuerUrl]: json(authorizationServer),
      })
    );

    expect(block).toContain("Verdict: needs Grasp's own registered app");
  });

  it("says why a client ID metadata document doesn't help", async () => {
    const { block } = await checkServer(
      { url },
      vendor({
        ...document,
        token_endpoint_auth_methods_supported: ["client_secret_basic"],
      })
    );

    expect(block).toContain(
      "Client: takes a client ID metadata document, but no client without a secret"
    );
    expect(block).toContain("Verdict: needs Grasp's own registered app");
  });

  it("classes the tools of a server with a key, in one order, and prints no key", async () => {
    const network = networkOf({
      [url]: mcp(listing([...tools, tool, tool])),
    });
    const { block } = await checkServer({ url }, network, credential);

    expect(block).toBe(
      [
        url,
        `  Address: ${url}`,
        "  Answers: yes, and asks for a sign-in or a key (401)",
        "  Protocol version: 2026-07-28, which connect speaks",
        "  Sign-in: no OAuth metadata found",
        "  Tools: 5, with their class on a person's own connection and on a shared one",
        "    call_api: change-own, change-company",
        "    delete_note: never",
        "    run: reach-others",
        "    search_notes: read-own, read-company",
        "    update_note: change-own, change-company",
        "  Refused by name: delete_note",
        "  Catch-all tools: call_api (takes any path), run (takes any action)",
        "  Left out, as connect can't read them: get_note, no_schema, odd_header",
        `  Verdict: ${judged}`,
      ].join("\n")
    );
    await expect(
      checkServer(
        { url },
        networkOf({ [url]: mcp(listing([tool, ...tools, tool].toReversed())) }),
        credential
      )
    ).resolves.toMatchObject({ block });
  });

  it("stays anonymous through an older server's handshake, its key sent nowhere else", async () => {
    const network = vendor(registers, (request, body) => {
      if (request.method === "DELETE") {
        return new Response(null, { status: 200 });
      }
      switch (request.headers.get("mcp-method") ?? "") {
        case "initialize": {
          return rpc(
            body,
            { result: { protocolVersion: "2025-06-18" } },
            { headers: { "mcp-session-id": "session" } }
          );
        }
        case "notifications/initialized": {
          return new Response(null, { status: 202 });
        }
        default: {
          return request.headers.has("mcp-session-id")
            ? rpc(body, { result: { tools: [tool] } })
            : new Response("Bad Request", { status: 400 });
        }
      }
    });
    const { block } = await checkServer({ url }, network, credential);
    const keyed = network.sent.filter(
      ({ headers }) => headers[credential.header] !== undefined
    );

    expect(block).toContain("Protocol version: 2025-06-18");
    expect(
      keyed.map(
        ({ method, url: to, headers }) =>
          `${method} ${to} ${headers["mcp-method"] ?? ""}`
      )
    ).toStrictEqual([
      `POST ${url} tools/list`,
      `POST ${url} initialize`,
      `POST ${url} notifications/initialized`,
      `POST ${url} tools/list`,
      `DELETE ${url} `,
    ]);
    expect(JSON.parse(keyed[1]?.body ?? "")).toMatchObject({
      params: { clientInfo: { name: "probe" } },
    });
    expect(JSON.stringify(network.sent)).not.toMatch(/grasp/iu);
  });

  it("prints a server's words without their control characters", async () => {
    const { block } = await checkServer(
      { url },
      networkOf({
        [url]: mcp(),
        [resourceUrl]: json({
          ...resource,
          scopes_supported: ["\u001B[2Jx"],
        }),
        [issuerUrl]: json(authorizationServer),
      })
    );

    expect(block).toContain("Scopes: \\u{1b}[2Jx");
  });
});

describe(credentialIn, () => {
  it("reads a bearer token, or a key in a header of its own", () => {
    expect(credentialIn({})).toBeUndefined();
    expect(credentialIn({ MCP_CHECK_TOKEN: "made-up" })).toStrictEqual({
      header: "authorization",
      value: "Bearer made-up",
    });
    expect(
      credentialIn({ MCP_CHECK_HEADER: "X-Api-Key: made:up" })
    ).toStrictEqual({ header: "x-api-key", value: "made:up" });
  });

  it.each([
    { MCP_CHECK_TOKEN: "" },
    { MCP_CHECK_TOKEN: "made\nup" },
    { MCP_CHECK_HEADER: "made-up" },
    { MCP_CHECK_HEADER: ": made-up" },
    { MCP_CHECK_HEADER: "X-Api-Key: " },
    { MCP_CHECK_HEADER: "Mcp-Method: made-up" },
  ])("refuses %o without quoting it", (env) => {
    expect(() => credentialIn(env)).toThrow(
      /^The credential can't go in a header\. Set MCP_CHECK_TOKEN to a token, or MCP_CHECK_HEADER to `Name: value`/u
    );
  });
});

describe(addressProblem, () => {
  it("asks for an address as a connector names it", () => {
    expect(addressProblem(url)).toBeUndefined();
    expect(addressProblem("https://mcp.vendor.test")).toContain(
      "Write the address as https://mcp.vendor.test/, the slash after its host included"
    );
  });

  it("takes the settings an entry may fix, in name order", () => {
    expect(
      addressProblem("https://mcp.vendor.test/mcp?mode=tools&read_only=true")
    ).toBeUndefined();
    expect(
      addressProblem("https://mcp.vendor.test/mcp?read_only=true&mode=tools")
    ).toContain(
      "Write the address as https://mcp.vendor.test/mcp?mode=tools&read_only=true,"
    );
  });

  it.each([
    "https://mcp.vendor.test/mcp?key=made-up",
    "https://mcp.vendor.test/mcp?access_token=made-up",
    "https://mcp.vendor.test/mcp?mode=a&mode=b",
    "https://mcp.vendor.test/mcp?mode=two%20words",
    "https://mcp.vendor.test/mcp#tools",
    "https://mcp.vendor.test/mcp?mode=tools#tools",
    "https://mcp.vendor.test/mcp?mode=tools#",
    withUserInfo("https://mcp.vendor.test/mcp?mode=tools", "me", "made-up"),
    "https://me@mcp.vendor.test/mcp?read_only=true&mode=tools",
  ])("refuses %s", (address) => {
    expect(addressProblem(address)).toBe(
      "A server's address is an https URL without credentials or fragment, with in its query only settings an entry may fix: plain names and values, each name once, none that signing in uses."
    );
  });
});
