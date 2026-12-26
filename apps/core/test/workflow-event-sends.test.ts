import {
  AppError,
  defineApp,
  defineSchema,
  defineTable,
  binding,
  v,
} from "@grasp-os/runtime/app";
import type { WorkflowEventReference } from "@grasp-os/runtime/app";
import {
  inspectApp,
  manifestText,
  registerApp,
  runFunction,
} from "@grasp-os/runtime/host";
import type { FunctionChannel } from "@grasp-os/runtime/host";
import { serverModule } from "@grasp-os/runtime/server";
import {
  releaseFormatVersion,
  releaseManifestSchema,
} from "@grasp-os/shared/app-releases";
import { whenAborted } from "@grasp-os/shared/deadline";
import { sha256Hex } from "@grasp-os/shared/encoding";
import type { FunctionResult } from "@grasp-os/shared/functions";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { canonicalText } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import type { Authority } from "@grasp-os/shared/permissions";
import type { Role } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type { WorkflowResourceRun } from "@grasp-os/shared/workflow-resources";
import { decode } from "@grasp-os/workerflow/codec";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { chatAgentId } from "../src/agent-scope.ts";
import { invocationFor } from "../src/app-functions.ts";
import type { Release } from "../src/app-releases.ts";
import { appFor } from "../src/apps.ts";
import { approveBinding } from "../src/binding-approvals.ts";
import { addSource, changeSourceReaders } from "../src/brain/index.ts";
import { setConnectionAudience } from "../src/connection-audiences.ts";
import { openStore } from "../src/data-stores.ts";
import type { OpenStore } from "../src/data-stores.ts";
import { workspace } from "../src/durable-objects.ts";
import { hostFunctionCall } from "../src/function-host.ts";
import type { HostedApp, Runner } from "../src/function-host.ts";
import { appRead, brainVersionRead } from "../src/history-access.ts";
import type { DrainOptions, OutboxConsumer } from "../src/outbox-delivery.ts";
import { requireResourceRole } from "../src/permission-resources.ts";
import {
  grantPermission,
  requestPermission,
  revokePermission,
} from "../src/permissions.ts";
import { erasePerson } from "../src/person-erasure.ts";
import { personalWorkspaceId } from "../src/personal-workspace.ts";
import { StoreHost } from "../src/store-host.ts";
import { storeOutboxConsumers } from "../src/store-outbox-consumers.ts";
import { publishCatalogContract } from "../src/workflow-catalog.ts";
import { dispatchSendEventIntent } from "../src/workflow-event-sends.ts";
import { createWorkflowResource } from "../src/workflow-resources.ts";
import { appWorkflowStarts } from "../src/workflow-start-intents.ts";
import type { CallingAgent } from "../src/workflow-start-intents.ts";
import { startWorkflow } from "../src/workflow-starts.ts";
import { runEngine } from "../src/workflows/engine.ts";
import {
  resourceRunFor,
  terminateResourceRun,
} from "../src/workflows/resource-runs.ts";
import { sweepWorkflowStartDetails } from "../src/workflows/retention.ts";
import { admittedCallOf } from "./admitted-call.ts";
import { chatObjectOf, openTestRun } from "./agent-chat.ts";
import { storeOfNewApp } from "./app-stores.ts";
import { endEarlierChatGrants, standInBinding, standInLive } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { teamOf } from "./brain-writing-app.ts";
import { chatIn } from "./contexts.ts";
import { objectSchema } from "./json-workflow-apps.ts";
import { grantSharedMail } from "./mail-connection.ts";
import { losingDb, racingDb } from "./racing-db.ts";
import { liveStatus, runObject } from "./runs.ts";
import { unique } from "./sign-in.ts";
import { applied } from "./store-schemas.ts";
import { connectionOwnerOutage, goneFromConnect } from "./test-env.ts";
import { publishDefinition } from "./workflow-publishing.ts";

// The events a mutation sends workflow runs (spec 10.7.4; function-host.ts stages
// them, workflow-event-sends.ts admits and delivers them), from their
// threat model: a sent event commits with its mutation's records and
// receipt or not at all; it is delivered from the store's outbox into the
// run's inbox once, its event's ID from the receipt and its place, a
// dispatch that dies after the inbox took it delivering the same event;
// only an event the function lists, of a run the App started through its
// binding, under the App's `send` grant, with data its contract takes, is
// staged; one the run can no longer take is settled undeliverable,
// audited, the mutation standing.

const completed = "grasp.job.completed";
const jobData = v.object({ jobId: v.string() });

/**
 * The reference `@server/_generated/api` generates for the `review` workflow's
 * `jobEvents`, as server code lists it: its name.
 */
const jobEvents: WorkflowEventReference<
  "workflows.review",
  "jobEvents",
  { jobId: string }
> = Object.freeze({ name: "workflows.review.events.jobEvents" });

const schema = defineSchema({
  jobs: defineTable({ jobId: v.string() }).access({
    read: "appMembers",
    write: "appMembers",
  }),
});
/** The workflow the App binds, with the event it sends a run, as the workflow has it. */
const review = binding.workflow("review", {
  args: v.object({ jobId: v.string() }),
  returns: v.object({ status: v.string() }),
  events: { jobEvents: { type: completed, data: jobData } },
  listens: { job: ["jobEvents"] },
});
/** Another workflow the App declares, with an event of its own. */
const archive = binding.workflow("archive", {
  args: v.object({ jobId: v.string() }),
  returns: v.object({ status: v.string() }),
  events: {
    archived: {
      type: "grasp.job.archived",
      data: v.object({ at: v.number() }),
    },
  },
});

/** The App's config: the workflows it declares. */
const config = defineApp({
  bindings: { workflows: [review, archive] },
});

const { mutation } = serverModule(schema, config);

/** Records a job done and sends its run an event. */
const markDone = mutation({
  args: { runId: v.string(), jobId: v.string() },
  returns: v.string(),
  handler: async (ctx, args) => {
    const id = await ctx.db.insert("jobs", { jobId: args.jobId });
    await ctx.sendEvent(jobEvents, {
      runId: args.runId,
      data: { jobId: args.jobId },
    });
    return id;
  },
});

/** Records a job done and sends its run an event, then fails. */
const markThenFail = mutation({
  args: { runId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.insert("jobs", { jobId: "job-1" });
    await ctx.sendEvent(jobEvents, {
      runId: args.runId,
      data: { jobId: "job-1" },
    });
    throw new AppError("desk.refused", "Not now.");
  },
});

/** The code of an expected error, or what else it was. */
const codeOf = (error: unknown): string =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  typeof error.code === "string"
    ? error.code
    : String(error);

/** Records a job done and sends its run an event, answering the refusal it catches. */
const markCaught = mutation({
  args: { runId: v.string() },
  returns: v.string(),
  handler: async (ctx, args) => {
    await ctx.db.insert("jobs", { jobId: "job-1" });
    try {
      await ctx.sendEvent(jobEvents, {
        runId: args.runId,
        data: { jobId: "job-1" },
      });
      return "sent";
    } catch (error) {
      return codeOf(error);
    }
  },
});

/** Sends a run an event, then starts the workflow again for the same job. */
const sendThenStart = mutation({
  args: { runId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.sendEvent(jobEvents, {
      runId: args.runId,
      data: { jobId: "job-1" },
    });
    await ctx.workflows.review.start({ jobId: "job-1" });
    return null;
  },
});

/** Its code asks the channel to send `review` an event with whatever it is given. */
const rawSendEvent = mutation({
  args: { event: v.string(), runId: v.string(), data: v.string() },
  returns: v.string(),
  handler: () => "unreached",
});

/** Its code asks the channel to send an event to a workflow the App doesn't declare. */
const undeclared = mutation({
  args: { event: v.string(), runId: v.string(), data: v.string() },
  returns: v.string(),
  handler: () => "unreached",
});

/**
 * Sends an event through `ctx.sendEvent` with a reference of its own making,
 * named `name`, as code that forges one could.
 */
const forged = mutation({
  args: { name: v.string(), runId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    // SAFETY: a forged reference, as App code could build one.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const reference = { name: args.name } as typeof jobEvents;
    await ctx.sendEvent(reference, {
      runId: args.runId,
      data: { jobId: "job-1" },
    });
    return null;
  },
});

const jobsApp = registerApp({
  config,
  schema,
  modules: {
    jobs: {
      markDone,
      markThenFail,
      markCaught,
      sendThenStart,
      rawSendEvent,
      undeclared,
      forged,
    },
  },
  migrations: [],
});

const { manifest } = inspectApp(jobsApp);

/**
 * App code as the SDK's runner runs it, but for `rawSendEvent` and
 * `undeclared`, which talk to their channel directly, as code in an
 * isolate could, and answer what the host said: the event alias, run and
 * data `args` give.
 */
const runner: Runner = async (path, args, channel: FunctionChannel) => {
  if (path === "jobs.rawSendEvent" || path === "jobs.undeclared") {
    const asked = z
      .object({ event: z.string(), runId: z.string(), data: z.string() })
      .parse(args);
    return await channel
      .permission(
        path === "jobs.rawSendEvent" ? "review" : "ghost",
        "sendEvent",
        [asked.event, asked.runId, JSON.parse(asked.data)]
      )
      .then(() => "staged")
      .catch((error: unknown) => codeOf(error));
  }
  return await runFunction(jobsApp, path, args, channel);
};

const hosted: HostedApp = { manifest, run: runner };

const person = async (role: Role): Promise<Identity> => {
  const userId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO users (id, name, email, email_verified, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)"
    ).bind(userId, "Person", `${userId}@acme.test`, Date.now(), Date.now()),
    env.DB.prepare(
      "INSERT INTO members (id, organization_id, user_id, role, created_at) VALUES (?, 'organization', ?, ?, ?)"
    ).bind(crypto.randomUUID(), userId, role, Date.now()),
  ]);
  return {
    userId,
    email: `${userId}@acme.test`,
    name: "Person",
    role,
    teams: [],
    staff: false,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  };
};

/**
 * A workflow waiting, in `job`, for its job's completion through
 * `jobEvents`, then ending with the event's source and job; with `more`
 * event permissions, when given.
 */
const definitionOf = (
  contract: string,
  more: Readonly<Record<string, unknown>> = {}
): string =>
  JSON.stringify({
    $schema: workflowSchemaUrl,
    args: objectSchema({ jobId: { kind: "string" } }),
    returns: objectSchema({ status: { kind: "string" } }),
    result: {
      status: {
        $expr:
          'job.timedOut ? "" : job.event.source + " " + job.event.data.jobId',
      },
    },
    bindings: { events: { jobEvents: { contract }, ...more } },
    steps: [
      {
        id: "job",
        type: "waitForEvent",
        events: "jobEvents",
        eventType: completed,
        timeout: "1 hour",
      },
    ],
  });

/** What `by` may hand a permission request: their App and resource roles. */
const rolesOf = (by: Identity) => ({
  app: async (named: string, role: "user" | "builder") =>
    await appFor(env, by, named, role),
  resource: async (
    ref: Parameters<typeof requireResourceRole>[2],
    needed: Parameters<typeof requireResourceRole>[3]
  ) => {
    await requireResourceRole(env, by, ref, needed);
  },
});

const zeros = "0".repeat(64);

/** The release manifest of version 1 of `app`, sealed. */
const sealedManifest = async (app: string) => {
  const parsed = releaseManifestSchema.parse({
    formatVersion: releaseFormatVersion,
    resourceId: app,
    resourceVersion: 1,
    sourceTreeHash: zeros,
    definitionHash: zeros,
    schemaHash: zeros,
    contractHash: zeros,
    sdkVersion: "1.0.0",
    uiVersion: "1.0.0",
    compilerVersion: "1.0.0",
    dataStoreBindings: [],
    artifacts: [{ path: "server.js", sha256: zeros, bytes: 0 }],
    verificationReportHash: zeros,
    migrationEvidence: [],
    pages: [],
  });
  const text = canonicalText(parsed);
  const hash = await sha256Hex(text);
  await env.DB.prepare(
    "INSERT INTO sdk_release_manifests (app_id, version, manifest_hash, manifest, sealed_at, revoked_at) VALUES (?, 1, ?, ?, ?, NULL)"
  )
    .bind(app, hash, text, Date.now())
    .run();
  return { parsed, hash };
};

/** A grant to the App of `actions` on `workflow`, requested and granted. */
const granted = async (
  admin: Identity,
  ada: Identity,
  app: AppId,
  workflow: string,
  actions: string[]
): Promise<string> => {
  const asked = await requestPermission(
    env,
    ada,
    {
      subject: { type: "app", appId: app },
      object: { type: "workflow", workflowId: workflow },
      actions,
      binding: `REVIEW_${actions.join("_").toUpperCase()}`,
    },
    rolesOf(ada)
  );
  await grantPermission(env, admin, asked.id, { version: null });
  return asked.id;
};

/**
 * Ada's Jobs App, version 1 approved and sealed, with its store; her
 * workflow, waiting for its job's completion through `jobEvents`
 * (approved), bound to it as `review`; the App's `start` and `send`
 * grants on it, each its own; and Bob, who uses the App. Live once
 * `before`, if given, did what else the test needs first.
 */
const fixture = async (
  before?: (fx: {
    admin: Identity;
    ada: Identity;
    app: AppId;
    workflowId: string;
  }) => Promise<void>
) => {
  const admin = await person("admin");
  const ada = await person("builder");
  const bob = await person("user");
  const app = appIdSchema.parse(crypto.randomUUID());
  await env.DB.batch([
    env.DB.prepare(
      // Published: Bob, who only uses it, sees no draft (app-status.ts).
      "INSERT INTO apps (id, name, description, owner_id, created_at) VALUES (?, 'Jobs', '', ?, ?)"
    ).bind(app, ada.userId, Date.now()),
    env.DB.prepare(
      "INSERT INTO app_versions (app_id, version, tree, definition, definition_hash, files, author_id, created_at) VALUES (?, 1, 'tree', '{}', 'hash', 0, ?, ?)"
    ).bind(app, ada.userId, Date.now()),
    env.DB.prepare(
      "INSERT INTO app_members (app_id, member_type, member_id, role, added_by, added_at) VALUES (?, 'person', ?, 'user', ?, ?)"
    ).bind(app, bob.userId, ada.userId, Date.now()),
  ]);
  const sealed = await sealedManifest(app);
  const storeId = await storeOfNewApp(env, ada);
  const store = await openStore(env, storeId);
  await store.applySchema(applied(manifestText(manifest.schema)));
  const contract = `job-events-${unique()}`;
  await publishCatalogContract(env, admin, {
    key: contract,
    kind: "event",
    events: {
      [completed]: { data: JSON.stringify(jobData.descriptor), browser: true },
    },
  });
  const workflow = await createWorkflowResource(env, ada, `review-${unique()}`);
  await publishDefinition(env, ada, workflow.id, definitionOf(contract));
  await approveBinding(
    env,
    admin,
    { type: "workflow", id: workflow.id },
    {
      alias: "jobEvents",
      target: { kind: "event" },
      reviewed: { version: 1 },
    }
  );
  await standInBinding(app, "review", workflow.id, ada);
  await granted(admin, ada, app, workflow.id, ["start"]);
  const send = await granted(admin, ada, app, workflow.id, ["send"]);
  await before?.({ admin, ada, app, workflowId: workflow.id });
  await standInLive(app);
  const release: Release = {
    manifest: sealed.parsed,
    manifestHash: sealed.hash,
    app: manifest,
    fingerprints: {},
    modules: {},
    sdk: {},
    packages: [],
    testPackages: [],
    packageGraph: null,
    readPackages: async () =>
      await Promise.reject(new Error("The stand-in imports no packages")),
    store: {
      alias: "jobs",
      storeId,
      schemaVersion: 1,
      schemaHash: zeros,
      functionManifestHash: zeros,
    },
    workflows: [
      {
        alias: "review",
        workflowId: workflow.id,
      },
    ],
  };
  return {
    admin,
    ada,
    bob,
    app,
    workflowId: workflow.id,
    send,
    store,
    release,
  };
};

type Fixture = Awaited<ReturnType<typeof fixture>>;

const kinds = {
  "jobs.markDone": "mutation",
  "jobs.markThenFail": "mutation",
  "jobs.markCaught": "mutation",
  "jobs.sendThenStart": "mutation",
  "jobs.rawSendEvent": "mutation",
  "jobs.undeclared": "mutation",
  "jobs.forged": "mutation",
} as const;

/** Calls `path` as `by` through the App's invocation, as a page would. */
const call = async (
  fx: Fixture,
  by: Identity,
  path: keyof typeof kinds,
  args: Json,
  agent?: CallingAgent
): Promise<FunctionResult> => {
  const invocation = invocationFor(env, fx.release, {
    by,
    kind: kinds[path],
    origin: agent === undefined ? "page" : "agent",
    ...(agent === undefined ? {} : { agent }),
    admitted: await admittedCallOf(env, by, fx.release),
    requestId: crypto.randomUUID(),
    deadline: Date.now() + 30_000,
  });
  return await hostFunctionCall(
    hosted,
    invocation,
    { path, kind: kinds[path] },
    args
  );
};

const grantChatWrites = async (fx: Fixture) => {
  const subject = { type: "agent", agentId: chatAgentId } as const;
  const grant = { subject, binding: "JOBS" };
  await endEarlierChatGrants(grant);
  const permission = await requestPermission(
    env,
    fx.ada,
    {
      ...grant,
      object: { type: "app", appId: fx.app },
      actions: ["write"],
    },
    rolesOf(fx.ada)
  );
  await grantPermission(env, fx.admin, permission.id, { version: null });
};

const jobChat = async ({ userId }: Identity) => {
  const workspaceId = personalWorkspaceId(userId);
  const stub = workspace(env, workspaceId);
  const { id: chatId } = await chatIn(stub, "Jobs", userId);
  const chat = chatObjectOf(stub, chatId);
  const read = async (source: string) => {
    const run = await openTestRun(stub, chatId, userId);
    await expect(chat.recordRunReads(userId, run, [source])).resolves.toBe(
      "open"
    );
    await chat.endTurnRun(userId, run, "completed");
  };
  return { chat, read, agent: { agentId: chatAgentId, workspaceId, chatId } };
};

/** Narrow the source to a team the sender does not belong to (live revocation). */
const readJobSource = async (
  admin: Identity,
  read: (source: string) => Promise<void>
) => {
  const version = await addSource(env, {
    source: { producer: "upload", id: crypto.randomUUID() },
    change: crypto.randomUUID(),
    text: "The completed job is job-1.",
    readers: { kind: "everyone" },
  });
  await read(brainVersionRead(version, "person"));
  return async () => {
    await changeSourceReaders(env, {
      source: version.source,
      change: crypto.randomUUID(),
      readers: { kind: "team", teamId: await teamOf(admin) },
    });
  };
};

/** Bob confirms a mutation based on a company read. His chat continues
 * with a different read that the workflow must never inherit. */
const stagedFromChat = async (fx: Fixture, runId: string) => {
  await grantChatWrites(fx);
  const { userId } = fx.bob;
  const { chat, read, agent } = await jobChat(fx.bob);
  const narrow = await readJobSource(fx.admin, read);
  const args = { runId, jobId: "job-1" };
  const request = JSON.stringify(args);
  const held = await chat.holdAppCall(
    userId,
    {
      agentId: chatAgentId,
      appId: fx.app,
      function: "jobs.markDone",
      kind: "mutation",
      request,
      requestHash: await sha256Hex(request),
    },
    Date.now()
  );
  await read(
    brainVersionRead(
      {
        source: { producer: "upload", id: crypto.randomUUID() },
        version: 1,
      },
      "person"
    )
  );
  const committed = await call(fx, fx.bob, "jobs.markDone", args, {
    ...agent,
    heldAppCallId: held.id,
  });
  expect(committed.ok).toBeTruthy();
  return narrow;
};

const senderPins = async (sender: Identity) =>
  await env.DB.prepare(
    "SELECT count(*) AS n FROM run_chat_sources WHERE person_id = ?"
  )
    .bind(sender.userId)
    .first<number>("n");

/** What `send` answers for each of `names`, one after the other. */
const eachOf = async (
  names: readonly string[],
  send: (name: string) => Promise<unknown>
): Promise<unknown[]> => {
  const answers: unknown[] = [];
  for (const name of names) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other
    answers.push(await send(name));
  }
  return answers;
};

/** What a call answered, or the code it failed with. */
const answerOf = (result: FunctionResult): unknown =>
  result.ok ? result.value : result.error.code;

/** A run of `review` the App starts for `by` on job `jobId`, waiting: its ID. */
const startedRun = async (
  fx: Pick<Fixture, "app">,
  by: Identity,
  jobId = "job-1",
  agent?: CallingAgent
): Promise<string> => {
  const authority: Authority = {
    subject: { type: "app", appId: fx.app },
    onBehalfOf: by.userId,
    mode: "interactive",
    appVersion: 1,
  };
  const handle = await appWorkflowStarts(env, authority, agent).start(
    "review",
    { jobId },
    unique()
  );
  const { runId } = handle;
  if (runId === null) {
    throw new Error("The start admitted no run");
  }
  await vi.waitFor(
    async () => {
      await expect(liveStatus(runId)).resolves.toBe("waiting");
    },
    { timeout: 30_000, interval: 100 }
  );
  return runId;
};

const objectOf = (store: OpenStore) => env.DATA_STORES.getByName(store.id);

/** The store's outbox entries, as settled: their kind, and as what. */
const outboxOf = async (store: OpenStore) =>
  await runInDurableObject(objectOf(store), (_instance, state) =>
    state.storage.sql
      .exec<{
        kind: string;
        settled_at: number | null;
        undeliverable: string | null;
      }>(
        "SELECT kind, settled_at, undeliverable FROM sdk_change_outbox ORDER BY rowid"
      )
      .toArray()
      .map(({ kind, settled_at, undeliverable }) => ({
        kind,
        settled: settled_at !== null,
        undeliverable,
      }))
  );

/** How many records `store` holds. */
const recordsOf = async (store: OpenStore) =>
  await runInDurableObject(
    objectOf(store),
    (_instance, state) =>
      state.storage.sql
        .exec<{ n: number }>("SELECT count(*) AS n FROM sdk_records")
        .one().n
  );

/** The workflow version each sent event staged in `store`'s outbox names. */
const stagedVersions = async (store: OpenStore) =>
  await runInDurableObject(objectOf(store), (_instance, state) =>
    state.storage.sql
      .exec<{ version: number }>(
        "SELECT json_extract(intent, '$.data.version') AS version FROM sdk_change_outbox ORDER BY rowid"
      )
      .toArray()
      .map(({ version }) => version)
  );

/** Drains the store's outbox with `consumer` taking its sent events, at `at`. */
const drainWith = async (
  store: OpenStore,
  consumer: OutboxConsumer,
  {
    at = Date.now(),
    ...options
  }: { at?: number } & Pick<DrainOptions, "maxAttempts" | "timeoutMs"> = {}
): Promise<void> => {
  await runInDurableObject(objectOf(store), async (_instance, state) => {
    await new StoreHost(state, env).drainOutbox(
      { "workflow.send_event": consumer },
      { now: new Date(at), ...options }
    );
  });
};

/** Core's database while it can't be reached. */
const down = new Proxy(env.DB, {
  get: () => {
    throw new Error("The database is unavailable");
  },
});

/** The dispatch as the store's outbox runs it. */
const dispatch: OutboxConsumer = async (entry) =>
  await dispatchSendEventIntent(env, entry);

/** A dispatch that delivers the event, then dies before it acknowledges. */
const killedDispatch: OutboxConsumer = async (entry) => {
  await dispatchSendEventIntent(env, entry);
  throw new Error("Killed before acknowledging");
};

const hour = 3_600_000;

/** Run `runId`, once it has ended, as its workflow's builder reads it. */
const ended = async (
  fx: Fixture,
  runId: string
): Promise<WorkflowResourceRun> =>
  await vi.waitFor(
    async () => {
      const run = await resourceRunFor(env, fx.ada, fx.workflowId, runId);
      expect(run.endedAt).not.toBeNull();
      return run;
    },
    { timeout: 30_000, interval: 100 }
  );

/** The audit events of `action` for run `runId`. */
const auditedFor = async (action: string, runId: string) => {
  const events = await allEvents();
  return events
    .filter(
      (event) =>
        event.action === action &&
        event.target?.type === "workflow_run" &&
        event.target.id === runId
    )
    .map(({ actor, detail }) => ({ actor, detail }));
};

describe(
  "a mutation sending a workflow's run an event",
  { timeout: 120_000 },
  () => {
    it("is delivered once from the store's outbox after its commit, with the host's source, the same event when a dispatch dies after the inbox took it", async () => {
      const fx = await fixture();
      const runId = await startedRun(fx, fx.ada);

      const committed = await call(fx, fx.bob, "jobs.markDone", {
        runId,
        jobId: "job-1",
      });
      const staged = await outboxOf(fx.store);
      await drainWith(fx.store, killedDispatch);
      await drainWith(fx.store, dispatch, { at: Date.now() + hour });
      const run = await ended(fx, runId);
      const sent = await auditedFor("workflow.event.sent", runId);

      expect({
        committed: committed.ok,
        staged,
        settled: await outboxOf(fx.store),
        run: { status: run.status, output: run.result },
        sent: sent.map(({ actor, detail }) => ({
          actor,
          via: detail?.via,
          principal: detail?.principal,
          redelivered: detail?.redelivered,
          sameEvent: detail?.event === sent[0]?.detail?.event,
        })),
      }).toStrictEqual({
        committed: true,
        staged: [
          { kind: "workflow.send_event", settled: false, undeliverable: null },
        ],
        settled: [
          { kind: "workflow.send_event", settled: true, undeliverable: null },
        ],
        // Bob's mutation sent Ada's run an event, as the App, for Bob.
        run: {
          status: "completed",
          output: {
            status: `urn:grasp:app:${fx.app}:version:1:person:${fx.bob.userId}:mutation job-1`,
          },
        },
        sent: [false, true].map((redelivered) => ({
          actor: { type: "app", appId: fx.app, part: "server" },
          via: "mutation",
          principal: fx.bob.userId,
          redelivered,
          sameEvent: true,
        })),
      });
    });

    it("refuses a staged event after its source narrows without restricting the next sender", async () => {
      const fx = await fixture();
      const runId = await startedRun(fx, fx.ada);
      const narrow = await stagedFromChat(fx, runId);
      await narrow();
      await drainWith(fx.store, dispatch);
      await expect(outboxOf(fx.store)).resolves.toStrictEqual([
        {
          kind: "workflow.send_event",
          settled: true,
          undeliverable: "workflow.event_denied",
        },
      ]);
      await call(fx, fx.ada, "jobs.markDone", { runId, jobId: "job-2" });
      await drainWith(fx.store, dispatch);
      const run = await ended(fx, runId);
      expect(run.result).toStrictEqual({
        status: `urn:grasp:app:${fx.app}:version:1:person:${fx.ada.userId}:mutation job-2`,
      });
    });

    it("keeps an accepted event on retry and rechecks its source when a paused run takes it", async () => {
      const fx = await fixture();
      const runId = await startedRun(fx, fx.ada);
      await runEngine(env).pause(runId, 1);
      const narrow = await stagedFromChat(fx, runId);
      await drainWith(fx.store, killedDispatch);
      await narrow();
      await drainWith(fx.store, dispatch, { at: Date.now() + hour });
      await expect(outboxOf(fx.store)).resolves.toStrictEqual([
        { kind: "workflow.send_event", settled: true, undeliverable: null },
      ]);
      await runEngine(env).resume(runId, 2);
      const run = await ended(fx, runId);
      expect({
        status: run.status,
        code: run.error?.code,
        result: run.result,
      }).toStrictEqual({
        status: "failed",
        code: "brain.revoked",
        result: undefined,
      });
    });

    it("refuses a waiting event after its sender's evidence is erased", async () => {
      const fx = await fixture();
      const runId = await startedRun(fx, fx.ada);
      await runEngine(env).pause(runId, 1);
      await stagedFromChat(fx, runId);
      await drainWith(fx.store, dispatch);
      await env.DB.prepare(
        "UPDATE users SET banned = 1, ban_reason = 'removed', banned_at = ? WHERE id = ?"
      )
        .bind(Date.now(), fx.bob.userId)
        .run();
      await erasePerson(env, fx.admin, fx.bob.userId, fx.bob.name);
      await expect(senderPins(fx.bob)).resolves.toBe(0);
      await runEngine(env).resume(runId, 2);
      const run = await ended(fx, runId);
      expect({ status: run.status, code: run.error?.code }).toStrictEqual({
        status: "failed",
        code: "brain.revoked",
      });
    });

    it("withholds a completed result once the confirmed event's source narrows", async () => {
      const fx = await fixture();
      const runId = await startedRun(fx, fx.ada);
      const narrow = await stagedFromChat(fx, runId);
      await drainWith(fx.store, dispatch);
      const run = await ended(fx, runId);
      expect(run.result).toStrictEqual({
        status: `urn:grasp:app:${fx.app}:version:1:person:${fx.bob.userId}:mutation job-1`,
      });
      await narrow();
      const withheld = await resourceRunFor(env, fx.ada, fx.workflowId, runId);
      expect({
        code: withheld.error?.code,
        result: withheld.result,
      }).toStrictEqual({ code: "brain.revoked", result: undefined });
    });

    it("wakes a wait again with the original event when the sending chat has continued", async () => {
      const fx = await fixture();
      await grantChatWrites(fx);
      const sender = await jobChat(fx.bob);
      await sender.read(appRead("write", fx.app));
      const runId = await startedRun(fx, fx.ada);
      await runEngine(env).pause(runId, 1);
      const committed = await call(
        fx,
        fx.bob,
        "jobs.markDone",
        { runId, jobId: "job-1" },
        sender.agent
      );
      expect(committed.ok).toBeTruthy();
      await drainWith(fx.store, killedDispatch);
      const narrowLaterRead = await readJobSource(fx.bob, sender.read);
      await narrowLaterRead();
      // The inbox committed, but its wake was interrupted. Only a
      // duplicate delivery can arm the waiting run again.
      const sent = await runInDurableObject(
        runObject(runId),
        async (_, state) => {
          await state.storage.deleteAlarm();
          state.storage.sql.exec(
            "UPDATE run SET status = 'waiting', paused_at = NULL"
          );
          return state.storage.sql
            .exec<{ key: string; payload: string }>(
              "SELECT key, payload FROM events WHERE consumed_by IS NULL"
            )
            .one();
        }
      );
      expect(decode(sent.payload)).toStrictEqual({
        id: sent.key,
        type: completed,
        source: `urn:grasp:app:${fx.app}:version:1:person:${fx.bob.userId}:mutation`,
        datacontenttype: "application/json",
        data: { jobId: "job-1" },
      });
      await drainWith(fx.store, dispatch, { at: Date.now() + hour });
      await expect(outboxOf(fx.store)).resolves.toStrictEqual([
        { kind: "workflow.send_event", settled: true, undeliverable: null },
      ]);
      const run = await ended(fx, runId);
      expect(run.result).toStrictEqual({
        status: `urn:grasp:app:${fx.app}:version:1:person:${fx.bob.userId}:mutation job-1`,
      });
    });

    it("binds a result only to the event taken and sweeps the other chat with the inbox", async () => {
      const fx = await fixture();
      const runId = await startedRun(fx, fx.ada);
      await runEngine(env).pause(runId, 1);
      await call(fx, fx.ada, "jobs.markDone", { runId, jobId: "job-2" });
      const narrow = await stagedFromChat(fx, runId);
      await drainWith(fx.store, dispatch);
      await expect(senderPins(fx.bob)).resolves.toBe(1);
      await narrow();
      await runEngine(env).resume(runId, 2);
      const run = await ended(fx, runId);
      expect(run.result).toStrictEqual({
        status: `urn:grasp:app:${fx.app}:version:1:person:${fx.ada.userId}:mutation job-2`,
      });
      const later = new Date(Date.now() + hour);
      await sweepWorkflowStartDetails(env, later, later);
      await expect(senderPins(fx.bob)).resolves.toBe(0);
    });

    it("checks both chats when the start and an event carry the same App read", async () => {
      const fx = await fixture();
      await grantChatWrites(fx);
      const starter = await jobChat(fx.ada);
      const sender = await jobChat(fx.bob);
      const source = appRead("write", fx.app);
      await starter.read(source);
      await sender.read(source);
      const runId = await startedRun(fx, fx.ada, "job-1", starter.agent);
      const committed = await call(
        fx,
        fx.bob,
        "jobs.markDone",
        { runId, jobId: "job-1" },
        sender.agent
      );
      expect(committed.ok).toBeTruthy();
      await drainWith(fx.store, dispatch);
      const run = await ended(fx, runId);
      expect(run.status).toBe("completed");
      // Only the event sender loses access. The starter still owns the App.
      await env.DB.prepare(
        "DELETE FROM app_members WHERE app_id = ? AND member_type = 'person' AND member_id = ?"
      )
        .bind(fx.app, fx.bob.userId)
        .run();
      const withheld = await resourceRunFor(env, fx.ada, fx.workflowId, runId);
      expect({
        code: withheld.error?.code,
        result: withheld.result,
      }).toStrictEqual({ code: "brain.revoked", result: undefined });
    });

    it("stages nothing for a mutation that fails, and refuses an event the release doesn't declare for the workflow (another workflow's, a key every object inherits, a forged reference's), data the declared event doesn't take, or a run that isn't the App's before anything is staged", async () => {
      const fx = await fixture();
      const runId = await startedRun(fx, fx.ada);
      const { runId: personsRun } = await startWorkflow(
        env,
        { type: "person", person: fx.ada },
        fx.workflowId,
        { expected: 1, args: { jobId: "job-9" }, key: unique() }
      );
      const raw = async (
        path: "jobs.rawSendEvent" | "jobs.undeclared",
        fields: { event?: string; runId?: string | null; data?: unknown }
      ) =>
        answerOf(
          await call(fx, fx.bob, path, {
            event: fields.event ?? "jobEvents",
            runId: fields.runId ?? runId,
            data: JSON.stringify(fields.data ?? { jobId: "job-1" }),
          })
        );
      const forgedAs = async (name: string) =>
        answerOf(await call(fx, fx.bob, "jobs.forged", { name, runId }));
      const inherited = [
        "constructor",
        "toString",
        "hasOwnProperty",
        "valueOf",
      ];

      const outcomes = {
        failed: answerOf(
          await call(fx, fx.bob, "jobs.markThenFail", { runId })
        ),
        undeclared: await raw("jobs.undeclared", {}),
        otherEvent: await raw("jobs.rawSendEvent", { event: "otherEvents" }),
        // The event the App declares for its other workflow, under this one.
        anotherWorkflows: await raw("jobs.rawSendEvent", { event: "archived" }),
        inherited: await eachOf(
          inherited,
          async (event) => await raw("jobs.rawSendEvent", { event })
        ),
        // References App code made up, sent through `ctx.sendEvent`.
        forged: {
          madeUp: await forgedAs("workflows.review.events.madeUp"),
          inherited: await eachOf(
            inherited,
            async (event) => await forgedAs(`workflows.review.events.${event}`)
          ),
          otherWorkflows: await forgedAs("workflows.archive.events.jobEvents"),
          undeclaredWorkflow: await forgedAs(
            "workflows.ghost.events.jobEvents"
          ),
        },
        extraField: await raw("jobs.rawSendEvent", {
          data: { jobId: "job-1", source: "urn:forged" },
        }),
        malformed: await raw("jobs.rawSendEvent", { data: { jobId: 1 } }),
        // The other workflow's event's data, under this one's event.
        othersData: await raw("jobs.rawSendEvent", { data: { at: 1 } }),
        noSuchRun: await raw("jobs.rawSendEvent", {
          runId: crypto.randomUUID(),
        }),
        personsRun: await raw("jobs.rawSendEvent", { runId: personsRun }),
        wellFormed: await raw("jobs.rawSendEvent", {}),
      };

      expect({ outcomes, outbox: await outboxOf(fx.store) }).toStrictEqual({
        outcomes: {
          failed: "desk.refused",
          undeclared: "permission.not_allowed",
          otherEvent: "permission.not_allowed",
          anotherWorkflows: "permission.not_allowed",
          inherited: inherited.map(() => "permission.not_allowed"),
          forged: {
            madeUp: "permission.not_allowed",
            inherited: inherited.map(() => "permission.not_allowed"),
            otherWorkflows: "permission.not_allowed",
            undeclaredWorkflow: "permission.not_allowed",
          },
          extraField: "contract.invalid_args",
          malformed: "contract.invalid_args",
          othersData: "contract.invalid_args",
          noSuchRun: "permission.unavailable",
          personsRun: "permission.unavailable",
          // The one well-formed event staged.
          wellFormed: "staged",
        },
        outbox: [
          { kind: "workflow.send_event", settled: false, undeliverable: null },
        ],
      });
    });

    it("lets the mutation catch the refusal of an event to a run it may not reach, and still commits its write", async () => {
      const fx = await fixture();
      const { runId: personsRun } = await startWorkflow(
        env,
        { type: "person", person: fx.ada },
        fx.workflowId,
        { expected: 1, args: { jobId: "job-9" }, key: unique() }
      );
      if (personsRun === null) {
        throw new Error("The start admitted no run");
      }

      const caught = await call(fx, fx.bob, "jobs.markCaught", {
        runId: personsRun,
      });

      expect({
        caught: answerOf(caught),
        records: await recordsOf(fx.store),
        outbox: await outboxOf(fx.store),
      }).toStrictEqual({
        caught: "permission.unavailable",
        records: 1,
        outbox: [],
      });
    });

    it("stages an event and a start in the order the mutation calls them", async () => {
      const fx = await fixture();
      const runId = await startedRun(fx, fx.ada);

      const committed = await call(fx, fx.bob, "jobs.sendThenStart", {
        runId,
      });

      const staged = await outboxOf(fx.store);

      expect({
        committed: answerOf(committed),
        kinds: staged.map(({ kind }) => kind),
      }).toStrictEqual({
        committed: null,
        kinds: ["workflow.send_event", "workflow.start"],
      });
    });

    it("keeps a mutation's event and start queued until Connect confirms the App source is gone", async () => {
      const fx = await fixture();
      const shared = await grantSharedMail(fx.app);
      const runId = await startedRun(fx, fx.ada);
      const committed = await call(fx, fx.bob, "jobs.sendThenStart", { runId });
      expect(committed.ok).toBeTruthy();
      const drain = async (runEnv: Env, now: Date) => {
        await runInDurableObject(
          objectOf(fx.store),
          async (_instance, state) => {
            await new StoreHost(state, env).drainOutbox(
              storeOutboxConsumers(runEnv),
              { now }
            );
          }
        );
      };
      await drain(connectionOwnerOutage(), new Date());
      await expect(outboxOf(fx.store)).resolves.toStrictEqual([
        { kind: "workflow.send_event", settled: false, undeliverable: null },
        { kind: "workflow.start", settled: false, undeliverable: null },
      ]);
      await goneFromConnect(shared.id);
      await drain(env, new Date(Date.now() + hour));
      await expect(outboxOf(fx.store)).resolves.toStrictEqual([
        {
          kind: "workflow.send_event",
          settled: true,
          undeliverable: "workflow.event_denied",
        },
        {
          kind: "workflow.start",
          settled: true,
          undeliverable: "workflow.start_denied",
        },
      ]);
      await expect(liveStatus(runId)).resolves.toBe("waiting");
      await terminateResourceRun(env, fx.ada, fx.workflowId, runId);
      await ended(fx, runId);
    });

    it("never says it gave up an event its run took, though the record of that fails on its last attempt", async () => {
      const fx = await fixture();
      const runId = await startedRun(fx, fx.ada);
      await call(fx, fx.bob, "jobs.markDone", { runId, jobId: "job-1" });
      const db = racingDb(() => {
        throw new Error("The database is unavailable");
      });
      await drainWith(
        fx.store,
        async (entry) =>
          await dispatchSendEventIntent({ ...env, DB: db }, entry),
        { maxAttempts: 1 }
      );
      const queued = await outboxOf(fx.store);
      await drainWith(fx.store, dispatch, { at: Date.now() + hour });
      const run = await ended(fx, runId);
      const sent = await auditedFor("workflow.event.sent", runId);

      expect({
        queued: queued.map(({ settled }) => settled),
        run: run.status,
        sent: sent.map(({ detail }) => detail?.redelivered),
        abandoned: await auditedFor("workflow.send_event.abandoned", runId),
      }).toStrictEqual({
        queued: [false],
        run: "completed",
        sent: [true],
        abandoned: [],
      });
    });

    it.each<{
      how: string;
      last: OutboxConsumer;
      undeliverable: string | null;
    }>([
      {
        how: "failed with the database down",
        last: async (entry) =>
          await dispatchSendEventIntent({ ...env, DB: down }, entry),
        undeliverable: "outbox.attempts_exhausted",
      },
      {
        how: "ran out of time",
        last: async (entry) => {
          entry.reconcileOnTimeout?.();
          return await whenAborted(entry.signal);
        },
        undeliverable: null,
      },
    ])(
      "gives up an event whose last attempt $how, recorded once and never sent after",
      async ({ last, undeliverable }) => {
        const fx = await fixture();
        const runId = await startedRun(fx, fx.ada);
        await call(fx, fx.bob, "jobs.markDone", { runId, jobId: "job-1" });
        await drainWith(fx.store, last, { maxAttempts: 1, timeoutMs: 1000 });
        const queued = await outboxOf(fx.store);
        // One that can't record it leaves that to the next.
        await drainWith(
          fx.store,
          async (entry) =>
            await dispatchSendEventIntent({ ...env, DB: down }, entry),
          { at: Date.now() + hour, maxAttempts: 1 }
        );
        await drainWith(fx.store, dispatch, {
          at: Date.now() + 3 * hour,
          maxAttempts: 1,
        });
        const abandoned = await auditedFor(
          "workflow.send_event.abandoned",
          runId
        );

        expect({
          queued,
          settled: await outboxOf(fx.store),
          abandoned: abandoned.length,
          sent: await auditedFor("workflow.event.sent", runId),
          run: await liveStatus(runId),
        }).toStrictEqual({
          queued: [
            { kind: "workflow.send_event", settled: false, undeliverable },
          ],
          settled: [
            {
              kind: "workflow.send_event",
              settled: true,
              undeliverable: "outbox.attempts_exhausted",
            },
          ],
          abandoned: 1,
          sent: [],
          run: "waiting",
        });
        await terminateResourceRun(env, fx.ada, fx.workflowId, runId);
        await ended(fx, runId);
      }
    );

    it("records an event as sent when its last attempt ran out of time after its run took it", async () => {
      const fx = await fixture();
      const runId = await startedRun(fx, fx.ada);
      await call(fx, fx.bob, "jobs.markDone", { runId, jobId: "job-1" });
      await drainWith(
        fx.store,
        async (entry) => {
          await dispatchSendEventIntent(env, entry);
          return await whenAborted(entry.signal);
        },
        { maxAttempts: 1, timeoutMs: 5000 }
      );
      await drainWith(fx.store, dispatch, {
        at: Date.now() + hour,
        maxAttempts: 1,
      });
      await ended(fx, runId);
      const sent = await auditedFor("workflow.event.sent", runId);

      expect({
        settled: await outboxOf(fx.store),
        sent: sent.map(({ detail }) => detail?.redelivered),
        abandoned: await auditedFor("workflow.send_event.abandoned", runId),
      }).toStrictEqual({
        settled: [
          { kind: "workflow.send_event", settled: true, undeliverable: null },
        ],
        sent: [false, true],
        abandoned: [],
      });
    });

    it("records an event it can't read once, though handed over again after the answer to that record was lost", async () => {
      const fx = await fixture();
      const runId = await startedRun(fx, fx.ada);
      await call(fx, fx.bob, "jobs.markDone", { runId, jobId: "job-1" });
      const { db, lost } = losingDb(/insert into "audit_outbox"/iu);
      let id = "";
      const unreadable =
        (on: Env): OutboxConsumer =>
        async (entry) => {
          ({ id } = entry);
          return await dispatchSendEventIntent(on, {
            ...entry,
            intent: { ...entry.intent, data: {} },
          });
        };
      await drainWith(fx.store, unreadable({ ...env, DB: db }));
      await drainWith(fx.store, unreadable(env), { at: Date.now() + hour });
      const events = await allEvents();

      expect({
        lost: lost(),
        settled: await outboxOf(fx.store),
        recorded: events.filter(
          ({ action, target }) =>
            action === "workflow.send_event.unreadable" && target?.id === id
        ).length,
      }).toStrictEqual({
        lost: 1,
        settled: [
          {
            kind: "workflow.send_event",
            settled: true,
            undeliverable: "outbox.unreadable",
          },
        ],
        recorded: 1,
      });
      await terminateResourceRun(env, fx.ada, fx.workflowId, runId);
      await ended(fx, runId);
    });

    it("keeps a refusal after losing the audit reply even when access returns", async () => {
      const fx = await fixture();
      const shared = await grantSharedMail(fx.app);
      const runId = await startedRun(fx, fx.ada);
      const committed = await call(fx, fx.bob, "jobs.markDone", {
        runId,
        jobId: "job-1",
      });
      const everyone = { kind: "everyone" };
      const nobody = { kind: "nobody" };
      await setConnectionAudience(env, fx.admin, shared.id, nobody, everyone);
      const { db, lost } = losingDb(/insert into "audit_outbox"/iu);
      const now = Date.now();
      await drainWith(
        fx.store,
        async (entry) =>
          await dispatchSendEventIntent({ ...env, DB: db }, entry),
        { at: now }
      );
      const refused = {
        kind: "workflow.send_event",
        undeliverable: "workflow.event_denied",
      };
      expect({
        committed: committed.ok,
        lost: lost(),
        queued: await outboxOf(fx.store),
      }).toStrictEqual({
        committed: true,
        lost: 1,
        queued: [{ ...refused, settled: false }],
      });
      await expect(
        auditedFor("workflow.send_event.refused", runId)
      ).resolves.toHaveLength(1);
      await setConnectionAudience(
        env,
        fx.admin,
        shared.id,
        everyone,
        nobody,
        everyone
      );
      await drainWith(fx.store, dispatch, { at: now + hour });
      await expect(outboxOf(fx.store)).resolves.toStrictEqual([
        { ...refused, settled: true },
      ]);
      await expect(
        auditedFor("workflow.send_event.refused", runId)
      ).resolves.toHaveLength(1);
      await expect(liveStatus(runId)).resolves.toBe("waiting");
      await terminateResourceRun(env, fx.ada, fx.workflowId, runId);
      await ended(fx, runId);
    });

    it("sends only the events its sealed version names, whichever version of the workflow is live, and keeps a refused one as evidence", async () => {
      let runId = "";
      const fx = await fixture(async ({ admin, ada, app, workflowId }) => {
        runId = await startedRun({ app }, ada);
        // A later version of the workflow live, with an event of its own:
        // the App's binding follows it.
        const contract = `later-events-${unique()}`;
        await publishCatalogContract(env, admin, {
          key: contract,
          kind: "event",
          events: {
            [completed]: {
              data: JSON.stringify(jobData.descriptor),
              browser: true,
            },
          },
        });
        await publishDefinition(
          env,
          ada,
          workflowId,
          definitionOf(contract, {
            laterEvents: { contract },
          })
        );
        for (const alias of ["jobEvents", "laterEvents"]) {
          // oxlint-disable-next-line no-await-in-loop -- one approval after the other
          await approveBinding(
            env,
            admin,
            { type: "workflow", id: workflowId },
            {
              alias,
              target: { kind: "event" },
              reviewed: { version: 2 },
            }
          );
        }
      });
      const raw = async (event: string) =>
        answerOf(
          await call(fx, fx.bob, "jobs.rawSendEvent", {
            event,
            runId,
            data: JSON.stringify({ jobId: "job-1" }),
          })
        );
      const refusals = async () => {
        const events = await allEvents();
        return events
          .filter(
            (each) =>
              each.action === "app.use.refused" && each.target?.id === fx.app
          )
          .map(({ detail }) => ({
            function: detail?.function,
            useKind: detail?.useKind,
            useName: detail?.useName,
            reason: detail?.reason,
            errorCode: detail?.errorCode,
          }));
      };
      expect({
        // The new event: the version was sealed without it.
        later: await raw("laterEvents"),
        // The sealed one: the live version names it too.
        sealed: await raw("jobEvents"),
        refusals: await refusals(),
        outbox: await outboxOf(fx.store),
        // The run's own version, audited as it is sent: not the one live.
        version: await stagedVersions(fx.store),
      }).toStrictEqual({
        later: "permission.not_allowed",
        sealed: "staged",
        refusals: [
          {
            function: "jobs.rawSendEvent",
            useKind: "workflow",
            useName: "review",
            reason: "request_not_allowed",
            errorCode: "permission.not_allowed",
          },
        ],
        outbox: [
          { kind: "workflow.send_event", settled: false, undeliverable: null },
        ],
        version: [1],
      });
    });

    it("refuses to stage without the App's send grant", async () => {
      const fx = await fixture();
      const runId = await startedRun(fx, fx.ada);
      await revokePermission(env, fx.admin, fx.send);

      const refused = await call(fx, fx.bob, "jobs.markDone", {
        runId,
        jobId: "job-1",
      });

      expect({
        refused: answerOf(refused),
        outbox: await outboxOf(fx.store),
      }).toStrictEqual({ refused: "permission.unavailable", outbox: [] });
    });

    it("settles undeliverable, audited, once the run ended or the grant went before delivery, and the mutation stands", async () => {
      const fx = await fixture();
      const endedRun = await startedRun(fx, fx.ada);
      const revokedRun = await startedRun(fx, fx.ada, "job-2");
      const first = await call(fx, fx.bob, "jobs.markDone", {
        runId: endedRun,
        jobId: "job-1",
      });
      await terminateResourceRun(env, fx.ada, fx.workflowId, endedRun);
      await ended(fx, endedRun);
      await drainWith(fx.store, dispatch);
      const second = await call(fx, fx.bob, "jobs.markDone", {
        runId: revokedRun,
        jobId: "job-2",
      });
      await revokePermission(env, fx.admin, fx.send);
      await drainWith(fx.store, dispatch);
      const refusals = [
        ...(await auditedFor("workflow.send_event.refused", endedRun)),
        ...(await auditedFor("workflow.send_event.refused", revokedRun)),
      ];

      expect({
        committed: [first.ok, second.ok],
        outbox: await outboxOf(fx.store),
        refusals: refusals.map(({ detail }) => detail?.reason),
        sent: [
          ...(await auditedFor("workflow.event.sent", endedRun)),
          ...(await auditedFor("workflow.event.sent", revokedRun)),
        ],
      }).toStrictEqual({
        committed: [true, true],
        outbox: [
          {
            kind: "workflow.send_event",
            settled: true,
            undeliverable: "workflow.run_ended",
          },
          {
            kind: "workflow.send_event",
            settled: true,
            undeliverable: "workflow.event_denied",
          },
        ],
        refusals: ["workflow.run_ended", "workflow.event_denied"],
        sent: [],
      });
    });
  }
);
