/**
 * Connections in connect's registry for core's tests, each to a fake
 * company app's server of its own (test/mail-server.ts), which serves
 * mail tools unless a test gives it others: a connector added by its URL
 * (`appConnection`), or a Composio toolkit's (`mailConnection`), which
 * only Composio's own tests use. Its admin allowed `mail.send`, a side
 * effect, and may allow `mail.search` too.
 */
import { compilerVersion } from "@grasp-os/compiler";
import { mcpConnectorSource } from "@grasp-os/compiler/connector-source";
import { classByRules, mcpServerKey } from "@grasp-os/runtime/connector";
import type { ToolChoice } from "@grasp-os/shared/connect";
import type { Json } from "@grasp-os/shared/json";
import type { Identity } from "@grasp-os/shared/rpc";
import { env } from "cloudflare:workers";
import { onTestFinished } from "vite-plus/test";
import { z } from "zod";

import { nativeToolClasses } from "../src/native-tool-classes.gen.ts";
import { completeOwedErasures, eraseBrainReads } from "../src/shared-reads.ts";
import {
  appServerKeyHeader,
  appServerUrl,
  mailControlUrl,
  mailServerUrl,
  mailTools,
} from "./mail-server.ts";
import type { MailAnswer, ToolkitServer } from "./mail-server.ts";
import { connectDb, testBinding } from "./test-env.ts";

const isFetcher = (value: unknown): value is Fetcher =>
  typeof value === "object" && value !== null && "fetch" in value;

/** The outside systems connect reaches (test/connect-providers.ts). */
const providers = (): Fetcher => {
  const fetcher = testBinding("CONNECT_PROVIDERS");
  if (!isFetcher(fetcher)) {
    throw new TypeError("Expected the providers Worker as CONNECT_PROVIDERS");
  }
  return fetcher;
};

const mailServerStateSchema = z.object({
  calls: z.number(),
  sent: z.array(z.object({ to: z.string(), subject: z.string() })),
});

/** `mail.send`, and `mail.search` marked as a read, as an admin allows them. */
export const mailWithSearch = [
  "mail.send",
  { name: "mail.search", read: true },
];

/**
 * The mail tools by the names an App's connector resource declares,
 * `MAIL_SEND`, and `MAIL_SEARCH` marked as a read, beside `mail.send` and
 * `mail.search` for the workflows' own calls.
 */
export const mailForApps = [
  ...mailWithSearch,
  "MAIL_SEND",
  { name: "MAIL_SEARCH", read: true },
];

/**
 * A company that lets the chat's agent work in the mail app `connectionId`
 * (GRA-725): an admin pointed it at the app for everyone, and turned on
 * changing the company's things and reaching others. The classes' defaults
 * are tested in tool-classes.test.ts and app-pointers.test.ts.
 */
export const agentMayUse = async (connectionId: string): Promise<void> => {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT OR REPLACE INTO app_pointers (connection_id, resources, who, teams, changed_by, changed_at) VALUES (?, '[]', 'everyone', '[]', 'test-admin', ?)"
    ).bind(connectionId, now),
    ...["change-company", "reach-others"].map((toolClass) =>
      env.DB.prepare(
        "INSERT OR REPLACE INTO tool_class_settings (tool_class, who, teams, changed_by, changed_at) VALUES (?, 'everyone', '[]', 'test-admin', ?)"
      ).bind(toolClass, now)
    ),
  ]);
};

/**
 * Stores `choices` for the tools of connection `connectionId` in connect's
 * registry, as its admin or owner would on its page (GRA-2383): what each
 * may do in chats.
 */
export const toolsChosen = async (
  connectionId: string,
  choices: Readonly<Record<string, ToolChoice>>
): Promise<void> => {
  const now = Date.now();
  const statements = Object.entries(choices).map(([tool, choice]) =>
    connectDb()
      .prepare(
        "INSERT OR REPLACE INTO connection_tool_choices (connection_id, tool, choice, chosen_by, chosen_at) VALUES (?, ?, ?, 'test-admin', ?)"
      )
      .bind(connectionId, tool, choice, now)
  );
  if (statements.length > 0) {
    await connectDb().batch(statements);
  }
};

/** Read for a tool of `toolClass` that only reads, Write otherwise. */
const asItIs = (toolClass: string): ToolChoice =>
  toolClass.startsWith("read-") ? "read" : "write";

/**
 * Every tool of a native suite's connection allowed in chats as what it
 * is (`asItIs`), by its class in this release.
 */
export const suiteToolsChosen = async (
  connectionId: string,
  provider: string
): Promise<void> => {
  const classes = Object.hasOwn(nativeToolClasses, provider)
    ? (nativeToolClasses[provider] ?? {})
    : {};
  await toolsChosen(
    connectionId,
    Object.fromEntries(
      Object.entries(classes).flatMap(([tool, toolClass]) =>
        toolClass === "never" ? [] : [[tool, asItIs(toolClass)]]
      )
    )
  );
};

/**
 * A shared Microsoft 365 connection in connect's registry, as connect's
 * native connector serves it, which the chat's agent may use
 * (`agentMayUse`), each tool as what it is (`suiteToolsChosen`): its
 * tools are described by the connector's manifest.
 */
export const nativeMailConnection = async (): Promise<{ id: string }> => {
  const id = `connection-${crypto.randomUUID()}`;
  const now = Date.now();
  await connectDb()
    .prepare(
      "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, created_at, updated_at) VALUES (?, 'microsoft', 'shared', NULL, 'active', 'native', 'microsoft-365', ?, ?)"
    )
    .bind(id, now, now)
    .run();
  await agentMayUse(id);
  await suiteToolsChosen(id, "microsoft");
  return { id };
};

/**
 * A connection to a connector made from an MCP server's URL, in connect's
 * registry, shared unless `owner` is given, whose server listed `tools`
 * (each with its description and input) a moment ago, in MCP 2026-07-28,
 * so connect reads its kept list, which the chat's agent may use
 * (`agentMayUse`).
 */
export const connectorConnection = async (
  tools: readonly { name: string; description: string; inputSchema: Json }[],
  owner?: string
): Promise<{ id: string }> => {
  const id = `connection-${crypto.randomUUID()}`;
  const now = Date.now();
  const hour = 60 * 60 * 1000;
  await connectDb().batch([
    connectDb()
      .prepare(
        "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, tool_list_read_at, tool_list_fresh_until, tool_list_protocol_version, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', 'connector', 'https://mcp.tracker.test/mcp', ?, ?, '2026-07-28', ?, ?)"
      )
      .bind(
        id,
        `connector-${crypto.randomUUID()}`,
        owner === undefined ? "shared" : "personal",
        owner ?? null,
        now,
        now + hour,
        now,
        now
      ),
    ...tools.map(({ name, description, inputSchema }) =>
      connectDb()
        .prepare(
          "INSERT INTO connection_tools (connection_id, name, description, input_schema, output_schema, annotations) VALUES (?, ?, ?, ?, NULL, '{}')"
        )
        .bind(id, name, description, JSON.stringify(inputSchema))
    ),
  ]);
  await agentMayUse(id);
  await toolsChosen(
    id,
    Object.fromEntries(
      tools.flatMap((tool) => {
        const toolClass = classByRules(
          {
            name: tool.name,
            inputSchema: tool.inputSchema,
            annotations: {},
          },
          owner === undefined ? "shared" : "personal"
        );
        return toolClass === "never" ? [] : [[tool.name, asItIs(toolClass)]];
      })
    )
  );
  return { id };
};

/**
 * How a test drives the fake server `name` and reads what it did;
 * `listChanged` runs once it lists other tools, `unlisted` once it can't
 * be reached.
 */
const serverControls = (
  name: string,
  {
    listChanged,
    unlisted,
  }: {
    listChanged?: () => Promise<void>;
    unlisted?: () => Promise<void>;
  } = {}
) => ({
  /** Whether the server holds a `slow` call now. */
  holding: async () => {
    const response = await providers().fetch(mailControlUrl(name));
    return z.object({ holding: z.boolean() }).parse(await response.json())
      .holding;
  },
  /** Lets a held `slow` call go through. */
  release: async () => {
    await providers().fetch(mailControlUrl(name), {
      method: "POST",
      body: JSON.stringify({ release: true }),
    });
  },
  /** What the mail server did: calls that reached `mail.send`, mail sent. */
  did: async () => {
    const response = await providers().fetch(mailControlUrl(name));
    return mailServerStateSchema.parse(await response.json());
  },
  /** Lists `tools` (MCP tool definitions) from now on. */
  serves: async (listed: unknown[]) => {
    await providers().fetch(mailControlUrl(name), {
      method: "POST",
      body: JSON.stringify({ list: listed }),
    });
    await listChanged?.();
  },
  /** Makes the server unavailable to every call from now on. */
  unavailable: async () => {
    await providers().fetch(mailControlUrl(name), {
      method: "POST",
      body: JSON.stringify({
        plan: Array.from({ length: 1000 }, () => "unavailable"),
      }),
    });
    await unlisted?.();
  },
  /** Lists and answers as `server` says from now on. */
  serve: async (server: ToolkitServer) => {
    await providers().fetch(mailControlUrl(name), {
      method: "POST",
      body: JSON.stringify(server),
    });
    if (server.list !== undefined) {
      await listChanged?.();
    }
  },
  /** Answers each tool with its MCP tool result from now on, these alone. */
  answers: async (results: Record<string, unknown>) => {
    await providers().fetch(mailControlUrl(name), {
      method: "POST",
      body: JSON.stringify({ answers: results }),
    });
  },
  /** Answers `tool` with `result` (an MCP tool result) from now on. */
  answer: async (tool: string, result: unknown) => {
    await providers().fetch(mailControlUrl(name), {
      method: "POST",
      body: JSON.stringify({ answers: { [tool]: result } }),
    });
  },
  /** The calls that reached a tool `answers` set, in order. */
  ran: async () => {
    const response = await providers().fetch(mailControlUrl(name));
    return z
      .object({
        ran: z.array(z.object({ tool: z.string(), arguments: z.unknown() })),
      })
      .parse(await response.json()).ran;
  },
  /** The queries `mail.search` ran for, in order. */
  searched: async () => {
    const response = await providers().fetch(mailControlUrl(name));
    return z
      .object({ searched: z.array(z.string()) })
      .parse(await response.json()).searched;
  },
});

/**
 * What the Brain kept of reads through the shared connection
 * `connectionId` erased once the test ends, as an admin's "Erase what the
 * Brain kept" does (`by`, an admin's identity), the erasure stepped to its
 * end: what one test read through a company-wide mailbox is read by no
 * later test.
 */
export const keptReadsErasedAtEnd = (
  connectionId: string,
  by: Identity
): void => {
  onTestFinished(async () => {
    await eraseBrainReads(env, by, connectionId);
    await completeOwedErasures(env);
  });
};

/**
 * A mail connection in connect's registry, shared unless `owner` is
 * given, as a Composio toolkit's, for Composio's own tests: allowing
 * `tools`, to a mail server of its own that answers its next calls as
 * `plan` says (then sends mail), and tells what it did. The chat's agent
 * may use it (`agentMayUse`). A shared one is for nobody, as one no admin
 * chose an audience for (connection-audiences.ts), unless `audience` is
 * everyone in the company or one team. Goes with Composio; every other
 * test uses `appConnection`.
 */
export const mailConnection = async (
  plan: MailAnswer[] = [],
  tools: unknown[] = ["mail.send"],
  {
    provider = "mail",
    owner,
    audience = "nobody",
  }: {
    /** Its toolkit, whose read-only tools test/composio-api.ts lists. */
    provider?: string;
    /** The person whose own connection it is: none for a shared one. */
    owner?: string;
    /** A shared one's audience: nobody until a test chooses, everyone, or a team. */
    audience?: "everyone" | "nobody" | { teamId: string };
  } = {}
) => {
  const name = `mail-${crypto.randomUUID()}`;
  const id = `connection-${name}`;
  const now = Date.now();
  await connectDb()
    .prepare(
      "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, composio_session_id, tools, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', 'composio', ?, ?, ?, ?, ?)"
    )
    .bind(
      id,
      provider,
      owner === undefined ? "shared" : "personal",
      owner ?? null,
      mailServerUrl(name),
      name,
      JSON.stringify(tools),
      now,
      now
    )
    .run();
  await agentMayUse(id);
  if (owner === undefined && audience !== "nobody") {
    await env.DB.prepare(
      "INSERT INTO connection_brain_audiences (connection_id, team_id, changed_by, changed_at) VALUES (?, ?, 'test-admin', ?)"
    )
      .bind(id, audience === "everyone" ? null : audience.teamId, now)
      .run();
  }
  await providers().fetch(mailControlUrl(name), {
    method: "POST",
    body: JSON.stringify({ plan }),
  });
  return { id, ...serverControls(name) };
};

/** A listed tool's hints, as the rules read them. */
const hintsSchema = z.object({
  readOnlyHint: z.boolean().optional(),
  destructiveHint: z.boolean().optional(),
});

/** Who connects a test's app: its owner, or an admin for a shared one. */
const connectingPerson = (owner: string | undefined) => ({
  userId: owner ?? "test-admin",
  role: owner === undefined ? ("admin" as const) : ("user" as const),
  staff: false,
  email: `${owner ?? "test-admin"}@acme.test`,
  accounts: [],
});

/**
 * Adds the fake server `name` as a connector made from its URL, as connect
 * keeps one an admin added under the name `title`, signing in with a key
 * in a header: its version, the manifest the platform generates for it,
 * and its row, as connect's `addConnector` writes them once core built
 * it. Its ID.
 */
const addedConnector = async (name: string, title: string): Promise<string> => {
  const id = `mcp_${crypto.randomUUID().replaceAll("-", "")}`;
  const url = appServerUrl(name);
  const mcp = { url, registration: { header: appServerKeyHeader } };
  const version = `${id}+${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const now = Date.now();
  await connectDb().batch([
    connectDb()
      .prepare(
        "INSERT INTO connector_versions (id, connector, source, code, manifest, provenance, created_by, created_at) VALUES (?, ?, ?, 'export default {}', ?, ?, 'test-admin', ?)"
      )
      .bind(
        version,
        id,
        mcpConnectorSource({ name: id, title, mcp }),
        JSON.stringify({
          name: id,
          title,
          provider: id,
          mcp,
          scopes: [],
          hosts: [],
          credentialHosts: [],
          actions: {},
        }),
        JSON.stringify({
          generatedBy: "platform",
          from: "url",
          compiler: compilerVersion,
        }),
        now
      ),
    connectDb()
      .prepare(
        "INSERT INTO connectors (id, url, server, version, auth, header, created_by, created_at) VALUES (?, ?, ?, ?, 'header', ?, 'test-admin', ?)"
      )
      .bind(
        id,
        url,
        mcpServerKey(url),
        version,
        appServerKeyHeader.toLowerCase(),
        now
      ),
  ]);
  return id;
};

/** Lets the tool list connect kept of connection `id` run out. */
const listRunsOut = async (id: string): Promise<void> => {
  await connectDb()
    .prepare("UPDATE connections SET tool_list_fresh_until = NULL WHERE id = ?")
    .bind(id)
    .run();
};

/**
 * A connection to a company app's server of its own, which an admin added
 * as a connector by its URL under the name `name` and connected with a key
 * (shared unless `owner` is given, whose own it is then), allowing in chats
 * `tools` as an admin chooses each on its page (GRA-2383): one marked
 * `read` as Read, any other as what the rules make of it (Write for a
 * change). The server answers its next calls as `plan` says (then sends
 * mail) and tells what it did. The chat's agent may use it (`agentMayUse`).
 * A shared one is for nobody, as one no admin chose an audience for
 * (connection-audiences.ts), unless `audience` is everyone in the company
 * or one team.
 */
export const appConnection = async (
  plan: MailAnswer[] = [],
  tools: readonly (
    | string
    | { name: string; read: boolean; inputSchema?: Record<string, unknown> }
  )[] = ["mail.send"],
  {
    name: title = "mail",
    owner,
    audience = "nobody",
  }: {
    /** The name the admin added its server under. */
    name?: string;
    /** The person whose own connection it is: none for a shared one. */
    owner?: string;
    /** A shared one's audience: nobody until a test chooses, everyone, or a team. */
    audience?: "everyone" | "nobody" | { teamId: string };
  } = {}
) => {
  const name = `app-${crypto.randomUUID()}`;
  const scope = owner === undefined ? "shared" : "personal";
  const connector = await addedConnector(name, title);
  // It lists only the mail tools it allows, as Composio listed only the
  // tools an admin allowed, and each one a test gives with its schema: any
  // other is no action of it.
  const allowed = new Set(
    tools.map((tool) => (typeof tool === "string" ? tool : tool.name))
  );
  await providers().fetch(mailControlUrl(name), {
    method: "POST",
    body: JSON.stringify({
      list: [
        ...mailTools.filter((tool) => allowed.has(tool.name)),
        ...tools.flatMap((tool) =>
          typeof tool === "string" || tool.inputSchema === undefined
            ? []
            : [{ name: tool.name, inputSchema: tool.inputSchema }]
        ),
      ],
    }),
  });
  // Connecting reads its tools with the key, before the server answers
  // as planned.
  const { connectionId: id } = await env.CONNECT.connectWithKey({
    person: connectingPerson(owner),
    provider: connector,
    scope,
    key: `key-${name}`,
  });
  /**
   * Chooses `tools` as an admin does on the connection's page, each by
   * its class in the list connect kept; any it doesn't list yet, which a
   * test serves later, by its name alone, unless `listedOnly`.
   */
  const choose = async (listedOnly: boolean): Promise<void> => {
    const { results: listed } = await connectDb()
      .prepare(
        "SELECT name, input_schema, annotations FROM connection_tools WHERE connection_id = ?"
      )
      .bind(id)
      .all<{ name: string; input_schema: string; annotations: string }>();
    await toolsChosen(
      id,
      Object.fromEntries(
        tools.flatMap((tool): [string, ToolChoice][] => {
          const toolName = typeof tool === "string" ? tool : tool.name;
          const row = listed.find((each) => each.name === toolName);
          if (row === undefined && listedOnly) {
            return [];
          }
          if (typeof tool !== "string") {
            return [[tool.name, tool.read ? "read" : "write"]];
          }
          const toolClass = classByRules(
            {
              name: tool,
              inputSchema:
                row === undefined
                  ? { type: "object" }
                  : z.json().parse(JSON.parse(row.input_schema)),
              annotations:
                row === undefined
                  ? {}
                  : hintsSchema.parse(JSON.parse(row.annotations)),
            },
            scope
          );
          return toolClass === "never" ? [] : [[tool, asItIs(toolClass)]];
        })
      )
    );
  };
  await choose(false);
  await agentMayUse(id);
  if (owner === undefined && audience !== "nobody") {
    await env.DB.prepare(
      "INSERT INTO connection_brain_audiences (connection_id, team_id, changed_by, changed_at) VALUES (?, ?, 'test-admin', ?)"
    )
      .bind(id, audience === "everyone" ? null : audience.teamId, Date.now())
      .run();
  }
  await providers().fetch(mailControlUrl(name), {
    method: "POST",
    body: JSON.stringify({ plan }),
  });
  return {
    id,
    connector,
    ...serverControls(name, {
      // Connect reads the server's list again now, through its own path,
      // as it does once the list it kept runs out, which clears the choices
      // of tools new to it; the admin chooses those once it lists them.
      listChanged: async () => {
        await listRunsOut(id);
        await env.CONNECT.connectorToolClasses(id);
        await choose(true);
      },
      // Connect reads the server's list again at its next need.
      unlisted: async () => {
        await listRunsOut(id);
      },
    }),
  };
};
