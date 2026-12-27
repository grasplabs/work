import type {
  ConnectorContract,
  ConnectorContractRequest,
} from "@grasp-os/shared/connector-contracts";
import type { FunctionResult } from "@grasp-os/shared/functions";
import type { Json } from "@grasp-os/shared/json";
import type { Identity } from "@grasp-os/shared/rpc";
import { env } from "cloudflare:workers";
import { z } from "zod";

import { callAppFunction } from "../src/apps/functions/functions.ts";
import { loadRelease } from "../src/apps/versions/releases.ts";
import { testApp, withFiles } from "./app-definitions.ts";
import type { TestApp, TestSource } from "./app-definitions.ts";
import { commitApp } from "./apps.ts";
import { chooseAudience } from "./brain-audiences.ts";
import {
  consentCode,
  graphSentUrl,
  graphThrottleUrl,
  recordedControlUrl,
} from "./connect-providers.ts";
import { createIdp } from "./fake-idp.ts";
import { inboxHeld } from "./held-in-connect.ts";
import { makeLive } from "./live-version.ts";
import { acmeTenant } from "./sign-in-config.ts";
import { routed, signedInApi } from "./sign-in.ts";
import { testBinding } from "./test-env.ts";

// What resource-connectors*.test.ts share: the IdP, the Mailer and
// Contacts Apps, and the connections they bind. Each file has the IdP
// answer for its own tests (`mockIdpWith`).

export const idp = createIdp();

/** A permission to call `actions` of `contract` through a connection, as `alias`. */
export const connectionTo = (
  alias: string,
  contract = "microsoft-365.users.messages@1",
  actions = `["create", "list"]`
): string =>
  `binding.connector("${alias}", { contract: "${contract}", actions: ${actions} })`;

/** The Mailer's definition, holding `permissions`. */
export const mailerDefinition = (bindings: readonly string[]): TestApp =>
  testApp({
    tables: {
      notes: {
        fields: { title: "v.string()" },
        access: { read: "owner", write: "owner" },
      },
    },
    bindings,
  });

/** An App whose actions draft and list mail through Microsoft 365. */
export const mailFiles = (
  contract = "microsoft-365.users.messages@1",
  actions = `["create", "list"]`
): TestApp =>
  withFiles(mailerDefinition([connectionTo("mail", contract, actions)]), {
    "server/mail.ts": `import { v } from "@grasp-os/sdk/app";
import { action } from "@server/_generated/server";
import { bindings } from "../grasp.config.ts";

export const mail = bindings.mail;

export const draft = action({
  args: { to: v.string().email(), subject: v.string().min(1) },
  returns: v.object({ drafted: v.boolean() }),
  handler: async (ctx, args) => {
    const created = await ctx.connections.mail.create({
      mailbox: "team@acme.test",
      subject: args.subject,
      body: { content: "Hello." },
      toRecipients: [{ emailAddress: { address: args.to } }],
    });
    if (typeof created !== "object" || created === null || Array.isArray(created)) {
      return { drafted: false };
    }
    return { drafted: typeof created.id === "string" };
  },
});

export const inbox = action({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const listed = await ctx.connections.mail.list({ mailbox: "team@acme.test" });
    return typeof listed === "object" && listed !== null && !Array.isArray(listed) && Array.isArray(listed.items)
      ? listed.items.length
      : -1;
  },
});

/** Drafts a subject of its own each time: one call key, another payload. */
export const draftFresh = action({
  args: {},
  returns: v.boolean(),
  handler: async (ctx) => {
    await ctx.connections.mail.create({
      mailbox: "team@acme.test",
      subject: crypto.randomUUID(),
      body: { content: "Hello." },
      toRecipients: [{ emailAddress: { address: "ada@acme.test" } }],
    });
    return true;
  },
});

/** Every name App code can reach of its connector client and globals. */
export const probe = action({
  args: {},
  returns: v.string(),
  handler: async (ctx) => {
    const client = ctx.connections.mail;
    const listed = await client.list({ mailbox: "team@acme.test" });
    const prototype = Object.getPrototypeOf(client) ?? {};
    return [
      ...Object.getOwnPropertyNames(globalThis),
      ...Object.getOwnPropertyNames(client),
      ...Object.getOwnPropertyNames(prototype),
      JSON.stringify(listed),
      JSON.stringify(client),
      String(client.list),
    ].join(",");
  },
});

/** Drafts without what the contract requires. */
export const careless = action({
  args: {},
  returns: v.string(),
  handler: async (ctx) => {
    // What its contract requires left out, past the types on purpose.
    await ctx.connections.mail.create({ mailbox: "team@acme.test" } as never);
    return "drafted";
  },
});
`,
  });

/**
 * An App declaring a mail connector of a contract no connector generates:
 * the config its definition generates doesn't type-check, as the types
 * know every contract, so no version of it runs to be bound.
 */
export const unknownContractFiles = (): TestApp =>
  mailerDefinition([connectionTo("mail", "grasp.mail@1")]);

/** The Mailer, with a second alias of the same contract: its archive. */
export const archiveFiles = (): TestApp =>
  testApp(
    {
      tables: {
        notes: {
          fields: { title: "v.string()" },
          access: { read: "owner", write: "owner" },
        },
      },
      bindings: [connectionTo("mail"), connectionTo("archive")],
    },
    {
      ...mailFiles().files,
      "server/archive.ts": `import { v } from "@grasp-os/sdk/app";
import { action } from "@server/_generated/server";
import { bindings } from "../grasp.config.ts";

export const archive = bindings.archive;

export const archived = action({
  args: {},
  returns: v.boolean(),
  handler: async (ctx) => {
    await ctx.connections.archive.list({ mailbox: "team@acme.test" });
    return true;
  },
});
`,
    }
  );

/** The Mailer, declaring its mail resource still, with no action that uses it. */
/** The Mailer's files once it no longer declares its mail connection. */
export const undeclaredMailFiles = (): TestApp =>
  testApp(
    {},
    {
      "server/mail.ts": `import { v } from "@grasp-os/sdk/app";
import { query } from "@server/_generated/server";

export const ping = query({ args: {}, returns: v.string(), handler: () => "pong" });
`,
    }
  );

export type Person = Awaited<ReturnType<typeof signedInApi>>;

/** A shared Microsoft 365 account, connected by `admin`: its ID. */
export const connectShared = async (admin: Person): Promise<string> => {
  const { url } = await admin.api.connections.start({
    provider: "microsoft",
    scope: "shared",
  });
  const authorization = new URL(url);
  const query = new URLSearchParams({
    code: consentCode(authorization, acmeTenant, `team-${crypto.randomUUID()}`),
    state: authorization.searchParams.get("state") ?? "",
  });
  await routed(`/api/connections/callback?${query.toString()}`, {
    headers: { cookie: admin.session },
  });
  const listed = await admin.api.connections.list();
  const shared = listed.find((connection) => connection.scope === "shared");
  if (shared === undefined) {
    throw new Error("Expected the shared connection");
  }
  await chooseAudience(admin.api, shared.id, { kind: "everyone" });
  return shared.id;
};

export const isFetcher = (value: unknown): value is Fetcher =>
  typeof value === "object" && value !== null && "fetch" in value;

/** What Graph sent, in order. */
export const graphSent = async (): Promise<unknown[]> => {
  const providers = testBinding("CONNECT_PROVIDERS");
  if (!isFetcher(providers)) {
    throw new TypeError("Expected the providers Worker as CONNECT_PROVIDERS");
  }
  const response = await providers.fetch(graphSentUrl);
  return z.array(z.unknown()).parse(await response.json());
};

/**
 * The requests to `path` that the vendors answering from their recordings
 * got with `credential` in header `name`, in order: each one's query, and
 * the headers that carry a credential.
 */
export const recordedRequests = async (
  path: string,
  name: string,
  credential: string
): Promise<
  { query: Record<string, string>; credentials: Record<string, string> }[]
> => {
  const providers = testBinding("CONNECT_PROVIDERS");
  if (!isFetcher(providers)) {
    throw new TypeError("Expected the providers Worker as CONNECT_PROVIDERS");
  }
  const response = await providers.fetch(recordedControlUrl);
  return z
    .array(
      z.object({ url: z.string(), headers: z.record(z.string(), z.string()) })
    )
    .parse(await response.json())
    .map(({ url, headers }) => ({ url: new URL(url), headers }))
    .filter(
      ({ url, headers }) =>
        url.pathname === path && headers[name] === credential
    )
    .map(({ url, headers }) => ({
      query: Object.fromEntries(url.searchParams),
      credentials: Object.fromEntries(
        Object.entries(headers).filter(([header]) =>
          /auth|key|token|cookie/u.test(header)
        )
      ),
    }));
};

/** Has Graph rate limit `mailbox`'s next `requests`, asking a wait. */
export const throttleGraph = async (
  mailbox: string,
  requests: number,
  retryAfter: number
): Promise<void> => {
  const providers = testBinding("CONNECT_PROVIDERS");
  if (!isFetcher(providers)) {
    throw new TypeError("Expected the providers Worker as CONNECT_PROVIDERS");
  }
  await providers.fetch(graphThrottleUrl, {
    method: "POST",
    body: JSON.stringify({ mailbox, requests, retryAfter }),
  });
};

/** How many messages Graph sent or drafted with `subject` (each test's own). */
export const sentCount = async (subject: string): Promise<number> => {
  const sent = await graphSent();
  return sent.filter(
    (message) =>
      typeof message === "object" &&
      message !== null &&
      Reflect.get(message, "subject") === subject
  ).length;
};

/**
 * The Mailer App, made by a builder, current, with a permission on a
 * shared Microsoft 365 connection to `tools` an admin granted, and the
 * mail resource, declared with `contract`, bound to it.
 */
export const mailerApp = async (
  options: {
    tools?: string[];
    contract?: string;
    bind?: boolean;
    files?: TestSource;
  } = {}
) => {
  const admin = await signedInApi(idp, "admin");
  const builder = await signedInApi(idp, "builder");
  const created = await builder.api.apps.create({ name: "Mailer" });
  const contract = options.contract ?? "microsoft-365.users.messages@1";
  await commitApp(
    builder.api,
    created.id,
    options.files ?? mailFiles(contract)
  );
  await makeLive(env, await builder.api.whoami(), created.id, 1);
  const connectionId = await connectShared(admin);
  const requested = await builder.api.permissions.request({
    subject: { type: "app", appId: created.id },
    object: { type: "connection", connectionId },
    actions: options.tools ?? ["users.messages.create", "users.messages.list"],
    binding: "MAIL",
  });
  // Granting it approves the version the admin reviewed.
  await admin.api.permissions.grant(requested.id, { version: 1 });
  const subject = { type: "app", id: created.id } as const;
  const approval = {
    alias: "mail",
    target: {
      kind: "connector" as const,
      permissionId: requested.id,
      contract,
    },
    reviewed: { version: 1 },
  };
  const binding =
    options.bind === false
      ? undefined
      : await admin.api.bindingApprovals.approve(subject, approval);
  const release = await loadRelease(env, created.id, 1);
  const by: Identity = await builder.api.whoami();
  return {
    admin,
    builder,
    by,
    release,
    binding,
    subject,
    approval,
    permission: requested.id,
    connectionId,
  };
};

export type Mailer = Awaited<ReturnType<typeof mailerApp>>;

/** Calls `path` of the Mailer as its builder, under the call key `key`. */
export const call = async (
  { by, release }: Pick<Mailer, "by" | "release">,
  path: string,
  input: unknown,
  key?: string,
  callEnv: Env = env
): Promise<FunctionResult> => {
  const fn = release.app.functions[path];
  const answered = await callAppFunction(
    callEnv,
    by,
    release.manifest.resourceId,
    JSON.stringify({
      reference: { name: path, kind: fn?.kind ?? "action" },
      args: input,
      ...(key === undefined ? {} : { idempotencyKey: key }),
    }),
    "workflow"
  );
  return answered.result;
};

export const outcomeOf = (result: FunctionResult): Json =>
  result.ok ? result.value : { failed: result.error.code };

/** The Mailer's bindings that wait, with what its admin is offered for each. */
export const offersOf = async ({ admin, subject }: Mailer) => {
  const pending = await admin.api.bindingApprovals.pendingOf(subject);
  return pending.flatMap(({ bindings }) =>
    bindings.map(({ alias, offered }) => ({ alias, offered }))
  );
};

/** The error code `work` fails with, or "ok". */
export const failure = async (
  work: () => Promise<unknown>
): Promise<string> => {
  try {
    await work();
  } catch (error) {
    return error instanceof Error ? String(Reflect.get(error, "code")) : "?";
  }
  return "ok";
};

/** Confirms every held action waiting for the Mailer's builder. */
export const confirmAll = async ({
  builder,
}: Pick<Mailer, "builder">): Promise<void> => {
  for (const held of await inboxHeld({ api: builder.api })) {
    // oxlint-disable-next-line no-await-in-loop -- one at a time
    await builder.api.pendingActions.confirm(held.id, held.inputHash);
  }
};

/**
 * Core's env with connect serving its generated contracts changed by
 * `change`, everything else connect does as it is: what a release of a
 * connector that reshaped its actions would serve, which the tests'
 * bundled connectors can't be made to do while they run.
 */
export const servingEnv = (
  change: (contract: ConnectorContract) => ConnectorContract
): Env => {
  const connect = env.CONNECT;
  const reshaped = async (request: ConnectorContractRequest) =>
    change(await connect.connectorContract(request));
  const changed = new Proxy(connect, {
    get: (target, key): unknown => {
      if (key === "connectorContract") {
        return reshaped;
      }
      const value: unknown = Reflect.get(target, key);
      return value;
    },
  });
  return { ...env, CONNECT: changed };
};

/** Core's env as it is, counting how often core asks connect for a contract. */
export const askCountingEnv = () => {
  let asks = 0;
  const counting = servingEnv((contract) => {
    asks += 1;
    return contract;
  });
  return { env: counting, asks: () => asks };
};

/** `contract` with `action`'s output schema replaced by `output`. */
export const withOutput =
  (action: string, output: unknown) =>
  (contract: ConnectorContract): ConnectorContract => {
    const served = contract.actions[action];
    return served === undefined
      ? contract
      : {
          ...contract,
          actions: {
            ...contract.actions,
            [action]: { ...served, output: JSON.stringify(output) },
          },
        };
  };

/** A stricter `list` answer than the connector's: at least one message. */
export const someMessages = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: { type: "object", properties: {}, additionalProperties: false },
      minItems: 1,
    },
    next: { type: ["string", "null"] },
  },
  required: ["items", "next"],
  additionalProperties: false,
};

/** The draft held for the Mailer's builder, as their list shows it. */
export const heldDraft = async ({ builder }: Mailer) => {
  const [held] = await inboxHeld(builder);
  if (held === undefined) {
    throw new Error("Expected a held action");
  }
  return held;
};
