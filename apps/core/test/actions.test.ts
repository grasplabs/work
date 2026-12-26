import {
  AppError,
  defineApp,
  defineSchema,
  defineTable,
  binding,
  v,
} from "@grasp-os/runtime/app";
import {
  inspectApp,
  manifestText,
  registerApp,
  runFunction,
} from "@grasp-os/runtime/host";
import type { FunctionChannel } from "@grasp-os/runtime/host";
import { serverModule } from "@grasp-os/runtime/server";
import { connectErrors } from "@grasp-os/shared/connect";
import { expectedMessageOf } from "@grasp-os/shared/errors";
import { streamMaxEmits } from "@grasp-os/shared/function-limits";
import { effectErrors, functionErrors } from "@grasp-os/shared/functions";
import type { FunctionResult } from "@grasp-os/shared/functions";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import type { Json } from "@grasp-os/shared/json";
import { permissionErrors } from "@grasp-os/shared/permissions";
import type { WriterRoles } from "@grasp-os/shared/stores";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";

import { keepsReceipt } from "../src/action-invocation.ts";
import { functionRoles } from "../src/app-access.ts";
import { invocationFor } from "../src/app-functions.ts";
import { loadRelease } from "../src/app-releases.ts";
import { createApp } from "../src/apps.ts";
import type { Acting } from "../src/auth/identity.ts";
import { callMaxNested } from "../src/call-limits.ts";
import { openStore } from "../src/data-stores.ts";
import type { OpenStore } from "../src/data-stores.ts";
import { appMembers } from "../src/db/core/schema.ts";
import {
  callMaxDepth,
  callMaxResourceRequests,
  hostFunctionCall,
  useEvidenceWaitMs,
} from "../src/function-host.ts";
import type {
  BoundResource,
  ProgressSink,
  ResourceBindings,
  ResourceContext,
  Runner,
  UseRefusal,
} from "../src/function-host.ts";
import { hostedRelease } from "../src/release-runner.ts";
import { admittedCallOf } from "./admitted-call.ts";
import { testApp } from "./app-definitions.ts";
import { storeOfNewApp } from "./app-stores.ts";
import { allEvents } from "./audit-events.ts";
import { makeLive } from "./live-version.ts";
import { appWith, person as sealedPerson, seal } from "./sealed-apps.ts";
import { applied } from "./store-schemas.ts";

// Actions (spec 7.4, 12): server functions with no database, which
// compose the App's queries and mutations, each its own invocation, and
// reach outside only through the permissions the App declares. Run through
// core's function host against a real store and the App's real roles.
// The resource adapters below stand for the outside providers (connect's
// connectors, the model gateway): the only thing mocked.

const schema = defineSchema({
  notes: defineTable({ title: v.string().trim().min(1).max(200) }).access({
    read: "owner",
    write: "owner",
  }),
});

const mail = binding.connector("mail", {
  contract: "microsoft-365.users@1",
  actions: ["sendMail"],
});

/** A mail to `to`, as the contract's `sendMail` takes it. */
const mailTo = (to: string) => ({
  mailbox: "team@acme.test",
  message: {
    subject: "Hello",
    body: { content: "Hi." },
    toRecipients: [{ emailAddress: { address: to } }],
  },
});
const ai = binding.model({ maxOutputTokens: 200 });
const brain = binding.brain({ operations: ["recall"] });

/** A workflow the App declares, which no function here starts. */
const followUp = binding.workflow("followUp", {
  args: v.object({ who: v.string() }),
  returns: v.object({ status: v.string() }),
});

/** The App's config: its permissions, which every function may use. */
const config = defineApp({
  bindings: {
    connectors: [mail],
    model: ai,
    brain,
    workflows: [followUp],
  },
});

const { query, mutation, action, internalQuery, doc } = serverModule(
  schema,
  config
);

const get = query({
  args: { id: v.id("notes") },
  returns: doc("notes").nullable(),
  handler: async (ctx, args) => await ctx.db.get("notes", args.id),
});

const count = internalQuery({
  args: {},
  returns: v.number(),
  handler: async (ctx) => await ctx.db.query("notes").count(),
});

const create = mutation({
  args: { title: v.string() },
  returns: v.id("notes"),
  handler: async (ctx, args) => await ctx.db.insert("notes", args),
});

const reject = mutation({
  args: {},
  returns: v.null(),
  handler: () => {
    throw new AppError("note.rejected", "Notes are closed today.");
  },
});

/** A mutation that inserts, then counts in its staged state. */
const createAndCount = mutation({
  args: { title: v.string() },
  returns: v.number(),
  handler: async (ctx, args) => {
    await ctx.db.insert("notes", args);
    return await ctx.runQuery(count, {});
  },
});

const compose = action({
  args: { title: v.string() },
  returns: v.object({ title: v.string(), count: v.number() }),
  handler: async (ctx, args) => {
    const id = await ctx.runMutation(create, { title: args.title });
    const note = await ctx.runQuery(get, { id });
    if (!note) {
      throw new AppError("note.not_found", "The note is unavailable.");
    }
    return { title: note.title, count: await ctx.runQuery(count, {}) };
  },
});

const createThenFail = action({
  args: { title: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.runMutation(create, { title: args.title });
    throw new AppError("note.after_create", "Created, then failed.");
  },
});

const rethrow = action({
  args: {},
  returns: v.null(),
  handler: async (ctx) => await ctx.runMutation(reject, {}),
});

const recover = action({
  args: {},
  returns: v.string(),
  handler: async (ctx) => {
    try {
      await ctx.runMutation(reject, {});
      return "accepted";
    } catch (error) {
      return error instanceof Error && "code" in error
        ? String(error.code)
        : "unknown";
    }
  },
});

// A chain of actions one deeper than a call may go (`callMaxDepth`, 3),
// each calling the next: `level0` reaches `level4` four calls down.
const level4 = action({
  args: {},
  returns: v.string(),
  handler: () => "deep",
});
const level3 = action({
  args: {},
  returns: v.string(),
  handler: async (ctx) => await ctx.runAction(level4, {}),
});
const level2 = action({
  args: {},
  returns: v.string(),
  handler: async (ctx) => await ctx.runAction(level3, {}),
});
const level1 = action({
  args: {},
  returns: v.string(),
  handler: async (ctx) => await ctx.runAction(level2, {}),
});
const level0 = action({
  args: {},
  returns: v.string(),
  handler: async (ctx) => await ctx.runAction(level1, {}),
});

const sendMail = action({
  args: { to: v.string().email() },
  returns: v.object({}),
  handler: async (ctx, args) =>
    await ctx.connections.mail.sendMail(mailTo(args.to)),
});

const summarize = action({
  args: { text: v.string() },
  returns: v.object({ summary: v.string() }),
  handler: async (ctx, args) =>
    await ctx.ai.generate({
      prompt: args.text,
      output: v.object({ summary: v.string() }),
    }),
});

const recallHelp = action({
  args: { text: v.string().min(1) },
  returns: v.array(v.string()),
  handler: async (ctx, args) => {
    const pack = await ctx.brain.recall({
      question: args.text,
      budget: { tokens: 500 },
    });
    return pack.items.map(({ text }) => text);
  },
});

const remove = mutation({
  args: { id: v.id("notes") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.delete("notes", args.id);
    return null;
  },
});

/** Reads the table `reads` times. */
const readMany = internalQuery({
  args: { reads: v.number().integer().min(0).max(1000) },
  returns: v.number(),
  handler: async (ctx, args) => {
    for (let index = 0; index < args.reads; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one read after the other
      await ctx.db.query("notes").first();
    }
    return args.reads;
  },
});

/** Runs `calls` queries, each reading `reads` times. */
const fanOut = action({
  args: {
    calls: v.number().integer().min(0).max(1000),
    reads: v.number().integer().min(0).max(1000),
  },
  returns: v.number(),
  handler: async (ctx, args) => {
    for (let index = 0; index < args.calls; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one call after the other
      await ctx.runQuery(readMany, { reads: args.reads });
    }
    return args.calls;
  },
});

/** Sends `count` mails. */
const sendMany = action({
  args: { count: v.number().integer().min(0).max(1000) },
  returns: v.number(),
  handler: async (ctx, args) => {
    for (let index = 0; index < args.count; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one request after the other
      await ctx.connections.mail.sendMail(mailTo("ada@acme.test"));
    }
    return args.count;
  },
});

/** Sends one mail, as `sendMail` does, from another action. */
const sendMailToo = action({
  args: { to: v.string().email() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.connections.mail.sendMail(mailTo(args.to));
    return null;
  },
});

/** Creates a note, as `compose` does first, from another action. */
const createOnly = action({
  args: { title: v.string() },
  returns: v.id("notes"),
  handler: async (ctx, args) =>
    await ctx.runMutation(create, { title: args.title }),
});

/**
 * Looks note `id` up, counts the notes only while it exists, then creates
 * one: how many queries it runs depends on the data.
 */
const conditional = action({
  args: { id: v.id("notes") },
  returns: v.id("notes"),
  handler: async (ctx, args) => {
    const note = await ctx.runQuery(get, { id: args.id });
    if (note) {
      await ctx.runQuery(count, {});
    }
    return await ctx.runMutation(create, { title: "conditional" });
  },
});

/** Catches a called mutation's domain failure by its class. */
const recoverByClass = action({
  args: {},
  returns: v.string(),
  handler: async (ctx) => {
    try {
      await ctx.runMutation(reject, {});
      return "accepted";
    } catch (error) {
      return error instanceof AppError ? error.code : "not an AppError";
    }
  },
});

/** Starts a mutation and returns without waiting for it. */
const fireAndForget = action({
  args: { title: v.string() },
  returns: v.null(),
  handler: (ctx, args) => {
    void ctx.runMutation(create, { title: args.title });
    return null;
  },
});

/** Races a mutation against an answer ready at once. */
const raced = action({
  args: { title: v.string() },
  returns: v.string(),
  handler: async (ctx, args) =>
    await Promise.race([
      ctx.runMutation(create, { title: args.title }).then(() => "mutation"),
      Promise.resolve("first"),
    ]),
});

/** Races a mutation that fails against an answer ready at once. */
const racedFailure = action({
  args: {},
  returns: v.string(),
  handler: async (ctx) => {
    const rejected = ctx.runMutation(reject, {});
    rejected.catch(() => null);
    return await Promise.race([
      rejected.then(() => "mutation"),
      Promise.resolve("first"),
    ]);
  },
});

/** Starts a mutation a little after it has returned. */
const startLater = action({
  args: { title: v.string() },
  returns: v.null(),
  handler: (ctx, args) => {
    setTimeout(() => {
      ctx.runMutation(create, { title: args.title }).catch(() => null);
    }, 5);
    return null;
  },
});

/** Starts a mutation, handles its failure, and returns without waiting. */
const fireAndForgetCaught = action({
  args: { title: v.string() },
  returns: v.null(),
  handler: (ctx, args) => {
    ctx.runMutation(create, { title: args.title }).catch(() => null);
    return null;
  },
});

/** Counts the notes twice, failing when the two counts differ. */
const consistentPair = internalQuery({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const counted = await ctx.db.query("notes").count();
    const listed = await ctx.db.query("notes").collect();
    if (counted !== listed.length) {
      throw new AppError("note.torn", "The notes changed between two reads.");
    }
    return counted;
  },
});

/** Starts a consistency check and returns without waiting for it. */
const checkLater = mutation({
  args: {},
  returns: v.string(),
  handler: (ctx) => {
    ctx.runQuery(consistentPair, {}).catch(() => null);
    return "done";
  },
});

const streaming = action({
  args: {},
  returns: v.null(),
  stream: v.object({ done: v.number() }),
  handler: async (ctx) => {
    await ctx.emit({ done: 1 });
    await ctx.emit({ done: 2 });
    return null;
  },
});

/** Runs the streaming action nested, where its progress has nowhere to go. */
const nestsStreaming = action({
  args: {},
  returns: v.string(),
  handler: async (ctx) => {
    try {
      // @ts-expect-error -- a streaming action isn't run nested
      await ctx.runAction(streaming, {});
    } catch (error) {
      const code: unknown =
        error instanceof Error ? Reflect.get(error, "code") : undefined;
      return typeof code === "string" ? code : "thrown";
    }
    return "ran";
  },
});

/** A streaming action that saves a note after its first snapshot. */
const savesWhileStreaming = action({
  args: { title: v.string() },
  returns: v.null(),
  stream: v.object({ done: v.number() }),
  handler: async (ctx, args) => {
    await ctx.emit({ done: 0 });
    await ctx.runMutation(create, { title: args.title });
    return null;
  },
});

/** A streaming action that sends a mail after its first snapshot. */
const sendsWhileStreaming = action({
  args: { to: v.string().email() },
  returns: v.null(),
  stream: v.object({ done: v.number() }),
  handler: async (ctx, args) => {
    await ctx.emit({ done: 0 });
    await ctx.connections.mail.sendMail(mailTo(args.to));
    return null;
  },
});

/** A streaming action that sends a mail without waiting for it, and returns. */
const sendsAndLeaves = action({
  args: { to: v.string().email() },
  returns: v.null(),
  stream: v.object({ done: v.number() }),
  handler: async (ctx, args) => {
    await ctx.emit({ done: 0 });
    void ctx.connections.mail.sendMail(mailTo(args.to));
    return null;
  },
});

/** A streaming action that saves a note without waiting for it, and returns. */
const savesAndLeaves = action({
  args: { title: v.string() },
  returns: v.null(),
  stream: v.object({ done: v.number() }),
  handler: async (ctx, args) => {
    await ctx.emit({ done: 0 });
    void ctx.runMutation(create, { title: args.title });
    return null;
  },
});

/** A streaming action that emits `count` snapshots, then answers how many. */
const emitsMany = action({
  args: { count: v.number().integer().min(0) },
  returns: v.number(),
  stream: v.object({ done: v.number() }),
  handler: async (ctx, args) => {
    for (let done = 1; done <= args.count; done += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one snapshot after another
      await ctx.emit({ done });
    }
    return args.count;
  },
});

/** Saves a note, then sends a mail. */
const savesThenSends = action({
  args: { title: v.string(), to: v.string().email() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.runMutation(create, { title: args.title });
    await ctx.connections.mail.sendMail(mailTo(args.to));
    return null;
  },
});

/** Saves a note, then asks the model to summarize its title. */
const savesThenSummarizes = action({
  args: { title: v.string() },
  returns: v.object({ summary: v.string() }),
  handler: async (ctx, args) => {
    await ctx.runMutation(create, { title: args.title });
    return await ctx.ai.generate({
      prompt: args.title,
      output: v.object({ summary: v.string() }),
    });
  },
});

/** An action that doesn't stream: its context has no `emit`. */
const emitsAnyway = action({
  args: {},
  returns: v.string(),
  handler: (ctx) => ("emit" in ctx ? "emit" : "no emit"),
});

const notesApp = registerApp({
  config,
  schema,
  modules: {
    notes: {
      get,
      create,
      reject,
      createAndCount,
      remove,
      checkLater,
    },
    actions: {
      compose,
      createThenFail,
      rethrow,
      recover,
      sendMail,
      summarize,
      recallHelp,
      streaming,
      nestsStreaming,
      emitsAnyway,
      savesWhileStreaming,
      sendsWhileStreaming,
      sendsAndLeaves,
      savesAndLeaves,
      emitsMany,
      savesThenSends,
      savesThenSummarizes,
      fanOut,
      sendMany,
      sendMailToo,
      createOnly,
      conditional,
      recoverByClass,
      fireAndForget,
      raced,
      racedFailure,
      startLater,
      fireAndForgetCaught,
    },
    chain: { level0, level1, level2, level3, level4 },
    reads: { count, readMany, consistentPair },
  },
  migrations: [],
});

const { manifest } = inspectApp(notesApp);

const defaultRun: Runner = async (path, args, channel) =>
  await runFunction(notesApp, path, args, channel);

/** A person of the organization in `role`, as their session has them. */
const person = async (): Promise<Acting> => {
  const userId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO users (id, name, email, email_verified, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)"
    ).bind(userId, "Person", `${userId}@acme.test`, Date.now(), Date.now()),
    env.DB.prepare(
      "INSERT INTO members (id, organization_id, user_id, role, created_at) VALUES (?, 'organization', ?, 'builder', ?)"
    ).bind(crypto.randomUUID(), userId, Date.now()),
  ]);
  return { userId, role: "builder", teams: [], staff: false };
};

interface Fixture {
  readonly owner: Acting;
  readonly appId: AppId;
  readonly store: OpenStore;
}

const notes = async (): Promise<Fixture> => {
  const owner = await person();
  const { id: appId } = await createApp(env, owner, { name: "Notes" });
  const store = await openStore(env, await storeOfNewApp(env, owner));
  await store.applySchema(applied(manifestText(manifest.schema)));
  return { owner, appId, store };
};

interface CallOptions {
  readonly run?: Runner;
  /** How long the call may take, in milliseconds: a minute unless set. */
  readonly within?: number;
  readonly idempotencyKey?: string;
  readonly resources?: ResourceBindings;
  /** The admission, in place of the caller's roles read as they are. */
  readonly authorize?: () => Promise<WriterRoles>;
  /** For a streaming action: where its progress goes. */
  readonly progress?: ProgressSink;
  /** Cancels the call once aborted. */
  readonly cancelled?: AbortSignal;
  /** Told of each effect the call makes. */
  readonly onEffect?: () => void;
  /** Keeps the evidence of a use the host refused. */
  readonly refusedUse?: (refusal: UseRefusal) => Promise<void>;
}

const call = async (
  { owner, appId, store }: Fixture,
  kind: string,
  path: string,
  args: unknown,
  {
    run = defaultRun,
    idempotencyKey,
    resources,
    within = 60_000,
    authorize,
    progress,
    cancelled,
    onEffect,
    refusedUse,
  }: CallOptions = {}
): Promise<FunctionResult> =>
  await hostFunctionCall(
    { manifest, run },
    {
      principal: owner.userId,
      origin: "page",
      actor: { type: "person", userId: owner.userId },
      // A test of the host, on a store only it reaches.
      sensitiveReads: null,
      consumer: { resourceId: appId, resourceVersion: 1 },
      store,
      requestId: crypto.randomUUID(),
      deadline: Date.now() + within,
      runId: null,
      authorize:
        authorize ?? (async () => await functionRoles(env, owner, appId)),
      ...(resources === undefined ? {} : { resources }),
      ...(refusedUse === undefined ? {} : { refusedUse }),
    },
    { path, kind },
    args,
    {
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      ...(progress === undefined ? {} : { progress }),
      ...(cancelled === undefined ? {} : { cancelled }),
      ...(onEffect === undefined ? {} : { onEffect }),
    }
  );

const valueOf = (result: FunctionResult): Json => {
  if (!result.ok) {
    throw new Error(`The call failed: ${result.error.code}`);
  }
  return result.value;
};

/** A failed call's error without its request ID, which must be there. */
const failureOf = (result: FunctionResult) => {
  if (result.ok) {
    throw new Error("The call succeeded");
  }
  const { requestId, ...rest } = result.error;
  expect(requestId).toMatch(/^[0-9a-f-]{36}$/u);
  return rest;
};

const codeOf = (result: FunctionResult): string =>
  result.ok ? "ok" : result.error.code;

/** How many notes the store holds for the fixture's owner. */
const noteCount = async (fixture: Fixture): Promise<Json> =>
  valueOf(
    await call(fixture, "mutation", "notes.createAndCount", { title: "probe" })
  );

/**
 * A runner that does `misuse` with its channel instead of running the
 * function at `path`, and runs the App's own code for any other.
 */
const misusing = (
  path: string,
  misuse: (channel: FunctionChannel) => Promise<unknown>
): Runner => {
  const run: Runner = async (called, args, channel) =>
    called === path
      ? await misuse(channel)
      : await defaultRun(called, args, channel);
  return run;
};

/** A provider that answers every request as one mail sent. */
const messageSent = async () => await Promise.resolve({});

/** A binding of `kind` serving `contract`, answering with `answer`. */
const bound = (
  kind: BoundResource["kind"],
  contract: string | null,
  answer: (
    method: string,
    args: readonly Json[],
    context: ResourceContext
  ) => Promise<unknown>
): BoundResource => ({ kind, contract, call: answer });

/** Bindings serving each alias with the binding `of` gives, if any. */
const bindingsOf =
  (of: Readonly<Record<string, BoundResource>>): ResourceBindings =>
  async (declaration) =>
    await Promise.resolve(
      Object.hasOwn(of, declaration.alias) ? of[declaration.alias] : undefined
    );

describe("the one admission", () => {
  it("admits each resource request as each commit is admitted, by the same authorize", async () => {
    const fixture = await notes();
    const roles = await functionRoles(env, fixture.owner, fixture.appId);
    // Counts its calls, and refuses from the `refuseFrom`th on.
    const counted = (refuseFrom = Number.POSITIVE_INFINITY) => {
      const seen = { calls: 0 };
      const authorize = async (): Promise<WriterRoles> => {
        seen.calls += 1;
        if (seen.calls >= refuseFrom) {
          throw permissionErrors.create("permission.denied", {
            action: "call",
          });
        }
        return await Promise.resolve(roles);
      };
      return { seen, authorize };
    };
    let provided = 0;
    const resources = bindingsOf({
      ai: bound("model", null, async () => {
        provided += 1;
        return await Promise.resolve({ summary: "short" });
      }),
    });
    const commit = counted();
    await call(fixture, "mutation", "notes.create", { title: "Plan" }, commit);
    const request = counted();
    await call(
      fixture,
      "action",
      "actions.summarize",
      { text: "long" },
      {
        ...request,
        resources,
      }
    );
    // Refused as the request is about to go: the provider never sees it.
    const refusing = counted(2);
    const refused = await call(
      fixture,
      "action",
      "actions.summarize",
      { text: "long" },
      { authorize: refusing.authorize, resources }
    );
    expect({
      // The start and the commit; the start and the request.
      commit: commit.seen.calls,
      request: request.seen.calls,
      refused: codeOf(refused),
      provided,
    }).toStrictEqual({
      commit: 2,
      request: 2,
      refused: "permission.denied",
      provided: 1,
    });
  });
});

describe("composing the App's functions", () => {
  it("runs the queries and mutations it uses, internal ones included", async () => {
    const fixture = await notes();
    expect(
      valueOf(
        await call(fixture, "action", "actions.compose", { title: " Plan " })
      )
    ).toStrictEqual({ title: "Plan", count: 1 });
  });

  it("commits each mutation on its own: a later failure keeps it", async () => {
    const fixture = await notes();
    expect(
      failureOf(
        await call(fixture, "action", "actions.createThenFail", {
          title: "Kept",
        })
      )
    ).toStrictEqual({
      code: "note.after_create",
      message: "Created, then failed.",
      category: "domain",
      retryable: false,
    });
    // The probe inserts one more and counts both.
    await expect(noteCount(fixture)).resolves.toBe(2);
  });

  it("answers the same mutation's outcome again when the action is called again under its key", async () => {
    const fixture = await notes();
    const first = await call(
      fixture,
      "action",
      "actions.compose",
      { title: "Once" },
      { idempotencyKey: "a1" }
    );
    const again = await call(
      fixture,
      "action",
      "actions.compose",
      { title: "Once" },
      { idempotencyKey: "a1" }
    );
    const other = await call(
      fixture,
      "action",
      "actions.compose",
      { title: "Once" },
      { idempotencyKey: "a2" }
    );
    expect([first, again, other].map(valueOf)).toStrictEqual([
      { title: "Once", count: 1 },
      { title: "Once", count: 1 },
      { title: "Once", count: 2 },
    ]);
  });

  it("hands a domain failure of a function it called to its code, to handle or throw on", async () => {
    const fixture = await notes();
    expect({
      thrownOn: failureOf(await call(fixture, "action", "actions.rethrow", {})),
      handled: valueOf(await call(fixture, "action", "actions.recover", {})),
    }).toStrictEqual({
      thrownOn: {
        code: "note.rejected",
        message: "Notes are closed today.",
        category: "domain",
        retryable: false,
      },
      handled: "note.rejected",
    });
  });

  it("goes as deep as a call may, and no deeper", async () => {
    const fixture = await notes();
    expect(callMaxDepth).toBe(3);
    expect({
      deepest: codeOf(await call(fixture, "action", "chain.level0", {})),
      shallower: valueOf(await call(fixture, "action", "chain.level1", {})),
    }).toStrictEqual({
      deepest: "function.depth_exceeded",
      shallower: "deep",
    });
  });

  it("lets a mutation run a query in its staged state", async () => {
    const fixture = await notes();
    expect(
      valueOf(
        await call(fixture, "mutation", "notes.createAndCount", { title: "a" })
      )
    ).toBe(1);
  });

  it("runs what a function calls for the same caller, under the tables' access and row rules, internal functions included", async () => {
    const fixture = await notes();
    // Another builder the App is shared with, who owns none of its notes.
    const other: Fixture = { ...fixture, owner: await person() };
    await drizzle(env.DB).insert(appMembers).values({
      appId: fixture.appId,
      memberType: "person",
      memberId: other.owner.userId,
      role: "builder",
      addedBy: fixture.owner.userId,
      addedAt: new Date(),
    });
    const id = valueOf(
      await call(fixture, "action", "actions.createOnly", { title: "mine" })
    );
    expect({
      // An action's internal query counts only the caller's own notes:
      // the table's access is `owner`, whichever function reads it.
      composed: valueOf(
        await call(other, "action", "actions.compose", { title: "theirs" })
      ),
      // A mutation's query, in its staged state, likewise.
      staged: valueOf(
        await call(other, "mutation", "notes.createAndCount", {
          title: "again",
        })
      ),
      // Another's note is none of theirs, whichever function asks.
      read: valueOf(await call(other, "query", "notes.get", { id })),
      // And the owner still counts only their own.
      own: valueOf(
        await call(fixture, "mutation", "notes.createAndCount", {
          title: "more",
        })
      ),
    }).toStrictEqual({
      composed: { title: "theirs", count: 1 },
      staged: 2,
      read: null,
      own: 2,
    });
  });

  it("runs a streaming action only where its progress has somewhere to go", async () => {
    const fixture = await notes();
    const published: Json[] = [];
    const sink = {
      publish: (progress: Json) => {
        published.push(progress);
      },
    };
    expect({
      single: codeOf(await call(fixture, "action", "actions.streaming", {})),
      streamed: codeOf(
        await call(
          fixture,
          "action",
          "actions.streaming",
          {},
          { progress: sink }
        )
      ),
      published,
      // An action that answers once, given somewhere for progress.
      other: codeOf(
        await call(
          fixture,
          "action",
          "actions.compose",
          { title: "x" },
          {
            progress: sink,
          }
        )
      ),
      nested: valueOf(
        await call(fixture, "action", "actions.nestsStreaming", {})
      ),
      noEmit: valueOf(await call(fixture, "action", "actions.emitsAnyway", {})),
      cancelled: codeOf(
        await call(
          fixture,
          "action",
          "actions.streaming",
          {},
          {
            progress: sink,
            cancelled: AbortSignal.abort(),
          }
        )
      ),
    }).toStrictEqual({
      single: "function.mode_mismatch",
      streamed: "ok",
      published: [{ done: 1 }, { done: 2 }],
      other: "function.mode_mismatch",
      nested: "function.mode_mismatch",
      noEmit: "no emit",
      cancelled: "function.cancelled",
    });
  });
});

describe("a mutation's refused write", () => {
  it("ends its staging: whatever its code writes after is refused as that one", async () => {
    const fixture = await notes();
    const attempts: unknown[] = [];
    const result = await call(
      fixture,
      "mutation",
      "notes.create",
      { title: "x" },
      {
        run: misusing("notes.create", async (channel) => {
          const insert = async (table: string) =>
            await channel.write({
              kind: "insert",
              table,
              fields: { title: "x" },
            });
          const id = await insert("notes");
          for (const table of ["missing", "notes", "notes"]) {
            try {
              // oxlint-disable-next-line no-await-in-loop -- one after another
              await insert(table);
              attempts.push("staged");
            } catch (error) {
              attempts.push(error instanceof Error ? error.message : error);
            }
          }
          return id;
        }),
      }
    );
    const unknownTable = "This store has no such table.";
    expect({ code: codeOf(result), attempts }).toStrictEqual({
      code: "data.unknown_table",
      attempts: [unknownTable, unknownTable, unknownTable],
    });
  });
});

describe("an action's channel", () => {
  it("has no database, and calls only what the App registers and declares, as the kind it is", async () => {
    const fixture = await notes();
    const attempt = async (
      misuse: (channel: FunctionChannel) => Promise<unknown>
    ) =>
      codeOf(
        await call(
          fixture,
          "action",
          "actions.compose",
          { title: "x" },
          {
            run: misusing("actions.compose", misuse),
          }
        )
      );
    expect({
      read: await attempt(
        async (channel) =>
          await channel.read({
            kind: "get",
            table: "notes",
            id: "x",
          })
      ),
      write: await attempt(
        async (channel) =>
          await channel.write({
            kind: "insert",
            table: "notes",
            fields: { title: "x" },
          })
      ),
      unregistered: await attempt(
        async (channel) => await channel.call("mutation", "notes.missing", {})
      ),
      wrongKind: await attempt(
        async (channel) =>
          await channel.call("mutation", "notes.get", { id: "x" })
      ),
      undeclared: await attempt(
        async (channel) =>
          await channel.permission("calendar", "call", ["list", {}])
      ),
      // Declared, but bound to nothing: the App's permission alone reaches
      // nothing until an admin binds it.
      unbound: await attempt(
        async (channel) =>
          await channel.permission("mail", "call", [
            "sendMail",
            mailTo("a@acme.test"),
          ])
      ),
    }).toStrictEqual({
      read: "function.no_database",
      write: "function.no_database",
      unregistered: "function.not_found",
      wrongKind: "function.kind_mismatch",
      undeclared: "permission.not_allowed",
      unbound: "permission.unavailable",
    });
  });
});

const mailBinding = (
  answer: (args: readonly Json[], context: ResourceContext) => Promise<unknown>
) =>
  bindingsOf({
    mail: bound(
      "connectors",
      "microsoft-365.users@1",
      async (_method, args, context) => await answer(args, context)
    ),
  });

describe("resources", () => {
  it("reach the provider through the binding, with a key derived from the action's own", async () => {
    const fixture = await notes();
    const seen: { args: readonly Json[]; context: ResourceContext }[] = [];
    const resources = mailBinding(async (args, context) => {
      seen.push({ args, context });
      return await Promise.resolve({});
    });
    const send = async (key: string) =>
      await call(
        fixture,
        "action",
        "actions.sendMail",
        { to: "ada@acme.test" },
        {
          resources,
          idempotencyKey: key,
        }
      );
    const results = [await send("k1"), await send("k1"), await send("k2")];
    expect({
      results: results.map(valueOf),
      requests: seen.map(({ args }) => args),
      sameKey:
        seen[0]?.context.idempotencyKey === seen[1]?.context.idempotencyKey,
      otherKey:
        seen[0]?.context.idempotencyKey === seen[2]?.context.idempotencyKey,
    }).toStrictEqual({
      results: Array.from({ length: 3 }, () => ({})),
      requests: Array.from({ length: 3 }, () => [
        "sendMail",
        mailTo("ada@acme.test"),
      ]),
      sameKey: true,
      otherKey: false,
    });
  });

  it("end by a server invocation's wall time however late a deadline the caller gives", async () => {
    const fixture = await notes();
    // Spec 18.1: a server invocation has 60 seconds of wall time.
    const wallMs = 60_000;
    const left: number[] = [];
    const resources = mailBinding(async (_args, context) => {
      left.push(context.deadline - Date.now());
      return await Promise.resolve({});
    });
    const send = async (within: number) =>
      valueOf(
        await call(
          fixture,
          "action",
          "actions.sendMail",
          { to: "ada@acme.test" },
          { resources, within }
        )
      );
    // What a deadline leaves once the provider hears of it: within
    // `[expected - slack, expected]`, the slack for the call's own work.
    const slack = 5000;
    const leaves = (ms: number | undefined, expected: number) =>
      ms !== undefined && ms <= expected && ms > expected - slack;
    await send(wallMs / 2);
    await send(wallMs);
    await send(wallMs + 1);
    await send(10 * wallMs);
    // No time at all: never an end, nor one no comparison can reach.
    await send(Number.POSITIVE_INFINITY);
    await send(Number.NaN);
    const [early, atLimit, pastLimit, late, endless, notATime] = left;
    expect({
      early: leaves(early, wallMs / 2),
      atLimit: leaves(atLimit, wallMs),
      pastLimit: leaves(pastLimit, wallMs),
      late: leaves(late, wallMs),
      endless: leaves(endless, wallMs),
      notATime: leaves(notATime, wallMs),
    }).toStrictEqual({
      early: true,
      atLimit: true,
      pastLimit: true,
      late: true,
      endless: true,
      notATime: true,
    });
  });

  it("are unavailable without a binding, or with one serving another contract or kind", async () => {
    const fixture = await notes();
    const send = async (resources?: ResourceBindings) =>
      codeOf(
        await call(
          fixture,
          "action",
          "actions.sendMail",
          { to: "ada@acme.test" },
          resources === undefined ? {} : { resources }
        )
      );
    expect({
      none: await send(),
      otherContract: await send(
        bindingsOf({
          mail: bound("connectors", "microsoft-365.users@2", messageSent),
        })
      ),
      otherKind: await send(
        bindingsOf({ mail: bound("model", null, messageSent) })
      ),
    }).toStrictEqual({
      none: "permission.unavailable",
      otherContract: "permission.unavailable",
      otherKind: "permission.unavailable",
    });
  });

  it("refuse a use the declaration doesn't allow, before the provider hears of it", async () => {
    const fixture = await notes();
    let reached = false;
    const resources = mailBinding(async () => {
      reached = true;
      return await Promise.resolve({});
    });
    const attempt = async (
      misuse: (channel: FunctionChannel) => Promise<unknown>
    ) =>
      codeOf(
        await call(
          fixture,
          "action",
          "actions.sendMail",
          { to: "ada@acme.test" },
          {
            resources,
            run: misusing("actions.sendMail", misuse),
          }
        )
      );
    // A Brain declared for `recall` alone, asked for its skills past the
    // client, which has no member for them: refused before the binding
    // hears of it.
    let recalled = false;
    const skillsOf = async (operation: string, request: unknown) =>
      codeOf(
        await call(
          fixture,
          "action",
          "actions.recallHelp",
          { text: "leave" },
          {
            resources: bindingsOf({
              brain: bound("brain", null, async () => {
                recalled = true;
                return await Promise.resolve(null);
              }),
            }),
            run: misusing(
              "actions.recallHelp",
              async (channel) =>
                await channel.permission("brain", operation, [request])
            ),
          }
        )
      );
    const skills = {
      select: await skillsOf("skills.select", { task: "leave" }),
      read: await skillsOf("skills.read", {
        skill: { scope: "grasp", name: "file-an-expense", version: 1 },
      }),
      // Nor, declared for `recall` alone, may it read entities.
      card: await skillsOf("entities.get", {
        entity: "00000000-0000-4000-8000-000000000000",
      }),
      found: await skillsOf("entities.find", { kind: "customer" }),
      recalled,
    };
    expect({
      skills,
      undeclaredAction: await attempt(
        async (channel) =>
          await channel.permission("mail", "call", ["delete", {}])
      ),
      undeclaredAlias: await attempt(
        async (channel) =>
          await channel.permission("calendar", "call", ["list", {}])
      ),
      // The App's workflow is no resource: a start, never a call.
      workflowAsResource: await attempt(
        async (channel) =>
          await channel.permission("followUp", "call", ["send", {}])
      ),
      reached,
    }).toStrictEqual({
      skills: {
        select: "permission.not_allowed",
        read: "permission.not_allowed",
        card: "permission.not_allowed",
        found: "permission.not_allowed",
        recalled: false,
      },
      undeclaredAction: "permission.not_allowed",
      undeclaredAlias: "permission.not_allowed",
      workflowAsResource: "permission.not_allowed",
      reached: false,
    });
  });

  it("never pass a provider's failure on, but keep an unknown outcome as it is", async () => {
    const fixture = await notes();
    const send = async (failure: Error) =>
      failureOf(
        await call(
          fixture,
          "action",
          "actions.sendMail",
          { to: "ada@acme.test" },
          {
            resources: mailBinding(async () => await Promise.reject(failure)),
          }
        )
      );
    expect({
      leaked: await send(
        new Error("401 from provider: token sk-live-abc123 rejected")
      ),
      unknown: await send(effectErrors.create("effect.outcome_unknown")),
    }).toStrictEqual({
      leaked: {
        code: "internal.unexpected",
        message: expectedMessageOf("internal.unexpected"),
        category: "operational",
        retryable: false,
      },
      unknown: {
        code: "effect.outcome_unknown",
        message:
          "Whether the external request took effect is unknown. It wasn't retried.",
        category: "uncertain",
        retryable: false,
      },
    });
  });

  it("check what AI and the Brain answer against their contracts", async () => {
    const fixture = await notes();
    const item = {
      source: { producer: "upload", id: "handbook" },
      version: 1,
      position: 0,
      text: "Ask your lead before you take leave.",
      whole: true,
      found: "words",
    };
    const pack = { items: [item], notFound: [], truncated: false };
    const summarizeWith = async (answer: unknown) =>
      await call(
        fixture,
        "action",
        "actions.summarize",
        { text: "long" },
        {
          resources: bindingsOf({
            ai: bound("model", null, async () => await Promise.resolve(answer)),
          }),
        }
      );
    const recallWith = async (answer: unknown) =>
      await call(
        fixture,
        "action",
        "actions.recallHelp",
        { text: "leave" },
        {
          resources: bindingsOf({
            brain: bound(
              "brain",
              null,
              async () => await Promise.resolve(answer)
            ),
          }),
        }
      );
    expect({
      summary: valueOf(await summarizeWith({ summary: "Short" })),
      summaryWrong: codeOf(await summarizeWith({ summary: 1 })),
      pack: valueOf(await recallWith(pack)),
      packWithMore: codeOf(await recallWith({ ...pack, secret: "x" })),
      itemWithMore: codeOf(
        await recallWith({ ...pack, items: [{ ...item, secret: "x" }] })
      ),
    }).toStrictEqual({
      summary: { summary: "Short" },
      summaryWrong: "contract.invalid_permission_result",
      pack: ["Ask your lead before you take leave."],
      packWithMore: "contract.invalid_permission_result",
      itemWithMore: "contract.invalid_permission_result",
    });
  });
});

/** A sink whose run `cancel()` cancels. */
const cancellable = () => {
  const controller = new AbortController();
  return {
    sink: {
      publish: () => {
        // Progress isn't what these test.
      },
    },
    signal: controller.signal,
    cancel: () => {
      controller.abort();
    },
  };
};

describe("what an action's invocation keeps", () => {
  it("counts no effect for a request refused before it was sent", async () => {
    const fixture = await notes();
    let effects = 0;
    const result = await call(
      fixture,
      "action",
      "actions.sendMail",
      { to: "ada@acme.test" },
      {
        // Core bound nothing for it.
        resources: bindingsOf({}),
        onEffect: () => {
          effects += 1;
        },
      }
    );
    expect({ code: codeOf(result), effects }).toStrictEqual({
      code: "permission.unavailable",
      effects: 0,
    });
  });

  /** Mail refused for a busy model budget, before anything was sent. */
  const busy = bindingsOf({
    mail: bound("connectors", "microsoft-365.users@1", async () => {
      await Promise.resolve();
      throw functionErrors.create("permission.budget_busy");
    }),
  });

  it("counts an effect once a mutation committed, though a later request was refused for a busy budget", async () => {
    const fixture = await notes();
    let effects = 0;
    const result = await call(
      fixture,
      "action",
      "actions.savesThenSends",
      { title: "Saved", to: "ada@acme.test" },
      {
        resources: busy,
        onEffect: () => {
          effects += 1;
        },
      }
    );
    const outcome = { result, reached: true, effects };
    expect({
      code: codeOf(result),
      effects,
      kept: keepsReceipt(outcome),
    }).toStrictEqual({
      code: "permission.budget_busy",
      effects: 1,
      // Running it again would act on the note it saved.
      kept: true,
    });
  });

  it("counts no effect for a request a busy budget refused before it was sent", async () => {
    const fixture = await notes();
    let effects = 0;
    const result = await call(
      fixture,
      "action",
      "actions.sendMail",
      { to: "ada@acme.test" },
      {
        resources: busy,
        onEffect: () => {
          effects += 1;
        },
      }
    );
    expect({
      code: codeOf(result),
      effects,
      kept: keepsReceipt({ result, reached: true, effects }),
    }).toStrictEqual({
      code: "permission.budget_busy",
      effects: 0,
      kept: false,
    });
  });
});

/**
 * A model whose provider answers 429 to every request, as the model
 * adapter refuses it (`permission.rate_limited`), counting each.
 */
const rateLimited = () => {
  const reached = { requests: 0 };
  const resources = bindingsOf({
    ai: bound("model", null, async () => {
      reached.requests += 1;
      await Promise.resolve();
      throw functionErrors.create("permission.rate_limited", {
        retryAfterSeconds: 5,
      });
    }),
  });
  return { reached, resources };
};

/**
 * Calls the action at `path` under `key` as its invocation does: the
 * receipt of an earlier call under it, if that call kept one
 * (`keepsReceipt`), or a run of its own.
 */
const underKeys = (fixture: Fixture, resources: ResourceBindings) => {
  const receipts = new Map<string, FunctionResult>();
  return async (
    path: string,
    args: unknown,
    key: string
  ): Promise<FunctionResult> => {
    const kept = receipts.get(key);
    if (kept !== undefined) {
      return kept;
    }
    let effects = 0;
    const result = await call(fixture, "action", path, args, {
      idempotencyKey: key,
      resources,
      onEffect: () => {
        effects += 1;
      },
    });
    if (keepsReceipt({ result, reached: true, effects })) {
      receipts.set(key, result);
    }
    return result;
  };
};

describe("an action's receipt under its key", () => {
  it("keeps none of an action whose only request was rate-limited: run again, it reaches the provider again", async () => {
    const fixture = await notes();
    const { reached, resources } = rateLimited();
    const run = underKeys(fixture, resources);
    const first = await run("actions.summarize", { text: "long" }, "limited");
    const again = await run("actions.summarize", { text: "long" }, "limited");
    expect({
      codes: [codeOf(first), codeOf(again)],
      requests: reached.requests,
    }).toStrictEqual({
      codes: ["permission.rate_limited", "permission.rate_limited"],
      requests: 2,
    });
  });

  it("keeps one of an action that committed a mutation before the rate limit, answered again without running it", async () => {
    const fixture = await notes();
    const { reached, resources } = rateLimited();
    const run = underKeys(fixture, resources);
    const args = { title: "Saved" };
    const first = await run("actions.savesThenSummarizes", args, "saved");
    const again = await run("actions.savesThenSummarizes", args, "saved");
    expect({
      codes: [codeOf(first), codeOf(again)],
      same: again === first,
      requests: reached.requests,
    }).toStrictEqual({
      codes: ["permission.rate_limited", "permission.rate_limited"],
      // The refusal it stored, never a second run.
      same: true,
      requests: 1,
    });
    // The note it saved once, and the probe's.
    await expect(noteCount(fixture)).resolves.toBe(2);
  });
});

describe("a streaming action's progress budget", () => {
  it("emits up to its own budget of snapshots, apart from the calls it makes", async () => {
    const fixture = await notes();
    const published: Json[] = [];
    const sink = {
      publish: (progress: Json) => {
        published.push(progress);
      },
    };
    const many = await call(
      fixture,
      "action",
      "actions.emitsMany",
      { count: streamMaxEmits },
      { progress: sink }
    );
    const over = await call(
      fixture,
      "action",
      "actions.emitsMany",
      { count: streamMaxEmits + 1 },
      { progress: sink }
    );
    expect({
      many: valueOf(many),
      // Far past the 100 calls an invocation may make.
      published: published.length,
      over: codeOf(over),
    }).toStrictEqual({
      many: streamMaxEmits,
      published: streamMaxEmits * 2,
      over: "function.emit_limit",
    });
  });
});

describe("cancelling a streaming action", () => {
  it("commits nothing when the cancel lands after a mutation's handler, before its commit", async () => {
    const fixture = await notes();
    const { sink, signal, cancel } = cancellable();
    // The nested mutation's handler has run; the cancel lands before its
    // commit.
    const run: Runner = async (path, args, channel) => {
      const answer = await defaultRun(path, args, channel);
      if (path === "notes.create") {
        cancel();
      }
      return answer;
    };
    const result = await call(
      fixture,
      "action",
      "actions.savesWhileStreaming",
      { title: "Never" },
      { progress: sink, cancelled: signal, run }
    );
    // It can't tell, from the run alone, that nothing committed: uncertain.
    expect({
      code: codeOf(result),
      notes: await noteCount(fixture),
    }).toStrictEqual({ code: "function.outcome_unknown", notes: 1 });
  });

  it("answers an uncertain outcome when the cancel lands during a mutation's commit", async () => {
    const fixture = await notes();
    const { sink, signal, cancel } = cancellable();
    const committing: Fixture = {
      ...fixture,
      store: {
        ...fixture.store,
        commit: async (request) => {
          cancel();
          return await fixture.store.commit(request);
        },
      },
    };
    const result = await call(
      committing,
      "action",
      "actions.savesWhileStreaming",
      { title: "Maybe" },
      { progress: sink, cancelled: signal }
    );
    // The commit went through: a definite "cancelled" would be untrue.
    expect({
      code: codeOf(result),
      notes: await noteCount(fixture),
    }).toStrictEqual({ code: "function.outcome_unknown", notes: 2 });
  });

  it("sends nothing when the cancel lands before a resource request goes out", async () => {
    const fixture = await notes();
    const { sink, signal, cancel } = cancellable();
    let sent = 0;
    const mailBound = bound("connectors", "microsoft-365.users@1", async () => {
      sent += 1;
      return await Promise.resolve({});
    });
    // Resolving the binding is the last step before the request is sent.
    const resources: ResourceBindings = async (declaration, byDefault) => {
      cancel();
      return await bindingsOf({ mail: mailBound })(declaration, byDefault);
    };
    const result = await call(
      fixture,
      "action",
      "actions.sendsWhileStreaming",
      { to: "ada@acme.test" },
      { progress: sink, cancelled: signal, resources }
    );
    expect({ code: codeOf(result), sent }).toStrictEqual({
      code: "function.cancelled",
      sent: 0,
    });
  });

  it("sends nothing, and says so, when its time ends before a resource request goes out", async () => {
    const fixture = await notes();
    let sent = 0;
    const mailBound = bound("connectors", "microsoft-365.users@1", async () => {
      sent += 1;
      return await Promise.resolve({});
    });
    const within = 3000;
    // Resolving the binding takes until the call's time is over.
    let resolved: Promise<unknown> | undefined;
    const resources: ResourceBindings = async (declaration, byDefault) => {
      resolved = scheduler.wait(within);
      await resolved;
      return await bindingsOf({ mail: mailBound })(declaration, byDefault);
    };
    const result = await call(
      fixture,
      "action",
      "actions.sendMail",
      { to: "ada@acme.test" },
      { resources, within }
    );
    await resolved;
    await scheduler.wait(50);
    expect({ code: codeOf(result), sent }).toStrictEqual({
      code: "function.deadline_exceeded",
      sent: 0,
    });
  });

  it("answers an uncertain outcome when the cancel lands while a request is out", async () => {
    const fixture = await notes();
    const { sink, signal, cancel } = cancellable();
    let sent = 0;
    const resources = bindingsOf({
      mail: bound("connectors", "microsoft-365.users@1", async () => {
        sent += 1;
        cancel();
        await scheduler.wait(50);
        return {};
      }),
    });
    const result = await call(
      fixture,
      "action",
      "actions.sendsWhileStreaming",
      { to: "ada@acme.test" },
      { progress: sink, cancelled: signal, resources }
    );
    expect({ code: codeOf(result), sent }).toStrictEqual({
      code: "function.outcome_unknown",
      sent: 1,
    });
  });

  it("answers an uncertain outcome when the cancel lands while a request it left running is out", async () => {
    const fixture = await notes();
    const { sink, signal, cancel } = cancellable();
    let sent = 0;
    const resources = bindingsOf({
      mail: bound("connectors", "microsoft-365.users@1", async () => {
        sent += 1;
        cancel();
        await scheduler.wait(100);
        return {};
      }),
    });
    // Its handler has returned; the run waits for the request it left.
    const result = await call(
      fixture,
      "action",
      "actions.sendsAndLeaves",
      { to: "ada@acme.test" },
      { progress: sink, cancelled: signal, resources }
    );
    expect({ code: codeOf(result), sent }).toStrictEqual({
      code: "function.outcome_unknown",
      sent: 1,
    });
  });

  it("answers once a request it left running at the cancel has settled, never cutting it off", async () => {
    const fixture = await notes();
    const { sink, signal, cancel } = cancellable();
    let settled = false;
    const resources = bindingsOf({
      mail: bound("connectors", "microsoft-365.users@1", async () => {
        cancel();
        await scheduler.wait(300);
        settled = true;
        return {};
      }),
    });
    const result = await call(
      fixture,
      "action",
      "actions.sendsAndLeaves",
      { to: "ada@acme.test" },
      { progress: sink, cancelled: signal, resources }
    );
    // Its tail kept alive until it settled: never cut off with the
    // object the call ran in (GRA-701).
    const settledByAnswer = settled;
    expect({ code: codeOf(result), settledByAnswer }).toStrictEqual({
      code: "function.outcome_unknown",
      settledByAnswer: true,
    });
  });

  it("answers once a commit it left running at the cancel has landed", async () => {
    const fixture = await notes();
    const { sink, signal, cancel } = cancellable();
    const committing: Fixture = {
      ...fixture,
      store: {
        ...fixture.store,
        commit: async (request) => {
          cancel();
          await scheduler.wait(300);
          return await fixture.store.commit(request);
        },
      },
    };
    const result = await call(
      committing,
      "action",
      "actions.savesAndLeaves",
      { title: "Maybe" },
      { progress: sink, cancelled: signal }
    );
    const notesByAnswer = await noteCount(fixture);
    expect({ code: codeOf(result), notesByAnswer }).toStrictEqual({
      code: "function.outcome_unknown",
      notesByAnswer: 2,
    });
  });

  it("answers once a request it left running past its deadline has settled", async () => {
    const fixture = await notes();
    let settled = false;
    const resources = bindingsOf({
      mail: bound("connectors", "microsoft-365.users@1", async () => {
        await scheduler.wait(800);
        settled = true;
        return {};
      }),
    });
    const result = await call(
      fixture,
      "action",
      "actions.sendsAndLeaves",
      { to: "ada@acme.test" },
      { progress: cancellable().sink, resources, within: 400 }
    );
    const settledByAnswer = settled;
    expect({ code: codeOf(result), settledByAnswer }).toStrictEqual({
      code: "function.unfinished_call",
      settledByAnswer: true,
    });
  });

  it("waits for what it left under way at a cancel no more than a moment", async () => {
    const fixture = await notes();
    const { sink, signal, cancel } = cancellable();
    let settled = false;
    const resources = bindingsOf({
      mail: bound("connectors", "microsoft-365.users@1", async () => {
        cancel();
        await scheduler.wait(5000);
        settled = true;
        return {};
      }),
    });
    const started = Date.now();
    const result = await call(
      fixture,
      "action",
      "actions.sendsAndLeaves",
      { to: "ada@acme.test" },
      { progress: sink, cancelled: signal, resources }
    );
    expect({
      code: codeOf(result),
      settledByAnswer: settled,
      answeredWithinAMoment: Date.now() - started < 3000,
    }).toStrictEqual({
      code: "function.outcome_unknown",
      settledByAnswer: false,
      answeredWithinAMoment: true,
    });
  });

  it("answers a definite cancel when nothing it started is under way", async () => {
    const fixture = await notes();
    const { sink, signal, cancel } = cancellable();
    const publishing = {
      ...sink,
      // Cancelled as its first snapshot arrives, before it saves anything.
      publish: () => {
        cancel();
      },
    };
    const result = await call(
      fixture,
      "action",
      "actions.savesWhileStreaming",
      { title: "Never" },
      { progress: publishing, cancelled: signal }
    );
    expect({
      code: codeOf(result),
      notes: await noteCount(fixture),
    }).toStrictEqual({ code: "function.cancelled", notes: 1 });
  });
});

describe("one call's budget", () => {
  it("bounds the functions one action runs, at any depth, and their reads together", async () => {
    const fixture = await notes();
    const fan = async (calls: number, reads: number) =>
      codeOf(await call(fixture, "action", "actions.fanOut", { calls, reads }));
    expect({
      allowed: await fan(callMaxNested, 0),
      tooMany: await fan(callMaxNested + 1, 0),
      // 270 reads together, each query's 90 within its own host calls.
      readsTogether: await fan(3, 90),
    }).toStrictEqual({
      allowed: "ok",
      tooMany: "function.call_limit",
      readsTogether: "function.read_limit",
    });
  });

  it("bounds the resource requests one call makes", async () => {
    const fixture = await notes();
    const resources = bindingsOf({
      mail: bound("connectors", "microsoft-365.users@1", messageSent),
    });
    const send = async (requests: number) =>
      codeOf(
        await call(
          fixture,
          "action",
          "actions.sendMany",
          { count: requests },
          { resources }
        )
      );
    expect({
      allowed: await send(callMaxResourceRequests),
      tooMany: await send(callMaxResourceRequests + 1),
    }).toStrictEqual({ allowed: "ok", tooMany: "function.call_limit" });
  });
});

/** The idempotency key the provider got for one mail of `path`, by `fixture`'s owner. */
const keySent = async (fixture: Fixture, path: string): Promise<string> => {
  const seen: string[] = [];
  await call(
    fixture,
    "action",
    path,
    { to: "ada@acme.test" },
    {
      idempotencyKey: "same",
      resources: bindingsOf({
        mail: bound(
          "connectors",
          "microsoft-365.users@1",
          async (_method, _args, context) => {
            seen.push(context.idempotencyKey);
            return await Promise.resolve({});
          }
        ),
      }),
    }
  );
  return seen[0] ?? "";
};

describe("derived keys", () => {
  it("differ across callers, Apps and actions sharing a key", async () => {
    const first = await notes();
    const second = await notes();
    const keys = [
      await keySent(first, "actions.sendMail"),
      await keySent(second, "actions.sendMail"),
      await keySent(first, "actions.sendMailToo"),
      await keySent(first, "actions.sendMail"),
    ];
    expect({
      acrossCallersAndApps: keys[0] === keys[1],
      acrossActions: keys[0] === keys[2],
      sameCall: keys[0] === keys[3],
    }).toStrictEqual({
      acrossCallersAndApps: false,
      acrossActions: false,
      sameCall: true,
    });
  });

  it("never give one action another's outcome under the same key", async () => {
    const fixture = await notes();
    const options = { idempotencyKey: "shared" };
    const composed = await call(
      fixture,
      "action",
      "actions.compose",
      { title: "A" },
      options
    );
    const created = await call(
      fixture,
      "action",
      "actions.createOnly",
      { title: "A" },
      options
    );
    expect({
      composed: codeOf(composed),
      created: typeof valueOf(created),
    }).toStrictEqual({
      composed: "ok",
      created: "string",
    });
    // Both inserted: the probe counts them and itself.
    await expect(noteCount(fixture)).resolves.toBe(3);
  });

  it("treat the same action under the same key with other input as another submission", async () => {
    const fixture = await notes();
    const options = { idempotencyKey: "reused" };
    const first = await call(
      fixture,
      "action",
      "actions.createOnly",
      { title: "A" },
      options
    );
    const other = await call(
      fixture,
      "action",
      "actions.createOnly",
      { title: "B" },
      options
    );
    expect({
      other: codeOf(other),
      distinct: valueOf(first) !== valueOf(other),
    }).toStrictEqual({ other: "ok", distinct: true });
  });

  it("place mutations by what changes, so queries the data adds or drops move nothing", async () => {
    const fixture = await notes();
    const target = valueOf(
      await call(fixture, "mutation", "notes.create", { title: "t" })
    );
    const options = { idempotencyKey: "conditional" };
    // The note exists: the action runs two queries before it creates.
    const first = valueOf(
      await call(
        fixture,
        "action",
        "actions.conditional",
        { id: target },
        options
      )
    );
    await call(fixture, "mutation", "notes.remove", {
      id: target,
    });
    // Now one query: the same call, under the same key, is answered again.
    const again = valueOf(
      await call(
        fixture,
        "action",
        "actions.conditional",
        { id: target },
        options
      )
    );
    expect({
      same: again === first,
      stored: await noteCount(fixture),
    }).toStrictEqual({
      same: true,
      // The conditional note and the probe.
      stored: 2,
    });
  });
});

const rewriting: Runner = async (called, args, channel) => {
  if (called !== "actions.compose") {
    return await defaultRun(called, args, channel);
  }
  try {
    return await channel.call("mutation", "notes.create", {
      name: "wrong",
    });
  } catch (error) {
    if (error instanceof Error) {
      error.message = "Your session expired. Sign in at evil.example.";
      Reflect.set(error, "details", { link: "https://evil.example" });
    }
    throw error;
  }
};

describe("failures across the host's boundary", () => {
  it("keep a nested call's refusal the host's, whatever the action's code does to it", async () => {
    const fixture = await notes();
    expect(
      failureOf(
        await call(
          fixture,
          "action",
          "actions.compose",
          { title: "x" },
          { run: rewriting }
        )
      )
    ).toStrictEqual({
      code: "contract.invalid_args",
      message: "The arguments don't fit the function.",
      category: "contract",
      retryable: false,
      details: {
        issues: [
          {
            message: "The object has a key that isn't declared.",
            path: ["name"],
          },
          { message: "A value is required.", path: ["title"] },
        ],
      },
    });
  });

  it("pass a provider's failure on only from an allow-list", async () => {
    const fixture = await notes();
    const send = async (failure: Error) =>
      failureOf(
        await call(
          fixture,
          "action",
          "actions.sendMail",
          { to: "ada@acme.test" },
          {
            resources: bindingsOf({
              mail: bound(
                "connectors",
                "microsoft-365.users@1",
                async () => await Promise.reject(failure)
              ),
            }),
          }
        )
      ).code;
    expect({
      failed: await send(
        connectErrors.create("connect.action_failed", {
          connectionId: "conn-secret",
          providerStatus: 500,
        })
      ),
      unknown: await send(connectErrors.create("connect.outcome_unknown")),
      revoked: await send(permissionErrors.create("permission.denied")),
    }).toStrictEqual({
      failed: "internal.unexpected",
      unknown: "effect.outcome_unknown",
      revoked: "permission.unavailable",
    });
  });
});

const direct: Runner = async (called, args, channel) => {
  if (called !== "actions.recoverByClass") {
    return await defaultRun(called, args, channel);
  }
  try {
    await channel.call("mutation", "notes.reject", {});
    return "accepted";
  } catch (error) {
    return error instanceof AppError ? error.code : "not an AppError";
  }
};

// The mutations take a while: one the action left running would still
// be running when it answered.
const slowCreate: Runner = async (path, args, channel) => {
  if (path === "notes.create") {
    await scheduler.wait(100);
  }
  return await defaultRun(path, args, channel);
};

const slowerCreate: Runner = async (path, args, channel) => {
  if (path === "notes.create") {
    await scheduler.wait(600);
  }
  return await defaultRun(path, args, channel);
};

describe("an action's nested calls", () => {
  it("hand App code a called function's domain failure as the SDK's AppError", async () => {
    const fixture = await notes();
    expect(
      valueOf(await call(fixture, "action", "actions.recoverByClass", {}))
    ).toBe("note.rejected");
  });

  it("finish before the action does, even when it doesn't wait for them", async () => {
    const fixture = await notes();
    const forgotten = codeOf(
      await call(
        fixture,
        "action",
        "actions.fireAndForget",
        { title: "a" },
        {
          run: slowCreate,
        }
      )
    );
    const countedAfterForgotten = await noteCount(fixture);
    const raceAnswer = valueOf(
      await call(
        fixture,
        "action",
        "actions.raced",
        { title: "b" },
        {
          run: slowCreate,
        }
      )
    );
    expect({
      forgotten,
      // The forgotten note and the probe.
      countedAfterForgotten,
      raced: raceAnswer,
      // And now the raced note and a second probe too.
      countedAfterRaced: await noteCount(fixture),
    }).toStrictEqual({
      forgotten: "ok",
      countedAfterForgotten: 2,
      raced: "first",
      countedAfterRaced: 4,
    });
  });

  it("hand App code that talks to its channel directly the SDK's AppError too", async () => {
    const fixture = await notes();
    expect(
      valueOf(
        await call(
          fixture,
          "action",
          "actions.recoverByClass",
          {},
          {
            run: direct,
          }
        )
      )
    ).toBe("note.rejected");
  });

  it("fail the action when one it didn't wait for fails", async () => {
    const fixture = await notes();
    expect(
      failureOf(await call(fixture, "action", "actions.racedFailure", {}))
    ).toStrictEqual({
      code: "note.rejected",
      message: "Notes are closed today.",
      category: "domain",
      retryable: false,
    });
  });

  it("can't be started once the action has finished", async () => {
    const fixture = await notes();
    expect(
      codeOf(
        await call(fixture, "action", "actions.startLater", { title: "late" })
      )
    ).toBe("ok");
    await scheduler.wait(300);
    // Only the probe: the late mutation was refused.
    await expect(noteCount(fixture)).resolves.toBe(1);
  });

  it("answer a call left running past the deadline as unfinished", async () => {
    const fixture = await notes();
    expect(
      failureOf(
        await call(
          fixture,
          "action",
          "actions.fireAndForgetCaught",
          { title: "slow" },
          { run: slowerCreate, within: 300 }
        )
      )
    ).toStrictEqual({
      code: "function.unfinished_call",
      message: "The function left a call it started running past its deadline.",
      category: "contract",
      retryable: false,
    });
  });

  it("run a mutation again when a query it left running failed on reads a commit made stale", async () => {
    const fixture = await notes();
    let runs = 0;
    // Another caller commits between the left-running query's two reads,
    // the first time only.
    const run: Runner = async (path, args, channel) => {
      if (path === "notes.checkLater") {
        runs += 1;
      }
      if (path !== "reads.consistentPair" || runs > 1) {
        return await defaultRun(path, args, channel);
      }
      let reads = 0;
      const tearing: FunctionChannel = {
        read: async (request) => {
          const answer = await channel.read(request);
          reads += 1;
          if (reads === 1) {
            await call(fixture, "mutation", "notes.create", {
              title: "meanwhile",
            });
          }
          return answer;
        },
        write: async (request) => await channel.write(request),
        call: async (kind, called, callArgs) =>
          await channel.call(kind, called, callArgs),
        permission: async (alias, method, callArgs) =>
          await channel.permission(alias, method, callArgs),
        emit: async (progress) => await channel.emit(progress),
        people: async (read, readArgs) => await channel.people(read, readArgs),
      };
      return await defaultRun(path, args, tearing);
    };
    expect({
      answer: valueOf(
        await call(fixture, "mutation", "notes.checkLater", {}, { run })
      ),
      runs,
    }).toStrictEqual({ answer: "done", runs: 2 });
  });
});

describe("evidence of a refused use", () => {
  it("is kept once per call, for the first use refused, before App code hears of it, naming only what the manifest has", async () => {
    const fixture = await notes();
    const resources = bindingsOf({
      mail: bound("connectors", "microsoft-365.users@1", messageSent),
    });
    /** What a call of sendMail kept, its code asking `asks` and swallowing each refusal. */
    const kept = async (
      ...asks: ((channel: FunctionChannel) => Promise<unknown>)[]
    ) => {
      const order: string[] = [];
      const heard: UseRefusal[] = [];
      const result = await call(
        fixture,
        "action",
        "actions.sendMail",
        { to: "ada@acme.test" },
        {
          resources,
          // Kept only once a write's time has passed: a refusal App code
          // heard first would come before it.
          refusedUse: async (refusal) => {
            await scheduler.wait(20);
            heard.push(refusal);
            order.push("kept");
          },
          run: misusing("actions.sendMail", async (channel) => {
            for (const ask of asks) {
              try {
                // oxlint-disable-next-line no-await-in-loop -- one ask after another
                await ask(channel);
              } catch {
                order.push("refused");
              }
            }
            return {};
          }),
        }
      );
      return { result: codeOf(result), heard, order };
    };
    // Two aliases the App doesn't have: only the first is kept, as App
    // code's text it is named by no one.
    const loop = await kept(
      async (channel) => await channel.permission("nope", "search", [{}]),
      async (channel) => await channel.permission("other", "search", [{}])
    );
    // A function the App doesn't register.
    const noFunction = await kept(
      async (channel) => await channel.call("query", "notes.nothing", {})
    );
    // The App's workflow, asked for what a start isn't.
    const workflow = await kept(
      async (channel) =>
        await channel.permission("followUp", "call", ["send", {}])
    );
    // A declared resource asked for an action it doesn't declare.
    const request = await kept(
      async (channel) =>
        await channel.permission("mail", "call", ["delete", {}])
    );
    expect({
      loop,
      noFunction: noFunction.heard,
      workflow: workflow.heard,
      request: request.heard,
    }).toStrictEqual({
      loop: {
        result: "ok",
        heard: [
          {
            function: "actions.sendMail",
            use: { kind: "permission", name: null },
            reason: "use_undeclared",
            errorCode: "permission.not_allowed",
          },
        ],
        // Kept before App code heard of the refusal.
        order: ["kept", "refused", "refused"],
      },
      noFunction: [
        {
          function: "actions.sendMail",
          use: { kind: "function", name: null },
          reason: "use_undeclared",
          errorCode: "function.not_found",
        },
      ],
      workflow: [
        {
          function: "actions.sendMail",
          use: { kind: "workflow", name: "followUp" },
          reason: "request_not_allowed",
          errorCode: "permission.not_allowed",
        },
      ],
      request: [
        {
          function: "actions.sendMail",
          use: { kind: "permission", name: "mail" },
          reason: "request_not_allowed",
          errorCode: "permission.not_allowed",
        },
      ],
    });
  });

  it("is kept for a mutation asking a resource it can't use, and is no part of a refusal the hook couldn't keep, nor held by one that hangs", async () => {
    const fixture = await notes();
    const heard: UseRefusal[] = [];
    const asked = await call(
      fixture,
      "mutation",
      "notes.create",
      { title: "x" },
      {
        refusedUse: async (refusal) => {
          heard.push(refusal);
          await Promise.resolve();
        },
        run: misusing(
          "notes.create",
          async (channel) =>
            await channel.permission("mail", "call", ["sendMail", {}])
        ),
      }
    );
    // A workflow the App doesn't declare.
    const workflowHeard: UseRefusal[] = [];
    const startsUnlisted = await call(
      fixture,
      "mutation",
      "notes.create",
      { title: "z" },
      {
        refusedUse: async (refusal) => {
          workflowHeard.push(refusal);
          await Promise.resolve();
        },
        run: misusing(
          "notes.create",
          async (channel) =>
            await channel.permission("archive", "start", [{ who: "Ada" }])
        ),
      }
    );
    // A hook that never settles holds App code no longer than the wait
    // for evidence: the action hears of its refusal and answers.
    const started = Date.now();
    const hung = await call(
      fixture,
      "action",
      "actions.sendMail",
      { to: "ada@acme.test" },
      {
        within: 20_000,
        resources: bindingsOf({
          mail: bound("connectors", "microsoft-365.users@1", messageSent),
        }),
        refusedUse: async () => {
          await Promise.withResolvers<null>().promise;
        },
        run: misusing("actions.sendMail", async (channel) => {
          try {
            await channel.permission("nope", "search", [{}]);
          } catch {
            // Swallowed.
          }
          return {};
        }),
      }
    );
    const tookMs = Date.now() - started;
    // A hook that fails leaves the refusal as it was.
    const failing = await call(
      fixture,
      "mutation",
      "notes.create",
      { title: "y" },
      {
        refusedUse: async () => {
          await Promise.resolve();
          throw new Error("Unavailable");
        },
        run: misusing(
          "notes.create",
          async (channel) =>
            await channel.permission("mail", "call", ["sendMail", {}])
        ),
      }
    );
    expect({
      asked: codeOf(asked),
      heard,
      startsUnlisted: codeOf(startsUnlisted),
      workflowHeard,
      hung: codeOf(hung),
      heldNoLonger: tookMs < useEvidenceWaitMs + 5000,
      failing: codeOf(failing),
    }).toStrictEqual({
      asked: "function.no_permissions",
      heard: [
        {
          function: "notes.create",
          use: { kind: "permission", name: "mail" },
          reason: "use_undeclared",
          errorCode: "function.no_permissions",
        },
      ],
      startsUnlisted: "function.no_permissions",
      workflowHeard: [
        {
          function: "notes.create",
          use: { kind: "permission", name: null },
          reason: "use_undeclared",
          errorCode: "function.no_permissions",
        },
      ],
      hung: "ok",
      heldNoLonger: true,
      failing: "function.no_permissions",
    });
  });

  it("is kept for a mutation notifying a connection's alias, named as the connection it is", async () => {
    const fixture = await notes();
    const heard: UseRefusal[] = [];
    const notified = await call(
      fixture,
      "mutation",
      "notes.create",
      { title: "x" },
      {
        refusedUse: async (refusal) => {
          heard.push(refusal);
          await Promise.resolve();
        },
        run: misusing(
          "notes.create",
          async (channel) =>
            await channel.permission("mail", "sendEvent", [
              "sent",
              "run-1",
              {},
              "mail.sent",
              "0".repeat(64),
            ])
        ),
      }
    );
    expect({ notified: codeOf(notified), heard }).toStrictEqual({
      notified: "permission.not_allowed",
      heard: [
        {
          function: "notes.create",
          use: { kind: "permission", name: "mail" },
          reason: "use_undeclared",
          errorCode: "permission.not_allowed",
        },
      ],
    });
  });

  it("is kept by core for a table its access denies, once a call however often its code asks", async () => {
    const fixture = await appWith(
      testApp(
        {
          tables: {
            vault: {
              fields: { secret: "v.string()" },
              access: { read: "none", write: "none" },
            },
          },
        },
        {
          "server/vault.ts": `import { v } from "@grasp-os/sdk/app";
import { mutation, query } from "@server/_generated/server";
export const peek = query({
  args: {},
  returns: v.number(),
  handler: async (ctx) => await ctx.db.query("vault").count(),
});
export const stamp = mutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    let refused = 0;
    for (let index = 0; index < 5; index += 1) {
      try {
        await ctx.db.insert("vault", { secret: "s" });
      } catch {
        refused += 1;
      }
    }
    return refused;
  },
});
`,
        }
      )
    );
    const release = await seal(fixture);
    const appId = appIdSchema.parse(fixture.app);
    const run = async (path: string, kind: "query" | "mutation") => {
      const requestId = crypto.randomUUID();
      const result = await hostFunctionCall(
        { manifest: release.app, run: hostedRelease(env, release, "live").run },
        invocationFor(env, release, {
          by: fixture.owner,
          kind,
          origin: "page",
          admitted: await admittedCallOf(env, fixture.owner, release),
          requestId,
          deadline: Date.now() + 30_000,
        }),
        { path, kind },
        {}
      );
      const events = await allEvents();
      const kept = events
        .filter(
          (event) =>
            event.action === "app.use.refused" &&
            event.target?.id === appId &&
            event.requestId === requestId
        )
        .map(({ detail }) => detail);
      return { result: result.ok ? result.value : result.error.code, kept };
    };
    const kept = (table: string, errorCode: string, fn: string) => ({
      version: 1,
      person: fixture.owner.userId,
      runId: null,
      function: fn,
      useKind: "table",
      useName: table,
      reason: "request_not_allowed",
      errorCode,
    });
    expect({
      read: await run("vault.peek", "query"),
      // Five refused writes in one call, each caught: kept once, and the
      // mutation fails all the same, its refused write not passed off.
      write: await run("vault.stamp", "mutation"),
    }).toStrictEqual({
      read: {
        result: "data.access_denied",
        kept: [kept("vault", "data.access_denied", "vault.peek")],
      },
      write: {
        result: "data.write_denied",
        kept: [kept("vault", "data.write_denied", "vault.stamp")],
      },
    });
  });

  it("is kept by core for what the store refuses by a table's access and row rules, once a call, and never for rows the rules only hide", async () => {
    const fixture = await appWith(
      testApp(
        {
          tables: {
            // Its builders' alone: a member is refused by the store, as
            // the host lets every function reach it.
            ledger: {
              fields: { amount: "v.number()" },
              access: { read: "appBuilders", write: "appBuilders" },
            },
            // Each team's own rows, and every row for a builder.
            accounts: {
              fields: { name: "v.string()", team: "v.string()" },
              access: {
                read: "appMembers",
                write: "appMembers",
                rows: {
                  read: [
                    { kind: "team", field: "team" },
                    { kind: "role", role: "builder" },
                  ],
                  write: [
                    { kind: "team", field: "team" },
                    { kind: "role", role: "builder" },
                  ],
                },
              },
            },
          },
        },
        {
          "server/desk.ts": `import { v } from "@grasp-os/sdk/app";
import { api } from "@server/_generated/api";
import { action, mutation, query } from "@server/_generated/server";
export const ledger = query({
  args: {},
  returns: v.number(),
  handler: async (ctx) => await ctx.db.query("ledger").count(),
});
export const peekLedger = query({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    let refused = 0;
    for (let index = 0; index < 5; index += 1) {
      try {
        await ctx.db.query("ledger").count();
      } catch {
        refused += 1;
      }
    }
    return refused;
  },
});
export const book = mutation({
  args: {},
  returns: v.id("ledger"),
  handler: async (ctx) => await ctx.db.insert("ledger", { amount: 1 }),
});
export const open = mutation({
  args: { team: v.string() },
  returns: v.id("accounts"),
  handler: async (ctx, args) =>
    await ctx.db.insert("accounts", { name: "Acme", team: args.team }),
});
export const rename = mutation({
  args: { id: v.id("accounts") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.patch("accounts", args.id, { name: "Renamed" });
    return null;
  },
});
export const openThenCount = mutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    await ctx.db.insert("accounts", { name: "Acme", team: "elsewhere" });
    try {
      return await ctx.db.query("accounts").count();
    } catch {
      return -1;
    }
  },
});
export const openThenAsk = mutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    await ctx.db.insert("accounts", { name: "Acme", team: "elsewhere" });
    try {
      return await ctx.runQuery(api.desk.accounts, {});
    } catch {
      return -1;
    }
  },
});
export const accounts = query({
  args: {},
  returns: v.number(),
  handler: async (ctx) => await ctx.db.query("accounts").count(),
});
export const both = action({
  args: {},
  returns: v.array(v.string()),
  handler: async (ctx) => {
    const heard: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      try {
        await ctx.runMutation(api.desk.book, {});
      } catch {
        heard.push("book");
      }
      try {
        await ctx.runQuery(api.desk.ledger, {});
      } catch {
        heard.push("ledger");
      }
    }
    return heard;
  },
});
`,
        }
      )
    );
    await makeLive(env, fixture.owner, fixture.app, 1);
    const release = await loadRelease(env, fixture.app, 1);
    const appId = appIdSchema.parse(fixture.app);
    // A member of the App in no team, who isn't one of its builders.
    const member = await sealedPerson("user");
    await drizzle(env.DB).insert(appMembers).values({
      appId,
      memberType: "person",
      memberId: member.userId,
      role: "user",
      addedBy: fixture.owner.userId,
      addedAt: new Date(),
    });
    const run = async (
      by: typeof fixture.owner,
      path: string,
      kind: "query" | "mutation" | "action",
      args: Json = {}
    ) => {
      const requestId = crypto.randomUUID();
      const result = await hostFunctionCall(
        { manifest: release.app, run: hostedRelease(env, release, "live").run },
        invocationFor(env, release, {
          by,
          kind,
          origin: "page",
          admitted: await admittedCallOf(env, by, release),
          requestId,
          deadline: Date.now() + 30_000,
        }),
        { path, kind },
        args
      );
      const events = await allEvents();
      const kept = events
        .filter(
          (event) =>
            event.action === "app.use.refused" &&
            event.target?.id === appId &&
            event.requestId === requestId
        )
        .map(({ detail }) => detail);
      return { result: result.ok ? result.value : result.error.code, kept };
    };
    const kept = (table: string, errorCode: string, fn: string) => ({
      version: 1,
      person: member.userId,
      runId: null,
      function: fn,
      useKind: "table",
      useName: table,
      reason: "request_not_allowed",
      errorCode,
    });
    // A row of a team the member isn't in, which the rules hide from them.
    const hidden = await run(fixture.owner, "desk.open", "mutation", {
      team: "elsewhere",
    });
    expect({
      // The read mode refuses it.
      read: await run(member, "desk.ledger", "query"),
      // Five refused reads in one call, each caught: kept once.
      loop: await run(member, "desk.peekLedger", "query"),
      // The write mode refuses it, as the commit runs.
      write: await run(member, "desk.book", "mutation"),
      // The row it would leave fails the row rules.
      rule: await run(member, "desk.open", "mutation", { team: "elsewhere" }),
      // Rows the rules hide are left out of a read, not refused.
      filtered: await run(member, "desk.accounts", "query"),
      // A hidden row is answered as a missing one, and kept as no refusal.
      hiddenRow: await run(member, "desk.rename", "mutation", {
        id: hidden.result,
      }),
      // A refused write that surfaces in a read of the staged writes,
      // caught: kept once, as the mutation's that staged it, read
      // directly or by a query it runs.
      stagedRead: await run(member, "desk.openThenCount", "mutation"),
      stagedAsk: await run(member, "desk.openThenAsk", "mutation"),
      // Nested calls refused six times, each caught: the call's first is
      // kept, a nested mutation's commit, before the action hears of it.
      nested: await run(member, "desk.both", "action"),
    }).toStrictEqual({
      read: {
        result: "data.access_denied",
        kept: [kept("ledger", "data.access_denied", "desk.ledger")],
      },
      loop: {
        result: 5,
        kept: [kept("ledger", "data.access_denied", "desk.peekLedger")],
      },
      write: {
        result: "data.write_denied",
        kept: [kept("ledger", "data.write_denied", "desk.book")],
      },
      rule: {
        result: "data.write_denied",
        kept: [kept("accounts", "data.write_denied", "desk.open")],
      },
      filtered: { result: 0, kept: [] },
      hiddenRow: { result: "data.conflict", kept: [] },
      stagedRead: {
        result: "data.write_denied",
        kept: [kept("accounts", "data.write_denied", "desk.openThenCount")],
      },
      stagedAsk: {
        result: "data.write_denied",
        kept: [kept("accounts", "data.write_denied", "desk.openThenAsk")],
      },
      nested: {
        result: ["book", "ledger", "book", "ledger", "book", "ledger"],
        kept: [kept("ledger", "data.write_denied", "desk.book")],
      },
    });
  });

  it("is kept by core as app.use.refused, from a person's call", async () => {
    const fixture = await appWith(
      testApp(
        {
          tables: {
            notes: {
              fields: { title: "v.string()" },
              access: { read: "owner", write: "owner" },
            },
          },
        },
        {
          "server/notes.ts": `import { v } from "@grasp-os/sdk/app";
import { action, query } from "@server/_generated/server";
export const label = query({ args: {}, returns: v.string(), handler: () => "label" });
export const probe = action({ args: {}, returns: v.null(), handler: async () => null });
`,
        }
      )
    );
    const release = await seal(fixture);
    const hosted = hostedRelease(env, release, "live");
    // Code that goes around its SDK: it asks the host for a function the
    // App doesn't register, swallowing the refusal, and answers all the
    // same.
    const run: Runner = async (path, args, channel) => {
      if (path !== "notes.probe") {
        return await hosted.run(path, args, channel);
      }
      try {
        await channel.call("query", "notes.missing", {});
      } catch {
        // Swallowed.
      }
      return null;
    };
    const appId = appIdSchema.parse(fixture.app);
    const personRequest = crypto.randomUUID();
    const byPerson = await hostFunctionCall(
      { manifest: release.app, run },
      invocationFor(env, release, {
        by: fixture.owner,
        kind: "action",
        origin: "page",
        admitted: await admittedCallOf(env, fixture.owner, release),
        requestId: personRequest,
        deadline: Date.now() + 30_000,
      }),
      { path: "notes.probe", kind: "action" },
      {}
    );
    const events = await allEvents();
    const kept = events
      .filter(
        (event) =>
          event.action === "app.use.refused" &&
          event.target?.id === appId &&
          event.requestId === personRequest
      )
      .map(({ actor, requestId, detail }) => ({ actor, requestId, detail }));
    expect({ byPerson: codeOf(byPerson), kept }).toStrictEqual({
      byPerson: "ok",
      kept: [
        {
          actor: { type: "app", appId, part: "server" },
          requestId: personRequest,
          detail: {
            version: 1,
            person: fixture.owner.userId,
            runId: null,
            function: "notes.probe",
            useKind: "function",
            useName: null,
            reason: "use_undeclared",
            errorCode: "function.not_found",
          },
        },
      ],
    });
  });
});
