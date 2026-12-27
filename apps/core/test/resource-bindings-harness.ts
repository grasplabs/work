import type { AuditEvent } from "@grasp-os/shared/audit";
import type { AppBindingsReview } from "@grasp-os/shared/binding-approvals";
import type { FunctionResult } from "@grasp-os/shared/functions";
import { chatIdSchema } from "@grasp-os/shared/ids";
import type { Json } from "@grasp-os/shared/json";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { appFor } from "../src/apps/apps.ts";
import { callAppFunction } from "../src/apps/functions/functions.ts";
import type { Release } from "../src/apps/versions/releases.ts";
import { approveBinding } from "../src/bindings/approvals.ts";
import {
  bindingApprovals,
  permissions as permissionRows,
} from "../src/db/core/schema.ts";
import {
  grantPermission,
  requestPermission,
} from "../src/permissions/permissions.ts";
import { personalWorkspaceId } from "../src/platform/personal-workspace.ts";
import { testApp } from "./app-definitions.ts";
import type { AppSpec, TestApp, TestSource } from "./app-definitions.ts";
import { commitDefined } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { makeLive } from "./live-version.ts";
import { fakeProviderFor } from "./model-provider.ts";
import type { FakeProvider, ProviderReply } from "./model-provider.ts";
import { appWith, person, seal } from "./sealed-apps.ts";
import type { Fixture } from "./sealed-apps.ts";

// What resource-bindings*.test.ts share: the Apps whose resources an
// admin binds, and how they call them and read what was approved.

/** The model the organization chose, which answers at most 65,536 tokens. */
export const chosenModel = "mistral/mistral-large-2512";

/**
 * An App whose actions ask its `ai` for text and for values, each within
 * `maxOutputTokens`.
 */
/** The notes each of these Apps keeps, each its owner's. */
export const notesTable = {
  notes: {
    fields: { title: "v.string()" },
    access: { read: "owner", write: "owner" },
  },
} satisfies AppSpec["tables"];

export const modelFiles = (maxOutputTokens = 300): TestApp =>
  testApp(
    {
      tables: notesTable,
      bindings: [`binding.model({ maxOutputTokens: ${maxOutputTokens} })`],
    },
    {
      "server/assist.ts": `import { v } from "@grasp-os/sdk/app";
import { action } from "@server/_generated/server";
import { bindings } from "../grasp.config.ts";

export const ai = bindings.ai;

export const label = action({
  args: { text: v.string().min(1) },
  returns: v.object({ label: v.string(), status: v.string() }),
  handler: async (ctx, args) =>
    await ctx.ai.generate({
      prompt: args.text,
      output: v.object({ label: v.string(), status: v.string().default("draft") }),
    }),
});

export const draft = action({
  args: { prompt: v.string().min(1) },
  returns: v.string(),
  handler: async (ctx, args) =>
    await ctx.ai.generate({ prompt: args.prompt, instructions: "Be brief." }),
});

export const tag = action({
  args: { text: v.string().min(1) },
  returns: v.object({ tags: v.array(v.string()) }),
  handler: async (ctx, args) =>
    await ctx.ai.generate({
      prompt: args.text,
      output: v.object({ tags: v.array(v.string().trim().min(1)).max(5) }),
    }),
});

/** Everything App code can see of its model client, and what it answered. */
export const probe = action({
  args: {},
  returns: v.string(),
  handler: async (ctx) => {
    const client = ctx.ai;
    const answer = await client.generate({ prompt: "Hi" });
    const prototype = Object.getPrototypeOf(client) ?? {};
    return [
      answer,
      JSON.stringify(client),
      Object.getOwnPropertyNames(client).join(","),
      Object.getOwnPropertyNames(prototype).join(","),
      String(client.generate),
      Object.getOwnPropertyNames(globalThis).join(","),
    ].join("\\n");
  },
});

/** Two requests in one call; says how the second ended. */
export const twice = action({
  args: {},
  returns: v.string(),
  handler: async (ctx) => {
    const first = await ctx.ai.generate({ prompt: "one" });
    try {
      await ctx.ai.generate({ prompt: "two" });
      return \`\${first}|ran\`;
    } catch (error) {
      // A platform refusal reaches App code as an error with its code.
      return \`\${first}|\${String(Reflect.get(Object(error), "code"))}\`;
    }
  },
});

/** One request; what App code sees of a refusal: its code and when to ask again. */
export const attempt = action({
  args: { prompt: v.string().min(1) },
  returns: v.string(),
  handler: async (ctx) => {
    try {
      return await ctx.ai.generate({ prompt: "Hi" });
    } catch (error) {
      const details = Object(Reflect.get(Object(error), "details"));
      return [
        Reflect.get(Object(error), "code"),
        Reflect.get(details, "retryAfterSeconds"),
      ].map(String).join("|");
    }
  },
});
`,
    }
  );

export type Sealed = Fixture & { release: Release };

/** An App with `files`, sealed and current. */
export const sealedApp = async (
  files: TestSource,
  name?: string
): Promise<Sealed> => {
  const fixture = await appWith(files, name);
  const release = await seal(fixture);
  await makeLive(env, fixture.owner, fixture.app, 1);
  return { ...fixture, release };
};

/** Commits `files` as the App's next version, seals it and makes it current. */
export const nextVersion = async (
  sealed: Sealed,
  files: TestSource,
  version: number
): Promise<Sealed> => {
  await commitDefined(env, sealed.owner, sealed.app, files);
  const release = await seal(sealed, version);
  await makeLive(env, sealed.owner, sealed.app, version);
  return { ...sealed, release };
};

/** The request a page sends to call `path` of `release`. */
export const requestFor = (
  release: Release,
  path: string,
  input: unknown
): string => {
  const fn = release.app.functions[path];
  if (fn === undefined) {
    throw new Error(`No ${path}`);
  }
  return JSON.stringify({
    reference: { name: path, kind: fn.kind },
    args: input,
  });
};

/**
 * Core's env, the organization having chosen `models`, whose provider
 * answers `replies` in turn.
 */
export const providerEnv = async (
  replies: ProviderReply[],
  models: string[] = [chosenModel]
) => {
  const provider = await fakeProviderFor(models, ...replies);
  return { provider, providerEnv: env };
};

/**
 * The organization chooses the model the tests bind, as an admin binds
 * only a model it chose, with a provider that answers nothing: a test
 * whose calls reach it connects its own (`providerEnv`).
 */
export const chooseModel = async (): Promise<void> => {
  await fakeProviderFor([chosenModel]);
};

export const answer = (text: string): ProviderReply => ({
  text,
  inputTokens: 100,
  outputTokens: 20,
});

/** Calls `path` of the App as its owner, through `callEnv`. */
export const call = async (
  callEnv: Env,
  { app, owner, release }: Sealed,
  path: string,
  input: unknown
): Promise<FunctionResult> => {
  const answered = await callAppFunction(
    callEnv,
    owner,
    app,
    requestFor(release, path, input),
    "workflow"
  );
  return answered.result;
};

/** The code of an error something threw. */
export const codeOfError = (error: unknown): string =>
  error instanceof Error ? String(Reflect.get(error, "code")) : "?";

/** What a call answered: its value, or its error's code. */
export const outcomeOf = (result: FunctionResult): Json =>
  result.ok ? result.value : { failed: result.error.code };

/** App `sealed`, as the subject of its approvals. */
export const subjectOf = (sealed: Sealed) =>
  ({ type: "app", id: sealed.app }) as const;

/** An admin's approval of the App's `ai` to the chosen model. */
export const approveModel = async (
  sealed: Sealed,
  version = sealed.release.manifest.resourceVersion
) =>
  await approveBinding(env, await person("admin"), subjectOf(sealed), {
    alias: "ai",
    target: { kind: "model", model: chosenModel },
    reviewed: { version },
  });

/** The audit log's events of `action` about App `app`, outboxes drained. */
export const auditedFor = async (
  action: string,
  app: string
): Promise<AuditEvent[]> => {
  const events = await allEvents();
  return events.filter(
    (event) =>
      event.action === action &&
      (event.target?.id === app ||
        (event.actor.type === "app" && event.actor.appId === app))
  );
};

/** The provider's request `index`, as JSON text. */
export const sentText = (provider: FakeProvider, index: number): string =>
  JSON.stringify(provider.requests[index]?.body ?? null);

/** An approval of an App's `ai` to the chosen model, as a client sends it. */
export const writerApproval = {
  alias: "ai",
  target: { kind: "model", model: chosenModel },
  reviewed: { version: 1 },
};

/** The App's permission to read the Brain, asked for by its owner and granted. */
export const grantedBrain = async (
  sealed: Sealed,
  admin: Awaited<ReturnType<typeof person>>
): Promise<string> => {
  const requested = await requestPermission(
    env,
    sealed.owner,
    {
      subject: { type: "app", appId: sealed.app },
      object: { type: "platform" },
      actions: ["brain"],
      binding: "BRAIN",
    },
    {
      app: async (app, role) => await appFor(env, sealed.owner, app, role),
      resource: async () =>
        await Promise.reject(
          new Error("No independent resource is named here")
        ),
    }
  );
  await grantPermission(env, admin, requested.id, {
    version: sealed.release.manifest.resourceVersion,
  });
  return requested.id;
};

/** An admin's approval of the App's `writer`. */
export const approveWriter = async (sealed: Sealed) =>
  await approveBinding(
    env,
    await person("admin"),
    subjectOf(sealed),
    writerApproval
  );

/** Calls `path` of the App through `callEnv`. */
export const callOn = async (
  callEnv: Env,
  sealed: Sealed,
  path: string
): Promise<FunctionResult> =>
  await call(callEnv, sealed, path, { prompt: "Hi" });

/** Calls the App's `draft` through `callEnv`: its outcome. */
export const draftOn = async (callEnv: Env, sealed: Sealed): Promise<Json> =>
  outcomeOf(await callOn(callEnv, sealed, "assist.draft"));

/** App `app`'s active approval's row, to damage what it stores. */
export const active = (app: string) =>
  and(
    eq(bindingApprovals.subjectType, "app"),
    eq(bindingApprovals.subjectId, app),
    eq(bindingApprovals.status, "active")
  );

/**
 * An App whose actions use its `ai` (unless `withWriter` is false), with
 * `maxOutputTokens`, and the Brain (unless `withBrain` is false); with
 * `sneak`, one more action that reaches for the Brain past
 * its types without listing it.
 */
export const deskFiles = ({
  withWriter = true,
  withBrain = true,
  maxOutputTokens = 300,
  sneak = false,
}: {
  withWriter?: boolean;
  withBrain?: boolean;
  maxOutputTokens?: number;
  sneak?: boolean;
} = {}): TestApp =>
  testApp(
    {
      tables: notesTable,
      bindings: [
        ...(withWriter
          ? [`binding.model({ maxOutputTokens: ${maxOutputTokens} })`]
          : []),
        ...(withBrain ? ['binding.brain({ operations: ["recall"] })'] : []),
      ],
    },
    {
      "server/desk.ts": `import { v } from "@grasp-os/sdk/app";
import { action } from "@server/_generated/server";
${withWriter || withBrain ? 'import { bindings } from "../grasp.config.ts";' : ""}

${withWriter ? "export const ai = bindings.ai;" : ""}

${
  withBrain
    ? `export const brain = bindings.brain;

export const find = action({
  args: { text: v.string().min(1) },
  returns: v.array(v.string()),
  handler: async (ctx, args) => {
    const pack = await ctx.brain.recall({ question: args.text, budget: { tokens: 500 } });
    return pack.items.map((item) => item.text);
  },
});`
    : ""
}

${
  withWriter
    ? `export const draft = action({
  args: { prompt: v.string().min(1) },
  returns: v.string(),
  handler: async (ctx, args) => await ctx.ai.generate({ prompt: args.prompt }),
});`
    : ""
}

${
  sneak
    ? `export const sneak = action({
  args: {},
  returns: v.string(),
  handler: async (ctx) => {
    const client: unknown = Reflect.get(ctx, "brain");
    return client === undefined ? "absent" : JSON.stringify(Object.keys(Object(client)));
  },
});`
    : ""
}
`,
    }
  );

/** The Desk App, sealed and current, granted to read the Brain. */
export const deskApp = async () => {
  const sealed = await sealedApp(deskFiles());
  const admin = await person("admin");
  const permission = await grantedBrain(sealed, admin);
  return { sealed, admin, permission };
};

export type Desk = Awaited<ReturnType<typeof deskApp>>;

/** Binds each of the Desk's permissions, as its admin, to what it is offered. */
export const bindDesk = async ({ sealed, admin, permission }: Desk) => {
  const approve = async (alias: string, target: object) =>
    await approveBinding(env, admin, subjectOf(sealed), {
      alias,
      target,
      reviewed: { version: 1 },
    });
  await approve("ai", { kind: "model", model: chosenModel });
  await approve("brain", { kind: "brain", permissionId: permission });
};

/**
 * A copy of the App's permission `id` that holds in one chat only, as a
 * chat's agent asks for one: it never serves a binding.
 */
export const chatScopedCopy = async (id: string): Promise<void> => {
  const db = drizzle(env.DB);
  const row = await db
    .select()
    .from(permissionRows)
    .where(eq(permissionRows.id, id))
    .get();
  if (row === undefined) {
    throw new Error(`No permission ${id}`);
  }
  await db.insert(permissionRows).values({
    ...row,
    id: crypto.randomUUID(),
    workspaceId: personalWorkspaceId(row.requestedBy),
    chatId: chatIdSchema.parse(crypto.randomUUID()),
  });
};

/** Each declared resource's state, by alias, as a review answers it. */
export const statesOf = (review: AppBindingsReview): Record<string, string> =>
  Object.fromEntries(
    review.resources.map(({ alias, state }) => [alias, state])
  );
