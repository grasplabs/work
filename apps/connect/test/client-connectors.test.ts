import {
  manifestMethod,
  mcpProtocolVersion,
} from "@grasp-os/runtime/connector";
import {
  catalogGroupOf,
  connectionErrors,
  connectorCodeMaxLength,
} from "@grasp-os/shared/connect";
import type { ConnectionPerson } from "@grasp-os/shared/connect";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { roleErrors } from "@grasp-os/shared/roles";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import builtCode from "#test-client-connector";

import {
  builtFrom,
  clientConnectorHost,
  clientConnectorPlaceholders,
} from "./client-connector-placeholders.ts";
import { auditEvents, connectWith, someone } from "./connect.ts";

// A client's connector versions (src/client-connectors.ts), through
// connect's RPC methods as core calls them, from the threat model there:
// approved code swapped under its approval, code changed between the
// admin reading it and approving, a connector changed between a page
// loading and an act from it, a live pointer to anything but an approved
// version of its connector, a proposal posing as another connector,
// approving against withdrawing, acts retried after a lost answer, a
// non-admin approving, code that imports as it runs or is too large, and
// a deployment that doesn't enforce its isolates' limits. Versions are
// never deleted, so each test has connectors of its own.

/** Connect as a hosted client's runs: on Cloudflare (the admin says so). */
const connect = connectWith({ RUNTIME_PROFILE: "cloudflare" });

/** An ID for a client's connector, as core makes one for its draft. */
const clientConnectorId = (): string =>
  `cc_${crypto.randomUUID().replaceAll("-", "")}`;

/**
 * Connector `id`'s title made of `title`: its own, as the catalogue lists
 * no two connectors by one title (`titleTaken`), and these tests keep many.
 */
const titled = (id: string, title = "Acme CRM"): string =>
  `${title} (${id.slice(-6)})`;

/**
 * The tests' client connector's code (global-setup.ts
 * `writeClientConnector`) as core would build it for connector `id`, with
 * title `title` exactly: another title is other code.
 */
const exactlyTitled = (id: string, title: string): string =>
  builtCode
    .replace(JSON.stringify(clientConnectorPlaceholders.id), () =>
      JSON.stringify(id)
    )
    .replace(JSON.stringify(clientConnectorPlaceholders.title), () =>
      JSON.stringify(title)
    );

/** The tests' client connector's code for connector `id`, its title made of `title` (`titled`). */
const clientCode = (id: string, title?: string): string =>
  exactlyTitled(id, titled(id, title));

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
    ...builtFrom,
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

/** Connector `id`'s revision, as a page loaded now would show it. */
const revisionOf = async (id: string): Promise<number> => {
  const row = await env.DB.prepare(
    "SELECT revision FROM client_connectors WHERE id = ?"
  )
    .bind(id)
    .first<{ revision: number }>();
  return row?.revision ?? 0;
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
    ...builtFrom,
  });

/**
 * `person` approves version `number` of connector `id`, its code's hash
 * `codeSha256`, from a page at `revision`: one loaded now, unless given.
 */
const approve = async (
  person: ConnectionPerson,
  id: string,
  { number, codeSha256 }: { number: number; codeSha256: string },
  revision?: number
): Promise<void> => {
  await connect.approveConnectorVersion({
    person,
    id,
    number,
    codeSha256,
    revision: revision ?? (await revisionOf(id)),
  });
};

/**
 * `person` withdraws version `number` of connector `id`, from a page at
 * `revision`: one loaded now, unless given.
 */
const withdraw = async (
  person: ConnectionPerson,
  id: string,
  number: number,
  revision?: number
): Promise<void> => {
  await connect.withdrawConnectorVersion({
    person,
    id,
    number,
    revision: revision ?? (await revisionOf(id)),
  });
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
      revision: await revisionOf(id),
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
          status: "proposed",
        },
        {
          id: `${id}+${secondHash.slice(0, 16)}`,
          number: 2,
          codeSha256: secondHash,
          status: "proposed",
        },
      ],
      kept: [1, 2].map(() => ({
        status: "proposed",
        source: null,
        createdBy: builder.userId,
        provenance: { from: "client", compiler: "test", ...builtFrom },
      })),
      // Nothing is live until an admin approves, and nothing was decided.
      live: null,
      revision: 0,
      event: {
        action: "connector.version.proposed",
        actor: { type: "person", userId: builder.userId },
        detail: {
          connector: id,
          version: proposed[0]?.id,
          codeSha256: firstHash,
          compiler: "test",
          ...builtFrom,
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
      title: titled(id),
      hosts: [clientConnectorHost],
      credentialHosts: [clientConnectorHost],
      signIn: { kind: "api_key", header: "x-api-key" },
      actions: { "items.list": { readOnly: true } },
    });
  });

  it("gives the same person's same code back as its version, whatever it is now, recorded once", async () => {
    const builder = someone("builder");
    const admin = someone("admin");
    const waiting = clientConnectorId();
    const approved = clientConnectorId();
    const withdrawn = clientConnectorId();
    const first = await propose(builder, waiting);
    await approve(admin, approved, await propose(builder, approved));
    await propose(builder, withdrawn);
    await withdraw(builder, withdrawn, 1);

    const again = [
      await propose(builder, waiting),
      await propose(builder, approved),
      await propose(builder, withdrawn),
    ];

    const proposals = await doneOf("connector.version.proposed");
    expect({
      again: again.map(({ number, status }) => ({ number, status })),
      same: again[0],
      numbers: [
        await numbersOf(waiting),
        await numbersOf(approved),
        await numbersOf(withdrawn),
      ],
      proposals: proposals.length,
    }).toStrictEqual({
      again: [
        { number: 1, status: "proposed" },
        { number: 1, status: "approved" },
        { number: 1, status: "withdrawn" },
      ],
      same: first,
      numbers: [[1], [1], [1]],
      // One each, none for the code proposed again.
      proposals: 3,
    });
  });

  it("refuses the same code from someone else, naming its version, which stays its proposer's", async () => {
    const builder = someone("builder");
    const otherBuilder = someone("builder");
    const id = clientConnectorId();
    const first = await propose(builder, id);

    const refusal = await errorOf(async () => await propose(otherBuilder, id));
    const takingItBack = await refusalOf(async () => {
      await withdraw(otherBuilder, id, 1);
    });

    const all = await outcomes();
    const [version] = await versionsOf(id);
    expect({
      refusal,
      takingItBack,
      proposer: version?.created_by,
      numbers: await numbersOf(id),
      refused: all.filter(({ outcome }) => outcome === "refused"),
    }).toStrictEqual({
      refusal: {
        code: "connection.connector_version_exists",
        details: { number: first.number },
      },
      takingItBack: "role.forbidden",
      proposer: builder.userId,
      numbers: [1],
      refused: [
        {
          action: "connector.version.proposed",
          outcome: "refused",
          reason: "connection.connector_version_exists",
        },
        {
          action: "connector.version.withdrawn",
          outcome: "refused",
          reason: "role.forbidden",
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
              ...builtFrom,
            })
        ),
        // oxlint-disable-next-line no-await-in-loop -- one deployment at a time
        await refusalOf(async () => {
          await elsewhere.approveConnectorVersion({
            person: admin,
            id,
            number: 1,
            codeSha256: await sha256Hex(code),
            revision: 0,
          });
        }),
        // oxlint-disable-next-line no-await-in-loop -- one deployment at a time
        await refusalOf(async () => {
          await elsewhere.withdrawConnectorVersion({
            person: admin,
            id,
            number: 1,
            revision: 0,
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

  it("refuses code that imports a module as it runs, that is larger than a row holds, or that answers no manifest, each saying what to change, before keeping anything", async () => {
    const builder = someone("builder");
    const id = clientConnectorId();
    const code = clientCode(id);
    const imports =
      "code: The connector's code loads a module as it runs. Bundle what it needs into its code instead.";
    const variants = [
      [`import "node:fs";\n${code}`, imports],
      [
        `${code}\nexport const later = () => import("cloudflare:sockets");`,
        imports,
      ],
      [`${code}\nexport const later = (name) => import(name);`, imports],
      // Under the length the schema takes, over the bytes a row holds.
      [
        `${code}\n// ${"é".repeat(600 * 1024)}`,
        "code: The connector's built code is over 1 MiB. Make it smaller, for instance with fewer or shorter tools.",
      ],
      [
        "export default {};",
        "manifest: The connector's code didn't answer with its manifest. Define it with defineConnector from @grasp-os/sdk/connector.",
      ],
    ] as const;

    const refusals = [];
    for (const [variant] of variants) {
      refusals.push(
        // oxlint-disable-next-line no-await-in-loop -- one proposal at a time
        await errorOf(async () => await propose(builder, id, variant))
      );
    }

    expect({ refusals, kept: await versionsOf(id) }).toStrictEqual({
      refusals: variants.map(([, issue]) => ({
        code: "connection.invalid",
        details: { issues: [issue] },
      })),
      kept: [],
    });
  });

  it("refuses a manifest larger than a row holds beside its code, saying so, and keeps one within it", async () => {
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

    const refusal = await errorOf(
      async () => await propose(builder, id, answering(described(600 * 1024)))
    );
    const keptBefore = await numbersOf(id);
    const within = await propose(builder, id, answering(described(400 * 1024)));

    expect({ refusal, keptBefore, within: within.number }).toStrictEqual({
      refusal: {
        code: "connection.invalid",
        details: {
          issues: [
            "manifest: The connector's manifest is over 512 KiB. Describe its tools more briefly, or give it fewer.",
          ],
        },
      },
      keptBefore: [],
      within: 1,
    });
  });

  it("refuses a manifest that poses as another connector, or declares what v1 doesn't allow, each saying what to change, and takes the same manifest as its own", async () => {
    const builder = someone("builder");
    const id = clientConnectorId();
    const manifest = await manifestOf(id);
    const other = clientConnectorId();
    const signIn = z.looseObject({ name: z.string() }).parse(manifest.signIn);
    // The one action's own routes, which a sync of its items reads too.
    const itemRoutes = z
      .object({
        "items.list": z.looseObject({ routes: z.array(z.unknown()) }),
      })
      .parse(manifest.actions)["items.list"].routes;
    const notNamed =
      "manifest.name: The connector must be named, and provided, by its own ID, and by no other connector's.";
    const signInNotKey =
      "manifest.signIn: A connector built in Grasp signs in with an API key for now.";
    const refused = [
      // Another client connector's ID, as its name or its provider.
      [{ ...manifest, name: other, provider: other }, notNamed],
      // A built-in's name and provider.
      [{ ...manifest, name: "linear", provider: "linear" }, notNamed],
      // No sign-in of its own, or one that isn't a key.
      [
        Object.fromEntries(
          Object.entries(manifest).filter(([key]) => key !== "signIn")
        ),
        signInNotKey,
      ],
      [
        {
          ...manifest,
          signIn: {
            kind: "oauth2",
            name: signIn.name,
            authorizationEndpoint: `https://${clientConnectorHost}/authorize`,
            tokenEndpoint: `https://${clientConnectorHost}/token`,
            scopes: ["openid"],
            idToken: {
              issuer: `https://${clientConnectorHost}`,
              subject: "sub",
            },
          },
        },
        signInNotKey,
      ],
      [
        { ...manifest, syncs: { items: { kind: "file", routes: itemRoutes } } },
        "manifest.syncs: A connector built in Grasp can't sync yet.",
      ],
    ] as const;
    // Refused by the manifest's own schema, which says why in its words.
    const refusedBySchema = [
      { ...manifest, provider: other },
      { ...manifest, provider: "google" },
      { ...manifest, provider: "microsoft" },
      { ...manifest, provider: `mcp_${"a".repeat(32)}` },
      { ...manifest, mcp: { url: "https://mcp.acme.test/mcp" } },
      { ...manifest, catalog: { group: "crm" } },
      // Events as the schema doesn't take them.
      { ...manifest, events: { "item.created": { action: "items.list" } } },
    ];

    const refusals = [];
    for (const [each] of refused) {
      refusals.push(
        // oxlint-disable-next-line no-await-in-loop -- one proposal at a time
        await errorOf(async () => await propose(builder, id, answering(each)))
      );
    }
    const bySchema = [];
    for (const each of refusedBySchema) {
      bySchema.push(
        // oxlint-disable-next-line no-await-in-loop -- one proposal at a time
        await errorOf(async () => await propose(builder, id, answering(each)))
      );
    }
    const own = await propose(builder, id, answering(manifest));

    expect({
      refusals,
      bySchema: bySchema.map(({ code, details }) => ({
        code,
        named: z
          .object({ issues: z.array(z.string().startsWith("manifest")) })
          .safeParse(details).success,
      })),
      own: own.number,
      kept: await numbersOf(id),
    }).toStrictEqual({
      refusals: refused.map(([, issue]) => ({
        code: "connection.invalid",
        details: { issues: [issue] },
      })),
      bySchema: refusedBySchema.map(() => ({
        code: "connection.invalid",
        named: true,
      })),
      own: 1,
      kept: [1],
    });
  });

  it("holds a client connector to v1's sign-in: refuses one taking a suite's name, signing in with a login, sending its key off its own hosts, or reading the account's email as proof, keeping nothing of them", async () => {
    const builder = someone("builder");
    const id = clientConnectorId();
    const manifest = await manifestOf(id);
    const signIn = z
      .looseObject({ name: z.string(), account: z.looseObject({}) })
      .parse(manifest.signIn);
    const elsewhere = "keys.elsewhere.test";
    const attacks = {
      // A suite's name and provider, whose connections and tokens are
      // Google's.
      suite: { ...manifest, name: "google", provider: "google" },
      // A login, whose password would go to an endpoint the code names.
      login: {
        ...manifest,
        signIn: {
          kind: "login",
          name: signIn.name,
          fields: ["user", "password"],
          account: "user",
          request: {
            url: `https://${clientConnectorHost}/login`,
            json: { user: "{user}", password: "{password}" },
          },
          token: { from: "/token", header: "authorization", prefix: "Bearer " },
        },
      },
      // Its key sent to a host it doesn't declare.
      keyOffHosts: {
        ...manifest,
        credentialHosts: [clientConnectorHost, elsewhere],
      },
      // Its account lookup, which carries the key, on a host it reaches
      // but its key doesn't go to.
      lookupOffKeyHosts: {
        ...manifest,
        hosts: [clientConnectorHost, elsewhere],
        signIn: {
          ...signIn,
          account: { ...signIn.account, url: `https://${elsewhere}/me` },
        },
      },
      // An email address its lookup answers, as proof of whose account.
      email: {
        ...manifest,
        signIn: {
          ...signIn,
          account: { ...signIn.account, email: "/email" },
        },
      },
    };

    const refusals: Record<string, unknown> = {};
    for (const [attack, each] of Object.entries(attacks)) {
      // oxlint-disable-next-line no-await-in-loop -- one proposal at a time
      refusals[attack] = await errorOf(
        async () => await propose(builder, id, answering(each))
      );
    }

    expect({ refusals, kept: await liveOf(id) }).toStrictEqual({
      refusals: {
        suite: {
          code: "connection.invalid",
          details: {
            issues: [
              "manifest.name: The connector must be named, and provided, by its own ID, and by no other connector's.",
            ],
          },
        },
        login: {
          code: "connection.invalid",
          details: {
            issues: [
              "manifest.signIn: A connector built in Grasp signs in with an API key for now.",
            ],
          },
        },
        keyOffHosts: {
          code: "connection.invalid",
          details: {
            issues: [
              "manifest: The credential goes only to hosts of the connector's",
            ],
          },
        },
        lookupOffKeyHosts: {
          code: "connection.invalid",
          details: {
            issues: [
              "manifest: The account lookup goes to one of the hosts the credential goes to",
            ],
          },
        },
        email: {
          code: "connection.invalid",
          details: {
            issues: [
              "manifest.signIn.account.email: A connector built in Grasp can't read the account's email address: Grasp doesn't go by an address its lookup answers. Leave it out.",
            ],
          },
        },
      },
      // No connector, as no version of it was kept.
      kept: undefined,
    });
  });

  it("refuses code whose hash shares another version's ID, rather than answer with that version", async () => {
    const builder = someone("builder");
    const id = clientConnectorId();
    const code = clientCode(id);
    const hash = await sha256Hex(code);
    // A version of other code whose hash has the same first 16 digits.
    await env.DB.prepare(
      "INSERT INTO connector_versions (id, connector, code, manifest, provenance, number, status, code_sha256, created_by, created_at) VALUES (?, ?, 'export default {}', '{}', '{}', 1, 'proposed', ?, ?, 0)"
    )
      .bind(
        `${id}+${hash.slice(0, 16)}`,
        id,
        `${hash.slice(0, 16)}${"0".repeat(48)}`,
        builder.userId
      )
      .run();

    const refusal = await errorOf(async () => await propose(builder, id, code));

    expect({ refusal, numbers: await numbersOf(id) }).toStrictEqual({
      refusal: {
        code: "connection.invalid",
        details: {
          issues: [
            "code: Another version's code shares this code's ID. Change the code slightly and propose it again.",
          ],
        },
      },
      numbers: [1],
    });
  });

  it("makes an approved version live, names who proposed it beside who approved it and what it was approved from, and keeps the one live before approved and superseded", async () => {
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
      revision: await revisionOf(id),
      kept: await decisionsOf(id),
      approvals: approvals.map(({ actor, detail }) => ({ actor, detail })),
    }).toStrictEqual({
      liveAfterFirst: first.id,
      live: second.id,
      revision: 2,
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
            revision: 0,
            version: first.id,
            codeSha256: first.codeSha256,
            outcome: "ok",
            proposedBy: builder.userId,
            was: "proposed",
            live: null,
            choicesCleared: 0,
          },
        },
        {
          actor: { type: "person", userId: admin.userId },
          detail: {
            connector: id,
            number: 2,
            revision: 1,
            version: second.id,
            codeSha256: second.codeSha256,
            outcome: "ok",
            proposedBy: builder.userId,
            was: "proposed",
            live: 1,
            choicesCleared: 0,
          },
        },
      ],
    });
  });

  it("goes back to an older version when an admin approves it again from a page that shows it, after the newer one is withdrawn", async () => {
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
        was: detail.was,
        live: detail.live,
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
        { number: 1, was: "proposed", live: null },
        { number: 2, was: "proposed", live: 1 },
        { number: 1, was: "approved", live: null },
      ],
    });
  });

  it("lets an admin approve a withdrawn version, or an older one never approved over the live one, from a page that shows it", async () => {
    const builder = someone("builder");
    const admin = someone("admin");
    const withdrawnId = clientConnectorId();
    const olderId = clientConnectorId();
    const withdrawn = await propose(builder, withdrawnId);
    await withdraw(builder, withdrawnId, 1);
    const older = await propose(builder, olderId, clientCode(olderId, "One"));
    const newer = await propose(builder, olderId, clientCode(olderId, "Two"));
    await approve(admin, olderId, newer);

    await approve(admin, withdrawnId, withdrawn);
    await approve(admin, olderId, older);

    const approvals = await doneOf("connector.version.approved");
    expect({
      live: [await liveOf(withdrawnId), await liveOf(olderId)],
      statuses: [await statusesOf(withdrawnId), await statusesOf(olderId)],
      was: approvals
        .slice(1)
        .map(({ detail }) => ({ was: detail.was, live: detail.live })),
    }).toStrictEqual({
      live: [withdrawn.id, older.id],
      statuses: [["approved"], ["approved", "approved"]],
      was: [
        { was: "withdrawn", live: null },
        { was: "proposed", live: 2 },
      ],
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

  it("approves nothing from a page loaded before the connector changed: a version withdrawn since, or another approved since", async () => {
    const builder = someone("builder");
    const adminA = someone("admin");
    const adminB = someone("admin");
    // A: the builder withdraws v3, which an admin's page still shows as
    // proposed.
    const withdrawnSince = clientConnectorId();
    await propose(builder, withdrawnSince, clientCode(withdrawnSince, "One"));
    await propose(builder, withdrawnSince, clientCode(withdrawnSince, "Two"));
    const v3 = await propose(
      builder,
      withdrawnSince,
      clientCode(withdrawnSince, "Three")
    );
    const pageA = await revisionOf(withdrawnSince);
    await withdraw(builder, withdrawnSince, 3);
    // B: admin B approves v4, which fixes v3; admin A's page was loaded
    // before.
    const fixedSince = clientConnectorId();
    const fixed3 = await propose(
      builder,
      fixedSince,
      clientCode(fixedSince, "Three")
    );
    const v4 = await propose(
      builder,
      fixedSince,
      clientCode(fixedSince, "Four")
    );
    const pageB = await revisionOf(fixedSince);
    await approve(adminB, fixedSince, v4);

    const refusals = [
      await refusalOf(async () => {
        await approve(adminA, withdrawnSince, v3, pageA);
      }),
      await refusalOf(async () => {
        await approve(adminA, fixedSince, fixed3, pageB);
      }),
    ];

    expect({
      refusals,
      live: [await liveOf(withdrawnSince), await liveOf(fixedSince)],
      statuses: [
        await statusesOf(withdrawnSince),
        await statusesOf(fixedSince),
      ],
    }).toStrictEqual({
      refusals: [
        "connection.connector_version_stale",
        "connection.connector_version_stale",
      ],
      live: [null, v4.id],
      statuses: [
        ["proposed", "proposed", "withdrawn"],
        ["proposed", "approved"],
      ],
    });
  });

  it("answers an act sent again after its answer was lost as done, recorded once, while nothing else happened since", async () => {
    const builder = someone("builder");
    const admin = someone("admin");
    const approvedId = clientConnectorId();
    const withdrawnId = clientConnectorId();
    const toApprove = await propose(builder, approvedId);
    await propose(builder, withdrawnId);
    const approvalPage = await revisionOf(approvedId);
    const withdrawalPage = await revisionOf(withdrawnId);
    await approve(admin, approvedId, toApprove, approvalPage);
    await withdraw(builder, withdrawnId, 1, withdrawalPage);

    const again = [
      await refusalOf(async () => {
        await approve(admin, approvedId, toApprove, approvalPage);
      }),
      await refusalOf(async () => {
        await withdraw(builder, withdrawnId, 1, withdrawalPage);
      }),
    ];

    const all = await outcomes();
    expect({
      again,
      live: await liveOf(approvedId),
      status: await statusesOf(withdrawnId),
      outcomes: all.filter(
        ({ action }) => action !== "connector.version.proposed"
      ),
    }).toStrictEqual({
      again: ["kept", "kept"],
      live: toApprove.id,
      status: ["withdrawn"],
      outcomes: [
        { action: "connector.version.approved", outcome: "ok" },
        { action: "connector.version.withdrawn", outcome: "ok" },
      ],
    });
  });

  it("answers an act whose outcome its page already showed as done, recording nothing: approving the live version, withdrawing a withdrawn one", async () => {
    const builder = someone("builder");
    const admin = someone("admin");
    const liveId = clientConnectorId();
    const withdrawnId = clientConnectorId();
    const live = await propose(builder, liveId);
    await approve(admin, liveId, live);
    await propose(builder, withdrawnId);
    await withdraw(builder, withdrawnId, 1);
    const before = await outcomes();

    const answers = [
      await refusalOf(async () => {
        await approve(admin, liveId, live);
      }),
      await refusalOf(async () => {
        await withdraw(builder, withdrawnId, 1);
      }),
    ];

    expect({
      answers,
      live: await liveOf(liveId),
      revisions: [await revisionOf(liveId), await revisionOf(withdrawnId)],
      status: await statusesOf(withdrawnId),
      outcomes: await outcomes(),
    }).toStrictEqual({
      answers: ["kept", "kept"],
      live: live.id,
      revisions: [1, 1],
      status: ["withdrawn"],
      outcomes: before,
    });
  });

  it("refuses an act sent again after someone else changed the connector, even back to the state its page showed, or to one its outcome holds in", async () => {
    const builder = someone("builder");
    const adminA = someone("admin");
    const adminB = someone("admin");
    // (i) A approves v3 and withdraws it; B, on a page from before,
    // approves it.
    const reapproved = clientConnectorId();
    const v3 = await propose(builder, reapproved);
    const oldPage = await revisionOf(reapproved);
    await approve(adminA, reapproved, v3);
    await withdraw(adminA, reapproved, 1);
    // (ii) A approves v2, whose answer is lost; B approves v3; A's
    // approval comes again.
    const overtaken = clientConnectorId();
    const v2 = await propose(builder, overtaken, clientCode(overtaken, "Two"));
    const next = await propose(
      builder,
      overtaken,
      clientCode(overtaken, "Three")
    );
    const pageOfV2 = await revisionOf(overtaken);
    await approve(adminA, overtaken, v2, pageOfV2);
    await approve(adminB, overtaken, next);
    // (iii) A withdraws the live v1, whose answer is lost; B approves it
    // again, back to the state A's page showed; A's withdrawal comes
    // again.
    const restored = clientConnectorId();
    const v1 = await propose(builder, restored);
    await approve(adminA, restored, v1);
    const pageOfWithdrawal = await revisionOf(restored);
    await withdraw(adminA, restored, 1, pageOfWithdrawal);
    await approve(adminB, restored, v1);
    // (iv) A withdraws the live v1, whose answer is lost; B approves v2;
    // A's withdrawal comes again. v1 is still withdrawn, but v2 is live.
    const replaced = clientConnectorId();
    const first = await propose(builder, replaced, clientCode(replaced, "One"));
    const second = await propose(
      builder,
      replaced,
      clientCode(replaced, "Two")
    );
    await approve(adminA, replaced, first);
    const pageOfLostWithdrawal = await revisionOf(replaced);
    await withdraw(adminA, replaced, 1, pageOfLostWithdrawal);
    await approve(adminB, replaced, second);
    // (v) A approves v1, whose answer is lost; B withdraws it and
    // approves it again; A's approval comes again. v1 is live, as A
    // asked, but two acts came after A's.
    const reinstated = clientConnectorId();
    const again = await propose(builder, reinstated);
    const pageOfLostApproval = await revisionOf(reinstated);
    await approve(adminA, reinstated, again, pageOfLostApproval);
    await withdraw(adminB, reinstated, 1);
    await approve(adminB, reinstated, again);

    const refusals = [
      await refusalOf(async () => {
        await approve(adminB, reapproved, v3, oldPage);
      }),
      await refusalOf(async () => {
        await approve(adminA, overtaken, v2, pageOfV2);
      }),
      await refusalOf(async () => {
        await withdraw(adminA, restored, 1, pageOfWithdrawal);
      }),
      await refusalOf(async () => {
        await withdraw(adminA, replaced, 1, pageOfLostWithdrawal);
      }),
      await refusalOf(async () => {
        await approve(adminA, reinstated, again, pageOfLostApproval);
      }),
    ];

    const approvals = await doneOf("connector.version.approved");
    const withdrawals = await doneOf("connector.version.withdrawn");
    expect({
      refusals,
      live: [
        await liveOf(reapproved),
        await liveOf(overtaken),
        await liveOf(restored),
        await liveOf(replaced),
        await liveOf(reinstated),
      ],
      recorded: [approvals.length, withdrawals.length],
    }).toStrictEqual({
      refusals: [
        "connection.connector_version_stale",
        "connection.connector_version_stale",
        "connection.connector_version_stale",
        "connection.connector_version_stale",
        "connection.connector_version_stale",
      ],
      live: [null, next.id, v1.id, second.id, again.id],
      // (i) one approval and one withdrawal, (ii) two approvals, (iii),
      // (iv) and (v) two approvals and one withdrawal each: none of them
      // twice.
      recorded: [9, 4],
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
        live: detail.live,
      })),
    }).toStrictEqual({
      results: {
        others: "role.forbidden",
        approved: "role.forbidden",
        user: "role.forbidden",
        unknown: "connection.connector_version_stale",
        own: "kept",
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
        { number: 3, was: "proposed", live: 1 },
        { number: 2, was: "proposed", live: 1 },
        { number: 1, was: "approved", live: 1 },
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
      withdrawals: withdrawals.map(({ detail }) => ({
        was: detail.was,
        live: detail.live,
      })),
    }).toStrictEqual({
      live: [approvalFirst.second.id, withdrawalFirst.second.id],
      statuses: [
        ["withdrawn", "approved"],
        ["withdrawn", "approved"],
      ],
      // Superseded already, then live.
      withdrawals: [
        { was: "approved", live: 2 },
        { was: "approved", live: 1 },
      ],
    });
  });

  it("decides a proposal by whichever of its approval and its builder's withdrawal comes first, and an admin may still approve it after, from a page that shows it withdrawn", async () => {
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

  it("never changes, replaces or deletes a kept version or its connector, writes a version only as proposed, and moves a connector's live version only with an act", async () => {
    const builder = someone("builder");
    const admin = someone("admin");
    const id = clientConnectorId();
    const otherId = clientConnectorId();
    const proposed = await propose(builder, id, clientCode(id, "One"));
    const approved = await propose(builder, id, clientCode(id, "Two"));
    await approve(admin, id, approved);
    const others = await propose(builder, otherId);
    await approve(admin, otherId, others);
    // A connector whose live version was withdrawn: written again, it
    // would be back at revision 0, where a page from before could act.
    const emptiedId = clientConnectorId();
    const emptied = await propose(builder, emptiedId);
    await approve(admin, emptiedId, emptied);
    await withdraw(admin, emptiedId, 1);
    const insertVersion =
      "INSERT INTO connector_versions (id, connector, code, manifest, provenance, number, status, code_sha256, approved_by, approved_at, created_by, created_at) VALUES (?, ?, 'export default {}', '{}', '{}', ?, ?, ?, ?, ?, 'someone', 0)";
    const statements: [string, ...(string | number | null)[]][] = [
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
      // A second row of its ID, or of its number under another ID.
      [
        "INSERT OR REPLACE INTO connector_versions (id, connector, code, manifest, provenance, number, status, code_sha256, created_by, created_at) SELECT id, connector, 'export default {}', manifest, provenance, number, status, code_sha256, created_by, created_at FROM connector_versions WHERE id = ?",
        approved.id,
      ],
      [
        `INSERT OR REPLACE ${insertVersion.slice("INSERT ".length)}`,
        `${id}+${"e".repeat(16)}`,
        id,
        1,
        "proposed",
        "e".repeat(64),
        null,
        null,
      ],
      [
        insertVersion,
        `${id}+${"d".repeat(16)}`,
        id,
        1,
        "proposed",
        "d".repeat(64),
        null,
        null,
      ],
      // Written approved, or in a status of its own.
      [
        insertVersion,
        `${id}+${"c".repeat(16)}`,
        id,
        7,
        "approved",
        "c".repeat(64),
        "anyone",
        1,
      ],
      [
        insertVersion,
        `${id}+${"b".repeat(16)}`,
        id,
        8,
        "live",
        "b".repeat(64),
        null,
        null,
      ],
      ["DELETE FROM connector_versions WHERE id = ?", proposed.id],
      // The live pointer at a proposed version, at another connector's,
      // the live version's status changed under it, or the pointer moved
      // without its revision.
      [
        "UPDATE client_connectors SET live_version = ?, revision = revision + 1 WHERE id = ?",
        proposed.id,
        id,
      ],
      [
        "UPDATE client_connectors SET live_version = ?, revision = revision + 1 WHERE id = ?",
        others.id,
        id,
      ],
      [
        "UPDATE connector_versions SET status = 'withdrawn' WHERE id = ?",
        approved.id,
      ],
      ["UPDATE client_connectors SET live_version = NULL WHERE id = ?", id],
      // The connector written again, under another ID, or gone, live or
      // not.
      [
        "INSERT OR REPLACE INTO client_connectors (id, live_version, revision) VALUES (?, NULL, 0)",
        id,
      ],
      [
        "UPDATE client_connectors SET id = ? WHERE id = ?",
        clientConnectorId(),
        id,
      ],
      ["DELETE FROM client_connectors WHERE id = ?", id],
      ["DELETE FROM client_connectors WHERE id = ?", emptiedId],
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
          .then(() => `changed: ${statement}`)
          .catch(
            (error: unknown) =>
              error instanceof Error &&
              /connector versions never change|client connectors are kept|a live version is|a client version is written as proposed|CHECK constraint failed/u.test(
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
      revision: await revisionOf(id),
      emptied: await revisionOf(emptiedId),
      numbers: await numbersOf(id),
    }).toStrictEqual({
      refused: statements.map(() => true),
      hashes: [proposed.codeSha256, approved.codeSha256],
      live: approved.id,
      revision: 1,
      emptied: 2,
      numbers: [1, 2],
    });
  });
});

// What core asks of a client connector beside its versions' acts, from
// the threat model in src/client-connectors.ts: a check of a draft that
// disagrees with proposing it, or stores or records anything; a version's
// page showing its code, or showing it to someone who doesn't build; what
// a version was built from lost; and the catalog listing a connector that
// doesn't run.
/** `person` checks `code` as a draft of connector `id`, on `via`. */
const check = async (
  person: ConnectionPerson,
  id: string,
  code: string,
  via = connect
) => await via.checkConnectorDraft({ person, id, code });

/** Connector `id`'s versions as `person`'s page reads them. */
const read = async (person: ConnectionPerson, id: string) =>
  await connect.clientConnectorVersions({ person, id });

/** A time as a version's page shows it. */
const isoTime: unknown = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/u);

/** What the tests' client connector declares, titled `title`. */
const declared = (title: string) => ({
  title,
  hosts: [clientConnectorHost],
  credentialHosts: [clientConnectorHost],
  tools: [{ name: "items.list", class: "read-own" }],
});

/** How many events `events` gives now. */
const recordedCount = async (
  events: () => Promise<unknown[]>
): Promise<number> => {
  const all = await events();
  return all.length;
};

describe("a client connector, as core checks, shows and lists it", () => {
  const { events } = auditEvents();

  it("judges a draft as proposing it would, refusals and code it keeps alike, storing and recording nothing", async () => {
    const builder = someone("builder");
    const id = clientConnectorId();
    const manifest = await manifestOf(id);
    const signIn = z
      .looseObject({ account: z.looseObject({}) })
      .parse(manifest.signIn);
    const code = clientCode(id);
    const drafts = [
      `import "node:fs";\n${code}`,
      `${code}\n// ${"é".repeat(600 * 1024)}`,
      "export default {};",
      answering({ ...manifest, name: "google", provider: "google" }),
      answering({
        ...manifest,
        signIn: {
          ...signIn,
          account: { ...signIn.account, email: "/email" },
        },
      }),
      code,
    ];
    const recordedBefore = await recordedCount(events);

    const checked = [];
    for (const draft of drafts) {
      // oxlint-disable-next-line no-await-in-loop -- one check at a time
      checked.push(await check(builder, id, draft));
    }
    const afterChecks = {
      kept: await versionsOf(id),
      connector: await liveOf(id),
      recorded: (await recordedCount(events)) - recordedBefore,
    };
    const proposed = [];
    for (const draft of drafts) {
      proposed.push(
        // oxlint-disable-next-line no-await-in-loop -- one proposal at a time
        await errorOf(async () => await propose(builder, id, draft))
      );
    }

    const proposalIssues = proposed.map((outcome) =>
      outcome.code === "kept" ? [] : outcome.details?.issues
    );

    expect({
      afterChecks,
      checked: checked.map(({ issues }) => issues),
      refused: checked.map(({ issues }) => issues.length > 0),
      kept: await numbersOf(id),
    }).toStrictEqual({
      afterChecks: { kept: [], connector: undefined, recorded: 0 },
      checked: proposalIssues,
      // All but the last, which proposing keeps.
      refused: drafts.map((_draft, index) => index < drafts.length - 1),
      kept: [1],
    });
  });

  it("checks a draft only for someone who builds, where client connectors run, recording neither refusal", async () => {
    const id = clientConnectorId();
    const code = clientCode(id);

    const refusals = [
      await refusalOf(async () => await check(someone("user"), id, code)),
      await refusalOf(
        async () =>
          await check(
            someone("builder"),
            id,
            code,
            connectWith({ RUNTIME_PROFILE: "workerd" })
          )
      ),
    ];

    expect({ refusals, recorded: await events() }).toStrictEqual({
      refusals: ["role.forbidden", "connection.client_connectors_unavailable"],
      recorded: [],
    });
  });

  it("shows a builder or an admin each version, newest first, with what it declares and was built from, its live one and its revision, never its code", async () => {
    const builder = someone("builder");
    const admin = someone("admin");
    const id = clientConnectorId();
    const first = clientCode(id);
    const second = clientCode(id, "Acme CRM, again");
    const one = await connect.proposeConnectorVersion({
      person: builder,
      id,
      code: first,
      compiler: "test",
      draftRevision: 4,
      sourceTreeSha256: "a".repeat(64),
    });
    await approve(admin, id, one);
    const two = await connect.proposeConnectorVersion({
      person: builder,
      id,
      code: second,
      compiler: "test",
      draftRevision: 5,
      sourceTreeSha256: "b".repeat(64),
    });
    // The same code again from a later draft: the version its first
    // proposal made, built from what that one said.
    await connect.proposeConnectorVersion({
      person: builder,
      id,
      code: second,
      compiler: "test",
      draftRevision: 6,
      sourceTreeSha256: "c".repeat(64),
    });
    const twoShown = {
      id: two.id,
      number: 2,
      status: "proposed",
      proposedBy: builder.userId,
      proposedAt: isoTime,
      approvedBy: null,
      approvedAt: null,
      codeSha256: two.codeSha256,
      draftRevision: 5,
      sourceTreeSha256: "b".repeat(64),
      manifest: declared(titled(id, "Acme CRM, again")),
    };
    const oneShown = (status: string) => ({
      id: one.id,
      number: 1,
      status,
      proposedBy: builder.userId,
      proposedAt: isoTime,
      approvedBy: admin.userId,
      approvedAt: isoTime,
      codeSha256: one.codeSha256,
      draftRevision: 4,
      sourceTreeSha256: "a".repeat(64),
      manifest: declared(titled(id)),
    });

    const shown = {
      builder: await read(builder, id),
      admin: await read(admin, id),
    };
    await withdraw(admin, id, 1);
    const withdrawn = await read(builder, id);

    expect({
      shown,
      withdrawn,
      member: await refusalOf(async () => await read(someone("user"), id)),
      none: await read(builder, clientConnectorId()),
    }).toStrictEqual({
      shown: {
        builder: {
          liveNumber: 1,
          revision: 1,
          versions: [twoShown, oneShown("approved")],
        },
        admin: {
          liveNumber: 1,
          revision: 1,
          versions: [twoShown, oneShown("approved")],
        },
      },
      // Who approved it last stays, once it is withdrawn.
      withdrawn: {
        liveNumber: null,
        revision: 2,
        versions: [twoShown, oneShown("withdrawn")],
      },
      member: "role.forbidden",
      none: { liveNumber: null, revision: 0, versions: [] },
    });
  });

  it("lists a client connector while it has a live version, as the company's own, connected with a key, its tools its live version's, its code near the limit or not; not one never approved, withdrawn, or where it doesn't run", async () => {
    const admin = someone("admin");
    const builder = someone("builder");
    const [waiting, live, withdrawnId, large] = [
      clientConnectorId(),
      clientConnectorId(),
      clientConnectorId(),
      clientConnectorId(),
    ];
    // Code just within what a version may hold: listing reads none of it.
    const largeCode = clientCode(large, "Acme CRM, large");
    await approve(
      admin,
      large,
      await propose(
        builder,
        large,
        `${largeCode}
// ${"a".repeat(connectorCodeMaxLength - new TextEncoder().encode(largeCode).byteLength - 4)}`
      )
    );
    await propose(builder, waiting);
    await approve(
      admin,
      live,
      await propose(builder, live, clientCode(live, "Acme CRM, listed"))
    );
    await approve(admin, withdrawnId, await propose(builder, withdrawnId));
    await withdraw(admin, withdrawnId, 1);
    const ours = new Set([waiting, live, withdrawnId, large]);
    /** The catalog's entries of this test's connectors, on `via`. */
    const listed = async (via = connect) => {
      const { entries } = await via.catalog();
      return entries.filter(({ id }) => ours.has(id));
    };

    expect({
      listed: await listed(),
      tools: await connect.catalogTools({ source: "native", id: live }),
      waitingTools: await errorOf(
        async () =>
          await connect.catalogTools({ source: "native", id: waiting })
      ),
      onPrem: await listed(connectWith({ RUNTIME_PROFILE: "workerd" })),
    }).toStrictEqual({
      listed: [
        {
          source: "native",
          id: large,
          companyBuilt: true,
          name: titled(large, "Acme CRM, large"),
          categories: [],
          group: catalogGroupOf([]),
          toolCount: 1,
          logo: null,
          description: null,
          auth: "key",
        },
        {
          source: "native",
          id: live,
          companyBuilt: true,
          name: titled(live, "Acme CRM, listed"),
          categories: [],
          group: catalogGroupOf([]),
          toolCount: 1,
          logo: null,
          description: null,
          auth: "key",
        },
      ],
      tools: [
        {
          name: "items.list",
          description: "Lists the items",
          inputs: [],
          readOnly: true,
        },
      ],
      waitingTools: { code: "connect.catalog_entry_not_found" },
      onPrem: [],
    });
  });

  it("refuses a title that is another catalogue entry's name or ID, in any case or spacing, checked and proposed alike, and keeps a connector's own title", async () => {
    const builder = someone("builder");
    const admin = someone("admin");
    const [listedId, posing, own] = [
      clientConnectorId(),
      clientConnectorId(),
      clientConnectorId(),
    ];
    await approve(
      admin,
      listedId,
      await propose(builder, listedId, exactlyTitled(listedId, "Acme Billing"))
    );
    const { entries } = await connect.catalog();
    const app = entries.find(
      (entry) => entry.source === "native" && entry.companyBuilt !== true
    );
    if (app === undefined) {
      throw new Error("Expected an app of the release in the catalogue");
    }
    const titles = [
      app.name.toUpperCase(),
      ` ${app.id} `,
      "  acme BILLING ",
      listedId,
    ];

    const checked = [];
    const proposed = [];
    for (const title of titles) {
      const code = exactlyTitled(posing, title);
      // oxlint-disable-next-line no-await-in-loop -- one draft at a time
      const { issues: found } = await check(builder, posing, code);
      checked.push(found);
      proposed.push(
        // oxlint-disable-next-line no-await-in-loop -- one proposal at a time
        await errorOf(async () => await propose(builder, posing, code))
      );
    }
    // Its own title, proposed again, and a title of its own.
    const again = await propose(
      builder,
      listedId,
      exactlyTitled(listedId, "Acme Billing ")
    );

    const ownTitle = await check(builder, own, clientCode(own, "Acme Ledger"));
    const issue =
      "manifest.title: Another app in the catalogue already has this name. Give the connector a name of its own.";
    expect({
      checked,
      proposed,
      kept: await numbersOf(posing),
      again: again.number,
      own: ownTitle.issues,
    }).toStrictEqual({
      checked: titles.map(() => [issue]),
      proposed: titles.map(() => ({
        code: "connection.invalid",
        details: { issues: [issue] },
      })),
      kept: [],
      again: 2,
      own: [],
    });
  });

  it("shows a version whose kept provenance or manifest this release no longer reads as unknown, beside the versions it reads", async () => {
    const builder = someone("builder");
    const id = clientConnectorId();
    const one = await propose(builder, id);
    // Written as an older release might have, which proposing never does
    // now: what it was built from, and what it declares, in another shape.
    const unread = `${id}+${"f".repeat(16)}`;
    await env.DB.prepare(
      "INSERT INTO connector_versions (id, connector, code, manifest, provenance, number, status, code_sha256, created_by, created_at) VALUES (?, ?, 'export default {}', '{\"title\":7}', '{\"from\":\"client\"}', 2, 'proposed', ?, ?, 0)"
    )
      .bind(unread, id, "f".repeat(64), builder.userId)
      .run();

    const { versions } = await read(builder, id);

    expect(
      versions.map(({ number, draftRevision, sourceTreeSha256, manifest }) => ({
        number,
        draftRevision,
        sourceTreeSha256,
        manifest,
      }))
    ).toStrictEqual([
      {
        number: 2,
        draftRevision: null,
        sourceTreeSha256: null,
        manifest: null,
      },
      {
        number: one.number,
        draftRevision: builtFrom.draftRevision,
        sourceTreeSha256: builtFrom.sourceTreeSha256,
        manifest: declared(titled(id)),
      },
    ]);
  });
});
