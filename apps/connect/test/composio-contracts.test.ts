import { composioToolsMax } from "@grasp-os/shared/connect";
import type { ComposioToolRule } from "@grasp-os/shared/connect";
import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { fakeComposioApi } from "./composio-api.ts";
import {
  addConnection,
  agentFor,
  callAs,
  chatOrigin,
  composioSession,
  connectWith,
  outcome,
} from "./connect.ts";
import type { FakeTool } from "./mcp-server.ts";
import { testComposioKey } from "./provider-config.ts";

// A Composio connection's generated contract, `composio.<toolkit>@1`
// (threat model on GRA-504). Composio's server is untrusted and changes
// without a release of ours, so the ways it can go wrong come first:
// - a tool its admin didn't allow, or a hint that a write only reads;
// - a schema Composio changed since the last time it was read;
// - a schema too large or too deep, or a tool no App could name;
// - a toolkit, or a connection of another kind, posing as another's;
// - the server's URL, account or connect's key leaking into the contract.

const listInput = {
  type: "object",
  properties: { limit: { type: "integer", minimum: 1 } },
  required: [],
};

/** A schema of arrays `depth` deep, of strings. */
const nested = (depth: number): unknown => {
  let schema: unknown = { type: "string" };
  for (let level = 0; level < depth; level += 1) {
    schema = { type: "array", items: schema };
  }
  return schema;
};

/** How deep `HUBSPOT_ABYSS`'s schema nests: deep enough to overflow a stack. */
const abyssDepth = 100_000;

/** The tools Composio's servers have, as they list them now. */
const tools: FakeTool[] = [
  {
    name: "HUBSPOT_LIST_CONTACTS",
    inputSchema: listInput,
    outputSchema: {
      type: "object",
      properties: { contacts: { type: "array", items: { type: "string" } } },
      required: ["contacts"],
    },
    run: () => ({ output: { contacts: [] } }),
  },
  {
    // The server says it only reads: the admin didn't.
    name: "HUBSPOT_CREATE_CONTACT",
    readOnly: true,
    inputSchema: {
      type: "object",
      properties: { email: { type: "string", format: "email" } },
      required: ["email"],
    },
    run: () => ({ output: { id: "contact-1" } }),
  },
  {
    name: "HUBSPOT_UPDATE_CONTACTS",
    inputSchema: { type: "object", properties: {}, required: [] },
    run: () => ({ output: { deleted: 0 } }),
  },
  {
    // One Grasp never runs, by its name (`isNeverTool`).
    name: "HUBSPOT_DELETE_CONTACT",
    inputSchema: { type: "object", properties: {}, required: [] },
    run: () => ({ output: { deleted: 1 } }),
  },
  {
    name: "HUBSPOT_HUGE",
    inputSchema: {
      type: "object",
      description: "x".repeat(70 * 1024),
      properties: {},
    },
    run: () => ({ output: {} }),
  },
  {
    // 32 schemas deep, as deep as core reads.
    name: "HUBSPOT_DEEP_32",
    inputSchema: nested(31),
    run: () => ({ output: {} }),
  },
  {
    name: "HUBSPOT_DEEP_33",
    inputSchema: nested(32),
    run: () => ({ output: {} }),
  },
  {
    // So deep that reading it by recursion would overflow the stack.
    name: "HUBSPOT_ABYSS",
    inputSchemaText: `${"[".repeat(abyssDepth)}${"]".repeat(abyssDepth)}`,
    run: () => ({ output: {} }),
  },
  {
    name: "HUBSPOT.DOTTED",
    inputSchema: { type: "object", properties: {} },
    run: () => ({ output: {} }),
  },
  {
    // A regular expression that backtracks: core would run it.
    name: "HUBSPOT_PATTERN",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", pattern: "^(a+)+$" } },
    },
    run: () => ({ output: {} }),
  },
  {
    name: "HUBSPOT_DEEP_PATTERN",
    inputSchema: {
      type: "object",
      properties: {
        filters: {
          type: "array",
          items: { anyOf: [{ type: "string", pattern: "^(a|a)*$" }] },
        },
      },
    },
    run: () => ({ output: {} }),
  },
  {
    name: "HUBSPOT_PATTERN_ANSWER",
    inputSchema: { type: "object", properties: {} },
    outputSchema: {
      type: "object",
      properties: { id: { type: "string", pattern: "^(a+)+$" } },
    },
    run: () => ({ output: {} }),
  },
  {
    // A field named `pattern` is data, not a regular expression.
    name: "HUBSPOT_SEARCH",
    inputSchema: {
      type: "object",
      properties: { pattern: { type: "string" } },
    },
    run: () => ({ output: {} }),
  },
  {
    // Its server lists it twice: which one a call would reach is unknown.
    name: "HUBSPOT_TWICE",
    inputSchema: { type: "object", properties: {} },
    alsoListedAs: ["HUBSPOT_TWICE"],
    run: () => ({ output: {} }),
  },
  {
    // Listed twice, once with no schema at all: still twice.
    name: "HUBSPOT_SHADOWED",
    inputSchema: { type: "object", properties: {} },
    alsoListedBare: true,
    run: () => ({ output: {} }),
  },
  {
    name: "HUBSPOT_PROTO",
    inputSchema: {
      type: "object",
      properties: {
        ["__proto__"]: { type: "string" },
        name: { type: "string" },
      },
    },
    run: () => ({ output: {} }),
  },
];

// Composio's catalog tags the tools allowed as reads below read-only: a
// read stored for any other is a change (composio-tools.test.ts).
const composio = fakeComposioApi(
  [
    {
      slug: "hubspot",
      name: "HubSpot",
      tools: [
        {
          slug: "HUBSPOT_LIST_CONTACTS",
          tags: ["readOnlyHint"],
          description: "Lists the contacts of the portal.",
        },
        { slug: "HUBSPOT_SHADOWED", tags: ["readOnlyHint"] },
        { slug: "HUBSPOT_CREATE_CONTACT" },
      ],
    },
  ],
  { mcpTools: tools }
);

/** The admin's allowlist: everything but `HUBSPOT_UPDATE_CONTACTS`. */
const rules: (string | ComposioToolRule)[] = [
  { name: "HUBSPOT_LIST_CONTACTS", read: true },
  "HUBSPOT_CREATE_CONTACT",
  "HUBSPOT_HUGE",
  "HUBSPOT_DEEP_32",
  "HUBSPOT_DEEP_33",
  "HUBSPOT_ABYSS",
  "HUBSPOT.DOTTED",
  "HUBSPOT_PATTERN",
  "HUBSPOT_DEEP_PATTERN",
  "HUBSPOT_PATTERN_ANSWER",
  "HUBSPOT_SEARCH",
  "HUBSPOT_TWICE",
  { name: "HUBSPOT_SHADOWED", read: true },
  "HUBSPOT_PROTO",
];

/** The tools above that can't be served. */
const unservable = [
  "HUBSPOT_HUGE",
  "HUBSPOT_DEEP_33",
  "HUBSPOT_ABYSS",
  "HUBSPOT.DOTTED",
  "HUBSPOT_PATTERN",
  "HUBSPOT_DEEP_PATTERN",
  "HUBSPOT_PATTERN_ANSWER",
  "HUBSPOT_TWICE",
  "HUBSPOT_SHADOWED",
];

/** A connected account's ID at Composio, and the session serving it. */
const composioAccount = () => ({
  accountId: `ca_${crypto.randomUUID()}`,
  ...composioSession(),
});

/** A HubSpot connection, as the flow leaves it, allowing `allowed`. */
const hubspot = async (
  allowed: (string | ComposioToolRule)[] = rules,
  fields: Parameters<typeof addConnection>[0] = {}
): Promise<string> =>
  await addConnection({
    provider: "hubspot",
    ...composioAccount(),
    tools: JSON.stringify(allowed),
    ...fields,
  });

const contractOf = async (
  connectionId: string,
  contract = "composio.hubspot@1"
) => await exports.default.connectorContract({ contract, connectionId });

/** The contracts connection `connectionId` is listed as serving. */
const listed = async (connectionId: string) =>
  await exports.default.connectorContracts({ connectionId });

/** A served schema, as the JSON it holds. */
const parsed = (text: string | undefined): unknown =>
  text === undefined ? undefined : JSON.parse(text);

/** The class and read flag a contract serves the list tool with. */
const listOf = ({
  actions: { HUBSPOT_LIST_CONTACTS: list },
}: Awaited<ReturnType<typeof contractOf>>) => ({
  class: list?.class,
  readOnly: list?.readOnly,
});

describe("a Composio connection's generated contract", () => {
  beforeEach(() => {
    // The list tool as its server first lists it: tests change it.
    const [list] = tools;
    if (list !== undefined) {
      list.inputSchema = listInput;
      list.alsoListedAs = undefined;
    }
  });

  it("serves the tools its admin allowed, read-only only as the admin said, closed to the fields they name", async () => {
    const served = await contractOf(
      await hubspot([
        { name: "HUBSPOT_LIST_CONTACTS", read: true },
        "HUBSPOT_CREATE_CONTACT",
      ])
    );
    const { HUBSPOT_LIST_CONTACTS: list, HUBSPOT_CREATE_CONTACT: create } =
      served.actions;
    expect({
      contract: served.contract,
      actions: Object.keys(served.actions).toSorted(),
      readOnly: [list?.readOnly, create?.readOnly],
      listInput: parsed(list?.input),
      listOutput: parsed(list?.output),
      // No output schema: the tool answers its text.
      createOutput: parsed(create?.output),
    }).toStrictEqual({
      contract: "composio.hubspot@1",
      actions: ["HUBSPOT_CREATE_CONTACT", "HUBSPOT_LIST_CONTACTS"],
      readOnly: [true, false],
      listInput: { ...listInput, additionalProperties: false },
      listOutput: {
        type: "object",
        properties: { contacts: { type: "array", items: { type: "string" } } },
        required: ["contacts"],
        additionalProperties: false,
      },
      createOutput: { type: "string" },
    });
  });

  it("serves what Composio's server lists now: a tool it changed is a changed contract", async () => {
    const connectionId = await hubspot();
    const before = await contractOf(connectionId);
    const [list] = tools;
    if (list === undefined) {
      throw new Error("Expected the list tool");
    }
    list.inputSchema = {
      ...listInput,
      properties: { ...listInput.properties, archived: { type: "boolean" } },
    };
    const after = await contractOf(connectionId);
    expect(parsed(after.actions.HUBSPOT_LIST_CONTACTS?.input)).toStrictEqual({
      ...listInput,
      properties: { ...listInput.properties, archived: { type: "boolean" } },
      additionalProperties: false,
    });
    expect(after.actions.HUBSPOT_LIST_CONTACTS?.input).not.toBe(
      before.actions.HUBSPOT_LIST_CONTACTS?.input
    );
  });

  it("carries each tool's class as its admin allowed it: changing it is a changed contract", async () => {
    // Allowed as a read, and by name alone: a change.
    const connections = await Promise.all(
      [
        [{ name: "HUBSPOT_LIST_CONTACTS", read: true }],
        ["HUBSPOT_LIST_CONTACTS"],
      ].map(async (allowed) => await hubspot(allowed))
    );
    const before = await Promise.all(
      connections.map(async (id) => await contractOf(id))
    );
    const [asRead = ""] = connections;
    await env.DB.prepare("UPDATE connections SET tools = ? WHERE id = ?")
      .bind(JSON.stringify(["HUBSPOT_LIST_CONTACTS"]), asRead)
      .run();
    const after = await contractOf(asRead);
    expect({ was: before.map(listOf), is: listOf(after) }).toStrictEqual({
      was: [
        { class: "read-company", readOnly: true },
        { class: "change-company", readOnly: false },
      ],
      is: { class: "change-company", readOnly: false },
    });
  });

  it("follows the admin's allowlist as it stands: a tool taken off it is gone", async () => {
    const connectionId = await hubspot([
      { name: "HUBSPOT_LIST_CONTACTS", read: true },
    ]);
    const served = await contractOf(connectionId);
    expect(Object.keys(served.actions)).toStrictEqual([
      "HUBSPOT_LIST_CONTACTS",
    ]);
  });

  it("leaves out what can't be served: too large or deep, a pattern anywhere, a name listed twice or no App could name", async () => {
    const served = await contractOf(await hubspot());
    const onlyUnservable = await hubspot(unservable);
    expect({
      served: Object.keys(served.actions).toSorted(),
      nothingLeft: await outcome(contractOf(onlyUnservable)),
    }).toStrictEqual({
      served: [
        "HUBSPOT_CREATE_CONTACT",
        "HUBSPOT_DEEP_32",
        "HUBSPOT_LIST_CONTACTS",
        "HUBSPOT_PROTO",
        "HUBSPOT_SEARCH",
      ],
      nothingLeft: "connect.contract_not_found",
    });
  });

  it("refuses a call of a tool its server lists twice, as no contract serves it", async () => {
    const connectionId = await hubspot([
      { name: "HUBSPOT_SHADOWED", read: true },
      { name: "HUBSPOT_LIST_CONTACTS", read: true },
    ]);
    const served = await contractOf(connectionId);
    const called = await outcome(
      callAs(
        agentFor("user-anna", "agent-chat", "interactive"),
        { connectionId, action: "HUBSPOT_SHADOWED", input: {} },
        { origin: chatOrigin }
      )
    );
    expect({
      served: Object.keys(served.actions),
      called,
      ran: composio.state.mcp.ran.map(({ tool }) => tool),
    }).toStrictEqual({
      served: ["HUBSPOT_LIST_CONTACTS"],
      called: "connect.server_unavailable",
      ran: [],
    });
  });

  it("serves a property named `__proto__` as a property, closed like any other", async () => {
    const served = await contractOf(await hubspot(["HUBSPOT_PROTO"]));
    // Read as JSON.parse reads it, with no schema that could take
    // `__proto__` for a prototype on the way.
    const input = parsed(served.actions.HUBSPOT_PROTO?.input);
    const shape =
      typeof input === "object" &&
      input !== null &&
      "properties" in input &&
      typeof input.properties === "object" &&
      input.properties !== null &&
      "additionalProperties" in input
        ? {
            names: Object.keys(input.properties).toSorted(),
            closed: input.additionalProperties,
          }
        : undefined;
    expect(shape).toStrictEqual({
      names: ["__proto__", "name"],
      closed: false,
    });
  });

  it("isn't read from a server that lists more tools than an admin could allow twice over", async () => {
    const connectionId = await hubspot();
    const [list] = tools;
    if (list === undefined) {
      throw new Error("Expected the list tool");
    }
    list.alsoListedAs = Array.from(
      { length: 2 * composioToolsMax },
      (_, index) => `HUBSPOT_COPY_${index}`
    );
    await expect(outcome(contractOf(connectionId))).resolves.toBe(
      "connect.server_unavailable"
    );
  });

  it("is served only by a Composio connection of that very toolkit, and never stands in for a native contract", async () => {
    const connectionId = await hubspot();
    const native = await addConnection({
      provider: "microsoft",
      serverKind: "native",
      server: "microsoft-365",
    });
    const lookalike = await hubspot(rules, { provider: "microsoft-365" });
    // A native connector named like Composio's contracts
    // (test/fixtures/composio-named-connector.ts).
    const composioNamed = await addConnection({
      provider: "microsoft",
      serverKind: "native",
      server: "composio",
    });
    expect({
      otherToolkit: await outcome(
        contractOf(connectionId, "composio.salesforce@1")
      ),
      otherVersion: await outcome(
        contractOf(connectionId, "composio.hubspot@2")
      ),
      nativeContract: await outcome(
        contractOf(connectionId, "microsoft-365.users.messages@1")
      ),
      nativeAsComposio: await outcome(
        contractOf(native, "composio.microsoft@1")
      ),
      composioNamedNative: await outcome(
        contractOf(composioNamed, "composio.items@1")
      ),
      toolkitAsNative: await outcome(
        contractOf(lookalike, "microsoft-365.users.messages@1")
      ),
      nativeStill: await outcome(
        contractOf(native, "microsoft-365.users.messages@1")
      ),
    }).toStrictEqual({
      otherToolkit: "connect.contract_not_found",
      otherVersion: "connect.contract_not_found",
      nativeContract: "connect.contract_not_found",
      nativeAsComposio: "connect.contract_not_found",
      composioNamedNative: "connect.contract_not_found",
      toolkitAsNative: "connect.contract_not_found",
      nativeStill: "ok",
    });
  });

  it("is listed for a connection by its kind alone, each listed one served", async () => {
    const connectionId = await hubspot();
    const native = await addConnection({
      provider: "microsoft",
      serverKind: "native",
      server: "microsoft-365",
    });
    const lookalike = await hubspot(rules, { provider: "microsoft-365" });
    const composioNamed = await addConnection({
      provider: "microsoft",
      serverKind: "native",
      server: "composio",
    });
    const nativeListed = await listed(native);
    const served = await Promise.all(
      nativeListed.map(
        async (contract) => await outcome(contractOf(native, contract))
      )
    );

    expect({
      toolkit: await listed(connectionId),
      lookalike: await listed(lookalike),
      composioNamed: await listed(composioNamed),
      gone: await listed(crypto.randomUUID()),
      nativeMail: nativeListed.includes("microsoft-365.users.messages@1"),
      nativeServed: served.every((each) => each === "ok"),
    }).toStrictEqual({
      toolkit: ["composio.hubspot@1"],
      lookalike: ["composio.microsoft-365@1"],
      composioNamed: [],
      gone: [],
      nativeMail: true,
      nativeServed: true,
    });
  });

  it("holds tool names and schemas only: no server URL, account or key", async () => {
    const account = composioAccount();
    const { accountId, server } = account;
    const connectionId = await hubspot(rules, account);
    const text = JSON.stringify(await contractOf(connectionId));
    expect(
      [server, new URL(server).pathname, accountId, testComposioKey].filter(
        (secret) => text.includes(secret)
      )
    ).toStrictEqual([]);
    expect(composio.state.mcp.unkeyed).toBe(0);
  });

  it("is served by no connection that's gone, and not while connect can't reach Composio", async () => {
    const live = await hubspot();
    const gone = await hubspot(rules, { status: "disconnected" });
    const withoutKey = connectWith({ COMPOSIO_API_KEY: undefined });
    expect({
      gone: await outcome(contractOf(gone)),
      withoutKey: await outcome(
        withoutKey.connectorContract({
          contract: "composio.hubspot@1",
          connectionId: live,
        })
      ),
    }).toStrictEqual({
      gone: "connect.contract_not_found",
      withoutKey: "connect.server_unavailable",
    });
  });
});

/** What `describe` reads of `connectionId`'s tools named `actions`. */
const described = async (connectionId: string, actions: string[]) =>
  await exports.default.connectionTools({ connectionId, actions });

/** What a search reads of `connectionId`'s tools: names and outlines. */
const searched = async (connectionId: string) =>
  await exports.default.connectionTools({ connectionId });

describe("a Composio toolkit's tools, as the chat's tool search and describe read them", () => {
  it("are described in full of the session now, those connect offers, and searched as kept, in outline", async () => {
    const toolkit = await hubspot([
      { name: "HUBSPOT_LIST_CONTACTS", read: true },
      "HUBSPOT_CREATE_CONTACT",
    ]);

    const named = await described(toolkit, [
      "HUBSPOT_LIST_CONTACTS",
      "HUBSPOT_UPDATE_CONTACTS",
    ]);
    // Kept by the describe, so a search reads it at once.
    const outlined = await searched(toolkit);

    expect({
      named: named.map(({ name, description, input, output }) => ({
        name,
        description,
        input: parsed(input),
        output: parsed(output ?? undefined),
      })),
      outlined: outlined
        .map(({ name, input }) => [name, parsed(input)])
        .toSorted(([a], [b]) => String(b).localeCompare(String(a))),
    }).toStrictEqual({
      // In full for those named, and none the admin didn't allow.
      named: [
        {
          name: "HUBSPOT_LIST_CONTACTS",
          description: "Lists the contacts of the portal.",
          input: listInput,
          output: {
            type: "object",
            properties: {
              contacts: { type: "array", items: { type: "string" } },
            },
            required: ["contacts"],
          },
        },
      ],
      // Every one connect offers, in outline, for a search to rank.
      outlined: [
        [
          "HUBSPOT_LIST_CONTACTS",
          {
            type: "object",
            properties: { limit: { type: "integer" } },
            required: [],
          },
        ],
        [
          "HUBSPOT_CREATE_CONTACT",
          {
            type: "object",
            properties: { email: { type: "string" } },
            required: ["email"],
          },
        ],
      ],
    });
  });

  it("are searched at once while the session is slow or never read, by names alone then, and never wait on it", async () => {
    const toolkit = await hubspot(["HUBSPOT_LIST_CONTACTS"]);
    const held = Promise.withResolvers<boolean>();
    composio.state.mcp.listGate = async () => {
      await held.promise;
    };
    try {
      // Answered while the session holds every list it is asked for.
      await expect(searched(toolkit)).resolves.toStrictEqual([]);
    } finally {
      held.resolve(true);
      composio.state.mcp.listGate = undefined;
    }
  });

  it("leave out what Grasp never runs and a schema too deep to read, and can't be described while the session can't be read", async () => {
    const toolkit = await hubspot([
      "HUBSPOT_LIST_CONTACTS",
      "HUBSPOT_DELETE_CONTACT",
      "HUBSPOT_ABYSS",
    ]);
    const named = await described(toolkit, [
      "HUBSPOT_LIST_CONTACTS",
      "HUBSPOT_DELETE_CONTACT",
      "HUBSPOT_ABYSS",
    ]);
    const kept = await searched(toolkit);
    composio.state.mcp.refuseList = true;
    const refused = await outcome(
      described(toolkit, ["HUBSPOT_LIST_CONTACTS"])
    );
    const withoutKey = await outcome(
      connectWith({ COMPOSIO_API_KEY: undefined }).connectionTools({
        connectionId: toolkit,
        actions: ["HUBSPOT_LIST_CONTACTS"],
      })
    );
    expect({
      named: named.map(({ name }) => name),
      kept: kept.map(({ name }) => name),
      refused,
      withoutKey,
    }).toStrictEqual({
      // Deleting: refused by name, never described; the abyss, never read.
      named: ["HUBSPOT_LIST_CONTACTS"],
      kept: ["HUBSPOT_LIST_CONTACTS"],
      refused: "connect.server_unavailable",
      withoutKey: "connect.server_unavailable",
    });
  });
});

const shapeOf = async (connectionId: string, action: string) =>
  await exports.default.actionShape({ connectionId, action });

describe("an action's shape, as core checks a chat app's write against it", () => {
  it("is a read only as the admin said, with the fields its server lists, or none it can tell", async () => {
    const connectionId = await hubspot();
    expect({
      list: await shapeOf(connectionId, "HUBSPOT_LIST_CONTACTS"),
      create: await shapeOf(connectionId, "HUBSPOT_CREATE_CONTACT"),
      unservable: await shapeOf(connectionId, "HUBSPOT.DOTTED"),
      notAllowed: await outcome(
        shapeOf(connectionId, "HUBSPOT_DELETE_CONTACTS")
      ),
    }).toStrictEqual({
      list: { readOnly: true, inputs: ["limit"], provider: "hubspot" },
      // Its server says it only reads: the admin didn't.
      create: { readOnly: false, inputs: ["email"], provider: "hubspot" },
      unservable: { readOnly: false, inputs: null, provider: "hubspot" },
      notAllowed: "connect.action_not_found",
    });
  });

  it("is a native tool's as its manifest says, and no connection's that's gone", async () => {
    const native = await addConnection({
      provider: "microsoft",
      serverKind: "native",
      server: "microsoft-365",
    });
    const gone = await hubspot(rules, { status: "disconnected" });
    const send = await shapeOf(native, "users.sendMail.create");
    const list = await shapeOf(native, "users.messages.list");
    expect({
      send: { readOnly: send.readOnly, provider: send.provider },
      takesFields: (send.inputs ?? []).length > 0,
      list: list.readOnly,
      unknown: await outcome(shapeOf(native, "mail.nope")),
      gone: await outcome(shapeOf(gone, "HUBSPOT_LIST_CONTACTS")),
    }).toStrictEqual({
      send: { readOnly: false, provider: "microsoft" },
      takesFields: true,
      list: true,
      unknown: "connect.action_not_found",
      gone: "connect.connection_not_found",
    });
  });
});
