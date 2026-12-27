import type { ConnectionPerson } from "@grasp-os/shared/connection-person";
import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { setToolChoices } from "../src/calls/tool-choices.ts";
import {
  agentFor,
  appFor,
  callAsIs,
  choose,
  classesNow,
  outcome,
  signedAs,
  someone,
  staleToolList,
} from "./connect.ts";
import type { Call } from "./connect.ts";
import { sampleLookupOrigin } from "./fixtures/sample-mcp-paid-connector.ts";
import { sampleOutreachOrigin } from "./fixtures/sample-mcp-paid-except-connector.ts";
import { samplePaidHost } from "./fixtures/sample-paid-connector.ts";
import {
  admin,
  chatAgent,
  confirmHeld,
  mcpInternet,
  rpcOf,
  sent,
  servers,
} from "./mcp-connectors-harness.ts";
import { toolError } from "./tool-calls.ts";

// A paid tool (`paid` in runtime's manifest.ts, `mcp.paid` in its
// mcp-manifest.ts): each call of it spends the company's money at the
// vendor, so none runs with nobody asked, though it may only read. The ways
// one could are in src/calls/tool-choices.ts: set to Read; allowed with the
// reads in one press, or as a new connection starts; a Read from before it was
// paid; a tool its vendor renamed or added; the person's Home, looked up or
// pressed, the tool chosen or not; an agent's call signed as a workflow
// run's, which nothing holds. The race of a Read with a version that makes
// its tool paid is client-connector-runs.test.ts's, and an event carried by
// one the runtime's own (events.test.ts).

mcpInternet();

// A vendor whose key names no account has one shared connection for the
// company, connected again by each test: with nothing chosen on it.
const nothingChosen = async (): Promise<void> => {
  await env.DB.prepare("DELETE FROM connection_tool_choices").run();
};

const key = "vendor-key";

/** The tools `origin`'s MCP server lists, by name, each a read by the rules. */
const serveTools = (origin: string, names: readonly string[]): void => {
  servers.set(origin, async (request) => {
    if (request.headers.get("x-api-key") !== key) {
      return new Response(null, { status: 401 });
    }
    const { id, method } = await rpcOf(request);
    const result =
      method === "tools/list"
        ? {
            resultType: "complete",
            ttlMs: 300_000,
            tools: names.map((name) => ({
              name,
              inputSchema: { type: "object", properties: {} },
            })),
          }
        : {
            resultType: "complete",
            content: [{ type: "text", text: '["found"]' }],
          };
    return Response.json({ jsonrpc: "2.0", id, result });
  });
};

/** `person`'s connection to `provider`, made with the key its vendor takes. */
const connected = async (
  provider: string,
  person: ConnectionPerson,
  scope: "personal" | "shared"
): Promise<string> => {
  const { connectionId } = await exports.default.connectWithKey({
    classes: classesNow.classes,
    person,
    provider,
    scope,
    key,
  });
  sent.length = 0;
  return connectionId;
};

/** A connection to the vendor whose every tool is paid, its tools `names`. */
const toLookup = async (
  names: readonly string[] = ["search_people"],
  person = admin(),
  scope: "personal" | "shared" = "shared"
) => {
  serveTools(sampleLookupOrigin, names);
  return { id: await connected("sample-lookup", person, scope), person };
};

/** A connection to the vendor whose every tool but one is paid, its tools `names`. */
const toOutreach = async (
  names: readonly string[] = ["find_phone", "list_campaigns"]
) => {
  const person = admin();
  serveTools(sampleOutreachOrigin, names);
  return { id: await connected("sample-outreach", person, "shared"), person };
};

/** A connection to the app with one paid tool in its own code. */
const toPaidApp = async (
  person = admin(),
  scope: "personal" | "shared" = "shared"
) => {
  servers.set(`https://${samplePaidHost}`, (request) =>
    Response.json(
      new URL(request.url).pathname === "/me"
        ? { id: person.userId, email: person.email }
        : { items: [{ id: "person-1" }] }
    )
  );
  return { id: await connected("sample-paid", person, scope), person };
};

/** Someone's own connection to the app with one paid tool in its own code. */
const ownApp = async () => await toPaidApp(someone(), "personal");

/** Someone's own connection to the vendor whose every tool is paid. */
const ownLookup = async () =>
  await toLookup(["search_people"], someone(), "personal");

/** How many calls went out to a vendor's tool or API, its lists and sign-ins aside. */
const spent = (): number =>
  sent.filter(
    ({ url, body }) =>
      body.includes('"tools/call"') ||
      (new URL(url).hostname === samplePaidHost && !url.endsWith("/me"))
  ).length;

/** Each tool of `connection` as whoever sets its choices sees it. */
const choicesOf = async ({
  id,
  person,
}: {
  id: string;
  person: ConnectionPerson;
}) => {
  const { tools } = await exports.default.connectionToolChoices({
    person,
    connectionId: id,
  });
  return tools.map(({ name, readOnly, paid, choice }) => ({
    name,
    readOnly,
    paid: paid === true,
    choice,
  }));
};

/** What choosing `choice` for `tool` of `connection` ends as. */
const chosen = async (
  { id, person }: { id: string; person: ConnectionPerson },
  tool: string,
  choice: "never" | "read" | "write"
): Promise<string> =>
  await outcome(
    exports.default.setToolChoices({
      person,
      connectionId: id,
      choices: [{ tool, choice }],
    })
  );

const home = {
  origin: { permissionId: null, context: { type: "home" as const } },
};

/** A call core signs for the person's own connection, with no grant: it may only read. */
const ungranted = {
  readOnly: true,
  origin: {
    permissionId: null,
    context: {
      type: "chat" as const,
      workspaceId: "workspace-1",
      chatId: "chat-1",
    },
  },
};

const search = { query: "engineers" };

describe("what a paid tool may be set to", () => {
  beforeEach(nothingChosen);

  it.each([
    ["shared", "in its own code", toPaidApp, "matches.list"],
    ["shared", "on its vendor's server", toLookup, "search_people"],
    ["shared", "by its server's free ones", toOutreach, "find_phone"],
  ] as const)(
    "is Never or Write on a %s connection, never Read, declared %s",
    async (_scope, _where, connect, tool) => {
      const connection = await connect();

      const read = await chosen(connection, tool, "read");
      const write = await chosen(connection, tool, "write");
      const never = await chosen(connection, tool, "never");
      const tools = await choicesOf(connection);

      expect({
        read,
        write,
        never,
        tool: tools.find(({ name }) => name === tool),
      }).toStrictEqual({
        read: "connection.tool_paid",
        write: "ok",
        never: "ok",
        // It stays the read it is.
        tool: { name: tool, readOnly: true, paid: true, choice: "never" },
      });
    }
  );

  it("is Never or Write on a person's own connection too, where another read is Read or Never", async () => {
    const connection = await toPaidApp(someone(), "personal");

    expect({
      paidRead: await chosen(connection, "matches.list", "read"),
      paidWrite: await chosen(connection, "matches.list", "write"),
      freeRead: await chosen(connection, "people.list", "read"),
      freeWrite: await chosen(connection, "people.list", "write"),
    }).toStrictEqual({
      paidRead: "connection.tool_paid",
      paidWrite: "ok",
      freeRead: "ok",
      freeWrite: "connection.tool_only_reads",
    });
  });

  it("starts with no choice on a new connection, and one press on the reads leaves it so, where a read that costs nothing is allowed", async () => {
    const app = await toPaidApp();
    const startedWith = await choicesOf(app);
    const outreach = await toOutreach();
    const appPress = await exports.default.allowReadTools({
      person: app.person,
      connectionId: app.id,
      except: [],
    });
    const outreachPress = await exports.default.allowReadTools({
      person: outreach.person,
      connectionId: outreach.id,
      except: [],
    });

    const outreachAfter = await choicesOf(outreach);
    const appAfter = await choicesOf(app);

    expect({
      startedWith: startedWith.map(({ name, choice }) => [name, choice]),
      presses: [appPress.allowed, outreachPress.allowed],
      outreach: outreachAfter.map(({ name, choice }) => [name, choice]),
      paidAfter: appAfter.find(({ name }) => name === "matches.list")?.choice,
    }).toStrictEqual({
      startedWith: [
        ["matches.list", null],
        ["people.create", null],
        ["people.list", "read"],
      ],
      presses: [0, 1],
      outreach: [
        ["find_phone", null],
        ["list_campaigns", "read"],
      ],
      paidAfter: null,
    });
  });

  it("is refused Read with every other change made with it", async () => {
    const { id, person } = await toOutreach();

    const both = await outcome(
      setToolChoices(env, {
        person,
        connectionId: id,
        choices: [
          { tool: "list_campaigns", choice: "read" },
          { tool: "find_phone", choice: "read" },
        ],
      })
    );

    const stored = await exports.default.toolChoices([id]);

    expect({ both, stored: stored[id] }).toStrictEqual({
      both: "connection.tool_paid",
      stored: {},
    });
  });
});

describe("the chat agent's call of a paid tool", () => {
  beforeEach(nothingChosen);

  it.each([
    ["in its own code", toPaidApp, "matches.list", search],
    ["on its vendor's server", toLookup, "search_people", {}],
  ] as const)(
    "is held every time, and runs once its person confirms it, declared %s",
    async (_where, connect, action, input) => {
      const { id, person } = await connect();
      await choose(id, action, "write");
      const call: Call = { connectionId: id, action, input };
      const agent = chatAgent(person);

      const first = await callAsIs(agent, call);
      const spentHeld = spent();
      const [held] = await exports.default.listPendingActions(person, "grasp");
      const confirmed = await confirmHeld(person, agent, call);
      const spentOnce = spent();
      const again = await callAsIs(agent, call);

      expect({
        first: { output: first.output, held: first.pending !== undefined },
        spentHeld,
        card: { action: held?.action, paid: held?.paid, visits: held?.visits },
        confirmed: {
          answered: confirmed.output !== "null",
          pending: confirmed.pending,
        },
        spentOnce,
        again: again.pending !== undefined,
        spentAgain: spent(),
      }).toStrictEqual({
        first: { output: "null", held: true },
        spentHeld: 0,
        card: { action, paid: true, visits: undefined },
        confirmed: { answered: true, pending: undefined },
        spentOnce: 1,
        // Asked on every call, never once for the chat.
        again: true,
        spentAgain: 1,
      });
    }
  );

  it("is held on the person's own connection, which lets only reads through, and runs once they confirm it", async () => {
    const { id, person } = await toPaidApp(someone(), "personal");
    await choose(id, "matches.list", "write");
    const call: Call = {
      connectionId: id,
      action: "matches.list",
      input: search,
    };
    const agent = chatAgent(person);

    const asked = await callAsIs(agent, call, ungranted);
    const before = spent();
    const [held] = await exports.default.listPendingActions(person, "grasp");
    const pendingActionId = held?.id ?? "";
    const confirmed = await outcome(
      exports.default.confirmAction({
        person,
        id: pendingActionId,
        inputHash: held?.inputHash ?? "",
        capability: await signedAs(agent, {
          ...call,
          ...ungranted,
          idempotencyKey: held?.idempotencyKey,
          classesOn: classesNow.classes,
          decision: { kind: "confirm", pendingActionId },
        }),
      })
    );

    expect({
      held: asked.pending !== undefined,
      before,
      confirmed,
      after: spent(),
    }).toStrictEqual({ held: true, before: 0, confirmed: "ok", after: 1 });
  });

  it("is refused while it has a Read from before it was paid, as core is told, and asks again once set to Write", async () => {
    const { id, person } = await toPaidApp();
    const lookup = await toLookup();
    await choose(id, "matches.list", "read");
    await choose(lookup.id, "search_people", "read");
    const agent = chatAgent(person);
    const call: Call = {
      connectionId: id,
      action: "matches.list",
      input: search,
    };

    const told = await exports.default.toolChoices([id, lookup.id]);
    const stale = await outcome(callAsIs(agent, call));
    const onServer = await outcome(
      callAsIs(chatAgent(lookup.person), {
        connectionId: lookup.id,
        action: "search_people",
        input: {},
      })
    );
    const spentStale = spent();
    await chosen({ id, person }, "matches.list", "write");
    const asked = await callAsIs(agent, call);

    expect({
      told: [
        told[id]?.["matches.list"],
        told[id]?.["people.list"],
        told[lookup.id]?.search_people,
      ],
      stale,
      onServer,
      spentStale,
      asked: asked.pending !== undefined,
    }).toStrictEqual({
      told: ["paid", "read", "paid"],
      stale: "connect.tool_paid",
      onServer: "connect.tool_paid",
      spentStale: 0,
      asked: true,
    });
  });

  it("reaches no further than its call may: refused for another resource before anyone is asked, and for a second selector once it is confirmed, with nothing spent", async () => {
    const { id, person } = await toPaidApp();
    await choose(id, "matches.list", "write");
    const agent = chatAgent(person);
    const call: Call = {
      connectionId: id,
      action: "matches.list",
      input: search,
    };
    // For one resource, where the tool names no field that selects one.
    const scoped: Call = { ...call, resource: "list-1" };

    const asked = await outcome(callAsIs(agent, scoped));
    const granted = await outcome(callAsIs(appFor(person.userId), scoped));
    const waiting = await exports.default.listPendingActions(person, "grasp");
    const second: Call = { ...call, input: { ...search, target: "list-2" } };
    await callAsIs(agent, second);
    const confirmed = await toolError(confirmHeld(person, agent, second));

    expect({
      asked,
      granted,
      waiting,
      secondSelector: String(confirmed).includes("value.unknown_key"),
      spent: spent(),
    }).toStrictEqual({
      asked: "connect.resource_out_of_scope",
      granted: "connect.resource_out_of_scope",
      waiting: [],
      secondSelector: true,
      spent: 0,
    });
  });

  it("leaves a read that costs nothing as it was: run at once, its card and its choice without a price", async () => {
    const { id, person } = await toPaidApp();
    const agent = chatAgent(person);

    const list = await callAsIs(agent, {
      connectionId: id,
      action: "people.list",
      input: {},
    });
    await choose(id, "people.create", "write");
    await callAsIs(agent, {
      connectionId: id,
      action: "people.create",
      input: { name: "Anna" },
    });
    const [held] = await exports.default.listPendingActions(person, "grasp");

    expect({
      list: list.pending === undefined ? "ran" : "held",
      spent: spent(),
      card: held?.action,
      paid: held?.paid,
    }).toStrictEqual({
      list: "ran",
      spent: 1,
      card: "people.create",
      paid: undefined,
    });
  });
});

describe("a tool its vendor renames", () => {
  beforeEach(nothingChosen);

  it("is paid still where every tool is, and starts with no choice", async () => {
    const connection = await toLookup(["search_people"]);
    await chosen(connection, "search_people", "write");
    serveTools(sampleLookupOrigin, ["find_people"]);
    await staleToolList(connection.id);
    await exports.default.connectorToolClasses(connection.id);

    expect({
      tools: await choicesOf(connection),
      read: await chosen(connection, "find_people", "read"),
    }).toStrictEqual({
      tools: [
        { name: "find_people", readOnly: true, paid: true, choice: null },
      ],
      read: "connection.tool_paid",
    });
  });

  it("is paid as one it adds is, where the connector names the free ones, and asks first once someone allows it", async () => {
    const connection = await toOutreach(["find_phone"]);
    await chosen(connection, "find_phone", "write");
    serveTools(sampleOutreachOrigin, [
      "find_mobile",
      "list_all_campaigns",
      "list_campaigns",
    ]);
    await staleToolList(connection.id);
    const call: Call = {
      connectionId: connection.id,
      action: "find_mobile",
      input: {},
    };
    const agent = chatAgent(connection.person);

    const unchosen = await outcome(callAsIs(agent, call));
    await exports.default.connectorToolClasses(connection.id);
    const tools = await choicesOf(connection);
    const read = await chosen(connection, "find_mobile", "read");
    await chosen(connection, "find_mobile", "write");
    const asked = await callAsIs(agent, call);

    expect({
      unchosen,
      tools: tools.map(({ name, paid, choice }) => [name, paid, choice]),
      read,
      asked: asked.pending !== undefined,
      spent: spent(),
    }).toStrictEqual({
      unchosen: "connect.tool_off",
      tools: [
        ["find_mobile", true, null],
        ["list_all_campaigns", true, null],
        ["list_campaigns", false, null],
      ],
      read: "connection.tool_paid",
      asked: true,
      spent: 0,
    });
  });
});

describe("a paid tool with nobody asked in a chat", () => {
  beforeEach(nothingChosen);

  it.each([
    [
      "nobody chose for, in a connector's own code",
      ownApp,
      "matches.list",
      null,
      "connect.tool_off",
    ],
    [
      "set to Write, in a connector's own code",
      ownApp,
      "matches.list",
      "write",
      "connect.tool_paid",
    ],
    [
      "set to Write, on a vendor's server",
      ownLookup,
      "search_people",
      "write",
      "connect.tool_paid",
    ],
  ] as const)(
    "is refused on the person's own Home, looked up or pressed, %s",
    async (_how, connect, action, choice, refusal) => {
      const { id, person } = await connect();
      if (choice !== null) {
        await choose(id, action, choice);
      }
      const agent = chatAgent(person);
      const call: Call = { connectionId: id, action, input: {} };

      const lookup = await outcome(
        callAsIs(agent, call, { ...home, readOnly: true })
      );
      const pressed = await outcome(
        callAsIs(agent, { ...call, idempotencyKey: crypto.randomUUID() }, home)
      );

      expect({ lookup, pressed, spent: spent() }).toStrictEqual({
        lookup: refusal,
        pressed: refusal,
        spent: 0,
      });
    }
  );

  it("leaves a read that costs nothing to the person's own Home, once it is allowed", async () => {
    const { id, person } = await ownApp();
    const look = async () =>
      await callAsIs(
        chatAgent(person),
        { connectionId: id, action: "people.list", input: {} },
        { ...home, readOnly: true }
      );

    await nothingChosen();
    const unchosen = await outcome(look());
    await choose(id, "people.list", "read");
    const looked = await look();

    expect({
      unchosen,
      pending: looked.pending,
      spent: spent(),
    }).toStrictEqual({
      unchosen: "connect.tool_off",
      pending: undefined,
      spent: 1,
    });
  });

  it.each([
    ["in its own code", toPaidApp, "matches.list", search],
    ["on its vendor's server", toLookup, "search_people", {}],
  ] as const)(
    "is refused for an agent core signed a workflow run's call for, which nothing would hold, declared %s",
    async (_where, connect, action, input) => {
      const { id, person } = await connect();
      await choose(id, action, "write");

      const ran = await outcome(
        callAsIs(agentFor(person.userId, "agent-chat", "workflow"), {
          connectionId: id,
          action,
          input,
          idempotencyKey: crypto.randomUUID(),
        })
      );

      expect({ ran, spent: spent() }).toStrictEqual({
        ran: "connect.tool_paid",
        spent: 0,
      });
    }
  );

  it("runs for an App by its grant, as any read does", async () => {
    const { id, person } = await toPaidApp();

    const ran = await callAsIs(appFor(person.userId), {
      connectionId: id,
      action: "matches.list",
      input: search,
    });

    expect({ pending: ran.pending, spent: spent() }).toStrictEqual({
      pending: undefined,
      spent: 1,
    });
  });
});

describe("what core is told of a paid tool", () => {
  beforeEach(nothingChosen);

  it("is which of a connection's tools are, and that a call of one is", async () => {
    const [app, lookup, outreach] = [
      await toPaidApp(),
      await toLookup(),
      await toOutreach(),
    ];
    for (const { id } of [lookup, outreach]) {
      // oxlint-disable-next-line no-await-in-loop -- one list read at a time
      await exports.default.connectorToolClasses(id);
    }

    const owners = await exports.default.connectionOwners(
      [app, lookup, outreach].map(({ id }) => id)
    );
    const shapes = await Promise.all(
      (
        [
          [app, "matches.list"],
          [app, "people.list"],
          [outreach, "find_phone"],
          [outreach, "list_campaigns"],
        ] as const
      ).map(
        async ([{ id }, action]) =>
          await exports.default.actionShape({ connectionId: id, action })
      )
    );

    expect({
      paidTools: [app, lookup, outreach].map(
        ({ id }) => owners.find((owner) => owner.id === id)?.paidTools
      ),
      shapes: shapes.map(({ readOnly, paid }) => [readOnly, paid]),
    }).toStrictEqual({
      paidTools: [["matches.list"], ["search_people"], ["find_phone"]],
      shapes: [
        [true, true],
        [true, undefined],
        [true, true],
        [true, undefined],
      ],
    });
  });
});
