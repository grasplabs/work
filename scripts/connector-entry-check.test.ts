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

/** A network of only `answers`, by address; anything else answers 404. */
const networkOf = (
  answers: Readonly<Record<string, Answer>>,
  addresses = ["203.0.114.7"]
) => {
  const sent: Sent[] = [];
  return {
    sent,
    addresses: async (_host: string, type: "A" | "AAAA") =>
      await Promise.resolve(type === "A" ? addresses : []),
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

const registers = { registration_endpoint: `${issuer}/register` };
const document = { client_id_metadata_document_supported: true };

/** Each server's verdict, without a credential. */
const verdicts = {
  "a client ID metadata document": [vendor(document), "connects in one click"],
  "no way for a client to register": [
    vendor({}),
    "needs Grasp's own registered app",
  ],
  "a sign-in Grasp's app can't be pinned to": [
    vendor({ token_endpoint: `${issuer}:8443/token?tenant=one` }),
    "needs each company's own client, as Grasp's app can't be pinned to its sign-in (tokenEndpoint: ",
  ],
  "no authentication connect has": [
    vendor({
      ...registers,
      token_endpoint_auth_methods_supported: ["private_key_jwt"],
    }),
    "cannot be added: its authorization server takes no way of authenticating",
  ],
  "authorization-server metadata connect refuses": [
    vendor({ issuer: "https://other.test" }),
    "cannot be added: connect refuses its authorization server's metadata",
  ],
  "an authorization server without metadata": [
    networkOf({ [url]: mcp(), [resourceUrl]: json(resource) }),
    "cannot be added: its authorization server doesn't answer with its metadata",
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
    "cannot be added: connect refuses its protected-resource metadata",
  ],
  "metadata on another origin": [
    networkOf({
      [url]: challenged('Bearer resource_metadata="https://other.test/meta"'),
    }),
    "cannot be added: connect refuses the address it names",
  ],
  "only the older authorization-server metadata": [
    networkOf({
      [url]: mcp(),
      "https://mcp.vendor.test/.well-known/oauth-authorization-server":
        json(authorizationServer),
    }),
    "cannot be added: it has authorization-server metadata but no protected-resource metadata",
  ],
  "metadata that is down": [
    networkOf({
      [url]: mcp(),
      [resourceUrl]: () => new Response(null, { status: 503 }),
    }),
    "cannot be added: its sign-in metadata couldn't be read just now",
  ],
  "no OAuth": [networkOf({ [url]: mcp() }), "needs a key"],
  "a 403 without a credential": [
    networkOf({ [url]: mcp(undefined, 403) }),
    "cannot be added: it answers 403",
  ],
  "a redirect": [
    networkOf({
      [url]: () =>
        new Response(null, {
          status: 308,
          headers: { location: "https://new.vendor.test/mcp" },
        }),
    }),
    "cannot be added: its address redirects to https://new.vendor.test/mcp",
  ],
  "a private address": [
    networkOf({ [url]: mcp() }, ["10.0.0.1"]),
    "cannot be added: its host doesn't resolve to public",
  ],
} as const;

const tool = { name: "get_note", inputSchema: { type: "object" } };

/** Each server's verdict, with its credential. */
const verdictsWithCredential = {
  "a 403 without its key": [
    networkOf({ [url]: mcp(undefined, 403) }),
    "needs a key",
  ],
  "a 400 without its key": [
    networkOf({ [url]: mcp(undefined, 400) }),
    "needs a key",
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
  // What turns the credential down says nothing of the server.
  "a credential it refuses": [
    vendor(registers, () => new Response(null, { status: 403 })),
    "connects in one click",
  ],
  "a credential it refuses in JSON-RPC": [
    vendor(registers, (_request, body) =>
      rpc(body, { error: { code: -32_001, message: "Unauthorized" } })
    ),
    "connects in one click",
  ],
} as const;

const verdictOf = async (
  network: ReturnType<typeof networkOf>,
  key?: Credential
) => {
  const block = await checkServer({ url }, network, key);
  return block.split("Verdict: ")[1];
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

    await expect(checkServer({ name: "Vendor", url }, network)).resolves.toBe(
      [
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
        "  Verdict: connects in one click",
      ].join("\n")
    );
    expect(
      network.sent.map((each) => `${each.method} ${each.url}`)
    ).toStrictEqual([`POST ${url}`, `GET ${resourceUrl}`, `GET ${issuerUrl}`]);
    expect(
      network.sent.every(({ headers }) => headers["user-agent"] === "probe")
    ).toBeTruthy();
    expect(network.sent[0]?.body).toContain('"name":"probe"');
    expect(JSON.stringify(network.sent)).not.toMatch(/grasp/iu);
  });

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

  it("shows the metadata of a sign-in connect refuses", async () => {
    const block = await checkServer(
      { url },
      vendor({ code_challenge_methods_supported: ["plain"] })
    );

    expect(block).toContain(`Issuer: ${issuer}`);
    expect(block).toContain("PKCE with S256: no");
  });

  it("says why a client ID metadata document doesn't help", async () => {
    const block = await checkServer(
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
    const block = await checkServer({ url }, network, credential);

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
        "  Left out, as connect can't read them: get_note, no_schema",
        "  Verdict: needs a key, in the header its vendor's documentation names",
      ].join("\n")
    );
    await expect(
      checkServer(
        { url },
        networkOf({ [url]: mcp(listing([tool, ...tools, tool].toReversed())) }),
        credential
      )
    ).resolves.toBe(block);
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
    const block = await checkServer({ url }, network, credential);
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
    await expect(
      checkServer(
        { url },
        networkOf({
          [url]: mcp(),
          [resourceUrl]: json({
            ...resource,
            scopes_supported: ["\u001B[2Jx"],
          }),
          [issuerUrl]: json(authorizationServer),
        })
      )
    ).resolves.toContain("Scopes: \\u{1b}[2Jx");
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
      "Write the address as https://mcp.vendor.test/, the slash at its end"
    );
    expect(addressProblem("https://mcp.vendor.test/mcp?key=made-up")).toBe(
      "A server's address is an https URL without credentials, query or fragment."
    );
  });
});
