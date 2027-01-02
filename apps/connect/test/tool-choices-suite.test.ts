import type { ConnectionPerson } from "@grasp-os/shared/connection-person";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it, onTestFinished } from "vite-plus/test";

import {
  releaseManifests,
  suiteRecords,
} from "../src/connectors/bundled-connectors.ts";
import {
  agentFor,
  appFor,
  auditEvents,
  callAsIs,
  choose,
  classesNow,
  connectWith,
  originOf,
  outcome,
  signedAs,
  someone,
} from "./connect.ts";
import { api, connectionTo } from "./connectors-harness.ts";
import { racedAtEachStep, racingDb, racingStep } from "./racing-db.ts";

// What each tool of a connection to a native suite may do when the chat's
// agent calls it (GRA-2383), as its owner (or, for a shared one, its
// admin) chose: Never, Read or Write, and nothing for a tool without a
// choice. These start from a connection with nothing chosen
// (`connectionTo`); what connecting starts allowed is in
// tool-choices-connecting.test.ts. The threat model is in
// src/calls/tool-choices.ts: a tool runs that nobody allowed; a Read runs a
// tool that changes something; someone who may not sets a choice; a change
// leaves no trace. A connector's are in tool-choices-connector.test.ts.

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
    exports.default.setToolChoices({
      person,
      connectionId,
      choices: [{ tool, choice }],
    })
  );

/** The choices stored for `connectionId`'s tools, by tool. */
const stored = async (connectionId: string) => {
  const choices = await exports.default.toolChoices([connectionId]);
  return choices[connectionId];
};

/** The calls `api` was sent to the sample provider since `before`. */
const sentSince = (before: number): number => api.sent.length - before;

/** Blocks `tool` of Microsoft's suite as `person`, or lets it through. */
const block = async (
  person: ConnectionPerson,
  tool: string,
  blocked = true
): Promise<string> =>
  await outcome(
    exports.default.blockSuiteTools({
      person,
      provider: "microsoft",
      changes: [{ tool, blocked }],
    })
  );

/**
 * The choices of `tool` stored on every connection to Microsoft's suite,
 * this file's earlier tests' too: what a block of it clears.
 */
const choicesHeld = async (tool: string): Promise<number | null> =>
  await env.DB.prepare(
    "SELECT count(*) AS count FROM connection_tool_choices WHERE tool = ? AND connection_id IN (SELECT id FROM connections WHERE server_kind = 'native' AND provider = 'microsoft')"
  )
    .bind(tool)
    .first<number>("count");

/** Lets the sample's read through on Microsoft's suite again. */
const unblockRead = async (): Promise<void> => {
  await env.DB.prepare(
    "DELETE FROM suite_blocked_tools WHERE name = 'items.list'"
  ).run();
};

/** A new sample connection whose reads are allowed, and its read through `db`. */
const readable = async () => {
  await unblockRead();
  const { id, person } = await connectionTo("sample");
  await choose(id, "items.list", "read");
  const read = async (db: D1Database): Promise<string> =>
    await outcome(
      callAsIs(
        agentFor(person.userId),
        { connectionId: id, action: "items.list", input: mailbox },
        {},
        connectWith({ DB: db })
      )
    );
  return { id, person, read };
};

/** Blocks the sample's read on Microsoft's suite until the test ends, as an admin's block is kept. */
const blockRead = async (): Promise<void> => {
  onTestFinished(unblockRead);
  await env.DB.prepare(
    "INSERT INTO suite_blocked_tools (provider, name, blocked_by, blocked_at) VALUES ('microsoft', 'items.list', 'user-admin', 0)"
  ).run();
};

/** A new sample connection with a mail its chat holds, and its person's confirmation through `db`. */
const confirmable = async () => {
  await block(someone("admin"), "items.send", false);
  const { id, person } = await connectionTo("sample");
  await choose(id, "items.send", "write");
  const chat = agentFor(person.userId, "agent-chat", "interactive");
  const mail = {
    connectionId: id,
    action: "items.send",
    resource: mailbox.mailbox,
  };
  await callAsIs(chat, { ...mail, input: { ...mailbox, subject: "Paid" } });
  const [waiting] = await exports.default.listPendingActions(person, "grasp");
  if (waiting === undefined) {
    throw new Error("Expected a held mail");
  }
  const confirm = async (db: D1Database): Promise<string> =>
    await outcome(
      connectWith({ DB: db }).confirmAction({
        person,
        id: waiting.id,
        inputHash: waiting.inputHash,
        capability: await signedAs(chat, {
          ...mail,
          idempotencyKey: waiting.idempotencyKey,
          origin: originOf(chat),
          classesOn: classesNow.classes,
          decision: { kind: "confirm", pendingActionId: waiting.id },
        }),
      })
    );
  return { id, person, confirm };
};

describe("a suite connection's call as something changes under it", () => {
  it.each([
    {
      name: "its person disconnects",
      change: async (id: string, person: ConnectionPerson) => {
        await exports.default.disconnect({ person, connectionId: id });
      },
      refusals: ["connect.connection_inactive", "connect.tool_off"],
      // Its credential, read last, goes with a disconnect.
      after: 0,
    },
    {
      name: "its tool is set to Never",
      change: async (id: string) => {
        await choose(id, "items.list", "never");
      },
      refusals: ["connect.tool_off"],
      // Its credential, read after.
      after: 1,
    },
    {
      name: "an admin blocks its tool",
      change: blockRead,
      refusals: ["connect.tool_blocked"],
      after: 1,
    },
  ])(
    "is refused at every step before its last look at what changed, as $name",
    async ({ change, refusals, after }) => {
      const raced = await racedAtEachStep(async () => {
        const { id, person, read } = await readable();
        return {
          call: read,
          change: async () => {
            await change(id, person);
          },
          sent: () => api.sent.length,
        };
      });

      expect(raced.refusals).toStrictEqual(refusals);
      expect(raced.went).toBeLessThanOrEqual(after);
    }
  );

  it.each([
    {
      name: "its person disconnects",
      change: async (id: string, person: ConnectionPerson) => {
        await exports.default.disconnect({ person, connectionId: id });
      },
      refusals: [
        "connect.connection_inactive",
        "connect.pending_not_found",
        "connect.tool_off",
      ],
      after: 0,
    },
    {
      name: "its tool is set to Never",
      change: async (id: string) => {
        await choose(id, "items.send", "never");
      },
      refusals: ["connect.tool_off"],
      after: 1,
    },
    {
      name: "an admin blocks its tool",
      change: async () => {
        await block(someone("admin"), "items.send");
      },
      refusals: ["connect.tool_blocked"],
      after: 1,
    },
  ])(
    "held for its person is refused as they confirm it, at every step before its last look at what changed, as $name",
    async ({ change, refusals, after }) => {
      onTestFinished(async () => {
        await block(someone("admin"), "items.send", false);
      });
      const raced = await racedAtEachStep(async () => {
        const { id, person, confirm } = await confirmable();
        return {
          call: confirm,
          change: async () => {
            await change(id, person);
          },
          sent: () => api.sent.length,
        };
      });

      expect(raced.refusals).toStrictEqual(refusals);
      expect(raced.went).toBeLessThanOrEqual(after);
    }
  );

  it("is refused as its tool is set to Never while the admin's blocks are read", async () => {
    const { id, read } = await readable();
    const before = api.sent.length;
    const { db } = racingStep(/from "suite_blocked_tools"/iu, async () => {
      await choose(id, "items.list", "never");
    });

    expect({ said: await read(db), sent: sentSince(before) }).toStrictEqual({
      said: "connect.tool_off",
      sent: 0,
    });
  });

  it("is refused by the admin's block first, then its choice, and when they can't be read", async () => {
    const { id, read } = await readable();
    const before = api.sent.length;

    await choose(id, "items.list", "never");
    const never = await read(env.DB);
    await blockRead();
    const both = await read(env.DB);
    const { db } = racingStep(/from "suite_blocked_tools"/iu, async () => {
      await Promise.reject(new Error("D1 is unavailable"));
    });
    const unread = await read(db);

    expect({
      never,
      both,
      unread:
        unread === "ok" || unread.startsWith("connect.") ? unread : "failed",
      sent: sentSince(before),
    }).toStrictEqual({
      never: "connect.tool_off",
      both: "connect.tool_blocked",
      unread: "failed",
      sent: 0,
    });
  });
});

describe("a suite connection's tool, called by the chat's agent", () => {
  it("is refused before anything goes out while nobody allowed it, and while it is Never", async () => {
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
    // Stored as it can't be set (`setToolChoices` refuses it): as a choice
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

  it("runs on its owner's own Home without a choice, unheld when they pressed it, but never once set to Never, through a shared connection, or with nobody there", async () => {
    const connection = await connectionTo("sample");
    const agent = agentFor(
      connection.person.userId,
      "agent-chat",
      "interactive"
    );
    const home = {
      origin: { permissionId: null, context: { type: "home" as const } },
    };
    const send = async (
      authority: Parameters<typeof callAsIs>[0] = agent,
      signed: Parameters<typeof callAsIs>[2] = home
    ) => {
      const asked = callAsIs(
        authority,
        {
          connectionId: connection.id,
          action: "items.send",
          input: { ...mailbox, subject: "Hello" },
          idempotencyKey: crypto.randomUUID(),
        },
        signed
      );
      const said = await outcome(asked);
      if (said !== "ok") {
        return said;
      }
      const { pending } = await asked;
      return pending === undefined ? said : "held";
    };
    const before = api.sent.length;

    const pressed = await send();
    const sentOnPress = sentSince(before);
    const lookup = await send(agent, { ...home, readOnly: true });
    const unattended = await send(agentFor(connection.person.userId));
    const other = await send(
      agentFor(someone().userId, "agent-chat", "interactive")
    );
    await choose(connection.id, "items.send", "never");
    const never = await send();
    await choose(connection.id, "items.send", "write");
    await env.DB.prepare(
      "UPDATE connections SET scope = 'shared', owner_user_id = NULL WHERE id = ?"
    )
      .bind(connection.id)
      .run();
    const shared = await send();

    expect({
      pressed,
      sentOnPress,
      lookup,
      unattended,
      other,
      never,
      shared,
      sent: sentSince(before),
    }).toStrictEqual({
      pressed: "ok",
      sentOnPress: 1,
      lookup: "connect.read_only",
      unattended: "capability.invalid",
      other: "connect.not_owner",
      never: "connect.tool_off",
      shared: "connect.connection_not_found",
      sent: 1,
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
  it("is set by a personal connection's owner alone, and audited once for a change", async () => {
    const connection = await connectionTo("sample");
    const owner = connection.person;
    const anAdmin = someone("admin");

    const outcomes = {
      admin: await set(anAdmin, connection.id, "items.list", "read"),
      someoneElse: await set(someone(), connection.id, "items.list", "read"),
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
            tools: 1,
          },
        },
      ],
    });
  });

  it("is Read only for a tool that only reads, a read of a person's own Read or Never, and only for a tool the connection has now", async () => {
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
      // As a page read before a release that no longer has it says.
      unknown: "connection.tools_changed",
      stored: { "items.send": "write" },
    });
  });

  it("is set for several tools at once, all or none, in one event counting the choices it changed, and a refused change in one refused event", async () => {
    const connection = await connectionTo("sample");
    const owner = connection.person;
    /** Sets `choices` of the connection's tools at once, as a group's Select does. */
    const setAll = async (
      choices: { tool: string; choice: "never" | "read" | "write" }[]
    ): Promise<string> =>
      await outcome(
        exports.default.setToolChoices({
          person: owner,
          connectionId: connection.id,
          choices,
        })
      );

    const oneRefused = await setAll([
      { tool: "items.list", choice: "read" },
      { tool: "items.send", choice: "read" },
    ]);
    const afterRefusal = await stored(connection.id);
    const twice = await setAll([
      { tool: "items.list", choice: "read" },
      { tool: "items.list", choice: "never" },
    ]);
    const group = await setAll([
      { tool: "items.list", choice: "read" },
      { tool: "items.send", choice: "write" },
    ]);
    const again = await setAll([
      { tool: "items.list", choice: "read" },
      { tool: "items.send", choice: "write" },
    ]);
    const oneChanged = await setAll([
      { tool: "items.list", choice: "read" },
      { tool: "items.send", choice: "never" },
    ]);
    const events = await audit.events();

    expect({
      oneRefused,
      afterRefusal,
      twice,
      group,
      again,
      oneChanged,
      stored: await stored(connection.id),
      chosen: events
        .filter(({ action }) => action === "connection.tool.chosen")
        .map(({ detail }) => detail),
    }).toStrictEqual({
      oneRefused: "connection.tool_not_read_only",
      // Nothing of a refused change is written, its other tools' included.
      afterRefusal: {},
      twice: "connection.invalid",
      group: "ok",
      again: "ok",
      oneChanged: "ok",
      stored: { "items.list": "read", "items.send": "never" },
      chosen: [
        {
          choice: "read",
          provider: "microsoft",
          outcome: "refused",
          reason: "connection.tool_not_read_only",
        },
        { choice: "mixed", provider: "microsoft", outcome: "ok", tools: 2 },
        { choice: "mixed", provider: "microsoft", outcome: "ok", tools: 1 },
      ],
    });
  });

  it("isn't stored when an admin blocks its tool as it is written, and says the tools changed", async () => {
    const connection = await connectionTo("sample");
    const anAdmin = someone("admin");
    onTestFinished(async () => {
      await exports.default.blockSuiteTools({
        person: anAdmin,
        provider: "microsoft",
        changes: [{ tool: "items.list", blocked: false }],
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
      racing.setToolChoices({
        person: connection.person,
        connectionId: connection.id,
        choices: [{ tool: "items.list", choice: "read" }],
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

  it("is Read for every read nobody chose yet in one go (a read listed or turned on since connecting), one event counting what it wrote, leaving Never, changes and what core leaves out", async () => {
    const connection = await connectionTo("sample");
    const owner = connection.person;
    await set(owner, connection.id, "probe.fetch", "never");
    const { tools } = await exports.default.connectionToolChoices({
      person: owner,
      connectionId: connection.id,
    });
    // As core leaves out a suite's tools whose class is off for everyone.
    const except = ["probe.cache"];
    const reads = tools
      .filter(
        ({ name, readOnly }) =>
          readOnly && name !== "probe.fetch" && !except.includes(name)
      )
      .map(({ name }) => name);

    const first = await exports.default.allowReadTools({
      person: owner,
      connectionId: connection.id,
      except,
    });
    const again = await exports.default.allowReadTools({
      person: owner,
      connectionId: connection.id,
      except,
    });
    const someoneElse = await outcome(
      exports.default.allowReadTools({
        person: someone("admin"),
        connectionId: connection.id,
        except,
      })
    );
    const events = await audit.events();
    const bulk = events.filter(
      ({ action, detail }) =>
        action === "connection.tool.chosen" && detail.bulk === "reads"
    );

    expect({
      some: reads.includes("items.list"),
      first,
      again,
      someoneElse,
      stored: await stored(connection.id),
      bulk: bulk.map(({ detail }) => detail),
    }).toStrictEqual({
      some: true,
      first: { allowed: reads.length },
      again: { allowed: 0 },
      someoneElse: "role.forbidden",
      stored: {
        ...Object.fromEntries(reads.map((name) => [name, "read"])),
        "probe.fetch": "never",
      },
      bulk: [
        {
          choice: "read",
          bulk: "reads",
          provider: "microsoft",
          outcome: "ok",
          tools: reads.length,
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

  it("is Read only for the reads still unchosen and unblocked as it is written, and counts those alone", async () => {
    const connection = await connectionTo("sample");
    const owner = connection.person;
    const anAdmin = someone("admin");
    onTestFinished(async () => {
      await block(anAdmin, "items.list", false);
    });
    // An admin blocks one, and its owner sets another to Never, between
    // the read of what to allow and the writes.
    const racing = connectWith({
      DB: racingDb(async (db) => {
        await db.batch([
          db
            .prepare(
              "INSERT OR IGNORE INTO suite_blocked_tools (provider, name, blocked_by, blocked_at) VALUES ('microsoft', 'items.list', ?, ?)"
            )
            .bind(anAdmin.userId, Date.now()),
          db
            .prepare(
              "INSERT OR IGNORE INTO connection_tool_choices (connection_id, tool, choice, chosen_by, chosen_at) VALUES (?, 'probe.mailbox', 'never', ?, ?)"
            )
            .bind(connection.id, owner.userId, Date.now() - 1),
        ]);
      }),
    });

    const { allowed } = await racing.allowReadTools({
      person: owner,
      connectionId: connection.id,
      except: [],
    });
    const choices = await stored(connection.id);
    const reads = Object.entries(choices ?? {}).filter(
      ([, choice]) => choice === "read"
    );
    const events = await audit.events();
    const bulk = events.find(
      ({ action, detail }) =>
        action === "connection.tool.chosen" && detail.bulk === "reads"
    );

    expect({
      list: choices?.["items.list"],
      mailbox: choices?.["probe.mailbox"],
      allowed,
      counted: bulk?.detail.tools,
    }).toStrictEqual({
      list: "blocked",
      mailbox: "never",
      allowed: reads.length,
      counted: reads.length,
    });
  });
});

describe("a suite's tool an admin blocked", () => {
  it("is refused whatever its personal connection's owner chose, for every caller, and they can't allow it", async () => {
    const connection = await connectionTo("sample");
    const owner = connection.person;
    const anAdmin = someone("admin");
    onTestFinished(async () => {
      await block(anAdmin, "items.list", false);
    });
    const chosenFirst = await set(owner, connection.id, "items.list", "read");
    const held = await choicesHeld("items.list");
    const blocked = await block(anAdmin, "items.list");
    const heldAfterBlock = await choicesHeld("items.list");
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
    const { tools: shown } = await exports.default.connectionToolChoices({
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
    // Let through again: on Never until someone chooses it anew, never
    // the choice made before the block.
    const unblocked = await read(agentFor(owner.userId));
    const afterUnblock = await stored(connection.id);
    const chosenAgain = await set(owner, connection.id, "items.list", "read");
    const again = await read(agentFor(owner.userId));
    const events = await audit.events();

    expect(held).toBeGreaterThanOrEqual(1);
    expect({
      ...outcomes,
      heldAfterBlock,
      unblocked,
      afterUnblock,
      chosenAgain,
      again,
      cleared: events
        .filter(
          ({ action, detail }) =>
            action === "connector.tool_blocks.changed" && detail.blocked === 1
        )
        .map(({ detail }) => detail),
    }).toStrictEqual({
      chosenFirst: "ok",
      blocked: "ok",
      agent: "connect.tool_blocked",
      app: "connect.tool_blocked",
      allowAgain: "connect.tool_blocked",
      sent: 0,
      offered: { "items.list": "blocked" },
      shown: true,
      heldAfterBlock: 0,
      unblocked: "connect.tool_off",
      afterUnblock: {},
      chosenAgain: "ok",
      again: "ok",
      cleared: [
        {
          provider: "microsoft",
          outcome: "ok",
          blocked: 1,
          unblocked: 0,
          // Every connection's, this one's among them.
          choicesCleared: held,
        },
      ],
    });
  });

  it("is blocked and let through by Grasp staff as an admin, each recorded as staff's", async () => {
    const staff = { ...someone("admin"), staff: true };
    onTestFinished(async () => {
      await block(someone("admin"), "probe.cache", false);
    });

    const outcomes = {
      blocked: await block(staff, "probe.cache"),
      letThrough: await block(staff, "probe.cache", false),
    };
    const events = await audit.events();

    expect({
      outcomes,
      recorded: events
        .filter(
          ({ action, actor }) =>
            action === "connector.tool_blocks.changed" &&
            actor.type === "staff" &&
            actor.userId === staff.userId
        )
        .map(({ detail }) => ({
          blocked: detail.blocked,
          unblocked: detail.unblocked,
        })),
    }).toStrictEqual({
      outcomes: { blocked: "ok", letThrough: "ok" },
      recorded: [
        { blocked: 1, unblocked: 0 },
        { blocked: 0, unblocked: 1 },
      ],
    });
  });

  it("is blocked only by an admin, only for a tool the suite has, and audited once for a change", async () => {
    const anAdmin = someone("admin");
    onTestFinished(async () => {
      await block(anAdmin, "probe.cache", false);
    });
    const held = await choicesHeld("probe.cache");
    const events = await audit.events();
    const before = events.length;

    const outcomes = {
      member: await block(someone(), "probe.cache"),
      unknown: await block(anAdmin, "items.unknown"),
      // One the suite has beside one it hasn't: neither.
      partlyUnknown: await outcome(
        exports.default.blockSuiteTools({
          person: anAdmin,
          provider: "microsoft",
          changes: [
            { tool: "probe.cache", blocked: true },
            { tool: "items.unknown", blocked: true },
          ],
        })
      ),
      none: await outcome(
        exports.default.blockSuiteTools({
          person: anAdmin,
          provider: "microsoft",
          changes: [],
        })
      ),
      admin: await block(anAdmin, "probe.cache"),
      again: await block(anAdmin, "probe.cache"),
      memberReads: await outcome(
        exports.default.suiteTools({ person: someone(), provider: "microsoft" })
      ),
    };
    const { tools } = await exports.default.suiteTools({
      person: anAdmin,
      provider: "microsoft",
    });
    const after = await audit.events();

    expect({
      outcomes,
      listed: tools.find(({ name }) => name === "probe.cache")?.blocked,
      recorded: after
        .slice(before)
        .filter(({ action }) => action === "connector.tool_blocks.changed")
        .map(({ detail }) => detail),
    }).toStrictEqual({
      outcomes: {
        member: "role.forbidden",
        unknown: "connect.action_not_found",
        partlyUnknown: "connect.action_not_found",
        none: "connection.invalid",
        admin: "ok",
        again: "ok",
        memberReads: "role.forbidden",
      },
      listed: true,
      recorded: [
        {
          provider: "microsoft",
          outcome: "refused",
          reason: "role.forbidden",
          blocked: 1,
          unblocked: 0,
        },
        {
          provider: "microsoft",
          outcome: "ok",
          blocked: 1,
          unblocked: 0,
          // What this file's earlier tests chose of it, on any connection.
          choicesCleared: held,
        },
      ],
    });
  });

  it("blocks some and lets others through in one change, recorded once", async () => {
    const anAdmin = someone("admin");
    const blockAll = async (
      changes: { tool: string; blocked: boolean }[]
    ): Promise<string> =>
      await outcome(
        exports.default.blockSuiteTools({
          person: anAdmin,
          provider: "microsoft",
          changes,
        })
      );
    onTestFinished(async () => {
      await blockAll([
        { tool: "probe.cache", blocked: false },
        { tool: "items.send", blocked: false },
      ]);
    });
    await block(anAdmin, "items.send");
    const earlier = await audit.events();

    const mixed = await blockAll([
      { tool: "probe.cache", blocked: true },
      { tool: "items.send", blocked: false },
    ]);
    const { tools } = await exports.default.suiteTools({
      person: anAdmin,
      provider: "microsoft",
    });
    const events = await audit.events();
    const recorded = events
      .slice(earlier.length)
      .filter(({ action }) => action === "connector.tool_blocks.changed");

    expect({
      mixed,
      blocked: tools
        .filter(({ name }) => ["probe.cache", "items.send"].includes(name))
        .map(({ name, blocked }) => ({ name, blocked })),
      recorded: recorded.map(({ detail }) => ({
        blocked: detail.blocked,
        unblocked: detail.unblocked,
      })),
    }).toStrictEqual({
      mixed: "ok",
      blocked: [
        { name: "items.send", blocked: false },
        { name: "probe.cache", blocked: true },
      ],
      recorded: [{ blocked: 1, unblocked: 1 }],
    });
  });
});

/** The tools `provider`'s suite declares in this release, by name. */
const declared = (provider: string): string[] =>
  releaseManifests()
    .filter((each) => each.provider === provider && each.mcp === undefined)
    .flatMap(({ actions }) => Object.keys(actions))
    .toSorted();

describe("a suite's tools in an admin's block view", () => {
  it("are every tool each suite of the release declares, as none declares one Grasp never runs, which the view would leave out", async () => {
    const anAdmin = someone("admin");
    const suites = suiteRecords().map(({ provider }) => provider);
    const shown = async (provider: string): Promise<string[]> => {
      const { tools } = await exports.default.suiteTools({
        person: anAdmin,
        provider,
      });
      return tools.map(({ name }) => name).toSorted();
    };

    expect({
      suites: {
        google: suites.includes("google"),
        microsoft: suites.includes("microsoft"),
      },
      shown: await Promise.all(suites.map(shown)),
    }).toStrictEqual({
      suites: { google: true, microsoft: true },
      shown: suites.map(declared),
    });
  });
});
