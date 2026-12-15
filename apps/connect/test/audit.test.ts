import { auditEventSchema } from "@grasp-os/shared/audit";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import {
  addConnection,
  agentFor,
  appFor,
  auditEvents,
  callAs,
  capabilityFor,
  mailConnector,
  outcome,
  serverUrl,
} from "./connect.ts";
import type { Call } from "./connect.ts";
import { fakeMcpServer } from "./mcp-server.ts";

// Every call to connect is in the audit log: who made it and for whom, on
// which connection, which action, what it read (on a connector's server,
// known by its connector and tool: audit-reads.test.ts has a native
// connector's items), and how it ended. Refused calls too. Identifiers
// only: never the input or output.

const server = fakeMcpServer(serverUrl, [
  {
    name: "mail.read",
    readOnly: true,
    run: () => ({
      output: { subject: "Quarterly numbers, confidential" },
      provenance: ["message-1"],
    }),
  },
  {
    name: "mail.get",
    readOnly: true,
    run: () => ({
      output: { error: "The message is too large to open" },
      provenance: ["message-9"],
      isError: true,
    }),
  },
  {
    name: "mail.send",
    run: () => ({ output: { messageId: "sent-1" } }),
  },
  {
    name: "mail.reply",
    run: () => ({
      output: { error: "The message is too large to reply to" },
      isError: true,
    }),
  },
]);

const audit = auditEvents();

/** A SHA-256, as hex. */
const digest = /^[0-9a-f]{64}$/u;

const anna = agentFor("user-anna");

/** A call of `action` with a fresh idempotency key. */
const write = (
  connectionId: string,
  action: string,
  input: Call["input"] = {}
): Call => ({
  connectionId,
  action,
  input,
  idempotencyKey: crypto.randomUUID(),
});

/** The migration that removes Composio, as D1 applies it. */
const composioRemoval = (): string[] => {
  const removal = z
    .array(z.object({ name: z.string(), queries: z.array(z.string()) }))
    .parse(Reflect.get(env, "CONNECT_MIGRATIONS"))
    .find(({ name }) => name.includes("_composio_removed"));
  if (removal === undefined) {
    throw new Error("No migration removes Composio");
  }
  return removal.queries;
};

/**
 * Connect's registry as a release before Composio was removed left it:
 * its columns on connections, the index naming one, and its tables, as
 * the migrations up to 0063 made them, with `composio` (each a Composio
 * connection, the last disconnected) and on the first: a call held for
 * its person and one whose day ended, which only declines as expired; a
 * call of unknown outcome, one still out, and one that ended; its kept
 * tool choice, and a tool list sent to Composio.
 */
const withComposioConnections = async (composio: readonly string[]) => {
  const now = Date.now();
  await env.DB.batch([
    ...[
      "`composio_server_id` text",
      "`composio_session_id` text",
      "`composio_auth_config_id` text",
      "`composio_auth` text",
      "`tools` text",
      "`tools_sent_seq` integer DEFAULT 0 NOT NULL",
      "`tools_settled_seq` integer DEFAULT 0 NOT NULL",
      "`tools_sync_failures` integer DEFAULT 0 NOT NULL",
      "`tools_sync_retry_at` integer",
    ].map((column) =>
      env.DB.prepare(`ALTER TABLE \`connections\` ADD COLUMN ${column}`)
    ),
    env.DB.prepare(
      'CREATE UNIQUE INDEX `connections_key_toolkit_idx` ON `connections` (`provider`) WHERE "connections"."composio_auth" = \'key\' AND "connections"."status" <> \'disconnected\''
    ),
    env.DB.prepare(
      "CREATE TABLE `composio_flows` (`state_hash` text PRIMARY KEY NOT NULL, `flow_id` text NOT NULL, `user_id` text NOT NULL, `toolkit` text NOT NULL, `auth_config_id` text NOT NULL, `connected_account_id` text NOT NULL, `tools` text NOT NULL, `return_to` text NOT NULL, `expires_at` integer NOT NULL, `composio_user_id` text)"
    ),
    env.DB.prepare(
      "CREATE TABLE `composio_cleanups` (`id` text PRIMARY KEY NOT NULL, `server_id` text, `connected_account_id` text, `auth_config_id` text, `session_id` text, `marker` text, `attempts` integer DEFAULT 0 NOT NULL, `retry_at` integer NOT NULL, `created_at` integer NOT NULL)"
    ),
    env.DB.prepare(
      "CREATE TABLE `composio_tool_sends` (`connection_id` text NOT NULL, `seq` integer NOT NULL, `sent_at` integer NOT NULL, PRIMARY KEY(`connection_id`, `seq`))"
    ),
    ...composio.map((id, index) =>
      env.DB.prepare(
        "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, composio_session_id, composio_auth, tools, created_at, updated_at) VALUES (?, 'hubspot', 'shared', NULL, ?, 'composio', 'https://backend.composio.dev/tool_router/trs_1/mcp', 'trs_1', 'managed', '[\"HUBSPOT_LIST_CONTACTS\"]', ?, ?)"
      ).bind(
        id,
        index === composio.length - 1 ? "disconnected" : "active",
        now,
        now
      )
    ),
    ...[null, now - 1000].map((endsAt, index) =>
      env.DB.prepare(
        "INSERT INTO pending_actions (id, subject_type, subject_id, on_behalf_of, mode, connection_id, action, idempotency_key, input, input_hash, context, created_at, ends_at) VALUES (?, 'app', 'app-crm', 'user-anna', 'interactive', ?, 'HUBSPOT_CREATE_CONTACT', ?, '{}', ?, '{}', ?, ?)"
      ).bind(
        crypto.randomUUID(),
        composio[0],
        `held-${index}`,
        "0".repeat(64),
        now,
        endsAt
      )
    ),
    ...["unknown", "running", "done"].map((state) =>
      env.DB.prepare(
        "INSERT INTO idempotent_calls (subject_type, subject_id, on_behalf_of, connection_id, action, idempotency_key, input_hash, state, created_at) VALUES ('app', 'app-crm', 'user-anna', ?, 'HUBSPOT_CREATE_CONTACT', ?, ?, ?, ?)"
      ).bind(composio[0], `call-${state}`, "0".repeat(64), state, now)
    ),
    env.DB.prepare(
      "INSERT INTO connection_tool_choices (connection_id, tool, choice, chosen_by, chosen_at) VALUES (?, 'HUBSPOT_LIST_CONTACTS', 'read', 'user-admin', ?)"
    ).bind(composio[0], now),
    env.DB.prepare(
      "INSERT INTO composio_tool_sends (connection_id, seq, sent_at) VALUES (?, 1, ?)"
    ).bind(composio[0], now),
    env.DB.prepare(
      "INSERT INTO composio_cleanups (id, session_id, retry_at, created_at) VALUES ('cleanup-1', 'trs_0', ?, ?)"
    ).bind(now, now),
  ]);
};

describe("the audit log", () => {
  it("records a call with who made it, for whom, in which system, and what it read there", async () => {
    const connectionId = await addConnection();
    await callAs(
      anna,
      write(connectionId, "mail.read", { query: "secret project" })
    );
    const audited = await audit.events();
    expect(audited).toHaveLength(1);
    expect(audited[0]).toMatchObject({
      source: "connect",
      actor: { type: "agent", agentId: "agent-chat", onBehalfOf: "user-anna" },
      action: "connection.call",
      target: { type: "connection", id: connectionId },
      // Not what its server says it read: its connector and tool.
      provenance: [`${mailConnector}/mail.read`],
      detail: {
        action: "mail.read",
        // The connector, never which connection: the system it was in.
        provider: mailConnector,
        onBehalfOf: "user-anna",
        mode: "workflow",
        sideEffect: false,
        outcome: "ok",
        provenanceCount: 1,
      },
    });
    // Nothing of the input or the output.
    const recorded = JSON.stringify(audited);
    expect(recorded).not.toContain("secret project");
    expect(recorded).not.toContain("Quarterly numbers");
  });

  it("records the App version that made a call, and takes no App's capability without one", async () => {
    const connectionId = await addConnection();
    const call = write(connectionId, "mail.read");
    await callAs({ ...appFor("user-anna"), appVersion: 3 }, call);
    // The version decides access (core's authorize): a capability for an
    // App without one isn't even signed.
    const { appVersion: _appVersion, ...unversioned } = appFor("user-anna");
    await expect(callAs(unversioned, call)).rejects.toThrow(/appVersion/u);
    const audited = await audit.events();
    expect(
      audited
        .filter(({ action }) => action === "connection.call")
        .map(({ actor, detail }) => ({ actor, detail }))
    ).toMatchObject([
      {
        actor: { type: "app", appId: "app-crm" },
        detail: { action: "mail.read", appVersion: 3 },
      },
    ]);
  });

  it("records a side effect and each repeat answered from its result", async () => {
    const connectionId = await addConnection();
    const call = {
      connectionId,
      action: "mail.send",
      input: {},
      idempotencyKey: "run-1:send",
    };
    await callAs(anna, call);
    await callAs(anna, call);
    const audited = await audit.events();
    const [first, repeat] = audited.map((event) => event.detail);
    expect([first, repeat]).toMatchObject([
      { sideEffect: true, outcome: "ok" },
      { sideEffect: true, outcome: "replayed" },
    ]);
    // App code chooses keys: the log gets a hash, never the key.
    expect(first?.idempotencyKeyHash).toMatch(/^[0-9a-f]{64}$/u);
    expect(repeat?.idempotencyKeyHash).toBe(first?.idempotencyKeyHash);
    expect(JSON.stringify(audited)).not.toContain("run-1:send");
    expect(server.ran).toHaveLength(1);
  });

  it("records refused calls with the reason", async () => {
    const connectionId = await addConnection({
      scope: "personal",
      ownerUserId: "user-anna",
    });
    const call = { connectionId, action: "mail.send", input: {} };
    const forged = await capabilityFor(
      anna,
      call,
      "an-attackers-own-key-of-32-characters-or-more"
    );
    const expired = await capabilityFor(
      anna,
      call,
      undefined,
      Date.now() - 120_000
    );
    const ends = [
      await outcome(exports.default.call({ ...call, capability: forged })),
      await outcome(exports.default.call({ ...call, capability: expired })),
      await outcome(callAs(agentFor("user-ben"), call)),
      await outcome(callAs(anna, call)),
      await outcome(exports.default.call({ nothing: "useful" })),
    ];
    expect(ends).toStrictEqual([
      "capability.invalid",
      "capability.invalid",
      "connect.not_owner",
      "connect.idempotency_key_required",
      "connect.invalid",
    ]);
    const audited = await audit.events();
    expect(
      audited.map(({ actor, target, detail }) => ({
        actor: actor.type,
        target: target?.id,
        outcome: detail.outcome,
        reason: detail.reason,
      }))
    ).toStrictEqual([
      // Until its capability holds, nobody is known to have made the call.
      {
        actor: "system",
        target: connectionId,
        outcome: "refused",
        reason: "capability.invalid",
      },
      {
        actor: "system",
        target: connectionId,
        outcome: "refused",
        reason: "capability.invalid",
      },
      {
        actor: "agent",
        target: connectionId,
        outcome: "refused",
        reason: "connect.not_owner",
      },
      {
        actor: "agent",
        target: connectionId,
        outcome: "refused",
        reason: "connect.idempotency_key_required",
      },
      {
        actor: "system",
        target: undefined,
        outcome: "refused",
        reason: "connect.invalid",
      },
    ]);
    expect(server.ran).toStrictEqual([]);
  });

  it("names a side effect's receipt, the same for its repeat and another's for another key, and none for a read, a keyless call or read-only work", async () => {
    // `mail.read` only reads: no side effect, so no receipt.
    const connectionId = await addConnection();
    const send = write(connectionId, "mail.send");
    await callAs(anna, send);
    await callAs(anna, send);
    await callAs(anna, write(connectionId, "mail.send"));
    await callAs(anna, write(connectionId, "mail.read"));
    const { idempotencyKey: _key, ...keyless } = send;
    await outcome(callAs(anna, keyless));
    await outcome(
      callAs(anna, write(connectionId, "mail.send"), { readOnly: true })
    );
    const events = await audit.events();
    const receipts = events
      .filter(({ action }) => action === "connection.call")
      .map(({ detail }) => ({
        action: detail.action,
        outcome: detail.outcome,
        receipt: detail.effectKeyHash,
      }));
    const [first, repeat, other, ...rest] = receipts;
    expect({
      first: digest.test(String(first?.receipt)),
      repeat: repeat?.receipt === first?.receipt,
      other: digest.test(String(other?.receipt)),
      rest: rest.map(({ action, receipt }) => ({ action, receipt })),
    }).toStrictEqual({
      first: true,
      repeat: true,
      other: true,
      rest: [
        { action: "mail.read", receipt: undefined },
        { action: "mail.send", receipt: undefined },
        { action: "mail.send", receipt: undefined },
      ],
    });
    // Another key, another receipt.
    expect(other?.receipt).not.toBe(first?.receipt);
  });

  it("records what a failed call touched", async () => {
    // A read: a side effect's error on a connector's server is unknown
    // (below).
    const connectionId = await addConnection();
    await expect(
      outcome(callAs(anna, write(connectionId, "mail.get")))
    ).resolves.toBe("connect.action_failed");
    const audited = await audit.events();
    expect(audited).toMatchObject([
      {
        provenance: [`${mailConnector}/mail.get`],
        detail: { outcome: "failed", reason: "connect.action_failed" },
      },
    ]);
  });

  it("records a side effect's error on a connector's server, and each repeat, as unknown", async () => {
    const connectionId = await addConnection();
    const call = write(connectionId, "mail.reply");
    await expect(outcome(callAs(anna, call))).resolves.toBe(
      "connect.outcome_unknown"
    );
    await expect(outcome(callAs(anna, call))).resolves.toBe(
      "connect.outcome_unknown"
    );
    const audited = await audit.events();
    // What the tool said stays out of the log of record.
    expect(JSON.stringify(audited)).not.toContain("too large to reply");
    expect(audited.map(({ detail }) => detail)).toMatchObject([
      {
        sideEffect: true,
        outcome: "unknown",
        reason: "connect.outcome_unknown",
      },
      {
        sideEffect: true,
        outcome: "unknown",
        reason: "connect.outcome_unknown",
        replayed: true,
      },
    ]);
    expect(server.ran).toHaveLength(1);
  });

  it("records a call whose answer couldn't be stored as unknown, and spends its key", async () => {
    const connectionId = await addConnection();
    const call = write(connectionId, "mail.send");
    // The database refuses the batch that stores the answer with its
    // event: the first once the tool ran.
    const batch = env.DB.batch.bind(env.DB);
    let refused = false;
    vi.spyOn(env.DB, "batch").mockImplementation(async (statements) => {
      if (!refused && server.ran.length > 0) {
        refused = true;
        throw new Error("D1 is unavailable");
      }
      return await batch(statements);
    });
    await expect(outcome(callAs(anna, call))).resolves.toBe(
      "connect.outcome_unknown"
    );
    await expect(outcome(callAs(anna, call))).resolves.toBe(
      "connect.outcome_unknown"
    );
    expect(server.ran).toHaveLength(1);
    const audited = await audit.events();
    expect(audited.map((event) => event.detail)).toMatchObject([
      { outcome: "unknown", reason: "connect.outcome_unknown" },
      { outcome: "unknown", reason: "connect.outcome_unknown" },
    ]);
  });

  it("keeps its events until core acknowledges them, and removes only those", async () => {
    const connectionId = await addConnection();
    await callAs(anna, write(connectionId, "mail.read"));
    await callAs(anna, write(connectionId, "mail.read"));
    const taken = await exports.default.takeAuditEvents();
    const ids = taken.map(({ id }) => id);
    expect(ids).toHaveLength(2);

    // Taking removes nothing.
    await expect(exports.default.takeAuditEvents()).resolves.toStrictEqual(
      taken
    );
    await exports.default.ackAuditEvents(ids.slice(0, 1));
    // Acknowledging again, or an ID it never had, changes nothing.
    await exports.default.ackAuditEvents([
      ...ids.slice(0, 1),
      crypto.randomUUID(),
    ]);
    const left = await exports.default.takeAuditEvents();
    expect(left.map(({ id }) => id)).toStrictEqual(ids.slice(1));
  });

  it("takes the events but those core holds, in order, and refuses held ones that are no event IDs", async () => {
    const connectionId = await addConnection();
    await callAs(anna, write(connectionId, "mail.read"));
    await callAs(anna, write(connectionId, "mail.read"));
    await callAs(anna, write(connectionId, "mail.read"));
    const all = await exports.default.takeAuditEvents();
    const [first, middle, last] = all;
    const passed = await exports.default.takeAuditEvents([
      middle?.id ?? crypto.randomUUID(),
    ]);

    expect({
      passed: passed.map(({ id }) => id),
      refused: await outcome(exports.default.takeAuditEvents(["rowid"])),
    }).toStrictEqual({
      passed: [first?.id, last?.id],
      refused: "connect.invalid",
    });
  });

  it("moves events core rejects out of the outbox, with why, as it acknowledges the rest", async () => {
    const connectionId = await addConnection();
    await callAs(anna, write(connectionId, "mail.read"));
    await callAs(anna, write(connectionId, "mail.read"));
    await callAs(anna, write(connectionId, "mail.read"));
    const [appended, refused, conflicting] =
      await exports.default.takeAuditEvents();

    await exports.default.ackAuditEvents(
      [appended?.id ?? crypto.randomUUID()],
      [
        { id: refused?.id ?? crypto.randomUUID(), reason: "refused" },
        { id: conflicting?.id ?? crypto.randomUUID(), reason: "conflict" },
      ]
    );

    const { results } = await env.DB.prepare(
      "SELECT id, event, reason FROM audit_outbox_rejected ORDER BY reason DESC"
    ).all();
    expect({
      left: await exports.default.takeAuditEvents(),
      rejected: results,
    }).toStrictEqual({
      left: [],
      rejected: [
        { id: refused?.id, event: refused?.event, reason: "refused" },
        { id: conflicting?.id, event: conflicting?.event, reason: "conflict" },
      ],
    });
  });

  it("refuses an acknowledgement that isn't a list of event IDs", async () => {
    await expect(
      outcome(exports.default.ackAuditEvents("everything"))
    ).resolves.toBe("connect.invalid");
    await expect(
      outcome(exports.default.ackAuditEvents(["not-an-event"]))
    ).resolves.toBe("connect.invalid");
    await expect(
      outcome(
        exports.default.ackAuditEvents(
          Array.from({ length: 101 }, () => crypto.randomUUID())
        )
      )
    ).resolves.toBe("connect.invalid");
    await expect(
      outcome(
        exports.default.ackAuditEvents(
          [],
          [{ id: crypto.randomUUID(), reason: "unwanted" }]
        )
      )
    ).resolves.toBe("connect.invalid");
    await expect(
      outcome(
        exports.default.ackAuditEvents(
          Array.from({ length: 60 }, () => crypto.randomUUID()),
          Array.from({ length: 41 }, () => ({
            id: crypto.randomUUID(),
            reason: "refused",
          }))
        )
      )
    ).resolves.toBe("connect.invalid");
  });

  it("records a side effect whose outcome is unknown as such", async () => {
    const connectionId = await addConnection();
    server.network = "drop";
    await outcome(
      callAs(anna, {
        connectionId,
        action: "mail.send",
        input: {},
        idempotencyKey: "run-1:send",
      })
    );
    const audited = await audit.events();
    expect(audited.map((event) => event.detail)).toMatchObject([
      { outcome: "unknown", reason: "connect.outcome_unknown" },
    ]);
  });

  it("records a side effect as unknown when spending its key fails after it went out", async () => {
    const connectionId = await addConnection();
    server.network = "drop";
    // The database refuses to spend the key once the answer was lost.
    const prepare = env.DB.prepare.bind(env.DB);
    vi.spyOn(env.DB, "prepare").mockImplementation((query) => {
      if (query.startsWith('update "idempotent_calls" set "state"')) {
        throw new Error("D1 is unavailable");
      }
      return prepare(query);
    });
    await expect(
      outcome(callAs(anna, write(connectionId, "mail.send")))
    ).resolves.toBe("connect.outcome_unknown");
    const audited = await audit.events();
    expect(audited.map((event) => event.detail)).toMatchObject([
      {
        outcome: "unknown",
        reason: "connect.outcome_unknown",
        sideEffect: true,
      },
    ]);
  });

  it("marks a repeat answered from its key's earlier call, so it isn't counted as a send", async () => {
    const connectionId = await addConnection();
    const sent = write(connectionId, "mail.send");
    await callAs(anna, sent);
    await callAs(anna, sent);
    const lost = write(connectionId, "mail.send");
    server.network = "drop";
    await outcome(callAs(anna, lost));
    await outcome(callAs(anna, lost));
    const audited = await audit.events();
    const details = audited.map((event) => event.detail);
    expect(details).toMatchObject([
      { outcome: "ok", sideEffect: true },
      { outcome: "replayed", sideEffect: true, replayed: true },
      { outcome: "unknown", reason: "connect.outcome_unknown" },
      {
        outcome: "unknown",
        reason: "connect.outcome_unknown",
        sideEffect: true,
        replayed: true,
      },
    ]);
    // The calls that went out say nothing of repeats.
    expect(
      [details[0], details[2]].map((detail) => detail?.replayed)
    ).toStrictEqual([undefined, undefined]);
    expect(server.ran).toHaveLength(2);
  });

  it("records the release that removed Composio once, with how many of its connections were still connected and the calls held or of unknown outcome on them, keeping every other connection, applied whole after being cut off", async () => {
    const kept = await addConnection();
    const keptChoice = await env.DB.prepare(
      "INSERT INTO connection_tool_choices (connection_id, tool, choice, chosen_by, chosen_at) VALUES (?, 'mail.read', 'read', 'user-admin', ?)"
    )
      .bind(kept, Date.now())
      .run();
    const composio = [
      `connection-${crypto.randomUUID()}`,
      `connection-${crypto.randomUUID()}`,
      `connection-${crypto.randomUUID()}`,
    ];
    await withComposioConnections(composio);
    const queries = composioRemoval();
    // A batch is one transaction. The admin sends the migration as one
    // query, which D1 doesn't promise to apply whole, and applies it again
    // from the start when it was cut off: here, after its first
    // statement, then before its first dropped column, then whole.
    const drops = queries.findIndex((query) => query.includes("DROP COLUMN"));
    await env.DB.batch(
      queries.slice(0, 1).map((query) => env.DB.prepare(query))
    );
    await env.DB.batch(
      queries.slice(0, drops).map((query) => env.DB.prepare(query))
    );
    await env.DB.batch(queries.map((query) => env.DB.prepare(query)));
    const { results } = await env.DB.prepare(
      "SELECT id FROM connections WHERE id IN (?, ?, ?, ?)"
    )
      .bind(kept, ...composio)
      .all<{ id: string }>();
    const leftOf = await env.DB.prepare(
      "SELECT (SELECT count(*) FROM pending_actions WHERE connection_id IN (?1, ?2, ?3)) + (SELECT count(*) FROM idempotent_calls WHERE connection_id IN (?1, ?2, ?3)) + (SELECT count(*) FROM connection_tool_choices WHERE connection_id IN (?1, ?2, ?3)) + (SELECT count(*) FROM sqlite_master WHERE name LIKE 'composio%' OR name = 'connections_key_toolkit_idx') + (SELECT count(*) FROM pragma_table_info('connections') WHERE name LIKE 'composio%' OR name LIKE 'tools%') AS n"
    )
      .bind(...composio)
      .first<number>("n");
    const keptChoices = await env.DB.prepare(
      "SELECT count(*) AS n FROM connection_tool_choices WHERE connection_id = ?"
    )
      .bind(kept)
      .first<number>("n");
    const drained = await exports.default.takeAuditEvents();

    expect({
      keptChoice: keptChoice.success,
      events: drained.map(({ event }) => {
        const parsed = auditEventSchema.parse(JSON.parse(event));
        return { ...parsed, id: typeof parsed.id, at: typeof parsed.at };
      }),
      left: results.map(({ id }) => id),
      leftOf,
      keptChoices,
    }).toStrictEqual({
      keptChoice: true,
      events: [
        {
          id: "string",
          at: "string",
          source: "connect",
          actor: { type: "system" },
          action: "connection.toolkits_removed",
          provenance: [],
          detail: { connections: 2, heldActions: 1, unknownCalls: 2 },
        },
      ],
      left: [kept],
      leftOf: 0,
      keptChoices: 1,
    });
  });
});
