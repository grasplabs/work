import type {
  ConnectionPerson,
  ConnectorTools,
} from "@grasp-os/shared/connect";
import { isRecord } from "@grasp-os/shared/json";
import {
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import Connect from "../src/index.ts";
import {
  auditEvents,
  callAsIs,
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
import { racingDb } from "./racing-db.ts";

// What each tool of a connection to a connector may do when the chat's
// agent calls it (GRA-2383), as its admin or owner chose, under the
// admin's block on the connector, which is their last word. The threat
// model is in src/tool-choices.ts; a suite's are in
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

/** How long a test waits for a list read after an answer. */
const waitForRead = { timeout: 10_000 };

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

/**
 * Linear's server holding each request for its list until `released`
 * settles, then answering it as it does, so a test sees what is said
 * while a read is on its way.
 */
const holdingLists = (released: Promise<unknown>): (() => void) =>
  answeringLists(async (_laterPage, served) => {
    await released;
    return await served();
  });

describe("a connector's tool choice", () => {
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
    await exports.default.blockConnectorTool({
      person: admin(),
      connector,
      tool: "save_issue",
      blocked: true,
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
      many: { read: true, never: 8, tools: [] },
      one: { read: true, never: 1, tools: [] },
      empty: { read: true, never: 0, tools: [] },
    });
  });

  it("are said to be unread while its list's read at connecting failed, which the page's ask reads again for the next", async () => {
    const anna = someone();
    const connector = await addLinear();
    linear.tools = listing(["list_issues", "send_payment"]);
    const listsServed = failingLists("all");
    const connectionId = await connectLinear(connector, anna);
    listsServed();
    // The read the page's ask starts waits until the test has seen the
    // list unread, by the card and the block view alike.
    const release = Promise.withResolvers<boolean>();
    const listsHeld = holdingLists(release.promise);
    const ask = async () =>
      await exports.default.connectionToolChoices({
        person: anna,
        connectionId,
      });
    const blockView = async () =>
      await exports.default.connectorTools({ person: admin(), connector });
    let unread: Awaited<ReturnType<typeof ask>>;
    let unreadLists: ConnectorTools["lists"];
    try {
      unread = await ask();
      ({ lists: unreadLists } = await blockView());
    } finally {
      // Released and served as it does whatever the asks found.
      release.resolve(true);
      listsHeld();
    }
    await vi.waitFor(async () => {
      await expect(ask()).resolves.toMatchObject({ read: true });
    }, waitForRead);
    const read = await ask();
    const { lists: readLists } = await blockView();

    expect({
      unread,
      unreadLists,
      read: {
        read: read.read,
        never: read.never,
        tools: read.tools.map(({ name }) => name),
      },
      readLists,
    }).toStrictEqual({
      unread: { read: false, never: 0, tools: [] },
      unreadLists: "unread",
      read: { read: true, never: 1, tools: ["list_issues"] },
      readLists: "read",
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

describe("a connector's block view, while no list was read", () => {
  it.each([
    ["a shared connection", "shared"],
    ["their own connection", "own"],
  ] as const)(
    "reads its list through %s, but never through another member's own, which it leaves as it was",
    async (_through, which) => {
      const ada = admin();
      const anna = someone();
      const connector = await addLinear();
      // Each read at connecting fails: no list is read.
      const connectUnread = async (
        person: ConnectionPerson,
        scope: "personal" | "shared"
      ): Promise<string> => {
        const listsServed = failingLists("all");
        try {
          return await connectLinear(connector, person, scope);
        } finally {
          listsServed();
        }
      };
      // The block view as Ada opens it, with what its answer starts.
      const opened = async (): Promise<ConnectorTools["lists"]> => {
        const ctx = createExecutionContext();
        const { lists } = await new Connect(ctx, env).connectorTools({
          person: ada,
          connector,
        });
        await waitOnExecutionContext(ctx);
        return lists;
      };
      const annas = await connectUnread(anna, "personal");
      const annasBefore = await rowOf(annas);
      const before = listReads();

      const onlyAnnas = await opened();
      const readsOfAnnas = listReads() - before;
      const theirs = await connectUnread(
        ada,
        which === "shared" ? "shared" : "personal"
      );
      const withTheirs = await opened();
      const readTheirs = listReads() > before;
      const theirsRead = await rowOf(theirs);

      expect({
        onlyAnnas,
        readsOfAnnas,
        withTheirs,
        readTheirs,
        theirsRead: theirsRead?.tool_list_read_at !== null,
        annas: await rowOf(annas),
        afterwards: await opened(),
      }).toStrictEqual({
        onlyAnnas: "unread",
        readsOfAnnas: 0,
        withTheirs: "unread",
        readTheirs: true,
        theirsRead: true,
        annas: annasBefore,
        afterwards: "read",
      });
    }
  );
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
      // for the chat to read (pending.ts `keyMadeFor`).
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
    await exports.default.blockConnectorTool({
      person: admin(),
      connector,
      tool: "list_issues",
      blocked: true,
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

    expect({
      chosenFirst,
      choiceAfterBlock,
      call,
      allowAgain,
      turnOff,
      sent: toolCalls() - before,
    }).toStrictEqual({
      chosenFirst: "ok",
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
