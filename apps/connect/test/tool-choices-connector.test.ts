import type { ConnectionPerson } from "@grasp-os/shared/connect";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import {
  auditEvents,
  callAsIs,
  connectWith,
  outcome,
  someone,
} from "./connect.ts";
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

/** The calls Linear's server was sent so far. */
const toolCalls = (): number =>
  linear.calls.filter(({ method }) => method === "tools/call").length;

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

    const tools = await exports.default.connectionToolChoices({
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
    const call = { connectionId, action: "list_issues", input: {} };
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
});
