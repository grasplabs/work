import type { ConnectionPerson } from "@grasp-os/shared/connect";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it, onTestFinished } from "vite-plus/test";

import {
  agentFor,
  appFor,
  auditEvents,
  callAsIs,
  choose,
  connectWith,
  outcome,
  someone,
} from "./connect.ts";
import { api, connectionTo } from "./connectors-harness.ts";
import { racingDb } from "./racing-db.ts";

// What each tool of a connection to a native suite may do when the chat's
// agent calls it (GRA-2383), as its owner (or, for a shared one, its
// admin) chose: Never, Read or Write, and nothing until someone chose. The
// threat model is in src/tool-choices.ts: a tool nobody chose runs; a Read
// runs a tool that changes something; someone who may not sets a choice;
// a change leaves no trace. A connector's are in
// tool-choices-connector.test.ts.

const audit = auditEvents();

const mailbox = { mailbox: "invoices@acme.test" };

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

/** The choices stored for `connectionId`'s tools, by tool. */
const stored = async (connectionId: string) => {
  const choices = await exports.default.toolChoices([connectionId]);
  return choices[connectionId];
};

/** The calls `api` was sent to the sample provider since `before`. */
const sentSince = (before: number): number => api.sent.length - before;

describe("a suite connection's tool, called by the chat's agent", () => {
  it("is refused before anything goes out until someone chooses it, and while it is Never", async () => {
    const connection = await connectionTo("sample");
    const agent = agentFor(connection.person.userId);
    const read = async () =>
      await outcome(
        callAsIs(agent, {
          connectionId: connection.id,
          action: "items.list",
          input: mailbox,
        })
      );
    const before = api.sent.length;

    const unchosen = await read();
    await choose(connection.id, "items.list", "never");
    const never = await read();
    const sent = sentSince(before);
    await choose(connection.id, "items.list", "read");
    const chosen = await read();

    expect({ unchosen, never, sent, chosen }).toStrictEqual({
      unchosen: "connect.tool_off",
      never: "connect.tool_off",
      sent: 0,
      chosen: "ok",
    });
  });

  it("runs a Read only for a tool that only reads, at the call too, and holds a Write of a read on a shared connection for its person", async () => {
    const connection = await connectionTo("sample");
    // Shared: on a person's own, a read can't be Write (`tool_only_reads`).
    await env.DB.prepare(
      "UPDATE connections SET scope = 'shared', owner_user_id = NULL WHERE id = ?"
    )
      .bind(connection.id)
      .run();
    const chat = agentFor(
      connection.person.userId,
      "agent-chat",
      "interactive"
    );
    // Stored as it can't be set (`setToolChoice` refuses it): as a choice
    // made when the tool still only read would be, after a release made
    // it a change.
    await choose(connection.id, "items.send", "read");
    await choose(connection.id, "items.list", "write");
    const before = api.sent.length;

    const send = await outcome(
      callAsIs(chat, {
        connectionId: connection.id,
        action: "items.send",
        input: { ...mailbox, subject: "Hello" },
        idempotencyKey: crypto.randomUUID(),
      })
    );
    const list = await callAsIs(chat, {
      connectionId: connection.id,
      action: "items.list",
      input: mailbox,
    });

    expect({
      send,
      list: list.pending === undefined ? "ran" : "held",
      sent: sentSince(before),
    }).toStrictEqual({
      send: "connect.tool_not_read_only",
      list: "held",
      sent: 0,
    });
  });

  it("goes by its choice for the chat's agent alone: an App's call goes by its grant", async () => {
    const connection = await connectionTo("sample");

    const app = await outcome(
      callAsIs(appFor(connection.person.userId), {
        connectionId: connection.id,
        action: "items.list",
        input: mailbox,
      })
    );

    expect(app).toBe("ok");
  });
});

describe("a tool's choice", () => {
  it("is set by a personal connection's owner alone, never Grasp staff, and audited once for a change", async () => {
    const connection = await connectionTo("sample");
    const owner = connection.person;
    const anAdmin = someone("admin");

    const outcomes = {
      admin: await set(anAdmin, connection.id, "items.list", "read"),
      someoneElse: await set(someone(), connection.id, "items.list", "read"),
      staff: await set(
        { ...owner, staff: true },
        connection.id,
        "items.list",
        "read"
      ),
      owner: await set(owner, connection.id, "items.list", "read"),
      again: await set(owner, connection.id, "items.list", "read"),
    };
    const events = await audit.events();
    const chosen = events.filter(
      ({ action, detail }) =>
        action === "connection.tool.chosen" && detail.outcome === "ok"
    );

    expect({
      outcomes,
      stored: await stored(connection.id),
      chosen: chosen.map(({ actor, detail }) => ({ actor, detail })),
    }).toStrictEqual({
      outcomes: {
        admin: "role.forbidden",
        someoneElse: "role.forbidden",
        staff: "connection.staff_not_allowed",
        owner: "ok",
        again: "ok",
      },
      stored: { "items.list": "read" },
      chosen: [
        {
          actor: { type: "person", userId: owner.userId },
          detail: {
            tool: "items.list",
            choice: "read",
            provider: "microsoft",
            outcome: "ok",
          },
        },
      ],
    });
  });

  it("is Read only for a tool that only reads, a read of a person's own Read or Never, and only for a tool the connection has", async () => {
    const connection = await connectionTo("sample");
    const owner = connection.person;

    expect({
      readOfWrite: await set(owner, connection.id, "items.send", "read"),
      writeOfWrite: await set(owner, connection.id, "items.send", "write"),
      writeOfRead: await set(owner, connection.id, "items.list", "write"),
      unknown: await set(owner, connection.id, "items.unknown", "read"),
      stored: await stored(connection.id),
    }).toStrictEqual({
      readOfWrite: "connection.tool_not_read_only",
      writeOfWrite: "ok",
      // Its owner's chat reads it with no grant, signed read-only.
      writeOfRead: "connection.tool_only_reads",
      unknown: "connect.action_not_found",
      stored: { "items.send": "write" },
    });
  });

  it("isn't stored when an admin blocks its tool as it is written, and says the tools changed", async () => {
    const connection = await connectionTo("sample");
    const anAdmin = someone("admin");
    onTestFinished(async () => {
      await exports.default.blockSuiteTool({
        person: anAdmin,
        provider: "microsoft",
        tool: "items.list",
        blocked: false,
      });
    });
    // The admin's block lands between the checks and the write.
    const racing = connectWith({
      DB: racingDb(async (db) => {
        await db
          .prepare(
            "INSERT OR IGNORE INTO suite_blocked_tools (provider, name, blocked_by, blocked_at) VALUES ('microsoft', 'items.list', ?, ?)"
          )
          .bind(anAdmin.userId, Date.now())
          .run();
      }),
    });

    const raced = await outcome(
      racing.setToolChoice({
        person: connection.person,
        connectionId: connection.id,
        tool: "items.list",
        choice: "read",
      })
    );

    const rows = await env.DB.prepare(
      "SELECT count(*) AS count FROM connection_tool_choices WHERE connection_id = ?"
    )
      .bind(connection.id)
      .first<number>("count");

    expect({
      raced,
      rows,
      stored: await stored(connection.id),
    }).toStrictEqual({
      raced: "connection.tools_changed",
      // No choice stored: the block alone shows.
      rows: 0,
      stored: { "items.list": "blocked" },
    });
  });

  it("is Read for every read nobody chose yet in one go, one event, leaving Never, changes and what wasn't asked for", async () => {
    const connection = await connectionTo("sample");
    const owner = connection.person;
    await set(owner, connection.id, "probe.fetch", "never");
    const asked = ["items.list", "items.send", "probe.fetch", "probe.mailbox"];

    const first = await exports.default.allowReadTools({
      person: owner,
      connectionId: connection.id,
      tools: asked,
    });
    const again = await exports.default.allowReadTools({
      person: owner,
      connectionId: connection.id,
      tools: asked,
    });
    const someoneElse = await outcome(
      exports.default.allowReadTools({
        person: someone("admin"),
        connectionId: connection.id,
        tools: asked,
      })
    );
    const events = await audit.events();
    const bulk = events.filter(
      ({ action, detail }) =>
        action === "connection.tool.chosen" && detail.bulk === "reads"
    );

    expect({
      first,
      again,
      someoneElse,
      stored: await stored(connection.id),
      bulk: bulk.map(({ detail }) => detail),
    }).toStrictEqual({
      first: { allowed: 2 },
      again: { allowed: 0 },
      someoneElse: "role.forbidden",
      stored: {
        "items.list": "read",
        "probe.fetch": "never",
        "probe.mailbox": "read",
      },
      bulk: [
        {
          choice: "read",
          bulk: "reads",
          tools: 2,
          provider: "microsoft",
          names1: "items.list,probe.mailbox",
          outcome: "ok",
        },
        {
          choice: "read",
          bulk: "reads",
          outcome: "refused",
          reason: "role.forbidden",
        },
      ],
    });
  });
});

/** Blocks `tool` of Microsoft's suite as `person`, or lets it through. */
const block = async (
  person: ConnectionPerson,
  tool: string,
  blocked = true
): Promise<string> =>
  await outcome(
    exports.default.blockSuiteTool({
      person,
      provider: "microsoft",
      tool,
      blocked,
    })
  );

describe("a suite's tool an admin blocked", () => {
  it("is refused whatever its personal connection's owner chose, for every caller, and they can't allow it", async () => {
    const connection = await connectionTo("sample");
    const owner = connection.person;
    const anAdmin = someone("admin");
    onTestFinished(async () => {
      await block(anAdmin, "items.list", false);
    });
    const chosenFirst = await set(owner, connection.id, "items.list", "read");
    const blocked = await block(anAdmin, "items.list");
    const before = api.sent.length;
    const read = async (authority: Parameters<typeof callAsIs>[0]) =>
      await outcome(
        callAsIs(authority, {
          connectionId: connection.id,
          action: "items.list",
          input: mailbox,
        })
      );

    const agent = await read(agentFor(owner.userId));
    const app = await read(appFor(owner.userId));
    const allowAgain = await set(owner, connection.id, "items.list", "write");
    const sent = sentSince(before);
    const offered = await stored(connection.id);
    const shown = await exports.default.connectionToolChoices({
      person: owner,
      connectionId: connection.id,
    });
    const outcomes = {
      chosenFirst,
      blocked,
      agent,
      app,
      allowAgain,
      sent,
      offered,
      shown: shown.find(({ name }) => name === "items.list")?.blocked,
    };
    await block(anAdmin, "items.list", false);
    const unblocked = await read(agentFor(owner.userId));

    expect({ ...outcomes, unblocked }).toStrictEqual({
      chosenFirst: "ok",
      blocked: "ok",
      agent: "connect.tool_blocked",
      app: "connect.tool_blocked",
      allowAgain: "connect.tool_blocked",
      sent: 0,
      offered: { "items.list": "blocked" },
      shown: true,
      unblocked: "ok",
    });
  });

  it("is blocked only by an admin who isn't Grasp staff, only for a tool the suite has, and audited once for a change", async () => {
    const anAdmin = someone("admin");
    onTestFinished(async () => {
      await block(anAdmin, "probe.cache", false);
    });

    const outcomes = {
      member: await block(someone(), "probe.cache"),
      staff: await block({ ...anAdmin, staff: true }, "probe.cache"),
      unknown: await block(anAdmin, "items.unknown"),
      admin: await block(anAdmin, "probe.cache"),
      again: await block(anAdmin, "probe.cache"),
      memberReads: await outcome(
        exports.default.suiteTools({ person: someone(), provider: "microsoft" })
      ),
    };
    const tools = await exports.default.suiteTools({
      person: anAdmin,
      provider: "microsoft",
    });
    const events = await audit.events();

    expect({
      outcomes,
      listed: tools.find(({ name }) => name === "probe.cache")?.blocked,
      recorded: events
        .filter(
          ({ action, detail }) =>
            action === "connector.tool.blocked" && detail.outcome === "ok"
        )
        .map(({ detail }) => detail),
    }).toStrictEqual({
      outcomes: {
        member: "role.forbidden",
        staff: "connection.staff_not_allowed",
        unknown: "connect.action_not_found",
        admin: "ok",
        again: "ok",
        memberReads: "role.forbidden",
      },
      listed: true,
      recorded: [{ provider: "microsoft", tool: "probe.cache", outcome: "ok" }],
    });
  });
});
