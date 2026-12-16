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
  checkServer,
  checkTools,
  reportText,
  verdictText,
} from "./connector-entry-check-lib.ts";
import type { Credential } from "./connector-entry-check-lib.ts";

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

/** The server: a 401 without `credential`, its tools with it. */
const mcp =
  (credential?: Credential): Answer =>
  (request, body) => {
    if (
      credential === undefined ||
      request.headers.get(credential.header) !== credential.value
    ) {
      return new Response(null, { status: 401 });
    }
    const message: unknown = JSON.parse(body);
    return Response.json({
      jsonrpc: "2.0",
      id: isRecord(message) ? message.id : null,
      result: { resultType: "complete", tools },
    });
  };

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

const vendor = (issuerMetadata: object, credential?: Credential) =>
  networkOf({
    [url]: mcp(credential),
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

/** Servers whose sign-in connect can use, and how it gets a client there. */
const usable = {
  "a client ID metadata document": [
    vendor({ client_id_metadata_document_supported: true }),
    "connects in one click",
  ],
  "no way for a client to register": [
    vendor({}),
    "needs Grasp's own registered app",
  ],
  // A document is for a public client, which this issuer doesn't take.
  "a document, but no public clients": [
    vendor({
      client_id_metadata_document_supported: true,
      token_endpoint_auth_methods_supported: ["client_secret_basic"],
    }),
    "needs Grasp's own registered app",
  ],
} as const;

/** Servers connect can't use, and the words that must say why. */
const refused = {
  "no authentication connect has": [
    vendor({
      registration_endpoint: `${issuer}/register`,
      token_endpoint_auth_methods_supported: ["private_key_jwt"],
    }),
    "takes no way of authenticating a client that connect has",
  ],
  "no PKCE with S256": [
    vendor({ code_challenge_methods_supported: ["plain"] }),
    "doesn't offer PKCE with S256",
  ],
  "another issuer's metadata": [
    vendor({ issuer: "https://other.test" }),
    "names another issuer",
  ],
  "another resource's metadata": [
    networkOf({
      [url]: mcp(),
      [resourceUrl]: json({ ...resource, resource: "https://other.test/" }),
    }),
    "is for https://other.test/, not for this one",
  ],
  "metadata on another origin": [
    networkOf({
      [url]: challenged('Bearer resource_metadata="https://other.test/meta"'),
    }),
    "isn't on its own origin",
  ],
  "only the older authorization-server metadata": [
    networkOf({
      [url]: mcp(),
      "https://mcp.vendor.test/.well-known/oauth-authorization-server":
        json(authorizationServer),
    }),
    "no protected-resource metadata",
  ],
  "metadata that is down": [
    networkOf({
      [url]: mcp(),
      [resourceUrl]: () => new Response(null, { status: 503 }),
    }),
    "run the check again",
  ],
  "no server at the address": [networkOf({}), "answers 404"],
  "a redirect": [
    networkOf({
      [url]: () =>
        new Response(null, {
          status: 308,
          headers: { location: "https://new.vendor.test/mcp" },
        }),
    }),
    "redirects to https://new.vendor.test/mcp",
  ],
  "a private address": [
    networkOf({ [url]: mcp() }, ["10.0.0.1"]),
    "no address on the public internet",
  ],
} as const;

const verdictOf = async (network: ReturnType<typeof networkOf>) => {
  const { verdict } = await checkServer({ url }, network);
  return verdictText(verdict);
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
    const network = vendor({ registration_endpoint: `${issuer}/register` });
    const report = await checkServer({ name: "Vendor", url }, network);

    expect(reportText(report)).toBe(
      [
        "Vendor",
        `  Address: ${url}`,
        "  Answers: yes, and asks for a sign-in or a key (401)",
        "  Protocol version: not known, as it says so only once signed in",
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

  it.each(Object.entries(usable))(
    "says how a client is had at a server with %s",
    async (_what, [network, verdict]) => {
      await expect(verdictOf(network)).resolves.toBe(verdict);
    }
  );

  it.each(Object.entries(refused))(
    "says why connect can't use a server with %s",
    async (_what, [network, why]) => {
      const verdict = await verdictOf(network);

      expect(verdict).toMatch(/^cannot be added: /u);
      expect(verdict).toContain(why);
    }
  );

  it("takes a server without OAuth metadata for one with a key, and classes its tools", async () => {
    const credential = { header: "x-api-key", value: "made-up-key" };
    const network = networkOf({ [url]: mcp(credential) });
    const report = await checkServer({ url }, network, credential);

    expect(reportText(report)).toBe(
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
        "  Left out, as connect can't read them: no_schema",
        "  Verdict: needs a key, in the header its vendor's documentation names",
      ].join("\n")
    );
    expect(JSON.stringify(report)).not.toContain(credential.value);
    expect(
      network.sent
        .filter(({ headers }) => headers["x-api-key"] !== undefined)
        .map(({ url: to }) => to)
    ).toStrictEqual([url]);
  });

  it("refuses a server that speaks no version connect does", async () => {
    const network = networkOf({
      [url]: (_request, body) => {
        const message: unknown = JSON.parse(body);
        return Response.json(
          {
            jsonrpc: "2.0",
            id: isRecord(message) ? message.id : null,
            error: {
              code: -32_022,
              message: "Unsupported protocol version",
              data: { supported: ["2024-11-05"] },
            },
          },
          { status: 400 }
        );
      },
    });

    await expect(verdictOf(network)).resolves.toBe(
      "cannot be added: it speaks no protocol version connect does"
    );
  });

  it("prints a server's words without their control characters", async () => {
    const report = await checkServer(
      { url },
      networkOf({
        [url]: mcp(),
        [resourceUrl]: json({ ...resource, scopes_supported: ["\u001B[2Jx"] }),
        [issuerUrl]: json(authorizationServer),
      })
    );

    expect(reportText(report)).toContain("Scopes: \\u{1b}[2Jx");
  });
});

describe(checkTools, () => {
  const listed = tools.map((tool) => ({
    description: undefined,
    outputSchema: undefined,
    annotations: undefined,
    ...tool,
  }));

  it("gives the same answer whatever order a server lists its tools in", () => {
    const checked = checkTools(listed);

    expect(checkTools(listed.toReversed())).toStrictEqual(checked);
    expect(checked.tools.map(({ name }) => name)).toStrictEqual([
      "call_api",
      "delete_note",
      "run",
      "search_notes",
      "update_note",
    ]);
  });

  it("leaves out what connect can't read, and a name listed twice", () => {
    expect(
      checkTools([...listed, ...listed.slice(0, 1)]).unreadable
    ).toStrictEqual(["no_schema", "search_notes"]);
  });
});
