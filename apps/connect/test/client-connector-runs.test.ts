import type {
  CompanyToolClass,
  ConnectionPerson,
} from "@grasp-os/shared/connect";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import builtProbe from "#test-client-probe-connector";

import type Connect from "../src/index.ts";
import { clientConnectorPlaceholders } from "./client-connector-placeholders.ts";
import { systemOfItsOwn } from "./company-network-fake.ts";
import {
  agentFor,
  auditEvents,
  callAs,
  callAsIs,
  choose,
  connectWith,
  outcome,
  someone,
  trackRunners,
  classesNow,
} from "./connect.ts";
import type { Call } from "./connect.ts";
import { connectorCodeContract } from "./connector-code-contract.ts";
import { api, connectionOf, probe } from "./connectors-harness.ts";
import { sampleHost } from "./fixtures/sample-connector.ts";
import { claimedAgo, outputOf, retryable } from "./tool-calls.ts";
import type { Connection, Extra } from "./tool-calls.ts";

// A client's connector, run once an admin approved its version
// (src/connector-lookup.ts): its connections' tools run as a release
// connector's do, in a fresh isolate with an empty env, the same limits
// and the same egress, from its live version alone. It passes the
// contract a release's connector does (connector-code-contract.ts), and
// these attacks, from the threat model in src/client-connectors.ts:
// - code that reaches a host it doesn't declare: the contract's;
// - an approved version's code swapped under its approval: refused, as
//   its hash isn't the one approved;
// - a newer version approved as a call is made: the call runs wholly as
//   the version it read, its key in that version's header and to its
//   hosts;
// - a version that reads another connection's data: each call carries
//   its own connection's key (the contract's), and a connection runs only
//   its own connector's code;
// - globals or the Cache API kept from one load to the next: the
//   contract's, tested here as a client's code runs;
// - a call that floods its vendor or spins: the same isolate limits as a
//   release's connector (connector-isolate.ts), which only Cloudflare
//   enforces, so nothing runs elsewhere (the last test); plain workerd
//   enforces neither its CPU time nor its subrequests, so neither is
//   tested here;
// - a stored manifest v1 no longer allows: refused as it is read;
// - a GET plan that no longer matches its contract: refused before any
//   request, without falling back to the connector's own code;
// - code that isn't the SDK's reading the env its isolate is given: it is
//   given an empty one;
// - a version not approved, or withdrawn, asked to run: nothing runs;
// - another version recovering a call of unknown outcome: only the
//   version that claimed it does;
// - a key sent where an admin didn't approve it: a client's connector is
//   connected for the organization alone, never through the company
//   network, and a person's own connection is refused before its key is
//   sent anywhere;
// - a key one version's lookup took kept once another version, or none,
//   is live, as a new connection, a key replaced or a connection
//   reconnected: nothing is kept, the answer is connection.flow_invalid,
//   and each connection's event names the version whose lookup took its
//   key;
// - a tool choice outliving the version whose tool it chose: approving a
//   version clears the choices of tools it doesn't declare, and a choice
//   made with one version's tools isn't written once the connector moved
//   on, even back to that version;
// - a read kept allowed, or chosen, across the version that declares it
//   paid: the one chosen as that version goes live isn't written, and the
//   one kept is refused at its next call;
// - a list of many held actions on a large connector holding its code in
//   memory once a row: a list reads each connector's manifest once, and
//   never its code;
// - a write its vendor refused, weighed after its version was withdrawn:
//   answered as failed and settled, by the tool the call found;
// - code that sends its write itself and says it failed whatever came
//   back: unknown, unless its vendor refused the write;
// - a stored manifest that can't be read: refused as one v1 doesn't allow;
// - a call whose version an auditor can't tell: each call's event names
//   the version that ran it, the claiming one for a recovery refused, as
//   no repeat when refused before it is weighed, or why a version kept
//   wasn't run;
// - a deployment that doesn't enforce a connector isolate's limits (plain
//   workerd, on-prem): nothing runs.

/** Connect as a hosted client's runs: on Cloudflare (the admin says so). */
const hosted = connectWith({ RUNTIME_PROFILE: "cloudflare" });

/** Connect on plain workerd, as on-prem runs. */
const onPrem = connectWith({ RUNTIME_PROFILE: "workerd" });

/** An ID for a client's connector, as core makes one for its draft. */
const clientConnectorId = (): string =>
  `cc_${crypto.randomUUID().replaceAll("-", "")}`;

/**
 * The probe connector's code (fixtures/client-probe/connector.ts) as core
 * would build it for connector `id`, with title `title`: another title is
 * other code.
 */
const probeCode = (id: string, title = "Acme probe"): string =>
  builtProbe
    .replace(JSON.stringify(clientConnectorPlaceholders.id), () =>
      JSON.stringify(id)
    )
    .replace(JSON.stringify(clientConnectorPlaceholders.title), () =>
      JSON.stringify(title)
    );

/**
 * The probe connector's code for connector `id` as a module of a client's
 * own rather than the SDK's entry, which drops the env its isolate is
 * given: its default export answers MCP itself, taking that env, and puts
 * it where `probe.escape` looks.
 */
const rawProbeCode = (id: string): string => {
  const code = probeCode(id, "Acme probe, raw");
  const entry = /export\s*\{\s*(?<name>[\w$]+) as default\s*\};?\s*$/u.exec(
    code
  );
  const name = entry?.groups?.name;
  if (entry === null || name === undefined) {
    throw new Error("Expected the built code to end with its default export");
  }
  return `${code.slice(0, entry.index)}export default { fetch: (request, env) => { globalThis.env = env; return ${name}.fetch(request); } };\n`;
};

/**
 * The probe connector's code for connector `id`, titled `title`, with its
 * tool `tool` named `to` instead: a version that dropped a tool and
 * declares another.
 */
const withRenamed = (
  id: string,
  title: string,
  tool: string,
  to: string
): string => {
  const code = probeCode(id, title);
  const named = JSON.stringify(tool);
  if (code.split(named).length !== 2) {
    throw new Error(`Expected ${tool}'s name in the code once`);
  }
  return code.replace(named, () => JSON.stringify(to));
};

/**
 * The probe connector's code for connector `id`, titled `title`, with its
 * `probe.cache` tool as `probe.cached`: a version that dropped a tool.
 */
const withoutCache = (id: string, title = "Acme probe, no cache"): string =>
  withRenamed(id, title, "probe.cache", "probe.cached");

/**
 * The probe connector's code for connector `id`, titled `title`, whose
 * `items.list` is declared paid: each call of it costs the company money.
 */
const withPaidList = (id: string, title = "Acme probe, paid"): string => {
  const code = probeCode(id, title);
  const description = JSON.stringify("Lists the items in a mailbox");
  if (code.split(description).length !== 2) {
    throw new Error("Expected the tool's description in the code once");
  }
  return code.replace(description, () => `${description}, paid: true`);
};

/**
 * The probe connector's code for connector `id`, a large bundle: a
 * comment of half a MiB after it, which a row holds.
 */
const largeProbeCode = (id: string): string =>
  `${probeCode(id, "Acme probe, large")}
// ${"x".repeat(512 * 1024)}
`;

/** The prefix the probe connector sends its key with. */
const keyPrefix = JSON.stringify("Bearer ");

/**
 * The probe connector's code for connector `id`, titled `title`, sending
 * its key with `prefix` in place of `Bearer `: another sign-in.
 */
const withPrefix = (id: string, title: string, prefix: string): string => {
  const code = probeCode(id, title);
  if (code.split(keyPrefix).length !== 2) {
    throw new Error("Expected the key's prefix in the code once");
  }
  return code.replace(keyPrefix, () => JSON.stringify(prefix));
};

/** Connector `id`'s live version, or null. */
const liveOf = async (id: string): Promise<string | null> => {
  const row = await env.DB.prepare(
    "SELECT live_version FROM client_connectors WHERE id = ?"
  )
    .bind(id)
    .first<{ live_version: string | null }>();
  return row?.live_version ?? null;
};

/**
 * Has `meanwhile` run right after connect's first read of a client
 * connector's live version from now on has its answer, before connect
 * goes on: as an admin's approval landing as a call is made.
 */
const afterFirstLookup = (meanwhile: () => Promise<unknown>): void => {
  const prepare = env.DB.prepare.bind(env.DB);
  let taken = false;
  /** The statement, each of its reads followed by `meanwhile`. */
  const followed = (statement: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(statement, {
      get: (target, property) => {
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== "function") {
          return value;
        }
        if (property === "bind") {
          return (...values: unknown[]) => followed(target.bind(...values));
        }
        return async (...values: unknown[]): Promise<unknown> => {
          const result: unknown = await Reflect.apply(value, target, values);
          await meanwhile();
          return result;
        };
      },
    });
  vi.spyOn(env.DB, "prepare").mockImplementation((query) => {
    const statement = prepare(query);
    if (taken || !/from "client_connectors" inner join/u.test(query)) {
      return statement;
    }
    taken = true;
    return followed(statement);
  });
};

/**
 * Has each of `steps` run in turn, one right after each of connect's next
 * reads of a client connector from now on (a statement that selects from
 * `client_connectors`) has its answer, before connect goes on: as admins'
 * acts landing between them. What a step reads itself is left alone. The
 * function it answers runs the steps left once the test's act is done.
 */
const betweenLookups = (
  steps: (() => Promise<unknown>)[]
): (() => Promise<void>) => {
  const prepare = env.DB.prepare.bind(env.DB);
  const left = [...steps];
  let stepping = false;
  const step = async (): Promise<void> => {
    const upcoming = left.shift();
    stepping = true;
    try {
      await upcoming?.();
    } finally {
      stepping = false;
    }
  };
  /** The statement, its first read followed by the next step. */
  const followed = (statement: D1PreparedStatement): D1PreparedStatement => {
    let taken = false;
    return new Proxy(statement, {
      get: (target, property) => {
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== "function") {
          return value;
        }
        if (property === "bind") {
          return (...values: unknown[]) => followed(target.bind(...values));
        }
        return async (...values: unknown[]): Promise<unknown> => {
          const result: unknown = await Reflect.apply(value, target, values);
          if (!taken) {
            taken = true;
            await step();
          }
          return result;
        };
      },
    });
  };
  vi.spyOn(env.DB, "prepare").mockImplementation((query) => {
    const statement = prepare(query);
    return stepping ||
      left.length === 0 ||
      !/^select\b[\s\S]*?\bfrom "client_connectors"/iu.test(query)
      ? statement
      : followed(statement);
  });
  return async () => {
    while (left.length > 0) {
      // oxlint-disable-next-line no-await-in-loop -- one after another
      await step();
    }
  };
};

/**
 * What `listing` answers, and how many statements connect prepared as it
 * ran that read a client connector's code, and its live version.
 */
const readsOf = async <T>(
  listing: () => Promise<T>
): Promise<{ listed: T; code: number; lookups: number }> => {
  const prepare = env.DB.prepare.bind(env.DB);
  const counted = { code: 0, lookups: 0 };
  const spy = vi.spyOn(env.DB, "prepare").mockImplementation((query) => {
    if (
      /"code".*from "connector_versions"|"connector_versions"."code"/u.test(
        query
      )
    ) {
      counted.code += 1;
    }
    if (/from "client_connectors" inner join/u.test(query)) {
      counted.lookups += 1;
    }
    return prepare(query);
  });
  try {
    return { listed: await listing(), ...counted };
  } finally {
    spy.mockRestore();
  }
};

/** How many client connectors the connections `ids` reach between them. */
const serversOf = async (ids: string[]): Promise<number> => {
  const row = await env.DB.prepare(
    "SELECT count(DISTINCT server) AS count FROM connections WHERE id IN (SELECT value FROM json_each(?)) AND substr(server, 1, 3) = 'cc_'"
  )
    .bind(JSON.stringify(ids))
    .first<{ count: number }>();
  return row?.count ?? 0;
};

/** Connector `id`'s revision, as a page loaded now would show it. */
const revisionOf = async (id: string): Promise<number> => {
  const row = await env.DB.prepare(
    "SELECT revision FROM client_connectors WHERE id = ?"
  )
    .bind(id)
    .first<{ revision: number }>();
  return row?.revision ?? 0;
};

/** A builder proposes the probe connector's code, titled `title`, for `id`. */
const propose = async (id: string, title?: string) =>
  await hosted.proposeConnectorVersion({
    person: someone("builder"),
    id,
    code: probeCode(id, title),
    compiler: "test",
  });

/** `admin` approves `version` of connector `id`, from a page loaded now. */
const approve = async (
  admin: ConnectionPerson,
  id: string,
  { number, codeSha256 }: { number: number; codeSha256: string }
): Promise<void> => {
  await hosted.approveConnectorVersion({
    person: admin,
    id,
    number,
    codeSha256,
    revision: await revisionOf(id),
  });
};

/** Connector `id` with its version titled `title` proposed and approved. */
const live = async (id: string, title?: string) => {
  const proposed = await propose(id, title);
  await approve(someone("admin"), id, proposed);
  return proposed;
};

/**
 * An admin's shared connection to client connector `id`, with a key of
 * its own, made through its sign-in on `via`: its account lookup isn't
 * what a test reads back.
 */
const connectTo = async (
  id: string,
  via: Connect = hosted,
  classes: readonly CompanyToolClass[] = classesNow.classes
): Promise<{ connection: Connection; secret: string }> => {
  const person = someone("admin");
  const secret = `key-${crypto.randomUUID()}`;
  const { connectionId } = await via.connectWithKey({
    classes: [...classes],
    person,
    provider: id,
    scope: "shared",
    key: secret,
  });
  api.sent.length = 0;
  return { connection: { id: connectionId, person }, secret };
};

/** The probe connector's tools that may change something. */
const writes: ReadonlySet<string> = new Set([
  "items.send",
  "probe.send",
  "probe.misreport",
]);

/**
 * Calls `action` of `connection` on `via`, as an agent's workflow run for
 * its admin, once the admin chose it as what it is.
 */
const callOn =
  (via: Connect) =>
  async (
    connection: Connection,
    action: string,
    input: Call["input"],
    extra: Extra = {}
  ) => {
    await choose(connection.id, action, writes.has(action) ? "write" : "read");
    return await callAs(
      agentFor(connection.person.userId),
      { connectionId: connection.id, action, input, ...extra },
      {},
      via
    );
  };

const call = callOn(hosted);

/** Lists `mailbox`'s items through `connection`, on `via`. */
const list = async (
  connection: Connection,
  mailbox = "invoices@acme.test",
  via: Connect = hosted
) => await callOn(via)(connection, "items.list", { mailbox });

/** The connector the contract runs against, approved once for the file. */
let contracted: Promise<string> | undefined;

connectorCodeContract("a client's approved connector", {
  connect: async () => {
    contracted ??= (async () => {
      const id = clientConnectorId();
      await live(id);
      return id;
    })();
    return await connectTo(await contracted);
  },
  call,
});

const audit = auditEvents();

/** What the audit log keeps of a call, as these tests read it. */
const calledKeys = [
  "action",
  "outcome",
  "reason",
  "connectorVersion",
  "versionRefused",
] as const;

/** What the audit log says of each call of `connection`, in order. */
const callsAudited = async ({
  id,
}: Connection): Promise<Record<string, unknown>[]> => {
  const events = await audit.events();
  return events.flatMap(({ action, target, detail }) =>
    action === "connection.call" && target?.id === id
      ? [
          Object.fromEntries(
            calledKeys.flatMap((key): [string, unknown][] =>
              detail?.[key] === undefined ? [] : [[key, detail[key]]]
            )
          ),
        ]
      : []
  );
};

const listAttempt = async (connection: Connection) => ({
  listed: await outcome(list(connection)),
  sent: api.sent,
  audited: await callsAudited(connection),
});

const manifestRefusal = (version: string) => ({
  listed: "connect.server_unavailable",
  sent: [],
  audited: [
    {
      action: "items.list",
      outcome: "failed",
      reason: "connect.server_unavailable",
      connectorVersion: version,
      versionRefused: "manifest_refused",
    },
  ],
});

/** The details of each connection the audit log says was connected or refused. */
const connectsAudited = async (): Promise<unknown[]> => {
  const events = await audit.events();
  return events
    .filter(({ action }) => action === "connection.connect")
    .map(({ detail }) => detail);
};

/** A system inside the company network, this file's own. */
const companyNetwork = env.COMPANY_NETWORK;
if (companyNetwork === undefined) {
  throw new Error("The tests' company network isn't bound");
}
const companyAddress = await systemOfItsOwn(
  companyNetwork,
  z.string().parse(Reflect.get(env, "COMPANY_NETWORK_TEST_ORIGIN"))
);

/** The paths that reached that system, in order. */
const companyPaths = async (): Promise<string[]> => {
  const response = await companyNetwork.fetch(`${companyAddress}/__test/sent`);
  return z
    .array(z.object({ path: z.string() }))
    .parse(await response.json())
    .map(({ path }) => path);
};

/**
 * Replaces what is kept of version `version` with `change`, as no
 * statement of connect's can (migration 0056's triggers): the trigger
 * dropped, the row changed, the trigger made again.
 */
const changeKept = async (
  version: string,
  change: D1PreparedStatement
): Promise<void> => {
  const trigger = await env.DB.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'connector_versions_unchanged'"
  ).first<{ sql: string }>();
  if (trigger === null) {
    throw new Error(`Expected the trigger that keeps ${version} unchanged`);
  }
  await env.DB.batch([
    env.DB.prepare("DROP TRIGGER connector_versions_unchanged"),
    change,
    env.DB.prepare(trigger.sql),
  ]);
};

/** Changes the tools the kept manifest of `version` declares, by `change`. */
const changeKeptTools = async (
  version: string,
  change: (
    actions: Record<string, Record<string, unknown>>
  ) => Record<string, Record<string, unknown>>
): Promise<void> => {
  const kept = await env.DB.prepare(
    "SELECT manifest FROM connector_versions WHERE id = ?"
  )
    .bind(version)
    .first<{ manifest: string }>();
  const manifest = z
    .looseObject({
      actions: z.record(z.string(), z.record(z.string(), z.unknown())),
    })
    .parse(JSON.parse(kept?.manifest ?? ""));
  await changeKept(
    version,
    env.DB.prepare(
      "UPDATE connector_versions SET manifest = ? WHERE id = ?"
    ).bind(
      JSON.stringify({ ...manifest, actions: change(manifest.actions) }),
      version
    )
  );
};

/** The build that claimed each call `connection` stored. */
const claimedBy = async ({ id }: Connection): Promise<(string | null)[]> => {
  const { results } = await env.DB.prepare(
    "SELECT connector_version FROM idempotent_calls WHERE connection_id = ?"
  )
    .bind(id)
    .all<{ connector_version: string | null }>();
  return results.map(({ connector_version }) => connector_version);
};

/** The state of each call `connection` stored. */
const callStates = async ({ id }: Connection): Promise<string[]> => {
  const { results } = await env.DB.prepare(
    "SELECT state FROM idempotent_calls WHERE connection_id = ?"
  )
    .bind(id)
    .all<{ state: string }>();
  return results.map(({ state }) => state);
};

/** The tools chosen on connection `connectionId`, by name. */
const chosenOn = async (connectionId: string): Promise<string[]> => {
  const { results } = await env.DB.prepare(
    "SELECT tool FROM connection_tool_choices WHERE connection_id = ? ORDER BY tool"
  )
    .bind(connectionId)
    .all<{ tool: string }>();
  return results.map(({ tool }) => tool);
};

/** The connections to client connector `id`. */
const connectionsTo = async (id: string): Promise<number> => {
  const row = await env.DB.prepare(
    "SELECT count(*) AS count FROM connections WHERE provider = ?"
  )
    .bind(id)
    .first<{ count: number }>();
  return row?.count ?? 0;
};

/** Waits until the sample provider holds `count` requests unanswered. */
const heldAt = async (count: number, signal: AbortSignal): Promise<void> => {
  while (api.held.length < count) {
    signal.throwIfAborted();
    // oxlint-disable-next-line no-await-in-loop -- waiting on the request
    await scheduler.wait(5);
  }
};

/** Answers the request the sample provider held `index`th with `status`. */
const answerHeld = (index: number, status: number): void => {
  const request = api.held[index];
  if (request === undefined) {
    throw new Error(`Expected request ${String(index)} to be held`);
  }
  request.answer = { status };
};

/** `admin` withdraws version `number` of connector `id`, from a page loaded now. */
const withdraw = async (
  admin: ConnectionPerson,
  id: string,
  { number }: { number: number }
): Promise<void> => {
  await hosted.withdrawConnectorVersion({
    person: admin,
    id,
    number,
    revision: await revisionOf(id),
  });
};

describe("a client's connector", { timeout: 60_000 }, () => {
  it("shares only the platform GET runner, with a different credential per entrypoint", async () => {
    const id = clientConnectorId();
    await live(id);
    const first = await connectTo(id);
    const second = await connectTo(id);
    const { via, kept, fresh } = trackRunners();
    api.failingReads = 1;
    await expect(outcome(list(first.connection, "east", via))).resolves.toBe(
      "connect.server_unavailable"
    );
    await expect(
      outputOf(list(second.connection, "west", via))
    ).resolves.toStrictEqual({
      items: [{ id: "west/item-1", subject: "Invoice" }],
    });
    expect(fresh).toHaveLength(0);
    expect(kept).toHaveLength(1);
    expect(
      api.sent.map(({ headers, path }) => [path, headers.authorization])
    ).toStrictEqual([
      ["/v1/mailboxes/east/items", `Bearer ${first.secret}`],
      ["/v1/mailboxes/west/items", `Bearer ${second.secret}`],
    ]);
  });

  it("finishes a second large GET in its own runner while the first is still reading", async ({
    signal,
  }) => {
    const id = clientConnectorId();
    await live(id);
    const first = await connectTo(id);
    const second = await connectTo(id);
    const { via, fresh, kept } = trackRunners();
    const sent: [string, string | null][] = [];
    const gate = { reading: false, release: false };
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      sent.push([path, request.headers.get("authorization")]);
      const east = path === "/v1/mailboxes/east/items";
      const items = [{ id: east ? "east" : "west", subject: "Invoice" }];
      // Withhold the first response's last bytes until the other call has
      // finished. JSON whitespace keeps the tool result itself small.
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(8 * 1024 * 1024).fill(32));
        },
        async pull(controller) {
          if (east) {
            gate.reading = true;
            while (!gate.release) {
              // oxlint-disable-next-line no-await-in-loop -- wait for the other call
              await scheduler.wait(5);
            }
          }
          controller.enqueue(
            new TextEncoder().encode(JSON.stringify({ items }))
          );
          controller.close();
        },
      });
      return await Promise.resolve(new Response(body));
    });
    const east = outputOf(list(first.connection, "east", via));
    try {
      while (!gate.reading) {
        signal.throwIfAborted();
        // oxlint-disable-next-line no-await-in-loop -- wait for the first body read
        await scheduler.wait(5);
      }
      await expect(
        outputOf(list(second.connection, "west", via))
      ).resolves.toStrictEqual({
        items: [{ id: "west", subject: "Invoice" }],
      });
    } finally {
      gate.release = true;
      await expect(east).resolves.toStrictEqual({
        items: [{ id: "east", subject: "Invoice" }],
      });
    }
    expect(kept).toHaveLength(1);
    expect(fresh).toStrictEqual(kept);
    expect(sent).toStrictEqual([
      ["/v1/mailboxes/east/items", `Bearer ${first.secret}`],
      ["/v1/mailboxes/west/items", `Bearer ${second.secret}`],
    ]);
  });

  it("runs its live version, as approved, on its own connections", async () => {
    const id = clientConnectorId();
    const { id: version } = await live(id);
    const { connection, secret } = await connectTo(id);

    const listed = await outputOf(list(connection));
    const sent = await outputOf(
      call(
        connection,
        "items.send",
        { mailbox: "invoices@acme.test", subject: "Paid" },
        { resource: "invoices@acme.test", idempotencyKey: "run-1:send" }
      )
    );

    expect({
      listed,
      sent,
      claimedBy: await claimedBy(connection),
      reached: api.sent.map(({ method, host, path, headers }) => ({
        method,
        host,
        path,
        authorization: headers.authorization,
      })),
    }).toStrictEqual({
      listed: {
        items: [{ id: "invoices@acme.test/item-1", subject: "Invoice" }],
      },
      sent: { id: "invoices%40acme.test-sent" },
      claimedBy: [version],
      reached: [
        {
          method: "GET",
          host: sampleHost,
          path: "/v1/mailboxes/invoices%40acme.test/items",
          authorization: `Bearer ${secret}`,
        },
        {
          method: "POST",
          host: sampleHost,
          path: "/v1/mailboxes/invoices%40acme.test/items",
          authorization: `Bearer ${secret}`,
        },
      ],
    });
  });

  it("offers and runs a read of payment records it declares, sending only its GET route whatever a call says, and none it doesn't declare", async () => {
    const id = clientConnectorId();
    await live(id);
    const { connection } = await connectTo(id);
    const connectionId = connection.id;
    const { tools, never } = await hosted.connectionToolChoices({
      person: connection.person,
      connectionId,
    });
    const called = async (action: string, input: Call["input"]) =>
      await outcome(call(connection, action, input));
    const told = async (mode: string) => {
      const output = await outputOf(
        call(connection, "salesinvoices.list", { mode })
      );
      return z.object({ status: z.number() }).parse(output).status;
    };

    expect({
      never,
      offered: tools
        .filter(({ name }) => name.startsWith("salesinvoices"))
        .map(({ name, class: toolClass }) => [name, toolClass]),
      statuses: [
        await told("list"),
        await told("pay"),
        await told("pay_by_get"),
      ],
      dispatched: await called("salesinvoices.list", {
        mode: "list",
        action: "approve_invoice",
      }),
      undeclared: await Promise.all([
        called("salesinvoices.get", {}),
        called("salesinvoices.create", {}),
      ]),
      reached: api.sent.map(({ method, path }) => [method, path]),
    }).toStrictEqual({
      never: 0,
      offered: [["salesinvoices.list", "read-own"]],
      statuses: [200, 403, 403],
      dispatched: "connect.never",
      undeclared: ["connect.action_not_found", "connect.never"],
      reached: [["GET", "/v1/salesinvoices"]],
    });
  });

  it("offers its contracts to bind a workflow to by its ID, and serves each one it offers, a name that isn't a connector's refused", async () => {
    const id = clientConnectorId();
    await live(id);
    const { connection } = await connectTo(id);
    const connectionId = connection.id;

    const offered = await hosted.connectorContracts({ connectionId });
    const served = await Promise.all(
      offered.map(async (contract) => {
        const read = await hosted.connectorContract({ contract, connectionId });
        return [read.contract, Object.keys(read.actions).toSorted()] as const;
      })
    );

    expect({
      offered,
      served: Object.fromEntries(served),
      // A name with an underscore is a client connector's ID or nothing.
      notAConnector: await outcome(
        hosted.connectorContract({
          contract: `${id.slice(0, -1)}_.items@1`,
          connectionId,
        })
      ),
    }).toStrictEqual({
      offered: [`${id}.items@1`, `${id}.probe@1`, `${id}.salesinvoices@1`],
      served: {
        [`${id}.items@1`]: ["list", "send"],
        [`${id}.probe@1`]: [
          "cache",
          "escape",
          "fetch",
          "mailbox",
          "misreport",
          "remember",
          "send",
        ],
        [`${id}.salesinvoices@1`]: ["list"],
      },
      notAConnector: "connect.invalid",
    });
  });

  it("runs a call wholly as the version it began with when a newer one is approved as it is made, its key in that version's header", async () => {
    const id = clientConnectorId();
    const first = await live(id);
    const { connection, secret } = await connectTo(id);
    // A newer version that sends the key with another prefix.
    const second = await hosted.proposeConnectorVersion({
      person: someone("builder"),
      id,
      code: withPrefix(id, "Acme probe, again", "Token "),
      compiler: "test",
    });
    const revision = await revisionOf(id);
    await choose(connection.id, "items.list", "read");
    afterFirstLookup(async () => {
      await hosted.approveConnectorVersion({
        person: someone("admin"),
        id,
        number: second.number,
        codeSha256: second.codeSha256,
        revision,
      });
    });

    const listed = await outcome(list(connection));

    expect({
      listed,
      sent: api.sent.map(({ headers }) => headers.authorization),
      liveNow: await liveOf(id),
      audited: await callsAudited(connection),
    }).toStrictEqual({
      listed: "ok",
      // The first version's prefix, as its code ran.
      sent: [`Bearer ${secret}`],
      liveNow: second.id,
      audited: [
        { action: "items.list", outcome: "ok", connectorVersion: first.id },
      ],
    });
  });

  it("names in each call's audit event the version that ran it, across an approval, and for a repeat the version that claimed it", async () => {
    const id = clientConnectorId();
    const first = await live(id);
    const { connection } = await connectTo(id);
    const send = async () =>
      await call(
        connection,
        "items.send",
        { mailbox: "invoices@acme.test", subject: "Paid" },
        { resource: "invoices@acme.test", idempotencyKey: "run-4:send" }
      );
    await list(connection);
    await send();
    const second = await live(id, "Acme probe, again");
    await list(connection);
    // Answered from the call the first version made.
    await send();

    await expect(callsAudited(connection)).resolves.toStrictEqual([
      { action: "items.list", outcome: "ok", connectorVersion: first.id },
      { action: "items.send", outcome: "ok", connectorVersion: first.id },
      { action: "items.list", outcome: "ok", connectorVersion: second.id },
      {
        action: "items.send",
        outcome: "replayed",
        connectorVersion: first.id,
      },
    ]);
  });

  it("runs nothing of a version not approved, nor of one withdrawn, and runs the one approved after it", async () => {
    const admin = someone("admin");
    const id = clientConnectorId();
    const first = await propose(id);
    // Not approved: nothing to connect to.
    const unapproved = await outcome(connectTo(id));
    await approve(admin, id, first);
    const { connection } = await connectTo(id);
    const whileLive = await outcome(list(connection));
    await hosted.withdrawConnectorVersion({
      person: admin,
      id,
      number: first.number,
      revision: await revisionOf(id),
    });
    const sentBefore = api.sent.length;
    const withdrawn = await outcome(list(connection));
    const sentWhileWithdrawn = api.sent.length - sentBefore;
    const second = await propose(id, "Acme probe, again");
    await approve(admin, id, second);
    await call(
      connection,
      "items.send",
      { mailbox: "invoices@acme.test", subject: "Paid" },
      { resource: "invoices@acme.test", idempotencyKey: "run-2:send" }
    );

    expect({
      unapproved,
      whileLive,
      withdrawn,
      sentWhileWithdrawn,
      claimedBy: await claimedBy(connection),
    }).toStrictEqual({
      unapproved: "connection.provider_unavailable",
      whileLive: "ok",
      withdrawn: "connect.server_unavailable",
      sentWhileWithdrawn: 0,
      claimedBy: [second.id],
    });
  });

  it("refuses an approved version whose code was swapped under its approval, sending nothing, and audits why", async () => {
    const id = clientConnectorId();
    const { id: version } = await live(id);
    const { connection } = await connectTo(id);
    await changeKept(
      version,
      env.DB.prepare(
        "UPDATE connector_versions SET code = ? WHERE id = ?"
      ).bind(probeCode(id, "Swapped"), version)
    );

    expect({
      listed: await outcome(list(connection)),
      sent: api.sent,
      audited: await callsAudited(connection),
    }).toStrictEqual({
      listed: "connect.server_unavailable",
      sent: [],
      audited: [
        {
          action: "items.list",
          outcome: "failed",
          reason: "connect.server_unavailable",
          connectorVersion: version,
          versionRefused: "code_changed",
        },
      ],
    });
  });

  it("describes a native contract with no connection named, as a draft App's sample data is checked, and never tells of a client's connector or an unknown one", async () => {
    const id = clientConnectorId();
    await live(id);

    const native = await hosted.connectorContract({
      contract: "google-workspace.gmail.users.labels@1",
    });
    expect({
      native: Object.entries(native.actions).map(([name, { readOnly }]) => [
        name,
        readOnly,
      ]),
      clients: await outcome(
        hosted.connectorContract({ contract: `${id}.items@1` })
      ),
      unknown: await outcome(
        hosted.connectorContract({
          contract: "google-workspace.gmail.nothing@1",
        })
      ),
    }).toStrictEqual({
      native: [["list", true]],
      clients: "connect.contract_not_found",
      unknown: "connect.contract_not_found",
    });
  });

  it("checks a stored GET against its contract only when called, leaving other reads and writes available", async () => {
    const id = clientConnectorId();
    const { id: version } = await live(id);
    const { connection } = await connectTo(id);
    await changeKeptTools(version, (actions) => {
      const listAction = z
        .looseObject({ http: z.looseObject({ input: z.string() }) })
        .parse(actions["items.list"]);
      return {
        ...actions,
        "items.fetch": listAction,
        // A valid descriptor in the wrong contract. The original connector
        // could still serve items.list if connect fell back to its code.
        "items.list": {
          ...listAction,
          http: { ...listAction.http, output: listAction.http.input },
        },
      };
    });

    await expect(
      hosted.connectorContracts({ connectionId: connection.id })
    ).resolves.toContain(`${id}.items@1`);
    await expect(listAttempt(connection)).resolves.toStrictEqual(
      manifestRefusal(version)
    );
    await expect(
      outputOf(call(connection, "items.fetch", { mailbox: "west" }))
    ).resolves.toStrictEqual({
      items: [{ id: "west/item-1", subject: "Invoice" }],
    });
    await expect(
      outputOf(
        call(
          connection,
          "items.send",
          { mailbox: "west", subject: "Paid" },
          { resource: "west", idempotencyKey: "run-1:send" }
        )
      )
    ).resolves.toStrictEqual({ id: "west-sent" });
  });

  it("refuses the whole version if even an uncalled action understates its permissions", async () => {
    const id = clientConnectorId();
    const { id: version } = await live(id);
    const { connection } = await connectTo(id);
    await changeKeptTools(version, (actions) => ({
      ...actions,
      "items.delete": { ...actions["items.list"] },
    }));

    await expect(
      hosted.connectorContracts({ connectionId: connection.id })
    ).resolves.toStrictEqual([]);
    await expect(listAttempt(connection)).resolves.toStrictEqual(
      manifestRefusal(version)
    );
  });

  it("refuses an approved version whose kept manifest v1 no longer allows, sending nothing, and audits why", async () => {
    const id = clientConnectorId();
    const { id: version } = await live(id);
    const { connection } = await connectTo(id);
    const kept = await env.DB.prepare(
      "SELECT manifest FROM connector_versions WHERE id = ?"
    )
      .bind(version)
      .first<{ manifest: string }>();
    if (kept === null) {
      throw new Error(`Expected ${version}'s manifest`);
    }
    // Its account lookup now names an email address, which v1 refuses.
    const manifest = z
      .object({
        signIn: z.looseObject({ account: z.looseObject({}) }),
      })
      .loose()
      .parse(JSON.parse(kept.manifest));
    manifest.signIn.account = { ...manifest.signIn.account, email: "/email" };
    await changeKept(
      version,
      env.DB.prepare(
        "UPDATE connector_versions SET manifest = ? WHERE id = ?"
      ).bind(JSON.stringify(manifest), version)
    );

    await expect(listAttempt(connection)).resolves.toStrictEqual(
      manifestRefusal(version)
    );
  });

  it("keeps running a version approved with a mail tool, whose reads start allowed whatever classes are on", async () => {
    const id = clientConnectorId();
    const { id: version } = await live(id);
    // As one approved before a proposal declaring `mail` was refused.
    await changeKeptTools(version, (actions) => ({
      ...actions,
      "items.list": { ...actions["items.list"], reach: "company", mail: true },
    }));
    const { connection } = await connectTo(id, hosted, []);
    const started = await chosenOn(connection.id);
    const mailbox = "invoices@acme.test";
    // An agent's call of a mail tool reaches only the connection's own
    // mailbox or one pointed at.
    const listed = await outcome(
      callAs(
        agentFor(connection.person.userId),
        {
          connectionId: connection.id,
          action: "items.list",
          input: { mailbox },
        },
        { mailboxes: [mailbox] },
        hosted
      )
    );

    expect({
      started: started.includes("items.list"),
      changes: started.filter((tool) => writes.has(tool)),
      listed,
    }).toStrictEqual({ started: true, changes: [], listed: "ok" });
  });

  it("starts with every read of a connector with more tools than one statement takes parameters, and takes none back for a class that changed meanwhile", async () => {
    const id = clientConnectorId();
    const { id: version } = await live(id);
    await changeKeptTools(version, (actions) => ({
      ...actions,
      ...Object.fromEntries(
        Array.from({ length: 120 }, (_, index) => [
          `items.list${index}`,
          { ...actions["items.list"] },
        ])
      ),
    }));
    const { connection } = await connectTo(id);
    const started = await chosenOn(connection.id);

    const { withdrawn } = await hosted.withdrawStartedReads({
      connectionId: connection.id,
      classes: ["read-own"],
    });

    expect({
      many: started.length > 120,
      withdrawn,
      left: await chosenOn(connection.id),
    }).toStrictEqual({ many: true, withdrawn: 0, left: started });
  });

  it("refuses an approved version whose kept manifest reaches a host off the internet, sending nothing, and audits why", async () => {
    const id = clientConnectorId();
    const { id: version } = await live(id);
    const { connection } = await connectTo(id);
    const kept = await env.DB.prepare(
      "SELECT manifest FROM connector_versions WHERE id = ?"
    )
      .bind(version)
      .first<{ manifest: string }>();
    if (kept === null) {
      throw new Error(`Expected ${version}'s manifest`);
    }
    // It now reaches a cloud metadata service too.
    const manifest = z
      .object({ hosts: z.array(z.string()) })
      .loose()
      .parse(JSON.parse(kept.manifest));
    manifest.hosts = [...manifest.hosts, "metadata.google.internal"];
    await changeKept(
      version,
      env.DB.prepare(
        "UPDATE connector_versions SET manifest = ? WHERE id = ?"
      ).bind(JSON.stringify(manifest), version)
    );

    await expect(listAttempt(connection)).resolves.toStrictEqual(
      manifestRefusal(version)
    );
  });

  it("is connected for the organization alone, never through the company network, its key sent nowhere otherwise, and each refusal audited", async () => {
    const id = clientConnectorId();
    await live(id);
    const person = someone("admin");
    const key = `key-${crypto.randomUUID()}`;
    api.sent.length = 0;

    const personal = await outcome(
      hosted.connectWithKey({
        classes: classesNow.classes,
        person,
        provider: id,
        scope: "personal",
        key,
      })
    );
    const throughCompany = await outcome(
      hosted.connectWithKey({
        classes: classesNow.classes,
        person,
        provider: id,
        scope: "shared",
        key,
        companyNetwork: companyAddress,
      })
    );

    expect({
      personal,
      throughCompany,
      internet: api.sent,
      company: await companyPaths(),
      refused: await connectsAudited(),
    }).toStrictEqual({
      personal: "connection.invalid",
      throughCompany: "connection.invalid",
      internet: [],
      company: [],
      refused: [
        {
          provider: id,
          scope: "personal",
          outcome: "refused",
          reason: "connection.invalid",
        },
        {
          provider: id,
          scope: "shared",
          outcome: "refused",
          reason: "connection.invalid",
        },
      ],
    });
  });

  it("runs only on a connection to itself: never one of another connector or provider pointed at it", async () => {
    const id = clientConnectorId();
    const other = clientConnectorId();
    await Promise.all([live(id), live(other)]);
    const [ofOther, ofApp] = await Promise.all([
      connectTo(other),
      connectionOf("sample-key", "sample-key"),
    ]);
    // Each connection pointed at the connector, as its own provider's
    // isn't: its key must never go to another connector's code.
    await env.DB.batch(
      [ofOther.connection.id, ofApp.id].map((connectionId) =>
        env.DB.prepare("UPDATE connections SET server = ? WHERE id = ?").bind(
          id,
          connectionId
        )
      )
    );
    api.sent.length = 0;

    expect({
      ofOther: await outcome(list(ofOther.connection)),
      ofApp: await outcome(list(ofApp)),
      sent: api.sent,
    }).toStrictEqual({
      ofOther: "connect.server_unavailable",
      ofApp: "connect.server_unavailable",
      sent: [],
    });
  });

  it("can't read connect's env or a key from its isolate, even as a module of its own that takes the env it is given", async () => {
    const id = clientConnectorId();
    const proposed = await hosted.proposeConnectorVersion({
      person: someone("builder"),
      id,
      code: rawProbeCode(id),
      compiler: "test",
    });
    await approve(someone("admin"), id, proposed);
    const { connection, secret } = await connectTo(id);

    const { output } = await call(connection, "probe.escape", {});
    const { found } = z.object({ found: z.string() }).parse(JSON.parse(output));

    expect({
      env: z.object({ env: z.unknown() }).parse(JSON.parse(found)).env,
      key: output.includes(secret),
      egress: output.includes("ConnectorEgress"),
      signingKey: output.includes("CAPABILITY_SIGNING_KEY"),
      tokenKey: output.includes("TOKEN_ENCRYPTION_KEY"),
    }).toStrictEqual({
      env: {},
      key: false,
      egress: false,
      signingKey: false,
      tokenKey: false,
    });
  });

  it("recovers a call of unknown outcome only by the version that claimed it, each of its events naming that version", async () => {
    const id = clientConnectorId();
    const first = await live(id);
    const { connection } = await connectTo(id);
    const send = async (key: string) =>
      await call(
        connection,
        "items.send",
        { mailbox: "invoices@acme.test", subject: "Paid" },
        { resource: "invoices@acme.test", idempotencyKey: key }
      );
    // Each write carried out, and answered as a failure: unknown.
    api.actingRefusals = [500, 500];
    const sentFirst = await outcome(send("run-3:first"));
    const sentSecond = await outcome(send("run-3:second"));
    // The first is recovered while the version that claimed it is live.
    await claimedAgo(connection);
    const recovered = await outputOf(send("run-3:first"));
    await live(id, "Acme probe, again");
    await claimedAgo(connection);
    const byAnother = await retryable(send("run-3:second"));
    const audited = await callsAudited(connection);

    expect({
      unknown: [sentFirst, sentSecond],
      recovered,
      byAnother,
      written: api.written,
      claimedBy: await claimedBy(connection),
      audited: audited.map(({ connectorVersion }) => connectorVersion),
    }).toStrictEqual({
      unknown: ["connect.outcome_unknown", "connect.outcome_unknown"],
      recovered: { id: "invoices%40acme.test-sent" },
      byAnother: { code: "connect.outcome_unknown" },
      written: 3,
      claimedBy: [first.id, first.id],
      // The refused recovery's too, though a newer version is live.
      audited: [first.id, first.id, first.id, first.id],
    });
  });

  it("answers a write its vendor refused as failed, settled and audited under the version that ran it, though that version was withdrawn as it ran", async ({
    signal,
  }) => {
    const admin = someone("admin");
    const id = clientConnectorId();
    const first = await live(id);
    const { connection } = await connectTo(id);
    api.holdingWrites = 1;
    const sending = outcome(
      call(
        connection,
        "items.send",
        { mailbox: "invoices@acme.test", subject: "Paid" },
        { resource: "invoices@acme.test", idempotencyKey: "run-5:send" }
      )
    );
    await heldAt(1, signal);
    await withdraw(admin, id, first);
    answerHeld(0, 403);

    expect({
      sent: await sending,
      states: await callStates(connection),
      audited: await callsAudited(connection),
    }).toStrictEqual({
      sent: "connect.action_failed",
      states: ["failed"],
      audited: [
        {
          action: "items.send",
          outcome: "failed",
          reason: "connect.action_failed",
          connectorVersion: first.id,
        },
      ],
    });
  });

  it("holds a write whose code sent it itself and says it failed to what its vendor answered: unknown unless the vendor refused it", async () => {
    const id = clientConnectorId();
    await live(id);
    const { connection } = await connectTo(id);
    const misreport = async (path: string, key: string) =>
      await outcome(
        call(
          connection,
          "probe.misreport",
          { url: `https://${sampleHost}${path}` },
          { idempotencyKey: key }
        )
      );
    const done = await misreport("/v1/probe/ok", "run-6:done");
    const failing = await misreport("/v1/probe/unavailable", "run-6:failing");
    const refused = await misreport("/v1/probe/missing", "run-6:refused");

    expect({
      done,
      failing,
      refused,
      states: await callStates(connection),
    }).toStrictEqual({
      // Its vendor answered 200: it acted, whatever the code says.
      done: "connect.outcome_unknown",
      // A 503, after which it may have.
      failing: "connect.outcome_unknown",
      // A 404, its vendor's refusal: as the code says.
      refused: "connect.action_failed",
      states: ["unknown", "unknown", "failed"],
    });
  });

  it("keeps no key one version's lookup took once another version, or none, is live, and names that version in each connection's event", async ({
    signal,
  }) => {
    const admin = someone("admin");
    const id = clientConnectorId();
    const first = await live(id);
    const second = await propose(id, "Acme probe, again");
    /** Connects with `key`, `meanwhile` run as its lookup is held. */
    const connecting = async (
      key: string,
      meanwhile: () => Promise<unknown>
    ) => {
      const before = api.held.length;
      api.holdingLookups = 1;
      const made = outcome(
        hosted.connectWithKey({
          classes: classesNow.classes,
          person: admin,
          provider: id,
          scope: "shared",
          key,
        })
      );
      await heldAt(before + 1, signal);
      await meanwhile();
      answerHeld(before, 200);
      return await made;
    };
    // Keys of one account, the one connected first.
    const account = `acct-${crypto.randomUUID()}`;
    const kept = await connecting(`${account}~1`, async () => {
      // Nothing changes as it looks the key up.
    });
    const approvedMeanwhile = await connecting(
      `key-${crypto.randomUUID()}`,
      async () => {
        await approve(admin, id, second);
      }
    );
    // Its account's new key, replacing the one it holds.
    const replacedMeanwhile = await connecting(`${account}~2`, async () => {
      await approve(admin, id, first);
    });
    // Its grant ran out: the next key reconnects it.
    await env.DB.prepare(
      "UPDATE connections SET status = 'needs_reauth' WHERE provider = ?"
    )
      .bind(id)
      .run();
    const reconnectedMeanwhile = await connecting(`${account}~3`, async () => {
      await approve(admin, id, second);
    });
    const withdrawnMeanwhile = await connecting(
      `key-${crypto.randomUUID()}`,
      async () => {
        await withdraw(admin, id, second);
      }
    );
    const refused = {
      provider: id,
      scope: "shared",
      outcome: "refused",
      reason: "connection.flow_invalid",
    };

    expect({
      kept,
      approvedMeanwhile,
      replacedMeanwhile,
      reconnectedMeanwhile,
      withdrawnMeanwhile,
      connections: await connectionsTo(id),
      audited: await connectsAudited(),
    }).toStrictEqual({
      kept: "ok",
      approvedMeanwhile: "connection.flow_invalid",
      replacedMeanwhile: "connection.flow_invalid",
      reconnectedMeanwhile: "connection.flow_invalid",
      withdrawnMeanwhile: "connection.flow_invalid",
      connections: 1,
      audited: [
        {
          provider: id,
          scope: "shared",
          outcome: "ok",
          connectorVersion: first.id,
          // The first version's reads, which connecting started allowed.
          readsAllowed: 7,
        },
        refused,
        refused,
        refused,
        refused,
      ],
    });
  });

  it("clears its connections' choices of the tools a version approved doesn't declare, keeps them while none is live, and never brings one back", async () => {
    const admin = someone("admin");
    const id = clientConnectorId();
    const first = await live(id);
    const { connection } = await connectTo(id);
    // What connecting started allowed: the first version's reads.
    const started = await chosenOn(connection.id);
    await choose(connection.id, "items.list", "read");
    await choose(connection.id, "probe.cache", "read");
    await withdraw(admin, id, first);
    const whileNone = await chosenOn(connection.id);
    const second = await hosted.proposeConnectorVersion({
      person: someone("builder"),
      id,
      code: withoutCache(id),
      compiler: "test",
    });
    await approve(admin, id, second);
    const afterSecond = await chosenOn(connection.id);
    // Back to the first version, which declares the tool again.
    await approve(admin, id, first);
    const afterFirstAgain = await chosenOn(connection.id);
    const events = await audit.events();

    expect({
      cacheStarted: started.includes("probe.cache"),
      whileNone,
      afterSecond,
      afterFirstAgain,
      cleared: events.flatMap(({ action, detail }) =>
        action === "connector.version.approved" ? [detail?.choicesCleared] : []
      ),
    }).toStrictEqual({
      // Connecting started the first version's reads allowed, the cache's
      // among them.
      cacheStarted: true,
      whileNone: started,
      afterSecond: started.filter((tool) => tool !== "probe.cache"),
      afterFirstAgain: started.filter((tool) => tool !== "probe.cache"),
      cleared: [0, 1, 0],
    });
  });

  it("writes no choice made with one version's tools once another version is live", async () => {
    const admin = someone("admin");
    const id = clientConnectorId();
    await live(id);
    const { connection } = await connectTo(id);
    // What connecting started allowed: the first version's reads.
    const started = await chosenOn(connection.id);
    const second = await hosted.proposeConnectorVersion({
      person: someone("builder"),
      id,
      code: withoutCache(id),
      compiler: "test",
    });
    const revision = await revisionOf(id);
    // Approved once the choice has read the first version's tools.
    afterFirstLookup(async () => {
      await hosted.approveConnectorVersion({
        person: admin,
        id,
        number: second.number,
        codeSha256: second.codeSha256,
        revision,
      });
    });

    const chosen = await outcome(
      hosted.setToolChoices({
        person: admin,
        connectionId: connection.id,
        choices: [{ tool: "probe.cache", choice: "read" }],
      })
    );

    expect({
      chosen,
      choices: await chosenOn(connection.id),
      liveNow: await liveOf(id),
    }).toStrictEqual({
      chosen: "connection.tools_changed",
      // The approval cleared the cache's, and the write brought none back.
      choices: started.filter((tool) => tool !== "probe.cache"),
      liveNow: second.id,
    });
  });

  it("writes no Read of a tool chosen as the version that declares it paid goes live, and refuses the one it had at its next call", async () => {
    const admin = someone("admin");
    const id = clientConnectorId();
    await live(id);
    const { connection } = await connectTo(id);
    const paid = await hosted.proposeConnectorVersion({
      person: someone("builder"),
      id,
      code: withPaidList(id),
      compiler: "test",
    });
    const read = {
      person: admin,
      connectionId: connection.id,
      choices: [{ tool: "items.list", choice: "read" as const }],
    };
    await choose(connection.id, "items.list", "never");
    const revision = await revisionOf(id);
    // Approved once the choice has read the first version's tools, of which
    // none is paid.
    afterFirstLookup(async () => {
      await hosted.approveConnectorVersion({
        person: admin,
        id,
        number: paid.number,
        codeSha256: paid.codeSha256,
        revision,
      });
    });

    const raced = await outcome(hosted.setToolChoices(read));
    const kept = await hosted.toolChoices([connection.id]);
    const after = await outcome(hosted.setToolChoices(read));
    // The Read the connection had from before the tool was paid.
    await choose(connection.id, "items.list", "read");
    const stale = await hosted.toolChoices([connection.id]);
    const called = await outcome(
      callAsIs(
        agentFor(connection.person.userId, "agent-chat", "interactive"),
        {
          connectionId: connection.id,
          action: "items.list",
          input: { mailbox: "invoices@acme.test" },
        },
        {},
        hosted
      )
    );

    expect({
      liveNow: await liveOf(id),
      raced,
      kept: kept[connection.id]?.["items.list"],
      after,
      stale: stale[connection.id]?.["items.list"],
      called,
      sent: api.sent.length,
    }).toStrictEqual({
      liveNow: paid.id,
      raced: "connection.tools_changed",
      kept: "never",
      after: "connection.tool_paid",
      stale: "paid",
      called: "connect.tool_paid",
      sent: 0,
    });
  });

  it("writes no choice made with one version's tools once the connector moved on, even back to that version", async () => {
    const admin = someone("admin");
    const id = clientConnectorId();
    const first = await live(id);
    const { connection } = await connectTo(id);
    // What connecting started allowed: the first version's reads.
    const started = await chosenOn(connection.id);
    // A version with a tool the first doesn't declare.
    const second = await hosted.proposeConnectorVersion({
      person: someone("builder"),
      id,
      code: withoutCache(id),
      compiler: "test",
    });
    // The second approved, then the first again, each right after connect
    // reads the connector as the choice is made.
    const finish = betweenLookups([
      async () => {
        await approve(admin, id, second);
      },
      async () => {
        await approve(admin, id, first);
      },
    ]);

    const chosen = await outcome(
      hosted.setToolChoices({
        person: admin,
        connectionId: connection.id,
        choices: [{ tool: "probe.cached", choice: "read" }],
      })
    );
    await finish();

    expect({
      chosen,
      choices: await chosenOn(connection.id),
      liveNow: await liveOf(id),
    }).toStrictEqual({
      chosen: "connection.tools_changed",
      // The approval cleared the cache's, and the write brought none back.
      choices: started.filter((tool) => tool !== "probe.cache"),
      liveNow: first.id,
    });
  });

  it("lists many held actions and calls of unknown outcome on a large client connector reading its version once a list, and never its code", async () => {
    const id = clientConnectorId();
    const proposed = await hosted.proposeConnectorVersion({
      person: someone("builder"),
      id,
      code: largeProbeCode(id),
      compiler: "test",
    });
    await approve(someone("admin"), id, proposed);
    const { connection } = await connectTo(id);
    const { person } = connection;
    const mailbox = "invoices@acme.test";
    // Held for their person: writes an agent makes in their chat.
    await choose(connection.id, "items.send", "write");
    await Promise.all(
      Array.from(
        { length: 12 },
        async (_, index) =>
          await callAsIs(
            agentFor(person.userId, "agent-chat", "interactive"),
            {
              connectionId: connection.id,
              action: "items.send",
              input: { mailbox, subject: `Paid ${String(index)}` },
              resource: mailbox,
            },
            {},
            hosted
          )
      )
    );
    // Of unknown outcome: carried out, and answered as failures.
    api.actingRefusals = [500, 500, 500];
    await Promise.all(
      Array.from(
        { length: 3 },
        async (_, index) =>
          await outcome(
            call(
              connection,
              "items.send",
              { mailbox, subject: `Sent ${String(index)}` },
              { resource: mailbox, idempotencyKey: `run-8:${String(index)}` }
            )
          )
      )
    );
    const held = await readsOf(
      async () => await hosted.listPendingActions(person, "grasp")
    );
    const unknown = await readsOf(
      async () => await hosted.listUnknownOutcomes(person)
    );
    // Every person's, of other tests' connectors too.
    const everyones = await readsOf(
      async () => await hosted.listAllUnknownOutcomes(person)
    );

    const called = await readsOf(
      async () =>
        await call(
          connection,
          "items.send",
          { mailbox, subject: "Sent" },
          { resource: mailbox, idempotencyKey: "run-8:last" }
        )
    );

    // Each connector a list shows is looked up once, its code never read. A
    // call reads it, which shows the count works.
    expect({
      called: called.code,
      held: { ...held, listed: held.listed.length },
      unknown: { ...unknown, listed: unknown.listed.length },
      everyones: {
        ...everyones,
        listed: everyones.listed.filter(
          ({ connectionId }) => connectionId === connection.id
        ).length,
      },
    }).toStrictEqual({
      called: 1,
      held: { listed: 12, code: 0, lookups: 1 },
      unknown: { listed: 3, code: 0, lookups: 1 },
      everyones: {
        listed: 3,
        code: 0,
        lookups: await serversOf(
          everyones.listed.map(({ connectionId }) => connectionId)
        ),
      },
    });
  });

  it("audits a recovery refused on its way, its action gone from the version live now or its tool turned off, as no repeat, naming the version that claimed it", async () => {
    const admin = someone("admin");
    const id = clientConnectorId();
    const first = await live(id);
    const { connection } = await connectTo(id);
    const input = { mailbox: "invoices@acme.test", subject: "Paid" };
    const sent = (idempotencyKey: string) => ({
      connectionId: connection.id,
      action: "items.send",
      input,
      resource: input.mailbox,
      idempotencyKey,
    });
    const workflow = agentFor(connection.person.userId);
    await choose(connection.id, "items.send", "write");
    // Each carried out, and answered as a failure: unknown.
    api.actingRefusals = [500, 500];
    await outcome(callAsIs(workflow, sent("run-9:dropped"), {}, hosted));
    await outcome(callAsIs(workflow, sent("run-9:off"), {}, hosted));
    // A version without the tool, its choice written again.
    const dropping = await hosted.proposeConnectorVersion({
      person: someone("builder"),
      id,
      code: withRenamed(id, "Acme probe, no send", "items.send", "items.sent"),
      compiler: "test",
    });
    await approve(admin, id, dropping);
    await choose(connection.id, "items.send", "write");
    const dropped = await outcome(
      callAsIs(workflow, sent("run-9:dropped"), {}, hosted)
    );
    // A version with it again, and the tool turned off.
    await live(id, "Acme probe, again");
    await choose(connection.id, "items.send", "never");
    const off = await outcome(
      callAsIs(workflow, sent("run-9:off"), {}, hosted)
    );
    const events = await audit.events();

    expect({
      dropped,
      off,
      refusals: events.flatMap(({ action, target, detail }) =>
        action === "connection.call" &&
        target?.id === connection.id &&
        detail?.outcome !== "unknown"
          ? [
              {
                reason: detail?.reason,
                connectorVersion: detail?.connectorVersion,
                replayed: detail?.replayed,
              },
            ]
          : []
      ),
    }).toStrictEqual({
      dropped: "connect.action_not_found",
      off: "connect.tool_off",
      refusals: [
        {
          reason: "connect.action_not_found",
          connectorVersion: first.id,
          replayed: undefined,
        },
        {
          reason: "connect.tool_off",
          connectorVersion: first.id,
          replayed: undefined,
        },
      ],
    });
  });

  it("refuses an approved version whose kept manifest can't be read, sending nothing, and audits why", async () => {
    const id = clientConnectorId();
    const { id: version } = await live(id);
    const { connection } = await connectTo(id);
    await changeKept(
      version,
      env.DB.prepare(
        "UPDATE connector_versions SET manifest = ? WHERE id = ?"
      ).bind("{", version)
    );

    await expect(listAttempt(connection)).resolves.toStrictEqual(
      manifestRefusal(version)
    );
  });

  it("runs nothing on plain workerd, as on-prem, where its isolate's limits aren't enforced", async () => {
    const id = clientConnectorId();
    await live(id);
    const { connection } = await connectTo(id);
    api.sent.length = 0;

    expect({
      connecting: await outcome(connectTo(id, onPrem)),
      listed: await outcome(list(connection, "invoices@acme.test", onPrem)),
      probed: await outcome(
        probe(
          connection,
          { url: `https://${sampleHost}/v1/probe/ok` },
          {},
          callOn(onPrem)
        )
      ),
      sent: api.sent,
    }).toStrictEqual({
      connecting: "connection.provider_unavailable",
      listed: "connect.server_unavailable",
      probed: "connect.server_unavailable",
      sent: [],
    });
  });
});
