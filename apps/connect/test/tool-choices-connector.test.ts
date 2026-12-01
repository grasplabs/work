import type { ConnectionPerson } from "@grasp-os/shared/connect";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { callAsIs, outcome, someone } from "./connect.ts";
import type { LinearTool } from "./linear-mcp-fake.ts";
import {
  addLinear,
  admin,
  chatAgent,
  connectLinear,
  linear,
  mcpInternet,
} from "./mcp-connectors-harness.ts";

// What each tool of a connection to a connector may do when the chat's
// agent calls it (GRA-2383), as its admin or owner chose, under the
// admin's block on the connector, which is their last word. The threat
// model is in src/tool-choices.ts; a suite's are in
// tool-choices-suite.test.ts.

mcpInternet();

/** What `person` chooses for `tool` of `connectionId`, as the page asks. */
const set = async (
  person: ConnectionPerson,
  connectionId: string,
  tool: string,
  choice: "never" | "read" | "write"
): Promise<string> =>
  await outcome(
    exports.default.setToolChoice({ person, connectionId, tool, choice })
  );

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
      call,
      allowAgain,
      turnOff,
      sent: toolCalls() - before,
    }).toStrictEqual({
      chosenFirst: "ok",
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
