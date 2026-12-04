import {
  manifestMethod,
  mcpProtocolVersion,
} from "@grasp-os/runtime/connector";
import { connectionErrors } from "@grasp-os/shared/connect";
import type { ConnectionPerson } from "@grasp-os/shared/connect";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { roleErrors } from "@grasp-os/shared/roles";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import builtCode from "#test-client-connector";

import {
  clientConnectorHost,
  clientConnectorPlaceholders,
} from "./client-connector-placeholders.ts";
import { auditEvents, connectWith, someone } from "./connect.ts";

// A client's connector versions (src/client-connectors.ts), through
// connect's RPC methods as core calls them, from the threat model there:
// approved code swapped under its approval, code changed between the
// admin reading it and approving, a proposal posing as another connector,
// two proposals racing for a number, approving against withdrawing, a
// non-admin approving, code that imports as it runs or is too large, and
// a deployment that doesn't enforce its isolates' limits.

/** Connect as a hosted client's runs: on Cloudflare (the admin says so). */
const connect = connectWith({ RUNTIME_PROFILE: "cloudflare" });

/** An ID for a client's connector, as core makes one for its draft. */
const clientConnectorId = (): string =>
  `cc_${crypto.randomUUID().replaceAll("-", "")}`;

/**
 * The tests' client connector's code (global-setup.ts
 * `writeClientConnector`) as core would build it for connector `id`, with
 * title `title`: another title is other code.
 */
const clientCode = (id: string, title = "Acme CRM"): string =>
  builtCode
    .replace(JSON.stringify(clientConnectorPlaceholders.id), () =>
      JSON.stringify(id)
    )
    .replace(JSON.stringify(clientConnectorPlaceholders.title), () =>
      JSON.stringify(title)
    );

/**
 * Code no build would make: an MCP server that answers `manifest` for its
 * manifest, whatever it holds, and nothing else. What connect makes of a
 * manifest is connect's own to check.
 */
const answering = (
  manifest: unknown
): string => `const answer = (id, body) => Response.json({ jsonrpc: "2.0", id, ...body });
export default {
  async fetch(request) {
    const message = await request.json();
    if (message.id === undefined) {
      return new Response(null, { status: 202 });
    }
    if (message.method === "initialize") {
      return answer(message.id, {
        result: {
          protocolVersion: ${JSON.stringify(mcpProtocolVersion)},
          capabilities: {},
          serverInfo: { name: "client", version: "1.0.0" },
        },
      });
    }
    if (message.method === ${JSON.stringify(manifestMethod)}) {
      return answer(message.id, { result: ${JSON.stringify(manifest)} });
    }
    return answer(message.id, { error: { code: -32601, message: "Not found" } });
  },
};
`;

/** `text` read as JSON, of no type until it is checked. */
const jsonOf = (text: string): unknown => JSON.parse(text);

/** The manifest the tests' client connector makes for connector `id`. */
const manifestOf = async (id: string): Promise<Record<string, unknown>> => {
  const builder = someone("builder");
  await connect.proposeConnectorVersion({
    person: builder,
    id,
    code: clientCode(id),
    compiler: "test",
  });
  const row = await env.DB.prepare(
    "SELECT manifest FROM connector_versions WHERE connector = ?"
  )
    .bind(id)
    .first<{ manifest: string }>();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM client_connectors"),
    env.DB.prepare("DELETE FROM connector_versions"),
  ]);
  return z.record(z.string(), z.unknown()).parse(jsonOf(row?.manifest ?? ""));
};

/** What `run` threw, as its code, or `kept` if it threw nothing. */
const refusalOf = async (run: () => Promise<unknown>): Promise<string> => {
  try {
    await run();
  } catch (error) {
    return (
      connectionErrors.codeOf(error) ?? roleErrors.codeOf(error) ?? "thrown"
    );
  }
  return "kept";
};

interface VersionRow {
  id: string;
  number: number;
  status: string;
  source: string | null;
  code_sha256: string;
  approved_by: string | null;
  provenance: string;
  created_by: string;
}

/** Connector `id`'s versions, by number. */
const versionsOf = async (id: string): Promise<VersionRow[]> => {
  const { results } = await env.DB.prepare(
    "SELECT id, number, status, source, code_sha256, approved_by, provenance, created_by FROM connector_versions WHERE connector = ? ORDER BY number"
  )
    .bind(id)
    .all<VersionRow>();
  return results;
};

/** The numbers of connector `id`'s versions. */
const numbersOf = async (id: string): Promise<number[]> => {
  const versions = await versionsOf(id);
  return versions.map(({ number }) => number);
};

/** The status of each of connector `id`'s versions, by number. */
const statusesOf = async (id: string): Promise<string[]> => {
  const versions = await versionsOf(id);
  return versions.map(({ status }) => status);
};

/** The status of each of connector `id`'s versions, and who approved it. */
const decisionsOf = async (id: string) => {
  const versions = await versionsOf(id);
  return versions.map(({ status, approved_by }) => ({
    status,
    approvedBy: approved_by,
  }));
};

/** Connector `id`'s live version, or null; undefined with no connector. */
const liveOf = async (id: string): Promise<string | null | undefined> => {
  const row = await env.DB.prepare(
    "SELECT live_version FROM client_connectors WHERE id = ?"
  )
    .bind(id)
    .first<{ live_version: string | null }>();
  return row === null ? undefined : row.live_version;
};

/** `person` proposes `code` for connector `id`. */
const propose = async (
  person: ConnectionPerson,
  id: string,
  code: string = clientCode(id)
) =>
  await connect.proposeConnectorVersion({
    person,
    id,
    code,
    compiler: "test",
  });

describe("a client connector's versions", () => {
  const { events } = auditEvents();

  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM client_connectors"),
      env.DB.prepare("DELETE FROM connector_versions"),
    ]);
  });

  /** Each event's action, outcome and reason, in order. */
  const outcomes = async () => {
    const all = await events();
    return all.map(({ action, detail }) => ({
      action,
      outcome: detail.outcome,
      ...(detail.reason === undefined ? {} : { reason: detail.reason }),
    }));
  };

  /** The events of `action`, in order. */
  const eventsOf = async (action: string) => {
    const all = await events();
    return all.filter((event) => event.action === action);
  };

  it("keeps a builder's proposal numbered from 1, with the hash of its code, the manifest read from it, and no source", async () => {
    const builder = someone("builder");
    const id = clientConnectorId();
    const first = clientCode(id);
    const second = clientCode(id, "Acme CRM, again");

    const proposed = [
      await propose(builder, id, first),
      await propose(builder, id, second),
    ];

    const [one, two] = await versionsOf(id);
    const [event] = await events();
    const [firstHash, secondHash] = await Promise.all([
      sha256Hex(first),
      sha256Hex(second),
    ]);
    expect({
      proposed,
      kept: [one, two].map((row) => ({
        status: row?.status,
        source: row?.source,
        createdBy: row?.created_by,
        provenance: jsonOf(row?.provenance ?? "null"),
      })),
      live: await liveOf(id),
      event: event && {
        action: event.action,
        actor: event.actor,
        detail: event.detail,
      },
      outcomes: await outcomes(),
    }).toStrictEqual({
      proposed: [
        {
          id: `${id}+${firstHash.slice(0, 16)}`,
          number: 1,
          codeSha256: firstHash,
        },
        {
          id: `${id}+${secondHash.slice(0, 16)}`,
          number: 2,
          codeSha256: secondHash,
        },
      ],
      kept: [1, 2].map(() => ({
        status: "proposed",
        source: null,
        createdBy: builder.userId,
        provenance: { from: "client", compiler: "test" },
      })),
      // Nothing is live until an admin approves.
      live: null,
      event: {
        action: "connector.version.proposed",
        actor: { type: "person", userId: builder.userId },
        detail: {
          connector: id,
          version: proposed[0]?.id,
          compiler: "test",
          number: 1,
          outcome: "ok",
        },
      },
      outcomes: [1, 2].map(() => ({
        action: "connector.version.proposed",
        outcome: "ok",
      })),
    });
  });

  it("keeps the manifest its code made, as v1 allows it: named and provided by its ID, signing in with a key", async () => {
    const id = clientConnectorId();
    const manifest = await manifestOf(id);

    expect(manifest).toMatchObject({
      name: id,
      provider: id,
      title: "Acme CRM",
      hosts: [clientConnectorHost],
      credentialHosts: [clientConnectorHost],
      signIn: { kind: "api_key", header: "x-api-key" },
      actions: { "items.list": { readOnly: true } },
    });
  });

  it("refuses the same code proposed twice for a connector, and keeps the first", async () => {
    const builder = someone("builder");
    const id = clientConnectorId();
    await propose(builder, id);

    const refusal = await refusalOf(async () => await propose(builder, id));

    expect({
      refusal,
      numbers: await numbersOf(id),
      outcomes: await outcomes(),
    }).toStrictEqual({
      refusal: "connection.connector_version_exists",
      numbers: [1],
      outcomes: [
        { action: "connector.version.proposed", outcome: "ok" },
        {
          action: "connector.version.proposed",
          outcome: "refused",
          reason: "connection.connector_version_exists",
        },
      ],
    });
  });

  it("refuses a proposal from someone who doesn't build, before its code is read, and records it", async () => {
    const id = clientConnectorId();

    const refusal = await refusalOf(
      async () => await propose(someone("user"), id)
    );

    expect({
      refusal,
      kept: await versionsOf(id),
      outcomes: await outcomes(),
    }).toStrictEqual({
      refusal: "role.forbidden",
      kept: [],
      outcomes: [
        {
          action: "connector.version.proposed",
          outcome: "refused",
          reason: "role.forbidden",
        },
      ],
    });
  });

  it("refuses every act on a deployment that doesn't say it runs on Cloudflare, plain workerd's or one that says nothing", async () => {
    const builder = someone("builder");
    const admin = someone("admin");
    const id = clientConnectorId();
    const code = clientCode(id);

    const refusals = [];
    for (const vars of [{ RUNTIME_PROFILE: "workerd" }, {}]) {
      const elsewhere = connectWith(vars);
      refusals.push(
        // oxlint-disable-next-line no-await-in-loop -- one deployment at a time
        await refusalOf(
          async () =>
            await elsewhere.proposeConnectorVersion({
              person: builder,
              id,
              code,
              compiler: "test",
            })
        ),
        // oxlint-disable-next-line no-await-in-loop -- one deployment at a time
        await refusalOf(async () => {
          await elsewhere.approveConnectorVersion({
            person: admin,
            id,
            number: 1,
            codeSha256: await sha256Hex(code),
          });
        }),
        // oxlint-disable-next-line no-await-in-loop -- one deployment at a time
        await refusalOf(async () => {
          await elsewhere.withdrawConnectorVersion({
            person: admin,
            id,
            number: 1,
          });
        })
      );
    }

    expect({ refusals, kept: await versionsOf(id) }).toStrictEqual({
      refusals: Array.from(
        { length: 6 },
        () => "connection.client_connectors_unavailable"
      ),
      kept: [],
    });
  });

  it("refuses code that imports a module as it runs, statically, by name or by a value, or that is larger than a row holds, before it is loaded", async () => {
    const builder = someone("builder");
    const id = clientConnectorId();
    const code = clientCode(id);
    const variants = [
      `import "node:fs";\n${code}`,
      `${code}\nexport const later = () => import("cloudflare:sockets");`,
      `${code}\nexport const later = (name) => import(name);`,
      // Under the length the schema takes, over the bytes a row holds.
      `${code}\n// ${"é".repeat(600 * 1024)}`,
    ];

    const refusals = [];
    for (const variant of variants) {
      refusals.push(
        // oxlint-disable-next-line no-await-in-loop -- one proposal at a time
        await refusalOf(async () => await propose(builder, id, variant))
      );
    }

    expect({ refusals, kept: await versionsOf(id) }).toStrictEqual({
      refusals: variants.map(() => "connection.invalid"),
      kept: [],
    });
  });

  it("refuses a manifest that poses as another connector, or declares what v1 doesn't allow, and takes the same manifest as its own", async () => {
    const builder = someone("builder");
    const id = clientConnectorId();
    const manifest = await manifestOf(id);
    const other = clientConnectorId();
    const signIn = z.looseObject({ name: z.string() }).parse(manifest.signIn);
    const posing = [
      // Another client connector's ID, as its name or its provider.
      { ...manifest, name: other, provider: other },
      { ...manifest, provider: other },
      // A suite's provider, and a built-in's name.
      { ...manifest, provider: "google" },
      { ...manifest, provider: "microsoft" },
      { ...manifest, name: "linear", provider: "linear" },
      // A URL-made connector's ID.
      { ...manifest, provider: `mcp_${"a".repeat(32)}` },
    ];
    const notInV1 = [
      // No sign-in of its own, or one that isn't a key.
      Object.fromEntries(
        Object.entries(manifest).filter(([key]) => key !== "signIn")
      ),
      {
        ...manifest,
        signIn: {
          kind: "oauth2",
          name: signIn.name,
          authorizeUrl: `https://${clientConnectorHost}/authorize`,
          tokenUrl: `https://${clientConnectorHost}/token`,
          scopes: [],
        },
      },
      // Its vendor's MCP server, events or syncs.
      { ...manifest, mcp: { url: "https://mcp.acme.test/mcp" } },
      { ...manifest, events: { "item.created": { action: "items.list" } } },
      {
        ...manifest,
        syncs: { items: { kind: "document", routes: [] } },
      },
      { ...manifest, catalog: { group: "crm" } },
    ];

    const refusals = [];
    for (const each of [...posing, ...notInV1]) {
      refusals.push(
        // oxlint-disable-next-line no-await-in-loop -- one proposal at a time
        await refusalOf(async () => await propose(builder, id, answering(each)))
      );
    }
    const own = await propose(builder, id, answering(manifest));

    expect({
      refusals,
      own: own.number,
      kept: await numbersOf(id),
    }).toStrictEqual({
      refusals: [...posing, ...notInV1].map(() => "connection.invalid"),
      own: 1,
      kept: [1],
    });
  });

  it("gives two proposals at once the next two numbers, whichever is kept first", async () => {
    const builder = someone("builder");
    const id = clientConnectorId();

    const proposed = await Promise.all([
      propose(builder, id, clientCode(id, "One")),
      propose(builder, id, clientCode(id, "Two")),
      propose(builder, id, clientCode(id, "Three")),
    ]);

    const versions = await versionsOf(id);
    expect({
      numbers: proposed.map(({ number }) => number).toSorted((a, b) => a - b),
      kept: versions.map(({ id: version, number }) => ({
        version,
        number,
      })),
    }).toStrictEqual({
      numbers: [1, 2, 3],
      kept: proposed
        .toSorted((a, b) => a.number - b.number)
        .map(({ id: version, number }) => ({ version, number })),
    });
  });

  it("makes an approved version live, names who proposed it beside who approved it, and keeps the one live before approved and superseded", async () => {
    const builder = someone("builder");
    const admin = someone("admin");
    const id = clientConnectorId();
    const first = await propose(builder, id, clientCode(id, "One"));
    const second = await propose(builder, id, clientCode(id, "Two"));

    await connect.approveConnectorVersion({
      person: admin,
      id,
      number: 1,
      codeSha256: first.codeSha256,
    });
    const liveAfterFirst = await liveOf(id);
    await connect.approveConnectorVersion({
      person: admin,
      id,
      number: 2,
      codeSha256: second.codeSha256,
    });

    const approvals = await eventsOf("connector.version.approved");
    expect({
      liveAfterFirst,
      live: await liveOf(id),
      kept: await decisionsOf(id),
      approvals: approvals.map(({ actor, detail }) => ({ actor, detail })),
    }).toStrictEqual({
      liveAfterFirst: first.id,
      live: second.id,
      kept: [
        { status: "approved", approvedBy: admin.userId },
        { status: "approved", approvedBy: admin.userId },
      ],
      approvals: [
        {
          actor: { type: "person", userId: admin.userId },
          detail: {
            connector: id,
            number: 1,
            version: first.id,
            outcome: "ok",
            proposedBy: builder.userId,
            replaced: null,
          },
        },
        {
          actor: { type: "person", userId: admin.userId },
          detail: {
            connector: id,
            number: 2,
            version: second.id,
            outcome: "ok",
            proposedBy: builder.userId,
            replaced: first.id,
          },
        },
      ],
    });
  });

  it("lets an admin approve a version they proposed, recorded with their name as both", async () => {
    const admin = someone("admin");
    const id = clientConnectorId();
    const proposed = await propose(admin, id);

    await connect.approveConnectorVersion({
      person: admin,
      id,
      number: 1,
      codeSha256: proposed.codeSha256,
    });

    const [approval] = await eventsOf("connector.version.approved");
    expect({
      live: await liveOf(id),
      actor: approval?.actor,
      proposedBy: approval?.detail.proposedBy,
    }).toStrictEqual({
      live: proposed.id,
      actor: { type: "person", userId: admin.userId },
      proposedBy: admin.userId,
    });
  });

  it("approves nothing for someone who isn't an admin, nor a version whose code isn't the code shown, whose number isn't the one asked, that was decided already, or that is older than the live one", async () => {
    const builder = someone("builder");
    const admin = someone("admin");
    const id = clientConnectorId();
    const first = await propose(builder, id, clientCode(id, "One"));
    const second = await propose(builder, id, clientCode(id, "Two"));
    const approve = async (
      person: ConnectionPerson,
      number: number,
      codeSha256: string
    ): Promise<string> =>
      await refusalOf(async () => {
        await connect.approveConnectorVersion({
          person,
          id,
          number,
          codeSha256,
        });
      });

    const before = [
      await approve(builder, 1, first.codeSha256),
      await approve(someone("user"), 1, first.codeSha256),
      // Another version's code, its own number.
      await approve(admin, 1, second.codeSha256),
      await approve(admin, 2, first.codeSha256),
      // A hash of code nobody proposed.
      await approve(admin, 1, "0".repeat(64)),
    ];
    const liveBefore = await liveOf(id);
    const approved = await approve(admin, 2, second.codeSha256);
    const after = [
      // Twice, and an older one than the live one.
      await approve(admin, 2, second.codeSha256),
      await approve(admin, 1, first.codeSha256),
    ];

    expect({
      before,
      liveBefore,
      approved,
      after,
      live: await liveOf(id),
      statuses: await statusesOf(id),
    }).toStrictEqual({
      before: [
        "role.forbidden",
        "role.forbidden",
        "connection.connector_version_stale",
        "connection.connector_version_stale",
        "connection.connector_version_stale",
      ],
      liveBefore: null,
      approved: "kept",
      after: [
        "connection.connector_version_stale",
        "connection.connector_version_stale",
      ],
      live: second.id,
      statuses: ["proposed", "approved"],
    });
  });

  it("lets a builder withdraw only their own proposal, and an admin any version, leaving no live one when it was the live one", async () => {
    const builder = someone("builder");
    const otherBuilder = someone("builder");
    const admin = someone("admin");
    const id = clientConnectorId();
    const first = await propose(builder, id, clientCode(id, "One"));
    await propose(otherBuilder, id, clientCode(id, "Two"));
    await propose(builder, id, clientCode(id, "Three"));
    await connect.approveConnectorVersion({
      person: admin,
      id,
      number: 1,
      codeSha256: first.codeSha256,
    });
    const withdraw = async (
      person: ConnectionPerson,
      number: number
    ): Promise<string> =>
      await refusalOf(async () => {
        await connect.withdrawConnectorVersion({ person, id, number });
      });

    const results = {
      // Another builder's proposal, and an approved one.
      others: await withdraw(builder, 2),
      approved: await withdraw(builder, 1),
      user: await withdraw(someone("user"), 3),
      own: await withdraw(builder, 3),
      again: await withdraw(builder, 3),
      admin: await withdraw(admin, 2),
      live: await withdraw(admin, 1),
    };

    const withdrawn = await eventsOf("connector.version.withdrawn");
    const withdrawals = withdrawn.filter(
      ({ detail }) => detail.outcome === "ok"
    );
    expect({
      results,
      live: await liveOf(id),
      statuses: await decisionsOf(id),
      withdrawals: withdrawals.map(({ detail }) => ({
        number: detail.number,
        was: detail.was,
        wasLive: detail.wasLive,
      })),
    }).toStrictEqual({
      results: {
        others: "connection.connector_version_stale",
        approved: "connection.connector_version_stale",
        user: "role.forbidden",
        own: "kept",
        again: "connection.connector_version_stale",
        admin: "kept",
        live: "kept",
      },
      // Nothing falls back to an older version.
      live: null,
      statuses: [
        // Who approved it stays known.
        { status: "withdrawn", approvedBy: admin.userId },
        { status: "withdrawn", approvedBy: null },
        { status: "withdrawn", approvedBy: null },
      ],
      withdrawals: [
        { number: 3, was: "proposed", wasLive: 0 },
        { number: 2, was: "proposed", wasLive: 0 },
        { number: 1, was: "approved", wasLive: 1 },
      ],
    });
  });

  it("leaves the newer version live when its approval and the withdrawal of the one live before meet, whichever is first", async () => {
    const builder = someone("builder");
    const admin = someone("admin");
    const id = clientConnectorId();
    const first = await propose(builder, id, clientCode(id, "One"));
    const second = await propose(builder, id, clientCode(id, "Two"));
    await connect.approveConnectorVersion({
      person: admin,
      id,
      number: 1,
      codeSha256: first.codeSha256,
    });

    await Promise.all([
      connect.approveConnectorVersion({
        person: admin,
        id,
        number: 2,
        codeSha256: second.codeSha256,
      }),
      connect.withdrawConnectorVersion({ person: admin, id, number: 1 }),
    ]);

    const all = await outcomes();
    expect({
      live: await liveOf(id),
      statuses: await statusesOf(id),
      recorded: all.filter(
        ({ action }) => action !== "connector.version.proposed"
      ).length,
    }).toStrictEqual({
      live: second.id,
      statuses: ["withdrawn", "approved"],
      // The first approval, the second, and the withdrawal: one each.
      recorded: 3,
    });
  });

  it("decides a proposal once when its approval and its withdrawal meet, whichever is first", async () => {
    const builder = someone("builder");
    const admin = someone("admin");
    const id = clientConnectorId();
    const proposed = await propose(builder, id);

    const settled = await Promise.allSettled([
      connect.approveConnectorVersion({
        person: admin,
        id,
        number: 1,
        codeSha256: proposed.codeSha256,
      }),
      connect.withdrawConnectorVersion({ person: builder, id, number: 1 }),
    ]);

    const [row] = await versionsOf(id);
    const live = await liveOf(id);
    const all = await outcomes();
    const kept = all.filter(
      ({ action, outcome }) =>
        action !== "connector.version.proposed" && outcome === "ok"
    );
    expect({
      fulfilled: settled.filter(({ status }) => status === "fulfilled").length,
      state:
        row?.status === "approved"
          ? { status: row.status, live: live === proposed.id }
          : { status: row?.status, live: live === null },
      kept: kept.length,
      actionKept:
        kept[0]?.action ===
        (row?.status === "approved"
          ? "connector.version.approved"
          : "connector.version.withdrawn"),
    }).toStrictEqual({
      fulfilled: 1,
      state: { status: row?.status, live: true },
      kept: 1,
      actionKept: true,
    });
  });

  it("never changes a version's code, manifest, hash or number once kept", async () => {
    const id = clientConnectorId();
    const proposed = await propose(someone("builder"), id);
    const changes = [
      "UPDATE connector_versions SET code = 'export default {}' WHERE id = ?",
      "UPDATE connector_versions SET manifest = '{}' WHERE id = ?",
      "UPDATE connector_versions SET code_sha256 = 'ff' WHERE id = ?",
      "UPDATE connector_versions SET number = 9 WHERE id = ?",
    ];

    const refused = [];
    for (const change of changes) {
      refused.push(
        // oxlint-disable-next-line no-await-in-loop -- one change at a time
        await env.DB.prepare(change)
          .bind(proposed.id)
          .run()
          .then(
            () => "changed",
            (error: unknown) =>
              error instanceof Error &&
              error.message.includes("connector versions never change")
          )
      );
    }
    const [row] = await versionsOf(id);

    expect({ refused, hash: row?.code_sha256 }).toStrictEqual({
      refused: changes.map(() => true),
      hash: proposed.codeSha256,
    });
  });
});
