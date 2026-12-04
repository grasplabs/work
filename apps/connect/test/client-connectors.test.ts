import {
  manifestMethod,
  mcpProtocolVersion,
} from "@grasp-os/runtime/connector";
import { connectionErrors } from "@grasp-os/shared/connect";
import type { ConnectionPerson } from "@grasp-os/shared/connect";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { roleErrors } from "@grasp-os/shared/roles";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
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
// admin reading it and approving, a live pointer to anything but an
// approved version of its connector, a proposal posing as another
// connector, two proposals racing for a number, approving against
// withdrawing, acts retried after a lost answer, a non-admin approving,
// code that imports as it runs or is too large, and a deployment that
// doesn't enforce its isolates' limits. Versions are never deleted, so
// each test has connectors of its own.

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

const manifestRecord = z.record(z.string(), z.unknown());

/** The manifest kept for connector `id`'s version `number`. */
const keptManifestOf = async (
  id: string,
  number = 1
): Promise<Record<string, unknown>> => {
  const row = await env.DB.prepare(
    "SELECT manifest FROM connector_versions WHERE connector = ? AND number = ?"
  )
    .bind(id, number)
    .first<{ manifest: string }>();
  return manifestRecord.parse(jsonOf(row?.manifest ?? ""));
};

/**
 * The manifest the tests' client connector makes for connector `id`, read
 * by proposing it for another connector, so `id` has no version yet.
 */
const manifestOf = async (id: string): Promise<Record<string, unknown>> => {
  const scratch = clientConnectorId();
  await connect.proposeConnectorVersion({
    person: someone("builder"),
    id: scratch,
    code: clientCode(scratch),
    compiler: "test",
  });
  const manifest = await keptManifestOf(scratch);
  return manifestRecord.parse(
    jsonOf(JSON.stringify(manifest).replaceAll(scratch, id))
  );
};

const codedError = z.object({
  code: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
});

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

/** What `run` threw, as its code and details; `kept` if it threw nothing. */
const errorOf = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (error) {
    return codedError.parse(error);
  }
  return { code: "kept" };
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

/** `person` approves version `number` of connector `id`, its code's hash `codeSha256`. */
const approve = async (
  person: ConnectionPerson,
  id: string,
  { number, codeSha256 }: { number: number; codeSha256: string }
): Promise<void> => {
  await connect.approveConnectorVersion({ person, id, number, codeSha256 });
};

/** `person` withdraws version `number` of connector `id`. */
const withdraw = async (
  person: ConnectionPerson,
  id: string,
  number: number
): Promise<void> => {
  await connect.withdrawConnectorVersion({ person, id, number });
};

describe("a client connector's versions", () => {
  const { events } = auditEvents();

  /** Each event's action, outcome and reason, in order. */
  const outcomes = async () => {
    const all = await events();
    return all.map(({ action, detail }) => ({
      action,
      outcome: detail.outcome,
      ...(detail.reason === undefined ? {} : { reason: detail.reason }),
    }));
  };

  /** The events of `action` that did what they say, in order. */
  const doneOf = async (action: string) => {
    const all = await events();
    return all.filter(
      (event) => event.action === action && event.detail.outcome === "ok"
    );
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
          codeSha256: firstHash,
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
    await propose(someone("builder"), id);

    await expect(keptManifestOf(id)).resolves.toMatchObject({
      name: id,
      provider: id,
      title: "Acme CRM",
      hosts: [clientConnectorHost],
      credentialHosts: [clientConnectorHost],
      signIn: { kind: "api_key", header: "x-api-key" },
      actions: { "items.list": { readOnly: true } },
    });
  });

  it("answers the same code proposed again while it waits with the same version, recorded once", async () => {
    const builder = someone("builder");
    const id = clientConnectorId();

    const first = await propose(builder, id);
    const again = await propose(builder, id);

    expect({
      again,
      numbers: await numbersOf(id),
      outcomes: await outcomes(),
    }).toStrictEqual({
      again: first,
      numbers: [1],
      outcomes: [{ action: "connector.version.proposed", outcome: "ok" }],
    });
  });

  it("refuses the same code once its version was decided on, naming that version to approve again", async () => {
    const builder = someone("builder");
    const admin = someone("admin");
    const approvedId = clientConnectorId();
    const withdrawnId = clientConnectorId();
    const approved = await propose(builder, approvedId);
    await approve(admin, approvedId, approved);
    await propose(builder, withdrawnId);
    await withdraw(builder, withdrawnId, 1);

    const refusals = [
      await errorOf(async () => await propose(builder, approvedId)),
      await errorOf(async () => await propose(builder, withdrawnId)),
    ];

    const refused = await outcomes();
    expect({
      refusals,
      numbers: [await numbersOf(approvedId), await numbersOf(withdrawnId)],
      refused: refused.filter(({ outcome }) => outcome === "refused"),
    }).toStrictEqual({
      refusals: [1, 2].map(() => ({
        code: "connection.connector_version_exists",
        details: { number: 1 },
      })),
      numbers: [[1], [1]],
      refused: [1, 2].map(() => ({
        action: "connector.version.proposed",
        outcome: "refused",
        reason: "connection.connector_version_exists",
      })),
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

  it("refuses a manifest larger than a row holds beside its code, and keeps one within it", async () => {
    const builder = someone("builder");
    const id = clientConnectorId();
    const manifest = await manifestOf(id);
    const actions = z
      .object({ "items.list": z.looseObject({}) })
      .parse(manifest.actions);
    /** The manifest, its one action described in `length` characters. */
    const described = (length: number) => ({
      ...manifest,
      actions: {
        "items.list": {
          ...actions["items.list"],
          description: "x".repeat(length),
        },
      },
    });

    const refusal = await refusalOf(
      async () => await propose(builder, id, answering(described(600 * 1024)))
    );
    const keptBefore = await numbersOf(id);
    const within = await propose(builder, id, answering(described(400 * 1024)));

    expect({ refusal, keptBefore, within: within.number }).toStrictEqual({
      refusal: "connection.invalid",
      keptBefore: [],
      within: 1,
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

  it("gives proposals at once the next numbers, whichever is kept first", async () => {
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

    await approve(admin, id, first);
    const liveAfterFirst = await liveOf(id);
    await approve(admin, id, second);

    const approvals = await doneOf("connector.version.approved");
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
            codeSha256: first.codeSha256,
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
            codeSha256: second.codeSha256,
            outcome: "ok",
            proposedBy: builder.userId,
            replaced: first.id,
          },
        },
      ],
    });
  });

  it("goes back to an older version when an admin approves it again, after the newer one is withdrawn", async () => {
    const builder = someone("builder");
    const admin = someone("admin");
    const otherAdmin = someone("admin");
    const id = clientConnectorId();
    const first = await propose(builder, id, clientCode(id, "One"));
    const second = await propose(builder, id, clientCode(id, "Two"));

    await approve(admin, id, first);
    await approve(admin, id, second);
    await withdraw(admin, id, 2);
    const liveAfterWithdrawal = await liveOf(id);
    await approve(otherAdmin, id, first);

    const approvals = await doneOf("connector.version.approved");
    expect({
      liveAfterWithdrawal,
      live: await liveOf(id),
      kept: await decisionsOf(id),
      approvals: approvals.map(({ detail }) => ({
        number: detail.number,
        replaced: detail.replaced,
      })),
    }).toStrictEqual({
      liveAfterWithdrawal: null,
      live: first.id,
      kept: [
        // Who approved it last.
        { status: "approved", approvedBy: otherAdmin.userId },
        { status: "withdrawn", approvedBy: admin.userId },
      ],
      approvals: [
        { number: 1, replaced: null },
        { number: 2, replaced: first.id },
        { number: 1, replaced: null },
      ],
    });
  });

  it("lets an admin approve an older version never approved over the live one, recorded with what it replaced", async () => {
    const builder = someone("builder");
    const admin = someone("admin");
    const id = clientConnectorId();
    const first = await propose(builder, id, clientCode(id, "One"));
    const second = await propose(builder, id, clientCode(id, "Two"));
    await approve(admin, id, second);

    await approve(admin, id, first);

    const approvals = await doneOf("connector.version.approved");
    expect({
      live: await liveOf(id),
      statuses: await statusesOf(id),
      last: approvals.at(-1)?.detail.replaced,
    }).toStrictEqual({
      live: first.id,
      statuses: ["approved", "approved"],
      last: second.id,
    });
  });

  it("lets an admin approve a version they proposed, recorded with their name as both", async () => {
    const admin = someone("admin");
    const id = clientConnectorId();
    const proposed = await propose(admin, id);

    await approve(admin, id, proposed);

    const [approval] = await doneOf("connector.version.approved");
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

  it("approves nothing for someone who isn't an admin, nor a version whose code isn't the code shown or whose number isn't the one asked", async () => {
    const builder = someone("builder");
    const admin = someone("admin");
    const id = clientConnectorId();
    const otherId = clientConnectorId();
    const first = await propose(builder, id, clientCode(id, "One"));
    const second = await propose(builder, id, clientCode(id, "Two"));
    const others = await propose(builder, otherId);
    const tryApproving = async (
      person: ConnectionPerson,
      number: number,
      codeSha256: string
    ): Promise<string> =>
      await refusalOf(async () => {
        await approve(person, id, { number, codeSha256 });
      });

    const refusals = [
      await tryApproving(builder, 1, first.codeSha256),
      await tryApproving(someone("user"), 1, first.codeSha256),
      // Another version's code, its own number.
      await tryApproving(admin, 1, second.codeSha256),
      await tryApproving(admin, 2, first.codeSha256),
      // A hash of code nobody proposed.
      await tryApproving(admin, 1, "0".repeat(64)),
      // Another connector's version, by its number and hash.
      await tryApproving(admin, others.number, others.codeSha256),
    ];

    expect({
      refusals,
      live: [await liveOf(id), await liveOf(otherId)],
      statuses: [await statusesOf(id), await statusesOf(otherId)],
    }).toStrictEqual({
      refusals: [
        "role.forbidden",
        "role.forbidden",
        "connection.connector_version_stale",
        "connection.connector_version_stale",
        "connection.connector_version_stale",
        "connection.connector_version_stale",
      ],
      live: [null, null],
      statuses: [["proposed", "proposed"], ["proposed"]],
    });
  });

  it("answers an approval of the version live already as done, recorded once", async () => {
    const admin = someone("admin");
    const id = clientConnectorId();
    const proposed = await propose(someone("builder"), id);

    await approve(admin, id, proposed);
    const again = await refusalOf(async () => {
      await approve(admin, id, proposed);
    });

    const approvals = await doneOf("connector.version.approved");
    expect({
      again,
      live: await liveOf(id),
      approvals: approvals.length,
    }).toStrictEqual({ again: "kept", live: proposed.id, approvals: 1 });
  });

  it("lets a builder withdraw only their own proposal, and an admin any version, leaving no live one when it was the live one", async () => {
    const builder = someone("builder");
    const otherBuilder = someone("builder");
    const admin = someone("admin");
    const id = clientConnectorId();
    const first = await propose(builder, id, clientCode(id, "One"));
    await propose(otherBuilder, id, clientCode(id, "Two"));
    await propose(builder, id, clientCode(id, "Three"));
    await approve(admin, id, first);
    const tryWithdrawing = async (
      person: ConnectionPerson,
      number: number
    ): Promise<string> =>
      await refusalOf(async () => {
        await withdraw(person, id, number);
      });

    const results = {
      // Another builder's proposal, and an approved one.
      others: await tryWithdrawing(builder, 2),
      approved: await tryWithdrawing(builder, 1),
      user: await tryWithdrawing(someone("user"), 3),
      unknown: await tryWithdrawing(admin, 9),
      own: await tryWithdrawing(builder, 3),
      again: await tryWithdrawing(builder, 3),
      admin: await tryWithdrawing(admin, 2),
      live: await tryWithdrawing(admin, 1),
    };

    const withdrawals = await doneOf("connector.version.withdrawn");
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
        others: "role.forbidden",
        approved: "role.forbidden",
        user: "role.forbidden",
        unknown: "connection.connector_version_stale",
        own: "kept",
        // Done already: no second event.
        again: "kept",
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
        { number: 3, was: "proposed", wasLive: false },
        { number: 2, was: "proposed", wasLive: false },
        { number: 1, was: "approved", wasLive: true },
      ],
    });
  });

  it("leaves the newer version live whether its approval or the withdrawal of the one live before comes first", async () => {
    const builder = someone("builder");
    const admin = someone("admin");
    /** A connector with version 1 live and version 2 proposed. */
    const twoVersions = async () => {
      const id = clientConnectorId();
      const first = await propose(builder, id, clientCode(id, "One"));
      const second = await propose(builder, id, clientCode(id, "Two"));
      await approve(admin, id, first);
      return { id, second };
    };
    const approvalFirst = await twoVersions();
    const withdrawalFirst = await twoVersions();

    await approve(admin, approvalFirst.id, approvalFirst.second);
    await withdraw(admin, approvalFirst.id, 1);
    await withdraw(admin, withdrawalFirst.id, 1);
    await approve(admin, withdrawalFirst.id, withdrawalFirst.second);

    const withdrawals = await doneOf("connector.version.withdrawn");
    expect({
      live: [await liveOf(approvalFirst.id), await liveOf(withdrawalFirst.id)],
      statuses: [
        await statusesOf(approvalFirst.id),
        await statusesOf(withdrawalFirst.id),
      ],
      withdrawals: withdrawals.map(({ detail }) => detail.wasLive),
    }).toStrictEqual({
      live: [approvalFirst.second.id, withdrawalFirst.second.id],
      statuses: [
        ["withdrawn", "approved"],
        ["withdrawn", "approved"],
      ],
      // Superseded already, then live.
      withdrawals: [false, true],
    });
  });

  it("decides a proposal by whichever of its approval and its builder's withdrawal comes first, and an admin may still approve it after", async () => {
    const builder = someone("builder");
    const admin = someone("admin");
    const approvalFirst = clientConnectorId();
    const withdrawalFirst = clientConnectorId();
    const approvedFirst = await propose(builder, approvalFirst);
    const withdrawnFirst = await propose(builder, withdrawalFirst);

    const results = {
      approvalFirst: [
        await refusalOf(async () => {
          await approve(admin, approvalFirst, approvedFirst);
        }),
        // An approved version is an admin's to withdraw.
        await refusalOf(async () => {
          await withdraw(builder, approvalFirst, 1);
        }),
      ],
      withdrawalFirst: [
        await refusalOf(async () => {
          await withdraw(builder, withdrawalFirst, 1);
        }),
        // The admin approves the version they were shown, by its hash.
        await refusalOf(async () => {
          await approve(admin, withdrawalFirst, withdrawnFirst);
        }),
      ],
    };

    expect({
      results,
      live: [await liveOf(approvalFirst), await liveOf(withdrawalFirst)],
      statuses: [
        await statusesOf(approvalFirst),
        await statusesOf(withdrawalFirst),
      ],
    }).toStrictEqual({
      results: {
        approvalFirst: ["kept", "role.forbidden"],
        withdrawalFirst: ["kept", "kept"],
      },
      live: [approvedFirst.id, withdrawnFirst.id],
      statuses: [["approved"], ["approved"]],
    });
  });

  it("never changes, replaces or deletes a kept version, and points a connector only at an approved version of its own", async () => {
    const builder = someone("builder");
    const admin = someone("admin");
    const id = clientConnectorId();
    const otherId = clientConnectorId();
    const proposed = await propose(builder, id, clientCode(id, "One"));
    const approved = await propose(builder, id, clientCode(id, "Two"));
    await approve(admin, id, approved);
    const others = await propose(builder, otherId);
    await approve(admin, otherId, others);
    const statements: [string, ...string[]][] = [
      [
        "UPDATE connector_versions SET code = 'export default {}' WHERE id = ?",
        approved.id,
      ],
      [
        "UPDATE connector_versions SET manifest = '{}' WHERE id = ?",
        approved.id,
      ],
      [
        "UPDATE connector_versions SET code_sha256 = 'ff' WHERE id = ?",
        approved.id,
      ],
      ["UPDATE connector_versions SET number = 9 WHERE id = ?", approved.id],
      [
        "INSERT OR REPLACE INTO connector_versions (id, connector, code, manifest, provenance, number, status, code_sha256, created_by, created_at) SELECT id, connector, 'export default {}', manifest, provenance, number, status, code_sha256, created_by, created_at FROM connector_versions WHERE id = ?",
        approved.id,
      ],
      ["DELETE FROM connector_versions WHERE id = ?", proposed.id],
      // The live pointer at a proposed version, at another connector's, or
      // the live version's status changed under it.
      [
        "UPDATE client_connectors SET live_version = ? WHERE id = ?",
        proposed.id,
        id,
      ],
      [
        "UPDATE client_connectors SET live_version = ? WHERE id = ?",
        others.id,
        id,
      ],
      [
        "UPDATE connector_versions SET status = 'withdrawn' WHERE id = ?",
        approved.id,
      ],
      [
        "INSERT INTO client_connectors (id, live_version) VALUES (?, ?)",
        clientConnectorId(),
        others.id,
      ],
    ];

    const refused = [];
    for (const [statement, ...values] of statements) {
      refused.push(
        // oxlint-disable-next-line no-await-in-loop -- one change at a time
        await env.DB.prepare(statement)
          .bind(...values)
          .run()
          .then(
            () => "changed",
            (error: unknown) =>
              error instanceof Error &&
              /connector versions never change|a live version is/u.test(
                error.message
              )
          )
      );
    }
    const [row, second] = await versionsOf(id);

    expect({
      refused,
      hashes: [row?.code_sha256, second?.code_sha256],
      live: await liveOf(id),
      statuses: await statusesOf(id),
    }).toStrictEqual({
      refused: statements.map(() => true),
      hashes: [proposed.codeSha256, approved.codeSha256],
      live: approved.id,
      statuses: ["proposed", "approved"],
    });
  });
});
