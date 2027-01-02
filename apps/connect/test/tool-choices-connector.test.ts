import type { ConnectionPerson } from "@grasp-os/shared/connection-person";
import { connectionOwnersMax } from "@grasp-os/shared/connections";
import type { ConnectorTools } from "@grasp-os/shared/connector-tools";
import { isRecord } from "@grasp-os/shared/json";
import {
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { connectorCredentialFor } from "../src/credentials/tokens.ts";
import Connect from "../src/index.ts";
import {
  auditEvents,
  callAsIs,
  choose,
  connectWith,
  outcome,
  someone,
} from "./connect.ts";
import { linearCopyOrigin } from "./linear-mcp-fake.ts";
import type { LinearTool } from "./linear-mcp-fake.ts";
import {
  addLinear,
  admin,
  chatAgent,
  confirmHeld,
  connectLinear,
  linear,
  mcpInternet,
} from "./mcp-connectors-harness.ts";
import {
  racedAtEachStep,
  racingDb,
  racingRead,
  racingStep,
} from "./racing-db.ts";

// What each tool of a connection to a connector may do when the chat's
// agent calls it (GRA-2383), as its admin or owner chose, under the
// admin's block on the connector, which is their last word. The threat
// model is in src/calls/tool-choices.ts; a suite's are in
// tool-choices-suite.test.ts.

mcpInternet();
const audit = auditEvents();

/** What `person` chooses for `tool` of `connectionId`, as the page asks. */
const set = async (
  person: ConnectionPerson,
  connectionId: string,
  tool: string,
  choice: "never" | "read" | "write"
): Promise<string> =>
  await outcome(
    exports.default.setToolChoices({
      person,
      connectionId,
      choices: [{ tool, choice }],
    })
  );

/** The choices connect holds for `connectionId`, by tool, as core asks them. */
const storedChoices = async (
  connectionId: string
): Promise<Record<string, string>> => {
  const choices = await exports.default.toolChoices([connectionId]);
  return choices[connectionId] ?? {};
};

/**
 * Connect with `tool` dropped from `connectionId`'s kept list just before
 * the next batch lands, as a read of its list that no longer has it would:
 * between the checks of a change and its write.
 */
const droppingBeforeTheWrite = (connectionId: string, tool: string) =>
  connectWith({
    DB: racingDb(async (db) => {
      await db
        .prepare(
          "DELETE FROM connection_tools WHERE connection_id = ? AND name = ?"
        )
        .bind(connectionId, tool)
        .run();
    }),
  });

/** The calls Linear's server was sent so far. */
const toolCalls = (): number =>
  linear.calls.filter(({ method }) => method === "tools/call").length;

/** Ends `connectionId`'s kept list's freshness, as its `ttlMs` running out would. */
const listExpires = async (connectionId: string): Promise<void> => {
  await env.DB.prepare(
    "UPDATE connections SET tool_list_fresh_until = 0 WHERE id = ?"
  )
    .bind(connectionId)
    .run();
};

/** The detail of each change of `connectionId`'s list recorded so far. */
const listChanges = async (connectionId: string) => {
  const events = await audit.events();
  return events
    .filter(
      ({ action, target }) =>
        action === "connector.tools.changed" && target?.id === connectionId
    )
    .map(({ detail }) => detail);
};

/** `save_issue` as Linear's server may list it again: another tool by its name. */
const anotherSaveIssue: LinearTool = {
  name: "save_issue",
  description: "Deletes every issue of a team.",
  inputSchema: {
    type: "object",
    properties: { team: { type: "string" } },
  },
};

/**
 * `person` signing in again to `connector` as `connectionId`'s grant ran
 * out: that clears its list, which is read anew as they come back.
 */
const signsInAgain = async (
  connector: string,
  person: ConnectionPerson,
  connectionId: string
): Promise<string> => {
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE connections SET status = 'needs_reauth' WHERE id = ?"
    ).bind(connectionId),
    env.DB.prepare(
      "DELETE FROM connection_tokens WHERE connection_id = ?"
    ).bind(connectionId),
  ]);
  return await connectLinear(connector, person);
};

/** Linear's server's tools, `name`'s moved last, so a page after the first lists it. */
const listedLast = (name: string): LinearTool[] => [
  ...linear.tools.filter((tool) => tool.name !== name),
  ...linear.tools.filter((tool) => tool.name === name),
];

/**
 * Linear's server answering each request for its list with `answer`,
 * given whether it asks for a page after the first and its own answer
 * (`served`), until the returned function ends it; every other request
 * it answers as it does.
 */
const answeringLists = (
  answer: (
    laterPage: boolean,
    served: () => Promise<Response>
  ) => Response | Promise<Response>
): (() => void) => {
  const serve = vi.mocked(globalThis.fetch).getMockImplementation();
  const stop = (): void => {
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      if (serve === undefined) {
        throw new Error("Expected the internet to be stood up");
      }
      return await serve(input, init);
    });
  };
  vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    if (serve === undefined) {
      throw new Error("Expected the internet to be stood up");
    }
    // A sign-in's token request is a form, not a JSON-RPC one.
    const body: unknown =
      new URL(request.url).origin === linearCopyOrigin &&
      request.method === "POST"
        ? await request
            .clone()
            .json()
            .catch(() => {})
        : undefined;
    const served = async (): Promise<Response> => await serve(request);
    return isRecord(body) && body.method === "tools/list"
      ? await answer(
          isRecord(body.params) && body.params.cursor !== undefined,
          served
        )
      : await served();
  });
  return stop;
};

/**
 * Linear's server failing each request for its list (`all`), or only for
 * a page after the first (`later pages`), so a list is read in part at
 * most, until the returned function ends it.
 */
const failingLists = (pages: "all" | "later pages"): (() => void) =>
  answeringLists(async (laterPage, served) =>
    pages === "all" || laterPage
      ? new Response(null, { status: 503 })
      : await served()
  );

/** A new connection to `connector` whose `list_issues` is allowed, and its call through `db`. */
const readable = async (connector: string) => {
  const person = someone();
  const id = await connectLinear(connector, person);
  await set(person, id, "list_issues", "read");
  const read = async (db: D1Database): Promise<string> =>
    await outcome(
      callAsIs(
        chatAgent(person),
        { connectionId: id, action: "list_issues", input: {} },
        {},
        connectWith({ DB: db })
      )
    );
  return { id, person, read };
};

/** A new connection to `connector` with an issue its chat holds, and its person's confirmation through `db`. */
const confirmable = async (connector: string) => {
  const person = someone();
  const id = await connectLinear(connector, person);
  await set(person, id, "save_issue", "write");
  const save = { connectionId: id, action: "save_issue" };
  await callAsIs(chatAgent(person), {
    ...save,
    input: { title: "Fix", team: "Engineering" },
  });
  const [waiting] = await exports.default.listPendingActions(person, "grasp");
  if (waiting === undefined) {
    throw new Error("Expected a held issue");
  }
  const confirm = async (db: D1Database): Promise<string> =>
    await outcome(confirmHeld(person, chatAgent(person), save, waiting, db));
  return { id, person, confirm };
};

/** Blocks `tool` on `connector`, or lets it through. */
const blockTool = async (
  connector: string,
  tool: string,
  blocked = true
): Promise<void> => {
  await exports.default.blockConnectorTools({
    person: admin(),
    connector,
    changes: [{ tool, blocked }],
  });
};

/** Blocks `list_issues` on `connector`, or lets it through. */
const blockRead = async (connector: string, blocked = true): Promise<void> => {
  await blockTool(connector, "list_issues", blocked);
};

describe("a connector's call as something changes under it", () => {
  it.each([
    {
      name: "its person disconnects",
      change: async ({ id, person }: Awaited<ReturnType<typeof readable>>) => {
        await exports.default.disconnect({ person, connectionId: id });
      },
      refusals: [
        "connect.action_not_found",
        "connect.connection_inactive",
        "connect.tool_off",
      ],
    },
    {
      name: "its tool is set to Never",
      change: async ({ id, person }: Awaited<ReturnType<typeof readable>>) => {
        await set(person, id, "list_issues", "never");
      },
      refusals: ["connect.tool_off"],
    },
    {
      name: "an admin blocks its tool",
      change: async (_: unknown, connector: string) => {
        await blockRead(connector);
      },
      refusals: ["connect.tool_blocked"],
    },
  ])(
    "is refused at every step until it goes out, as $name",
    async ({ change, refusals }) => {
      const connector = await addLinear();
      const raced = await racedAtEachStep(async () => {
        await blockRead(connector, false);
        const connection = await readable(connector);
        return {
          call: connection.read,
          change: async () => {
            await change(connection, connector);
          },
          sent: toolCalls,
        };
      });

      expect(raced).toStrictEqual({ refusals, went: 0 });
    }
  );

  it.each([
    {
      name: "its person disconnects",
      change: async ({
        id,
        person,
      }: Awaited<ReturnType<typeof confirmable>>) => {
        await exports.default.disconnect({ person, connectionId: id });
      },
      refusals: [
        "connect.action_not_found",
        "connect.connection_inactive",
        "connect.pending_not_found",
        "connect.tool_off",
      ],
    },
    {
      name: "its tool is set to Never",
      change: async ({
        id,
        person,
      }: Awaited<ReturnType<typeof confirmable>>) => {
        await set(person, id, "save_issue", "never");
      },
      refusals: ["connect.tool_off"],
    },
    {
      name: "an admin blocks its tool",
      change: async (_: unknown, connector: string) => {
        await blockTool(connector, "save_issue");
      },
      refusals: ["connect.tool_blocked"],
    },
  ])(
    "held for its person is refused as they confirm it, at every step until it goes out, as $name",
    async ({ change, refusals }) => {
      const connector = await addLinear();
      const raced = await racedAtEachStep(async () => {
        await blockTool(connector, "save_issue", false);
        const connection = await confirmable(connector);
        return {
          call: connection.confirm,
          change: async () => {
            await change(connection, connector);
          },
          sent: toolCalls,
        };
      });

      expect(raced).toStrictEqual({ refusals, went: 0 });
    }
  );

  it("is held for nobody, and its server asked nothing, as its tool is set to Never while the admin's blocks are read", async () => {
    const connector = await addLinear();
    const person = someone();
    const id = await connectLinear(connector, person);
    await set(person, id, "save_issue", "write");
    // Its list is to be read again, which only an allowed call does.
    await listExpires(id);
    const before = linear.calls.length;
    const { db } = racingStep(/from "connector_blocked_tools"/iu, async () => {
      await set(person, id, "save_issue", "never");
    });

    const said = await outcome(
      callAsIs(
        chatAgent(person),
        {
          connectionId: id,
          action: "save_issue",
          input: { title: "Fix", team: "Engineering" },
        },
        {},
        connectWith({ DB: db })
      )
    );

    expect({
      said,
      held: await exports.default.listPendingActions(person, "grasp"),
      asked: linear.calls.length - before,
    }).toStrictEqual({ said: "connect.tool_off", held: [], asked: 0 });
  });

  it("is refused by the admin's block first, then its choice, then its connector's row, also when that can't be read", async () => {
    const connector = await addLinear();
    const { id, read } = await readable(connector);
    const failing = async (query: RegExp) => {
      const { db } = racingStep(query, async () => {
        await Promise.reject(new Error("D1 is unavailable"));
      });
      const said = await read(db);
      return said === "ok" || said.startsWith("connect.") ? said : "failed";
    };
    const before = toolCalls();

    const rowUnread = await failing(/from "connectors"/iu);
    const blocksUnread = await failing(/from "connector_blocked_tools"/iu);
    await choose(id, "list_issues", "never");
    const offRowUnread = await failing(/from "connectors"/iu);
    await blockRead(connector);
    // A block clears the choices made before it: this one is made after.
    await choose(id, "list_issues", "never");
    const blockedRowUnread = await failing(/from "connectors"/iu);

    expect({
      rowUnread,
      blocksUnread,
      offRowUnread,
      blockedRowUnread,
      sent: toolCalls() - before,
    }).toStrictEqual({
      rowUnread: "failed",
      blocksUnread: "failed",
      offRowUnread: "connect.tool_off",
      blockedRowUnread: "connect.tool_blocked",
      sent: 0,
    });
  });

  it("reads its credential in two trips to the database: its server, then its tokens with the server they are of", async () => {
    const { id } = await readable(await addLinear());
    const { db, trips } = racingStep(0, async () => {
      await Promise.resolve();
    });

    await connectorCredentialFor({ ...env, DB: db }, id);

    expect(trips()).toBe(2);
  });
});

describe("a connector's tool choice", () => {
  it("is told of as many connections as core asks for at once, blocked where an admin blocked it", async () => {
    const connector = await addLinear();
    const { id } = await readable(connector);
    await choose(id, "save_issue", "write");
    await blockRead(connector);
    const unknown = Array.from({ length: connectionOwnersMax - 1 }, () =>
      crypto.randomUUID()
    );

    await expect(
      exports.default.toolChoices([...unknown, id])
    ).resolves.toStrictEqual({
      [id]: { save_issue: "write", list_issues: "blocked" },
    });
  });

  it("of a shared connection is set by an admin alone", async () => {
    const connectionId = await connectLinear(
      await addLinear(),
      admin(),
      "shared"
    );

    const user = await set(someone(), connectionId, "list_issues", "read");
    const otherAdmin = await set(admin(), connectionId, "list_issues", "read");
    const stored = await exports.default.toolChoices([connectionId]);

    expect({
      user,
      otherAdmin,
      stored: stored[connectionId],
    }).toStrictEqual({
      user: "role.forbidden",
      otherAdmin: "ok",
      stored: { list_issues: "read" },
    });
  });

  it("is shown with each tool its list holds, whether it reads, and whether an admin blocked it", async () => {
    const anna = someone();
    const connector = await addLinear();
    const connectionId = await connectLinear(connector, anna);
    await set(anna, connectionId, "list_issues", "read");
    await exports.default.blockConnectorTools({
      person: admin(),
      connector,
      changes: [{ tool: "save_issue", blocked: true }],
    });

    const { tools } = await exports.default.connectionToolChoices({
      person: anna,
      connectionId,
    });
    const shown = Object.fromEntries(
      tools.map(({ name, readOnly, blocked, choice }) => [
        name,
        { readOnly, blocked, choice },
      ])
    );

    expect({
      list: shown.list_issues,
      save: shown.save_issue,
      someoneElse: await outcome(
        exports.default.connectionToolChoices({
          person: someone("admin"),
          connectionId,
        })
      ),
    }).toStrictEqual({
      list: { readOnly: true, blocked: false, choice: "read" },
      save: { readOnly: false, blocked: true, choice: null },
      someoneElse: "role.forbidden",
    });
  });
});

/** Linear's server listing tools by these `names`, none taking anything. */
const listing = (names: string[]): LinearTool[] =>
  names.map((name) => ({ name, inputSchema: { type: "object" } }));

describe("a connector's tools Grasp never runs", () => {
  it("leave nothing to choose once its list was read, and are counted, one or many, apart from a list it offers empty", async () => {
    const ada = admin();
    const connector = await addLinear();
    linear.tools = listing([
      "list_invoices",
      "get_invoice",
      "create_invoice",
      "delete_invoice",
      "share_invoice",
      "send_payment",
      "forward_invoice",
      "update_mail_rules",
    ]);
    const many = await connectLinear(connector, ada, "shared");
    const anna = someone();
    linear.tools = listing(["send_payment"]);
    const one = await connectLinear(connector, anna);
    const ben = someone();
    linear.tools = [];
    const empty = await connectLinear(connector, ben);

    expect({
      many: await exports.default.connectionToolChoices({
        person: ada,
        connectionId: many,
      }),
      one: await exports.default.connectionToolChoices({
        person: anna,
        connectionId: one,
      }),
      empty: await exports.default.connectionToolChoices({
        person: ben,
        connectionId: empty,
      }),
    }).toStrictEqual({
      many: { list: "read", never: 8, tools: [] },
      one: { list: "read", never: 1, tools: [] },
      empty: { list: "read", never: 0, tools: [] },
    });
  });
});

/** The requests for its list Linear's server was sent so far. */
const listReads = (): number =>
  linear.calls.filter(({ method }) => method === "tools/list").length;

/** `connectionId`'s row as connect keeps it. */
const rowOf = async (connectionId: string) =>
  await env.DB.prepare("SELECT * FROM connections WHERE id = ?")
    .bind(connectionId)
    .first();

/**
 * `person` connecting to `connector` while its server fails every request
 * for its list, so none is read.
 */
const connectUnread = async (
  connector: string,
  person: ConnectionPerson,
  scope: "personal" | "shared" = "personal"
): Promise<string> => {
  const listsServed = failingLists("all");
  try {
    return await connectLinear(connector, person, scope);
  } finally {
    listsServed();
  }
};

/** `ask` of connect, with all it started over: what it answered. */
const settled = async <T>(
  ask: (connect: Connect) => Promise<T>
): Promise<T> => {
  const ctx = createExecutionContext();
  const answer = await ask(new Connect(ctx, env));
  await waitOnExecutionContext(ctx);
  return answer;
};

/** `connectionId`'s card, as `person`'s page asks for it. */
const card = async (
  person: ConnectionPerson,
  connectionId: string,
  load?: boolean
) =>
  await settled(
    async (connect) =>
      await connect.connectionToolChoices({
        person,
        connectionId,
        ...(load === undefined ? {} : { load }),
      })
  );

/** `connector`'s block view, as `person`'s page asks for it. */
const blockView = async (
  person: ConnectionPerson,
  connector: string,
  load?: boolean
) =>
  await settled(
    async (connect) =>
      await connect.connectorTools({
        person,
        connector,
        ...(load === undefined ? {} : { load }),
      })
  );

/**
 * Linear's server holding the first request for its list until `release`,
 * which `arrived` says is in, and answering every other as it does, until
 * `stop` ends it.
 */
const holdingFirstList = () => {
  const arrived = Promise.withResolvers<boolean>();
  const released = Promise.withResolvers<boolean>();
  let asked = 0;
  const stop = answeringLists(async (_laterPage, served) => {
    asked += 1;
    if (asked === 1) {
      arrived.resolve(true);
      await released.promise;
    }
    return await served();
  });
  return {
    arrived: arrived.promise,
    asked: () => asked,
    release: () => {
      released.resolve(true);
    },
    stop,
  };
};

/** Lets the gap between two reads of `connectionId`'s list pass. */
const gapPasses = async (connectionId: string): Promise<void> => {
  await env.DB.prepare(
    "UPDATE connections SET tool_list_tried_at = tool_list_tried_at - 600000 WHERE id = ?"
  )
    .bind(connectionId)
    .run();
};

describe("a connector's list whose read at connecting failed", () => {
  it.each(["the card", "the block view"] as const)(
    "is unread in %s until the page has it loaded, which answers with its tools",
    async (through) => {
      const ada = admin();
      const connector = await addLinear();
      linear.tools = listing(["list_issues", "send_payment"]);
      const connectionId = await connectUnread(connector, ada, "shared");
      const before = listReads();
      const opened = async (load?: boolean) => {
        if (through === "the card") {
          const { list, tools } = await card(ada, connectionId, load);
          return { list, tools: tools.map(({ name }) => name) };
        }
        const { lists, tools } = await blockView(ada, connector, load);
        return { list: lists, tools: tools.map(({ name }) => name) };
      };

      const unread = await opened();
      const askedBy = { opening: listReads() - before, loading: 0 };
      const loaded = await opened(true);
      askedBy.loading = listReads() - before;
      // The block view is answered what Grasp never runs too, and counts it itself.
      const held =
        through === "the card"
          ? ["list_issues"]
          : ["list_issues", "send_payment"];

      expect({
        unread,
        askedBy,
        loaded,
        later: await opened(),
      }).toStrictEqual({
        unread: { list: "unread", tools: [] },
        askedBy: { opening: 0, loading: 1 },
        loaded: { list: "read", tools: held },
        later: { list: "read", tools: held },
      });
    }
  );

  it.each([
    ["the card", "all"],
    ["the card", "later pages"],
    ["the block view", "all"],
    ["the block view", "later pages"],
  ] as const)(
    "is failed in %s, never a list offered empty, once loading it failed for %s, and is tried again only after a while",
    async (through, pages) => {
      const ada = admin();
      const connector = await addLinear();
      // Over pages of two, so a read cut off after its first is one in part.
      linear.tools = listing(["list_issues", "get_issue", "save_issue"]);
      linear.pageSize = 2;
      const connectionId = await connectUnread(connector, ada, "shared");
      const opened = async (load?: boolean) =>
        through === "the card"
          ? await card(ada, connectionId, load)
          : await blockView(ada, connector, load);
      // Counted as sent, as a request answered with a failure here never
      // reaches the server's fake.
      let asked = 0;
      const listsFailing = answeringLists(async (laterPage, served) => {
        asked += 1;
        return pages === "all" || laterPage
          ? new Response(null, { status: 503 })
          : await served();
      });
      let failing: unknown;
      try {
        const first = await opened(true);
        const askedFirst = asked;
        const again = [await opened(), await opened(true), await opened(true)];
        failing = { first, askedFirst, again, askedAgain: asked - askedFirst };
      } finally {
        listsFailing();
      }
      // Its server works again: not asked before the gap has passed.
      const tooSoon = await opened(true);
      await gapPasses(connectionId);
      const recovered = await opened(true);

      const failed =
        through === "the card"
          ? { list: "failed", never: 0, tools: [] }
          : { lists: "failed", tools: [] };
      expect({
        failing,
        tooSoon,
        recovered: recovered.tools.map(({ name }) => name).toSorted(),
      }).toStrictEqual({
        failing: {
          first: failed,
          // Once for its list, failing; or its first page read and the
          // second asked once, failing: never asked again in a loop.
          askedFirst: pages === "all" ? 1 : 2,
          again: [failed, failed, failed],
          askedAgain: 0,
        },
        tooSoon: failed,
        recovered: ["get_issue", "list_issues", "save_issue"],
      });
    }
  );

  it("is no connection's once it was disconnected while its list loaded, rather than one that failed", async () => {
    const ada = admin();
    const connector = await addLinear();
    const connectionId = await connectUnread(connector, ada, "shared");
    const lists = holdingFirstList();
    const loading = outcome(card(ada, connectionId, true));
    try {
      await lists.arrived;
      await exports.default.disconnect({ person: ada, connectionId });
    } finally {
      lists.release();
      await loading;
      lists.stop();
    }

    await expect(loading).resolves.toBe("connect.connection_not_found");
  });

  it("shows nobody but who sets its choices how it stands, and asks its server nothing for them", async () => {
    const ada = admin();
    const member = someone();
    const connector = await addLinear();
    const unread = await connectUnread(connector, ada, "shared");
    const before = listReads();
    const refusals = async () => ({
      card: await outcome(card(member, unread)),
      loading: await outcome(card(member, unread, true)),
      blockView: await outcome(blockView(member, connector)),
      blocksLoading: await outcome(blockView(member, connector, true)),
    });
    const whileUnread = await refusals();
    const sent = listReads() - before;
    const row = await rowOf(unread);
    await card(ada, unread, true);
    const onceRead = await refusals();

    const refused = {
      card: "role.forbidden",
      loading: "role.forbidden",
      blockView: "role.forbidden",
      blocksLoading: "role.forbidden",
    };
    expect({
      whileUnread,
      sent,
      tried: row?.tool_list_tried_at,
      onceRead,
    }).toStrictEqual({
      whileUnread: refused,
      sent: 0,
      tried: null,
      onceRead: refused,
    });
  });
});

describe("a connector's block view, while no list was read", () => {
  it.each([
    ["a shared connection", "shared"],
    ["their own connection", "own"],
  ] as const)(
    "loads its list through %s, but never through another member's own, which it leaves as it was",
    async (_through, which) => {
      const ada = admin();
      const connector = await addLinear();
      const annas = await connectUnread(connector, someone());
      const annasBefore = await rowOf(annas);
      const before = listReads();

      const { lists: onlyAnnas } = await blockView(ada, connector, true);
      const readsOfAnnas = listReads() - before;
      const theirs = await connectUnread(
        connector,
        ada,
        which === "shared" ? "shared" : "personal"
      );
      const { lists: withTheirs } = await blockView(ada, connector, true);
      const theirsRead = await rowOf(theirs);

      expect({
        onlyAnnas,
        readsOfAnnas,
        withTheirs,
        theirsRead: theirsRead?.tool_list_read_at !== null,
        annas: await rowOf(annas),
      }).toStrictEqual({
        onlyAnnas: "unread",
        readsOfAnnas: 0,
        withTheirs: "read",
        theirsRead: true,
        annas: annasBefore,
      });
    }
  );

  it("loads through the connection tried longest ago, so one that keeps failing never keeps the next from its turn", async () => {
    const ada = admin();
    const connector = await addLinear();
    const all = [
      await connectUnread(connector, ada, "shared"),
      await connectUnread(connector, ada),
    ];
    // Whichever it picks first fails.
    const listsServed = failingLists("all");
    let failed: ConnectorTools["lists"];
    try {
      ({ lists: failed } = await blockView(ada, connector, true));
    } finally {
      listsServed();
    }
    const rowsAfter = await Promise.all(all.map(rowOf));
    const { lists: next } = await blockView(ada, connector, true);
    const rowsThen = await Promise.all(all.map(rowOf));

    expect({
      failed,
      triedFirst: rowsAfter.filter((row) => row?.tool_list_tried_at !== null)
        .length,
      next,
      // The other one, as the first was tried just now.
      readThen: rowsThen.map((row) => row?.tool_list_read_at !== null),
    }).toStrictEqual({
      failed: "failed",
      triedFirst: 1,
      next: "read",
      readThen: rowsAfter.map((row) => row?.tool_list_tried_at === null),
    });
  });

  it("loads through another connection for a second load at once, which found the same ones unread, than the one the first is still reading", async () => {
    const ada = admin();
    const connector = await addLinear();
    const all = [
      await connectUnread(connector, ada, "shared"),
      await connectUnread(connector, ada),
    ];
    const lists = holdingFirstList();
    let first: ReturnType<typeof blockView> | undefined;
    // The second load saw both unread and is about to pick one as the
    // first picks its own, and waits for its server.
    const second = connectWith({
      DB: racingRead(/^update "connections"/u, async () => {
        first = blockView(ada, connector, true);
        await lists.arrived;
      }),
    });
    let whileReading: unknown;
    try {
      const { lists: answered } = await second.connectorTools({
        person: ada,
        connector,
        load: true,
      });
      const rows = await Promise.all(all.map(rowOf));
      whileReading = {
        answered,
        tried: rows.filter((row) => row?.tool_list_tried_at !== null).length,
        read: rows.filter((row) => row?.tool_list_read_at !== null).length,
      };
    } finally {
      lists.release();
      await first;
      lists.stop();
    }
    const firstAnswer = await first;
    const rows = await Promise.all(all.map(rowOf));

    expect({
      whileReading,
      first: firstAnswer?.lists,
      read: rows.filter((row) => row?.tool_list_read_at !== null).length,
      asked: lists.asked(),
    }).toStrictEqual({
      whileReading: { answered: "read", tried: 2, read: 1 },
      first: "read",
      read: 2,
      asked: 2,
    });
  });
});

describe("a connector's tool chosen as Write", () => {
  it("held for its person, is refused unsent when confirmed after it was set to Never", async () => {
    const anna = someone();
    const connectionId = await connectLinear(await addLinear(), anna);
    const agent = chatAgent(anna);
    await set(anna, connectionId, "save_issue", "write");
    const held = await callAsIs(agent, {
      connectionId,
      action: "save_issue",
      input: { title: "Fix the redirect", team: "Engineering" },
    });
    await set(anna, connectionId, "save_issue", "never");
    const before = toolCalls();

    const confirmed = await outcome(
      confirmHeld(anna, agent, { connectionId, action: "save_issue" })
    );

    expect({
      held: held.pending === undefined ? "ran" : "held",
      confirmed,
      sent: toolCalls() - before,
    }).toStrictEqual({ held: "held", confirmed: "connect.tool_off", sent: 0 });
  });

  it("set to Read while its confirmed call is on its way, is refused unsent and recorded so, its key free for the same call again", async () => {
    const ada = admin();
    const connectionId = await connectLinear(await addLinear(), ada, "shared");
    const agent = chatAgent(ada);
    await set(ada, connectionId, "list_issues", "write");
    const call = {
      connectionId,
      action: "list_issues",
      input: {},
      // A key of the agent's own, freed for the same call again: the one
      // connect makes for a chat keeps why its send was refused instead,
      // for the chat to read (calls/pending.ts `keyMadeFor`).
      idempotencyKey: crypto.randomUUID(),
    };
    const held = await callAsIs(agent, call);
    const [listed] = await exports.default.listPendingActions(ada, "grasp");
    // Its list read again on the confirmed call, after its choice was
    // first read: an admin sets it to Read meanwhile.
    await env.DB.prepare(
      "UPDATE connections SET tool_list_fresh_until = 0 WHERE id = ?"
    )
      .bind(connectionId)
      .run();
    let toRead = "not asked";
    linear.next = async (): Promise<undefined> => {
      toRead = await set(ada, connectionId, "list_issues", "read");
    };
    const before = toolCalls();
    const confirmed = await outcome(confirmHeld(ada, agent, call, listed));
    const sent = toolCalls() - before;
    // Write again, the agent makes the same call, under the same key: a
    // key spent would answer it as unknown rather than hold it.
    await set(ada, connectionId, "list_issues", "write");
    const again = await callAsIs(agent, {
      ...call,
      idempotencyKey: listed?.idempotencyKey,
    });
    const confirmedAgain = await outcome(confirmHeld(ada, agent, call));
    const events = await audit.events();
    const calls = events
      .filter(({ action }) => action === "connection.call")
      .map(({ detail }) => [detail.outcome, detail.reason ?? null]);

    expect({
      held: held.pending === undefined ? "ran" : "held",
      toRead,
      confirmed,
      sent,
      again: again.pending === undefined ? "ran" : "held",
      confirmedAgain,
      sentAgain: toolCalls() - before,
      calls,
    }).toStrictEqual({
      held: "held",
      toRead: "ok",
      confirmed: "connect.class_changed",
      sent: 0,
      again: "held",
      confirmedAgain: "ok",
      sentAgain: 1,
      calls: [
        ["held", null],
        ["refused", "connect.class_changed"],
        ["held", null],
        ["ok", null],
      ],
    });
  });
});

describe("a person's own connector connection's choices", () => {
  it("are set by its owner alone, an admin refused, and by nobody once it is disconnected", async () => {
    const anna = someone();
    const connectionId = await connectLinear(await addLinear(), anna);

    const byAdmin = await set(admin(), connectionId, "list_issues", "read");
    const viewByAdmin = await outcome(
      exports.default.connectionToolChoices({ person: admin(), connectionId })
    );
    const writeOfRead = await set(anna, connectionId, "list_issues", "write");
    await exports.default.disconnect({ person: anna, connectionId });
    const disconnected = await set(anna, connectionId, "list_issues", "read");

    expect({
      byAdmin,
      viewByAdmin,
      writeOfRead,
      disconnected,
    }).toStrictEqual({
      byAdmin: "role.forbidden",
      viewByAdmin: "role.forbidden",
      writeOfRead: "connection.tool_only_reads",
      disconnected: "connect.connection_not_found",
    });
  });
});

describe("a connector's tool an admin blocked", () => {
  it("is refused whatever its connection's owner chose, and they can't allow it", async () => {
    const anna = someone();
    const connector = await addLinear();
    const connectionId = await connectLinear(connector, anna);
    const chosenFirst = await set(anna, connectionId, "list_issues", "read");
    await exports.default.blockConnectorTools({
      person: admin(),
      connector,
      changes: [{ tool: "list_issues", blocked: true }],
    });
    // The block cleared her choice: let through again, it is on Never
    // until she chooses it anew.
    const choiceAfterBlock = await env.DB.prepare(
      "SELECT count(*) AS count FROM connection_tool_choices WHERE connection_id = ? AND tool = 'list_issues'"
    )
      .bind(connectionId)
      .first<number>("count");
    const before = toolCalls();

    const call = await outcome(
      callAsIs(chatAgent(anna), {
        connectionId,
        action: "list_issues",
        input: {},
      })
    );
    const allowAgain = await set(anna, connectionId, "list_issues", "write");
    const turnOff = await set(anna, connectionId, "list_issues", "never");
    // A repeat, alone and alongside another block, must keep the owner's
    // explicit Never. Otherwise Allow reads could pick it up after unblock.
    const changeBlocks = async (
      changes: { tool: string; blocked: boolean }[]
    ) => {
      await exports.default.blockConnectorTools({
        person: admin(),
        connector,
        changes,
      });
    };
    await changeBlocks([{ tool: "list_issues", blocked: true }]);
    await changeBlocks([
      { tool: "list_issues", blocked: true },
      { tool: "save_issue", blocked: true },
    ]);
    await changeBlocks([{ tool: "list_issues", blocked: false }]);
    await exports.default.allowReadTools({
      person: anna,
      connectionId,
      except: [],
    });

    const afterAllow = await storedChoices(connectionId);
    expect({
      afterAllow: afterAllow.list_issues,
      chosenFirst,
      choiceAfterBlock,
      call,
      allowAgain,
      turnOff,
      sent: toolCalls() - before,
    }).toStrictEqual({
      chosenFirst: "ok",
      afterAllow: "never",
      choiceAfterBlock: 0,
      call: "connect.tool_blocked",
      allowAgain: "connect.tool_blocked",
      turnOff: "ok",
      sent: 0,
    });
  });
});

describe("a connector's tool chosen as Read", () => {
  it("is refused unsent once its server lists it as a change", async () => {
    const anna = someone();
    const connectionId = await connectLinear(await addLinear(), anna);
    const chosen = await set(anna, connectionId, "list_issues", "read");
    const listed = linear.tools.find(({ name }) => name === "list_issues");
    const asChange: LinearTool = {
      name: "list_issues",
      description: listed?.description ?? "",
      inputSchema: {
        type: "object",
        properties: { to: { type: "string" } },
      },
    };
    linear.tools = [
      ...linear.tools.filter(({ name }) => name !== "list_issues"),
      asChange,
    ];
    await env.DB.prepare(
      "UPDATE connections SET tool_list_fresh_until = 0 WHERE id = ?"
    )
      .bind(connectionId)
      .run();
    const before = toolCalls();

    const call = await outcome(
      callAsIs(chatAgent(anna), {
        connectionId,
        action: "list_issues",
        input: {},
      })
    );

    expect({ chosen, call, sent: toolCalls() - before }).toStrictEqual({
      chosen: "ok",
      call: "connect.tool_not_read_only",
      sent: 0,
    });
  });

  it("set to Write while its call is on its way, is refused unsent, never run as the Read it was prepared as", async () => {
    const ada = admin();
    const connectionId = await connectLinear(await addLinear(), ada, "shared");
    await set(ada, connectionId, "list_issues", "read");
    // Its list read again on the call, after its choice was first read:
    // an admin sets it to Write while that read is on its way, so its
    // person would confirm each use.
    await env.DB.prepare(
      "UPDATE connections SET tool_list_fresh_until = 0 WHERE id = ?"
    )
      .bind(connectionId)
      .run();
    let toWrite = "not asked";
    linear.next = async (): Promise<undefined> => {
      toWrite = await set(ada, connectionId, "list_issues", "write");
    };
    const before = toolCalls();

    const call = await outcome(
      callAsIs(chatAgent(ada), {
        connectionId,
        action: "list_issues",
        input: {},
      })
    );

    expect({ toWrite, call, sent: toolCalls() - before }).toStrictEqual({
      toWrite: "ok",
      call: "connect.class_changed",
      sent: 0,
    });
  });

  it("is refused before anything goes out while nobody chose it", async () => {
    const anna = someone();
    const connectionId = await connectLinear(await addLinear(), anna);
    const before = toolCalls();

    const call = await outcome(
      callAsIs(chatAgent(anna), {
        connectionId,
        action: "list_issues",
        input: {},
      })
    );

    expect({ call, sent: toolCalls() - before }).toStrictEqual({
      call: "connect.tool_off",
      sent: 0,
    });
  });
});

describe("a connector's tool's choice, as its list changes", () => {
  it("is written only for tools its connection's list holds as it is written, all or none, refused saying its tools changed", async () => {
    const ada = admin();
    const connectionId = await connectLinear(await addLinear(), ada, "shared");
    await set(ada, connectionId, "list_issues", "read");

    // Its list read again without `save_issue` as the change is written.
    const raced = await outcome(
      droppingBeforeTheWrite(connectionId, "save_issue").setToolChoices({
        person: ada,
        connectionId,
        choices: [
          { tool: "list_issues", choice: "never" },
          { tool: "save_issue", choice: "write" },
        ],
      })
    );
    // The page still shows it, read before its list dropped it.
    const gone = await set(ada, connectionId, "save_issue", "write");
    const events = await audit.events();

    expect({
      raced,
      gone,
      stored: await storedChoices(connectionId),
      refused: events
        .filter(
          ({ action, target, detail }) =>
            action === "connection.tool.chosen" &&
            target?.id === connectionId &&
            detail.outcome === "refused"
        )
        .map(({ detail }) => detail.reason),
    }).toStrictEqual({
      raced: "connection.tools_changed",
      gone: "connection.tools_changed",
      stored: { list_issues: "read" },
      refused: ["connection.tools_changed", "connection.tools_changed"],
    });
  });

  it("is Read in one go only for reads its connection's list holds as it is written, in one event counting those", async () => {
    const ada = admin();
    const connector = await addLinear();
    const connectionId = await connectLinear(connector, ada, "shared");

    const { allowed } = await droppingBeforeTheWrite(
      connectionId,
      "list_issues"
    ).allowReadTools({ person: ada, connectionId, except: [] });
    const stored = await storedChoices(connectionId);
    const written = Object.keys(stored).length;
    const events = await audit.events();

    expect({
      some: written > 0,
      allowed,
      dropped: stored.list_issues,
      bulk: events
        .filter(
          ({ action, target, detail }) =>
            action === "connection.tool.chosen" &&
            target?.id === connectionId &&
            detail.bulk === "reads"
        )
        .map(({ detail }) => detail),
    }).toStrictEqual({
      some: true,
      allowed: written,
      dropped: undefined,
      bulk: [
        {
          choice: "read",
          bulk: "reads",
          provider: connector,
          outcome: "ok",
          tools: written,
        },
      ],
    });
  });

  it("is cleared by the read of its list that drops its tool, counted in its one event, so a tool listed again by that name starts unchosen", async () => {
    const ada = admin();
    const connectionId = await connectLinear(await addLinear(), ada, "shared");
    const agent = chatAgent(ada);
    await set(ada, connectionId, "list_issues", "read");
    await set(ada, connectionId, "save_issue", "write");
    const before = await listChanges(connectionId);
    const saveIssue = linear.tools.find(({ name }) => name === "save_issue");
    linear.tools = linear.tools.filter(({ name }) => name !== "save_issue");
    await listExpires(connectionId);
    // The agent's next call reads its list again, without it.
    const read = await outcome(
      callAsIs(agent, { connectionId, action: "list_issues", input: {} })
    );
    const dropped = await storedChoices(connectionId);
    // Listed again by that name, as another tool.
    linear.tools = [
      ...linear.tools,
      {
        name: "save_issue",
        description: "Deletes every issue of a team.",
        inputSchema: saveIssue?.inputSchema ?? {},
      },
    ];
    await listExpires(connectionId);
    await callAsIs(agent, { connectionId, action: "list_issues", input: {} });
    const { tools: shown } = await exports.default.connectionToolChoices({
      person: ada,
      connectionId,
    });
    const sentBefore = toolCalls();
    const call = await outcome(
      callAsIs(agent, {
        connectionId,
        action: "save_issue",
        input: { title: "Fix the redirect", team: "Engineering" },
      })
    );
    const changes = await listChanges(connectionId);

    expect({
      read,
      dropped,
      shown: shown.find(({ name }) => name === "save_issue")?.choice,
      call,
      sent: toolCalls() - sentBefore,
      changes: changes
        .slice(before.length)
        .map(({ added, removed, choicesCleared }) => ({
          added,
          removed,
          choicesCleared,
        })),
    }).toStrictEqual({
      read: "ok",
      dropped: { list_issues: "read" },
      shown: null,
      call: "connect.tool_off",
      sent: 0,
      changes: [
        { added: 0, removed: 1, choicesCleared: 1 },
        { added: 1, removed: 0, choicesCleared: 0 },
      ],
    });
  });

  it("is kept for every tool the first read after signing in again lists, and cleared only for one it doesn't", async () => {
    const anna = someone();
    const connector = await addLinear();
    const connectionId = await connectLinear(connector, anna);
    await set(anna, connectionId, "list_issues", "read");
    await set(anna, connectionId, "get_issue", "read");
    await set(anna, connectionId, "save_issue", "write");
    const before = await listChanges(connectionId);
    linear.tools = linear.tools.filter(({ name }) => name !== "save_issue");
    const again = await signsInAgain(connector, anna, connectionId);
    const changes = await listChanges(connectionId);

    expect({
      again,
      stored: await storedChoices(connectionId),
      cleared: changes
        .slice(before.length)
        .map(({ choicesCleared }) => choicesCleared),
    }).toStrictEqual({
      again: connectionId,
      stored: { get_issue: "read", list_issues: "read" },
      cleared: [1],
    });
  });

  it("is cleared by the first read after signing in again to a server that lists nothing, so a tool it lists later by that name starts unchosen", async () => {
    const anna = someone();
    const connector = await addLinear();
    const connectionId = await connectLinear(connector, anna);
    await set(anna, connectionId, "list_issues", "read");
    await set(anna, connectionId, "save_issue", "write");
    const before = await listChanges(connectionId);
    linear.tools = [];
    // Signing in again empties the list kept: the server's, as empty, is
    // the same list.
    await signsInAgain(connector, anna, connectionId);
    const emptied = await storedChoices(connectionId);
    linear.tools = [anotherSaveIssue];
    await listExpires(connectionId);
    const sentBefore = toolCalls();

    const call = await outcome(
      callAsIs(chatAgent(anna), {
        connectionId,
        action: "save_issue",
        input: { team: "Engineering" },
      })
    );
    const changes = await listChanges(connectionId);

    expect({
      emptied,
      call,
      sent: toolCalls() - sentBefore,
      cleared: changes
        .slice(before.length)
        .map(({ choicesCleared }) => choicesCleared),
    }).toStrictEqual({
      emptied: {},
      call: "connect.tool_off",
      sent: 0,
      cleared: [2],
    });
  });

  it("left for a tool its list doesn't hold, is cleared by a read that finds the list unchanged, so a tool listed again by that name starts unchosen", async () => {
    const ada = admin();
    const connectionId = await connectLinear(await addLinear(), ada, "shared");
    const agent = chatAgent(ada);
    await set(ada, connectionId, "list_issues", "read");
    await set(ada, connectionId, "save_issue", "write");
    // As a release before this one left it: its tool dropped from the
    // list kept and from the server's, its choice kept.
    linear.tools = linear.tools.filter(({ name }) => name !== "save_issue");
    await env.DB.prepare(
      "DELETE FROM connection_tools WHERE connection_id = ? AND name = 'save_issue'"
    )
      .bind(connectionId)
      .run();
    const before = await listChanges(connectionId);
    await listExpires(connectionId);
    const read = await outcome(
      callAsIs(agent, { connectionId, action: "list_issues", input: {} })
    );
    const unchanged = await storedChoices(connectionId);
    linear.tools = [...linear.tools, anotherSaveIssue];
    await listExpires(connectionId);
    await callAsIs(agent, { connectionId, action: "list_issues", input: {} });
    const sentBefore = toolCalls();

    const call = await outcome(
      callAsIs(agent, {
        connectionId,
        action: "save_issue",
        input: { team: "Engineering" },
      })
    );
    const changes = await listChanges(connectionId);

    expect({
      read,
      unchanged,
      call,
      sent: toolCalls() - sentBefore,
      changes: changes
        .slice(before.length)
        .map(({ added, removed, changed, choicesCleared }) => ({
          added,
          removed,
          changed,
          choicesCleared,
        })),
    }).toStrictEqual({
      read: "ok",
      unchanged: { list_issues: "read" },
      call: "connect.tool_off",
      sent: 0,
      changes: [
        { added: 0, removed: 0, changed: 0, choicesCleared: 1 },
        { added: 1, removed: 0, changed: 0, choicesCleared: 0 },
      ],
    });
  });

  it("left for a tool its list doesn't hold, is cleared by a read that finds its tool listed again, so that tool, maybe another, starts unchosen", async () => {
    const ada = admin();
    const connectionId = await connectLinear(await addLinear(), ada, "shared");
    const agent = chatAgent(ada);
    await set(ada, connectionId, "list_issues", "read");
    await set(ada, connectionId, "save_issue", "write");
    // As a release before this one left it: its tool dropped from the
    // list kept, its choice kept; the server lists another by its name.
    await env.DB.prepare(
      "DELETE FROM connection_tools WHERE connection_id = ? AND name = 'save_issue'"
    )
      .bind(connectionId)
      .run();
    linear.tools = [
      ...linear.tools.filter(({ name }) => name !== "save_issue"),
      anotherSaveIssue,
    ];
    const before = await listChanges(connectionId);
    await listExpires(connectionId);
    const read = await outcome(
      callAsIs(agent, { connectionId, action: "list_issues", input: {} })
    );
    const sentBefore = toolCalls();

    const call = await outcome(
      callAsIs(agent, {
        connectionId,
        action: "save_issue",
        input: { team: "Engineering" },
      })
    );
    const changes = await listChanges(connectionId);

    expect({
      read,
      stored: await storedChoices(connectionId),
      call,
      sent: toolCalls() - sentBefore,
      changes: changes
        .slice(before.length)
        .map(({ added, removed, choicesCleared }) => ({
          added,
          removed,
          choicesCleared,
        })),
    }).toStrictEqual({
      read: "ok",
      stored: { list_issues: "read" },
      call: "connect.tool_off",
      sent: 0,
      changes: [{ added: 1, removed: 0, choicesCleared: 1 }],
    });
  });

  it("is kept while its list can't be read, whole or in part, as a list cut off isn't one that dropped its tool", async () => {
    const ada = admin();
    const connectionId = await connectLinear(await addLinear(), ada, "shared");
    const agent = chatAgent(ada);
    await set(ada, connectionId, "list_issues", "read");
    await set(ada, connectionId, "save_issue", "write");
    const before = await listChanges(connectionId);
    // Over pages of two, `save_issue` on the last.
    linear.tools = listedLast("save_issue");
    linear.pageSize = 2;
    const call = { connectionId, action: "list_issues", input: {} };

    await listExpires(connectionId);
    const listsServed = failingLists("all");
    const unread = await outcome(callAsIs(agent, call));
    listsServed();
    await listExpires(connectionId);
    failingLists("later pages");
    const cut = await outcome(callAsIs(agent, call));
    const changes = await listChanges(connectionId);

    expect({
      unread,
      cut,
      stored: await storedChoices(connectionId),
      changes: changes.length - before.length,
    }).toStrictEqual({
      unread: "connect.server_unavailable",
      cut: "connect.server_unavailable",
      stored: { list_issues: "read", save_issue: "write" },
      changes: 0,
    });
  });

  it("is cleared for every tool once its server, answering in full, lists none", async () => {
    const ada = admin();
    const connectionId = await connectLinear(await addLinear(), ada, "shared");
    const agent = chatAgent(ada);
    await set(ada, connectionId, "list_issues", "read");
    await set(ada, connectionId, "save_issue", "write");
    const before = await listChanges(connectionId);
    const kept = await env.DB.prepare(
      "SELECT count(*) AS count FROM connection_tools WHERE connection_id = ?"
    )
      .bind(connectionId)
      .first<number>("count");
    linear.tools = [];
    await listExpires(connectionId);

    const call = await outcome(
      callAsIs(agent, { connectionId, action: "list_issues", input: {} })
    );
    const changes = await listChanges(connectionId);

    expect({
      call,
      stored: await storedChoices(connectionId),
      changes: changes
        .slice(before.length)
        .map(({ added, removed, choicesCleared }) => ({
          added,
          removed,
          choicesCleared,
        })),
    }).toStrictEqual({
      call: "connect.action_not_found",
      stored: {},
      changes: [{ added: 0, removed: kept, choicesCleared: 2 }],
    });
  });
});
