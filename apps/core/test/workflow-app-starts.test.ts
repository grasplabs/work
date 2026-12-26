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
  schemaHash,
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
import { canonicalText, isRecord } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import type { Authority } from "@grasp-os/shared/permissions";
import type { Role } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type { Commit, Held } from "@grasp-os/shared/stores";
import { maxLiveRunsPerPrincipal } from "@grasp-os/shared/workflow-resources";
import type {
  WorkflowResourceRun,
  WorkflowStart,
} from "@grasp-os/shared/workflow-resources";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { chatAgentId } from "../src/agent-scope.ts";
import { invocationFor } from "../src/app-functions.ts";
import type { Release } from "../src/app-releases.ts";
import { cancelArchivedRuns, setArchived } from "../src/app-status.ts";
import { appFor } from "../src/apps.ts";
import { personOf } from "../src/connections.ts";
import { openStore } from "../src/data-stores.ts";
import type { OpenStore } from "../src/data-stores.ts";
import { workspace } from "../src/durable-objects.ts";
import { hostFunctionCall } from "../src/function-host.ts";
import type { HostedApp, Runner } from "../src/function-host.ts";
import { appRead } from "../src/history-access.ts";
import {
  defaultMaxAttempts,
  UnconfirmedDeliveryError,
} from "../src/outbox-delivery.ts";
import type { DrainOptions, OutboxConsumer } from "../src/outbox-delivery.ts";
import { requireResourceRole } from "../src/permission-resources.ts";
import {
  grantPermission,
  requestPermission,
  revokePermission,
} from "../src/permissions.ts";
import { personalWorkspaceId } from "../src/personal-workspace.ts";
import { StoreHost } from "../src/store-host.ts";
import { setWorkflowParams } from "../src/workflow-params.ts";
import { createWorkflowResource } from "../src/workflow-resources.ts";
import {
  appWorkflowStarts,
  dispatchStartIntent,
} from "../src/workflow-start-intents.ts";
import type { CallingAgent } from "../src/workflow-start-intents.ts";
import {
  admitWorkflowStart,
  coreStartKey,
  decideWorkflowStart,
  startWorkflow,
} from "../src/workflow-starts.ts";
import { runEngine } from "../src/workflows/engine.ts";
import {
  repairResourceStarts,
  resourceRunFor,
  stopRetryMs,
} from "../src/workflows/resource-runs.ts";
import { admittedCallOf } from "./admitted-call.ts";
import { chatObjectOf, openTestRun } from "./agent-chat.ts";
import { storeOfNewApp } from "./app-stores.ts";
import {
  endEarlierChatGrants,
  racingDb,
  standInBinding,
  standInLive,
} from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { chatIn } from "./contexts.ts";
import { objectSchema } from "./json-workflow-apps.ts";
import { brainAway, keptFromTheBrain } from "./kept-state.ts";
import { grantSharedMail } from "./mail-connection.ts";
import { losingDb, steppedDb } from "./racing-db.ts";
import { runObject, sleeping, woken } from "./runs.ts";
import { outcome, unique } from "./sign-in.ts";
import { applied } from "./store-schemas.ts";
import { connectionOwnerOutage, goneFromConnect } from "./test-env.ts";
import { idleStep, publishDefinition } from "./workflow-publishing.ts";

// Starting independent workflows from an App's server functions
// (function-host.ts, workflow-start-intents.ts): an action's
// `ctx.workflows.<alias>.start` and a mutation's, staged with its commit,
// from
// their threat model. App code runs as the SDK's runner runs it, against
// a real business store, its real outbox and the real start path; a
// "rogue" runner stands for App code talking to its channel directly.

const schema = defineSchema({
  requests: defineTable({ title: v.string() }).access({
    read: "appMembers",
    write: "appMembers",
  }),
});

/** The workflow the App declares, by the alias its builders bind. */
const followUp = binding.workflow("followUp", {
  // Started with no input, it takes its declared default.
  args: v.object({ who: v.string().trim().min(1) }).default({ who: "Anyone" }),
  returns: v.object({ status: v.string() }),
});

/** The App's config: the one workflow it declares. */
const config = defineApp({
  bindings: { workflows: [followUp] },
});

const { query, mutation, action } = serverModule(schema, config);

const handleSchema = v.object({
  startId: v.string(),
  runId: v.string().nullable(),
  version: v.number().integer(),
});

const list = query({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const requests = await ctx.db.query("requests").collect();
    return requests.length;
  },
});

/** Records a request, and has the follow-up started once it commits. */
const submit = mutation({
  args: { who: v.string(), fail: v.boolean().default(false) },
  returns: v.id("requests"),
  handler: async (ctx, args) => {
    const id = await ctx.db.insert("requests", { title: args.who });
    await ctx.workflows.followUp.start({ who: args.who });
    if (args.fail) {
      throw new AppError("desk.refused", "The request was refused.");
    }
    return id;
  },
});

/** Stages a start, then a write the store refuses: of a record it deleted. */
const guarded = mutation({
  args: { id: v.id("requests") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.workflows.followUp.start({ who: "Guarded" });
    await ctx.db.delete("requests", args.id);
    await ctx.db.patch("requests", args.id, { title: "changed" });
    return null;
  },
});

/** Starts the follow-up now. */
const kickOff = action({
  args: { who: v.string() },
  returns: handleSchema,
  handler: async (ctx, args) =>
    await ctx.workflows.followUp.start({ who: args.who }),
});

/**
 * Stages starts too large together for its commit, and goes on asking
 * after each refusal: how many were refused.
 */
const retrying = mutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    let refused = 0;
    for (let index = 0; index < 40; index += 1) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- one start after the other
        await ctx.workflows.followUp.start({
          who: `${index}`.padEnd(120 * 1024, "x"),
        });
      } catch {
        refused += 1;
      }
    }
    return refused;
  },
});

/** Starts the follow-up now, with no input: its default. */
const kickOffPlain = action({
  args: {},
  returns: handleSchema,
  handler: async (ctx) => await ctx.workflows.followUp.start(),
});

/** Has the follow-up started once it commits, with no input. */
const submitPlain = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    await ctx.workflows.followUp.start();
    return null;
  },
});

/** An action and a mutation that start nothing, for rogue code. */
const plainAction = action({
  args: {},
  returns: v.string(),
  handler: () => "plain",
});
/** Stages more starts than a commit may hold, past every refusal. */
const flood = mutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    let refused = 0;
    for (let index = 0; index < 40; index += 1) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- one start after the other
        await ctx.workflows.followUp.start({ who: `n${index}` });
      } catch {
        refused += 1;
      }
    }
    return refused;
  },
});

/**
 * Stages starts whose inputs, each within its own bound, together take
 * more than a commit holds, past every refusal: how many were refused.
 */
const bulky = mutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    let refused = 0;
    for (let index = 0; index < 9; index += 1) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- one start after the other
        await ctx.workflows.followUp.start({
          who: `${index}`.padEnd(120 * 1024, "x"),
        });
      } catch {
        refused += 1;
      }
    }
    return refused;
  },
});

const plainMutation = mutation({
  args: {},
  returns: v.string(),
  handler: () => "plain",
});

const startsApp = registerApp({
  config,
  schema,
  modules: {
    requests: {
      list,
      submit,
      guarded,
      kickOff,
      kickOffPlain,
      retrying,
      submitPlain,
      flood,
      bulky,
      plainAction,
      plainMutation,
    },
  },
  migrations: [],
});

const { manifest } = inspectApp(startsApp);

/** The code of an expected error, or what else it was. */
const codeOf = (error: unknown): string =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  typeof error.code === "string"
    ? error.code
    : String(error);

/**
 * App code as the SDK's runner runs it, but for the `plain` functions,
 * which talk to their channel directly, as code in an isolate could:
 * each asks to start `alias` and answers what the host said.
 */
const runnerFor =
  (alias: string): Runner =>
  async (path, args, channel: FunctionChannel) => {
    if (path === "requests.plainAction" || path === "requests.plainMutation") {
      return await channel
        .permission(alias, "start", [{ who: "Rogue" }])
        .then(() => "started")
        .catch((error: unknown) => codeOf(error));
    }
    return await runFunction(startsApp, path, args, channel);
  };

const hosted = (alias = "followUp"): HostedApp => ({
  manifest,
  run: runnerFor(alias),
});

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

/** A greeting workflow's definition, which waits an hour first if asked. */
const definitionOf = (waits: boolean): string =>
  JSON.stringify({
    $schema: workflowSchemaUrl,
    params: {
      greeting: {
        label: "Greeting",
        type: { kind: "string", default: "Hello" },
        sensitive: false,
      },
    },
    args: objectSchema({ who: { kind: "string" } }),
    returns: objectSchema({ status: { kind: "string" } }),
    result: { status: { $expr: 'params.greeting + ", " + args.who' } },
    steps: waits ? [{ id: "pause", type: "wait", for: "1 hour" }] : [idleStep],
  });

/** Version 1 of a workflow of `owner`'s. */
const workflowOf = async (owner: Identity, waits = false) => {
  const workflow = await createWorkflowResource(
    env,
    owner,
    `follow-up-${unique()}`
  );
  await publishDefinition(env, owner, workflow.id, definitionOf(waits));
  return workflow;
};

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

/** The stores of the fixtures the running test made, settled after it. */
const storesMade: OpenStore[] = [];

interface Fixture {
  readonly admin: Identity;
  /** Builds the App and the workflow. */
  readonly ada: Identity;
  /** Uses the App; has no role in the workflow. */
  readonly bob: Identity;
  readonly app: AppId;
  readonly workflowId: string;
  readonly permissionId: string;
  readonly bindingId: string;
  readonly store: OpenStore;
  readonly release: Release;
}

/** Archives an App behind its own back, as a pass whose request ended left it. */
const archiveApp =
  "UPDATE apps SET archived_at = ?, archived_by = ? WHERE id = ?";

/** Ada, as `archived_by` records who archived `fx`'s App. */
const archivedBy = (fx: Fixture): string =>
  JSON.stringify({ userId: fx.ada.userId, staff: false });

/**
 * Ada's App, version 1 approved and sealed, with its store; her workflow
 * bound to it as `followUp`; the App's `start` on it, granted by an
 * admin; and Bob, who uses the App and nothing else. Live once `before`,
 * if given, bound and granted what else the test needs.
 */
const fixture = async (
  waits = false,
  before?: (fx: Pick<Fixture, "admin" | "ada" | "app">) => Promise<void>
): Promise<Fixture> => {
  const admin = await person("admin");
  const ada = await person("builder");
  const bob = await person("user");
  const app = appIdSchema.parse(crypto.randomUUID());
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO apps (id, name, description, owner_id, created_at) VALUES (?, 'Requests', '', ?, ?)"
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
  storesMade.push(store);
  await store.applySchema(applied(manifestText(manifest.schema)));
  const workflow = await workflowOf(ada, waits);
  const bindingId = await standInBinding(app, "followUp", workflow.id, ada);
  const asked = await requestPermission(
    env,
    ada,
    {
      subject: { type: "app", appId: app },
      object: { type: "workflow", workflowId: workflow.id },
      actions: ["start"],
      binding: "FOLLOW_UP",
    },
    rolesOf(ada)
  );
  await grantPermission(env, admin, asked.id, { version: null });
  await before?.({ admin, ada, app });
  await standInLive(app);
  return {
    admin,
    ada,
    bob,
    app,
    workflowId: workflow.id,
    permissionId: asked.id,
    bindingId,
    store,
    release: {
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
        alias: "requests",
        storeId,
        schemaVersion: 1,
        schemaHash: zeros,
        functionManifestHash: zeros,
      },
      workflows: [],
    },
  };
};

const kinds = {
  "requests.list": "query",
  "requests.submit": "mutation",
  "requests.guarded": "mutation",
  "requests.flood": "mutation",
  "requests.bulky": "mutation",
  "requests.kickOff": "action",
  "requests.kickOffPlain": "action",
  "requests.retrying": "mutation",
  "requests.submitPlain": "mutation",
  "requests.plainAction": "action",
  "requests.plainMutation": "mutation",
} as const;

/** Calls `path` as `by` through the App's invocation, as a page would. */
const call = async (
  fx: Fixture,
  by: Identity,
  path: keyof typeof kinds,
  args: Json,
  options: {
    key?: string;
    app?: HostedApp;
    agent?: CallingAgent;
    /** Counts each time the call's gate is passed through. */
    gate?: { passes: number; onPass?: (passes: number) => void };
    /** Aborted once the caller cancels the call. */
    cancelled?: AbortSignal;
    /** The env the call's host reaches core through: core's own if unset. */
    runEnv?: Env;
  } = {}
): Promise<FunctionResult> => {
  const invocation = invocationFor(options.runEnv ?? env, fx.release, {
    by,
    kind: kinds[path],
    origin: "page",
    admitted: await admittedCallOf(options.runEnv ?? env, by, fx.release),
    requestId: crypto.randomUUID(),
    deadline: Date.now() + 30_000,
    ...(options.agent === undefined ? {} : { agent: options.agent }),
  });
  const { gate } = options;
  return await hostFunctionCall(
    options.app ?? hosted(),
    gate === undefined
      ? invocation
      : {
          ...invocation,
          authorize: async () => {
            gate.passes += 1;
            const authorized = await invocation.authorize();
            gate.onPass?.(gate.passes);
            return authorized;
          },
        },
    { path, kind: kinds[path] },
    args,
    {
      ...(options.key === undefined ? {} : { idempotencyKey: options.key }),
      ...(options.cancelled === undefined
        ? {}
        : { cancelled: options.cancelled }),
    }
  );
};

/** A field of a JSON object, or undefined. */
const field = (value: Json, key: string): Json | undefined =>
  isRecord(value) ? value[key] : undefined;

/** What a call answered, or the code it failed with. */
const answerOf = (result: FunctionResult): unknown =>
  result.ok ? result.value : result.error.code;

interface Receipt {
  id: string;
  invoker_type: string;
  invoker_id: string;
  principal_id: string;
  idempotency_key: string;
  origin_app_version: number | null;
}

/** The start receipts App `appId` made, oldest first. */
const receiptsOf = async (appId: string): Promise<Receipt[]> => {
  const { results } = await env.DB.prepare(
    "SELECT id, invoker_type, invoker_id, principal_id, idempotency_key, origin_app_version FROM workflow_start_receipts WHERE invoker_type = 'app' AND invoker_id = ? ORDER BY created_at, id"
  )
    .bind(appId)
    .all<Receipt>();
  return results;
};

const objectOf = (store: OpenStore) => env.DATA_STORES.getByName(store.id);

/** The store's outbox entries. */
const outboxOf = async (
  store: OpenStore
): Promise<
  {
    id: string;
    attempts: number;
    settled_at: number | null;
    undeliverable: string | null;
  }[]
> =>
  await runInDurableObject(objectOf(store), (_instance, state) =>
    state.storage.sql
      .exec<{
        id: string;
        attempts: number;
        settled_at: number | null;
        undeliverable: string | null;
      }>(
        "SELECT id, attempts, settled_at, undeliverable FROM sdk_change_outbox ORDER BY rowid"
      )
      .toArray()
  );

/** Drains the store's outbox with `consumer` taking its starts, at `at`. */
const drainWith = async (
  store: OpenStore,
  consumer: OutboxConsumer,
  at = Date.now(),
  options: DrainOptions = {}
): Promise<void> => {
  await runInDurableObject(objectOf(store), async (_instance, state) => {
    await new StoreHost(state, env).drainOutbox(
      { "workflow.start": consumer },
      { now: new Date(at), ...options }
    );
  });
};

/** Run `runId` of the fixture's workflow, as an admin reads it, output included. */
const runOf = async (
  fx: Fixture,
  runId: string | null
): Promise<WorkflowResourceRun> =>
  await resourceRunFor(env, fx.admin, fx.workflowId, runId);

/** That run, once it has ended. */
const ended = async (
  fx: Fixture,
  runId: string | null
): Promise<WorkflowResourceRun> =>
  await vi.waitFor(
    async () => {
      const run = await runOf(fx, runId);
      expect(run.endedAt).not.toBeNull();
      return run;
    },
    { timeout: 30_000, interval: 100 }
  );

const hour = 3_600_000;

/** The sleep step a waiting fixture's run sleeps in. */
const sleepStep = "pause:task";

/** The outbox's entries as settled: whether they are, and as what. */
const settledOf = async (store: OpenStore) => {
  const entries = await outboxOf(store);
  return entries.map(({ settled_at, undeliverable }) => ({
    settled: settled_at !== null,
    undeliverable,
  }));
};

/**
 * Runs the store's alarm and waits until its outbox has no entry left
 * owed. A commit arms the store's own alarm a second later, which on a
 * busy machine can fire first: `runDurableObjectAlarm` then finds none
 * set and returns while that alarm is still handing the entries over.
 */
const delivered = async (store: OpenStore) => {
  await runDurableObjectAlarm(objectOf(store));
  await vi.waitFor(
    async () => {
      const entries = await settledOf(store);
      // Whatever is still owed shows in the failure, not just that one is.
      expect(entries.filter(({ settled }) => !settled)).toStrictEqual([]);
    },
    { timeout: 30_000, interval: 100 }
  );
};

/** A dispatch that admits the start, then dies before it acknowledges. */
const killedDispatch: OutboxConsumer = async (entry) => {
  await dispatchStartIntent(env, entry);
  throw new Error("Killed before acknowledging");
};

/** The dispatch as the store's outbox runs it. */
const dispatch: OutboxConsumer = async (entry) =>
  await dispatchStartIntent(env, entry);

// Each test settles what it started. A commit's starts are handed over by
// its store's alarm a second after it, and a run is activated by its own
// alarm, neither of which a test waited for: from the middle of this file
// on, the runtime fired those alarms only once the tests stopped, and
// about 60 runs (26 of them started by the last three tests' commits)
// then ran at once as the file's clean-up began. Their work kept the
// isolate busy past the clean-up hook's 10 s on CI (start-each-file.ts,
// GRA-2607). Running them all after each test instead took one test's
// hook past 10 s in turn, so what a test leaves is stopped, not run: a
// test that means a start delivered or a run to go on does so itself.

/** The runs there were as the running test began. */
let runsBefore = new Set<string>();

/** Every independent run core has a record of. */
const runIds = async (): Promise<Set<string>> => {
  const { results } = await env.DB.prepare(
    "SELECT id FROM workflow_resource_runs"
  ).all<{ id: string }>();
  return new Set(results.map(({ id }) => id));
};

/** Takes no start: one a test left owed is given up, never run. */
const givenUp: OutboxConsumer = async () =>
  await Promise.resolve({ undeliverable: "test.ended" });

/** The store's alarm deleted, so nothing it owes is handed over later. */
const disarmed = async (store: OpenStore): Promise<void> => {
  await runInDurableObject(objectOf(store), async (_instance, state) => {
    await state.storage.deleteAlarm();
  });
};

/** How long settling a test's leftovers waits for one store or run. */
const settleWaitMs = 10_000;

/**
 * Gives up every start the store still owes, leaving its alarm nothing to
 * hand over. Its alarm is disarmed first; one already running keeps the
 * entries it leased (unsettled, never tried, due again only once its
 * lease is up) and is waited for, so the run it starts is one this test
 * started. Then what backs off is given up too, its drain's clock a day
 * on, and the alarm that one armed again is disarmed.
 */
const nothingOwed = async (store: OpenStore): Promise<void> => {
  await disarmed(store);
  await drainWith(store, givenUp);
  await vi.waitFor(
    async () => {
      const entries = await outboxOf(store);
      expect(
        entries.filter(
          ({ settled_at, attempts }) => settled_at === null && attempts === 0
        )
      ).toStrictEqual([]);
    },
    { timeout: settleWaitMs, interval: 50 }
  );
  await drainWith(store, givenUp, Date.now() + 24 * hour);
  await disarmed(store);
  const entries = await outboxOf(store);
  expect(entries.filter(({ settled_at }) => settled_at === null)).toStrictEqual(
    []
  );
};

/** How a run rests: ended, paused, or waiting with nothing to run. */
const resting = new Set([
  "complete",
  "errored",
  "terminated",
  "paused",
  "waiting",
]);

/**
 * Run `id` at rest, and core told of where it is: a queued one is
 * terminated before it runs anything, a running one goes on to its end or
 * its wait.
 */
const atRest = async (id: string): Promise<void> => {
  const engine = runEngine(env);
  await vi.waitFor(
    async () => {
      const before = await engine.status(id);
      if (before?.status === "queued") {
        await engine.terminate(id);
      }
      const live = await engine.status(id);
      // A start the engine never took: nothing runs.
      if (live === undefined) {
        return;
      }
      const [owed] = await runInDurableObject(
        runObject(id),
        (_instance, state) =>
          state.storage.sql
            .exec<{ count: number }>(
              "SELECT count(*) AS count FROM notifications"
            )
            .toArray()
      );
      // The status in the failure, not just that it doesn't rest.
      expect({
        status: live.status,
        rests: resting.has(live.status),
        owed: owed?.count,
      }).toMatchObject({ rests: true, owed: 0 });
    },
    { timeout: settleWaitMs, interval: 50 }
  );
};

/**
 * The settling hook's timeout: above its wait for the test's store and
 * then the one for its runs (together), so a start or a run that doesn't
 * settle fails with what it is, not with the hook's own timeout.
 */
const settleHookMs = 2 * settleWaitMs + 5000;

/** Has each test of the block settle what it started, as it ends. */
const settledAfterEach = (): void => {
  beforeEach(async () => {
    runsBefore = await runIds();
  });
  afterEach(async () => {
    for (const store of storesMade.splice(0)) {
      // oxlint-disable-next-line no-await-in-loop -- one store after the other
      await nothingOwed(store);
    }
    const started = [...(await runIds())].filter((id) => !runsBefore.has(id));
    await Promise.all(
      started.map(async (id) => {
        await atRest(id);
      })
    );
  }, settleHookMs);
};

/** The fixture's App acting for `by`, at its version 1. */
const appAuthority = (fx: Fixture, by: Identity): Authority => ({
  subject: { type: "app", appId: fx.app },
  onBehalfOf: by.userId,
  mode: "interactive",
  appVersion: 1,
});

/** A stop between admitting a start and sending it to the engine. */
const unsentStart = async (fx: Fixture): Promise<string> => {
  const decision = await decideWorkflowStart(
    env,
    { type: "app", authority: appAuthority(fx, fx.bob) },
    fx.workflowId,
    { args: { who: "Bob" }, key: coreStartKey("action", unique()) }
  );
  if (!("authorization" in decision)) {
    throw new Error("Expected a new workflow start");
  }
  const admitted = await admitWorkflowStart(env, decision.authorization);
  return admitted.id;
};

describe("an action starting a workflow", () => {
  settledAfterEach();

  it("resolves once the start is admitted, as the App for the person calling, and the same call again recovers the same start", async () => {
    const fx = await fixture(true);
    const key = `kick-${unique()}`;
    const first = await call(
      fx,
      fx.bob,
      "requests.kickOff",
      { who: "Bob" },
      { key }
    );
    // The reply was lost: the page calls again under the same key.
    const again = await call(
      fx,
      fx.bob,
      "requests.kickOff",
      { who: "Bob" },
      { key }
    );
    const other = await call(fx, fx.bob, "requests.kickOff", { who: "Bob" });
    expect(first.ok && again.ok && other.ok).toBeTruthy();
    if (!(first.ok && again.ok && other.ok)) {
      return;
    }
    const handle = handleSchema["~standard"].validate(first.value);
    const { startId, runId } =
      "value" in handle ? handle.value : { startId: "", runId: null };
    const run = await runOf(fx, runId);
    const receipts = await receiptsOf(fx.app);
    expect({
      handle: { ok: "value" in handle, version: field(first.value, "version") },
      again: again.value,
      otherIsAnother:
        JSON.stringify(other.value) !== JSON.stringify(first.value),
      runIsTheStart: runId === startId,
      // Admitted and under way, not finished: it waits an hour.
      running: run.endedAt === null,
      receipts: receipts.map(
        ({ invoker_type, invoker_id, principal_id, origin_app_version }) => ({
          invoker_type,
          invoker_id,
          principal_id,
          origin_app_version,
        })
      ),
    }).toStrictEqual({
      handle: { ok: true, version: 1 },
      again: first.value,
      otherIsAnother: true,
      runIsTheStart: true,
      running: true,
      // Bob's, through the App: never Ada's, who owns the App and the
      // workflow, though Bob has no role in the workflow himself.
      receipts: [
        {
          invoker_type: "app",
          invoker_id: fx.app,
          principal_id: fx.bob.userId,
          origin_app_version: 1,
        },
        {
          invoker_type: "app",
          invoker_id: fx.app,
          principal_id: fx.bob.userId,
          origin_app_version: 1,
        },
      ],
    });
  });

  it("starts the workflow's live version through its binding, whichever it was bound at, and leaves a run on the version it started on", async () => {
    let earlier: WorkflowStart | undefined;
    // Version 2 goes live once the binding, made at version 1, is: the
    // binding follows it. A run of version 1 started before stays on it.
    const fx = await fixture(true, async ({ ada, app }) => {
      const bound = await env.DB.prepare(
        "SELECT workflow_resource_id AS id FROM app_workflow_bindings WHERE app_id = ?"
      )
        .bind(app)
        .first<{ id: string }>();
      const id = bound?.id ?? "";
      earlier = await startWorkflow(env, { type: "person", person: ada }, id, {
        expected: 1,
        args: { who: "Ada" },
        key: `key-${unique()}`,
      });
      await publishDefinition(
        env,
        ada,
        id,
        definitionOf(true).replace('"1 hour"', '"2 hours"')
      );
    });
    const started = await call(fx, fx.bob, "requests.kickOff", { who: "Bob" });
    expect(started.ok).toBeTruthy();
    if (!started.ok) {
      return;
    }
    const handle = handleSchema["~standard"].validate(started.value);
    const [before, after] = await Promise.all([
      runOf(fx, earlier?.id ?? null),
      runOf(fx, "value" in handle ? handle.value.runId : null),
    ]);
    expect({
      version: field(started.value, "version"),
      runs: [before.version, after.version],
      stillRunning: before.endedAt === null,
    }).toStrictEqual({ version: 2, runs: [1, 2], stillRunning: true });
  });

  it("stops the runs the App started once a builder archives it", async () => {
    const fx = await fixture(true);
    const started = await call(fx, fx.bob, "requests.kickOff", { who: "Bob" });
    expect(started.ok).toBeTruthy();
    if (!started.ok) {
      return;
    }
    const handle = handleSchema["~standard"].validate(started.value);
    const runId = "value" in handle ? handle.value.runId : null;
    const before = await runOf(fx, runId);

    await setArchived(env, fx.ada, fx.app, true);
    const after = await ended(fx, runId);
    const asked = await env.DB.prepare(
      "SELECT stop_requested_at IS NOT NULL AS asked FROM workflow_resource_runs WHERE id = ?"
    )
      .bind(runId)
      .first("asked");

    expect({
      before: before.endedAt,
      after: after.status,
      asked,
    }).toStrictEqual({ before: null, after: "cancelled", asked: 1 });
  });

  it("stops a paused run an archive left behind at the next pass, though it is the App's only run left", async () => {
    const fx = await fixture(true);
    const started = await call(fx, fx.bob, "requests.kickOff", { who: "Bob" });
    expect(started.ok).toBeTruthy();
    if (!started.ok) {
      return;
    }
    const handle = handleSchema["~standard"].validate(started.value);
    const runId = "value" in handle ? handle.value.runId : null;
    if (runId === null) {
      throw new Error("No run");
    }
    await vi.waitFor(
      async () => {
        const run = await runOf(fx, runId);
        expect(run.status).toBe("running");
      },
      { timeout: 30_000, interval: 100 }
    );
    await runEngine(env).pause(runId, 1);
    await vi.waitFor(
      async () => {
        const run = await runOf(fx, runId);
        expect(run.status).toBe("paused");
      },
      { timeout: 30_000, interval: 100 }
    );
    // Archived by a pass that never reached the run (its request ended).
    await env.DB.prepare(archiveApp)
      .bind(Date.now(), archivedBy(fx), fx.app)
      .run();

    await cancelArchivedRuns(env);
    const after = await ended(fx, runId);

    expect(after.status).toBe("cancelled");
  });

  it("keeps an App archived while a stop claimed but never sent is owed, and asks again once it is due", async () => {
    const fx = await fixture(true);
    const started = await call(fx, fx.bob, "requests.kickOff", { who: "Bob" });
    expect(started.ok).toBeTruthy();
    if (!started.ok) {
      return;
    }
    const handle = handleSchema["~standard"].validate(started.value);
    const runId = "value" in handle ? handle.value.runId : null;
    // Archived, its stop claimed by a pass whose request died after the
    // claim was saved and before the stop was sent.
    const claimedAgo = async (ms: number): Promise<void> => {
      await env.DB.batch([
        env.DB.prepare(archiveApp).bind(Date.now(), archivedBy(fx), fx.app),
        env.DB.prepare(
          "UPDATE workflow_resource_runs SET stop_requested_at = ? WHERE id = ?"
        ).bind(Date.now() - ms, runId),
      ]);
    };
    const archivedNow = async () =>
      (await env.DB.prepare("SELECT archived_at FROM apps WHERE id = ?")
        .bind(fx.app)
        .first("archived_at")) !== null;

    await claimedAgo(1000);
    const early = await outcome(setArchived(env, fx.ada, fx.app, false));
    const owed = await runOf(fx, runId);
    const whileOwed = { archived: await archivedNow(), ended: owed.endedAt };
    await claimedAgo(stopRetryMs + 1000);
    const restored = await setArchived(env, fx.ada, fx.app, false);
    const after = await ended(fx, runId);

    expect({
      early,
      whileOwed,
      restored: restored.archived,
      after: after.status,
    }).toStrictEqual({
      early: "app.stops_pending",
      whileOwed: { archived: true, ended: null },
      restored: false,
      after: "cancelled",
    });
  });

  it("abandons a start the App made that core never sent, once the App is archived", async () => {
    const fx = await fixture();
    const id = await unsentStart(fx);
    await env.DB.prepare(archiveApp)
      .bind(Date.now(), archivedBy(fx), fx.app)
      .run();
    await repairResourceStarts(env, new Date(Date.now() + hour));
    await expect(runOf(fx, id)).resolves.toMatchObject({ status: "failed" });
  });

  it.each(["available", "gone"])(
    "defers repair during a Connect outage and rechecks a source that is %s",
    async (source) => {
      const fx = await fixture();
      const shared = await grantSharedMail(fx.app);
      const id = await unsentStart(fx);
      const now = Date.now() + hour;
      await repairResourceStarts(connectionOwnerOutage(), new Date(now));
      await expect(
        env.DB.prepare(
          "SELECT status, start_attempts, next_start_at FROM workflow_resource_runs WHERE id = ?"
        )
          .bind(id)
          .first()
      ).resolves.toStrictEqual({
        status: "starting",
        start_attempts: 0,
        next_start_at: now + 60_000,
      });
      await expect(runEngine(env).status(id)).resolves.toBeUndefined();
      if (source === "gone") {
        await goneFromConnect(shared.id);
      }
      await repairResourceStarts(env, new Date(now + 60_000));
      await expect(ended(fx, id)).resolves.toMatchObject({
        status: source === "gone" ? "failed" : "completed",
      });
    }
  );

  it("starts nothing without the App's own grant, its binding, or the caller's use of the App, and says only that it can't", async () => {
    const fx = await fixture();
    const eve = await person("user");
    // Eve may not use the App at all: her call is never admitted.
    await expect(admittedCallOf(env, eve, fx.release)).rejects.toMatchObject({
      code: "app.not_found",
    });
    await revokePermission(env, fx.admin, fx.permissionId);
    const ungranted = await call(fx, fx.bob, "requests.kickOff", {
      who: "Bob",
    });
    const regranted = await requestPermission(
      env,
      fx.ada,
      {
        subject: { type: "app", appId: fx.app },
        object: { type: "workflow", workflowId: fx.workflowId },
        actions: ["start"],
        binding: "FOLLOW_UP",
      },
      rolesOf(fx.ada)
    );
    // Granted on the version live, as the admin reviewed it.
    await grantPermission(env, fx.admin, regranted.id, { version: 1 });
    // Ended, as a version that binds nothing there ends it.
    await env.DB.prepare(
      "UPDATE app_workflow_bindings SET status = 'removed' WHERE id = ?"
    )
      .bind(fx.bindingId)
      .run();
    const unbound = await call(fx, fx.bob, "requests.kickOff", { who: "Bob" });
    expect({
      ungranted: answerOf(ungranted),
      unbound: answerOf(unbound),
      receipts: await receiptsOf(fx.app),
    }).toStrictEqual({
      ungranted: "permission.unavailable",
      unbound: "permission.unavailable",
      receipts: [],
    });
  });

  it("starts nothing for a guest the App is shared with: a run acts for someone in the company", async () => {
    const fx = await fixture();
    const outsider = await person("user");
    // A guest (GRA-2235): an App's user from outside the company, whose
    // identity only the routes open to guests make (guest-access.ts).
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE members SET role = 'guest' WHERE user_id = ?"
      ).bind(outsider.userId),
      env.DB.prepare(
        "INSERT INTO app_members (app_id, member_type, member_id, role, added_by, added_at) VALUES (?, 'person', ?, 'user', ?, ?)"
      ).bind(fx.app, outsider.userId, fx.admin.userId, Date.now()),
    ]);
    const guest: Identity = { ...outsider, role: "user", guest: true };

    const listed = await call(fx, guest, "requests.list", {});
    const started = await call(fx, guest, "requests.kickOff", {
      who: "Guest",
    });

    expect({
      listed: answerOf(listed),
      started: answerOf(started),
      receipts: await receiptsOf(fx.app),
    }).toStrictEqual({
      listed: 0,
      started: "permission.unavailable",
      receipts: [],
    });
  });

  it("refuses args the declaration doesn't take before anything starts", async () => {
    const fx = await fixture();
    const blank = await call(fx, fx.bob, "requests.kickOff", { who: "   " });
    expect({
      blank: answerOf(blank),
      receipts: await receiptsOf(fx.app),
    }).toStrictEqual({ blank: "contract.invalid_args", receipts: [] });
  });
});

describe("App code starting a workflow it didn't declare", () => {
  settledAfterEach();

  it("is refused by the host, whatever it sends, and starts nothing", async () => {
    // Another workflow Ada binds to the App, which the App never declared.
    const fx = await fixture(false, async ({ admin, ada, app }) => {
      const other = await workflowOf(ada);
      await standInBinding(app, "other", other.id, ada);
      const asked = await requestPermission(
        env,
        ada,
        {
          subject: { type: "app", appId: app },
          object: { type: "workflow", workflowId: other.id },
          actions: ["start"],
          binding: "OTHER",
        },
        rolesOf(ada)
      );
      await grantPermission(env, admin, asked.id, { version: null });
    });
    const rogue = async (
      path: "requests.plainAction" | "requests.plainMutation",
      alias: string
    ) => answerOf(await call(fx, fx.bob, path, {}, { app: hosted(alias) }));
    expect({
      // Bound and granted, but never declared by the App.
      actionUndeclared: await rogue("requests.plainAction", "other"),
      mutationUndeclared: await rogue("requests.plainMutation", "other"),
      receipts: await receiptsOf(fx.app),
      outbox: await outboxOf(fx.store),
    }).toStrictEqual({
      actionUndeclared: "permission.not_allowed",
      mutationUndeclared: "function.no_permissions",
      receipts: [],
      outbox: [],
    });
  });
});

describe("a mutation starting a workflow after it commits", () => {
  settledAfterEach();

  it("starts it once from the store's outbox, as the person the mutation acted for, and a retried mutation stages nothing more", async () => {
    const fx = await fixture();
    const key = `submit-${unique()}`;
    const first = await call(
      fx,
      fx.bob,
      "requests.submit",
      { who: "Bob" },
      { key }
    );
    const again = await call(
      fx,
      fx.bob,
      "requests.submit",
      { who: "Bob" },
      { key }
    );
    const staged = await outboxOf(fx.store);
    await delivered(fx.store);
    const receipts = await receiptsOf(fx.app);
    const run = await ended(fx, receipts[0]?.id ?? null);
    expect({
      sameOutcome: first.ok && again.ok && first.value === again.value,
      staged: staged.length,
      settled: await settledOf(fx.store),
      receipts: receipts.map(
        ({ invoker_type, principal_id, idempotency_key }) => ({
          invoker_type,
          principal_id,
          afterCommit: idempotency_key.startsWith("grasp:after-commit:"),
        })
      ),
      run: { status: run.status, output: run.result },
    }).toStrictEqual({
      sameOutcome: true,
      staged: 1,
      settled: [{ settled: true, undeliverable: null }],
      receipts: [
        { invoker_type: "app", principal_id: fx.bob.userId, afterCommit: true },
      ],
      run: { status: "completed", output: { status: "Hello, Bob" } },
    });
  });

  it("starts nothing for a mutation that fails, whose commit is refused, or whose submission another attempt committed", async () => {
    const fx = await fixture();
    const failed = await call(fx, fx.bob, "requests.submit", {
      who: "Bob",
      fail: true,
    });
    const kept = await call(fx, fx.bob, "requests.submit", { who: "Kept" });
    const keptOutbox = await outboxOf(fx.store);
    const id = kept.ok ? kept.value : null;
    const refused = await call(fx, fx.bob, "requests.guarded", { id });
    // Two attempts of one submission, at the store: the second to commit
    // answers the first's outcome, its intent and all left out.
    const starts = appWorkflowStarts(env, {
      subject: { type: "app", appId: fx.app },
      onBehalfOf: fx.bob.userId,
      mode: "interactive",
      appVersion: 1,
    } satisfies Authority);
    const claim = {
      scope: {
        principal: fx.bob.userId,
        resource: fx.app,
        binding: null,
        contractId: "requests.submit",
        contractVersion: 1,
        functionKind: "mutation" as const,
      },
      key: ["call", `twice-${unique()}`],
      inputHash: zeros,
      runId: null,
      deadline: Date.now() + 60_000,
    };
    const first = await fx.store.claim(claim);
    const second = await fx.store.claim(claim);
    const commitOf = async (held: Held, intents: Commit["intents"]) =>
      await fx.store.commit({
        principal: { userId: fx.bob.userId },
        actor: { type: "person", userId: fx.bob.userId },
        roles: { appMember: true, appBuilder: false },
        schemaHash: await schemaHash(manifest.schema),
        receipt: held,
        stagedAt: Date.now(),
        writes: [],
        intents,
        result: null,
      });
    /** The second commit's answer: the first's again, or a commit of its own. */
    const secondCommit = async (
      firstHeld: Held,
      secondHeld: Held
    ): Promise<string> => {
      const committed = await commitOf(firstHeld, []);
      return await commitOf(secondHeld, [
        {
          kind: "workflow.start",
          data: starts.intent("followUp", { who: "Twice" }),
        },
      ])
        .then((again) =>
          again.commit === committed.commit ? "answered" : "committed"
        )
        .catch((error: unknown) => codeOf(error));
    };
    const answered =
      "held" in first && "held" in second
        ? await secondCommit(first.held, second.held)
        : "unclaimed";
    await delivered(fx.store);
    const receipts = await receiptsOf(fx.app);
    const outbox = await outboxOf(fx.store);
    expect({
      failed: answerOf(failed),
      refused: answerOf(refused),
      answered,
      // Only the mutation that committed staged a start.
      staged: keptOutbox.length,
      outbox: outbox.length,
      receipts: receipts.length,
    }).toStrictEqual({
      failed: "desk.refused",
      refused: "data.conflict",
      answered: "answered",
      staged: 1,
      outbox: 1,
      receipts: 1,
    });
  });

  it("recovers the same run when its dispatch dies after the start, before the entry is settled", async () => {
    const fx = await fixture();
    const committed = await call(fx, fx.bob, "requests.submit", { who: "Bob" });
    expect(committed.ok).toBeTruthy();
    // The dispatch admits the start, then dies before it acknowledges.
    await drainWith(fx.store, killedDispatch);
    const afterKill = await receiptsOf(fx.app);
    const pending = await outboxOf(fx.store);
    // Handed over again past its backoff, twice at once.
    await Promise.all([
      drainWith(fx.store, dispatch, Date.now() + hour),
      drainWith(fx.store, dispatch, Date.now() + hour),
    ]);
    const receipts = await receiptsOf(fx.app);
    const run = await ended(fx, receipts[0]?.id ?? null);
    expect({
      afterKill: afterKill.map(({ id }) => id),
      pending: pending.map(({ attempts, settled_at }) => ({
        attempts,
        settled_at,
      })),
      receipts: receipts.map(({ id }) => id),
      settled: await settledOf(fx.store),
      run: run.status,
    }).toStrictEqual({
      afterKill: [expect.any(String)],
      pending: [{ attempts: 1, settled_at: null }],
      // The same start, and so the same run: never a second.
      receipts: afterKill.map(({ id }) => id),
      settled: [{ settled: true, undeliverable: null }],
      run: "completed",
    });
  });

  it("starts nothing a commit staged once the App is archived before its dispatch", async () => {
    const fx = await fixture();
    const staged = await call(fx, fx.bob, "requests.submit", { who: "Bob" });
    // Archived after the commit, before its outbox hands the start on.
    await env.DB.prepare(archiveApp)
      .bind(Date.now(), archivedBy(fx), fx.app)
      .run();
    await delivered(fx.store);
    expect({
      committed: staged.ok,
      receipts: await receiptsOf(fx.app),
      outbox: await settledOf(fx.store),
    }).toStrictEqual({
      committed: true,
      receipts: [],
      outbox: [{ settled: true, undeliverable: "workflow.start_denied" }],
    });
  });

  it("is decided as it is dispatched: a person who lost the App, or a grant revoked since the commit, starts nothing, audited", async () => {
    const fx = await fixture();
    const bobs = await call(fx, fx.bob, "requests.submit", { who: "Bob" });
    await env.DB.prepare(
      "DELETE FROM app_members WHERE app_id = ? AND member_id = ?"
    )
      .bind(fx.app, fx.bob.userId)
      .run();
    await delivered(fx.store);
    const afterRemoval = await receiptsOf(fx.app);

    const adas = await call(fx, fx.ada, "requests.submit", { who: "Ada" });
    await revokePermission(env, fx.admin, fx.permissionId);
    await delivered(fx.store);
    const logged = await allEvents();
    const events = logged.filter(
      (event) =>
        event.action === "workflow.start_intent.refused" &&
        event.target?.id === fx.app
    );
    expect({
      committed: bobs.ok && adas.ok,
      afterRemoval,
      receipts: await receiptsOf(fx.app),
      outbox: await settledOf(fx.store),
      audited: events
        .map(({ detail }) => String(detail?.principal))
        .toSorted((a, b) => a.localeCompare(b)),
    }).toStrictEqual({
      committed: true,
      afterRemoval: [],
      receipts: [],
      outbox: [
        { settled: true, undeliverable: "workflow.start_denied" },
        { settled: true, undeliverable: "workflow.start_denied" },
      ],
      audited: [fx.bob.userId, fx.ada.userId].toSorted((a, b) =>
        a.localeCompare(b)
      ),
    });
  });
});

/** An outbox entry of a start `by`'s call staged, as its dispatch takes it. */
const entryOf = (
  fx: Fixture,
  by: Identity,
  options: {
    id?: string;
    attempts?: number;
    signal?: AbortSignal;
    agent?: CallingAgent;
  } = {}
) => ({
  createdAt: 1_700_000_000_000,
  endsAt: Number.MAX_SAFE_INTEGER,
  id: options.id ?? `${unique()}:1:0`,
  intent: {
    kind: "workflow.start" as const,
    data: appWorkflowStarts(
      env,
      appAuthority(fx, by),
      options.agent ?? null
    ).intent("followUp", { who: "Bob" }),
  },
  attempts: options.attempts ?? 0,
  signal: options.signal ?? new AbortController().signal,
});

/** What became of a dispatch: its answer, or the code it threw. */
const dispatched = async (
  ...args: Parameters<typeof dispatchStartIntent>
): Promise<unknown> => {
  try {
    return await dispatchStartIntent(...args);
  } catch (error) {
    return codeOf(error);
  }
};

/** How many starts App `appId` made. */
const receiptCount = async (appId: string): Promise<number> => {
  const receipts = await receiptsOf(appId);
  return receipts.length;
};

/** The audit events of `name` about `target`, as their details. */
const detailsOf = async (name: string, target: string) => {
  const logged = await allEvents();
  return logged
    .filter((event) => event.action === name && event.target?.id === target)
    .map(({ detail }) => detail);
};

/**
 * An agent of a real chat of Bob's, of its own, granted `write` on the
 * fixture's App: a start its call makes is held to what that chat read.
 */
const agentOf = async (
  fx: Fixture
): Promise<{
  agent: CallingAgent;
  permissionId: string;
}> => {
  const agentId = chatAgentId;
  const workspaceId = personalWorkspaceId(fx.bob.userId);
  const chat = await chatIn(
    workspace(env, workspaceId),
    "Questions",
    fx.bob.userId
  );
  const agent: CallingAgent = { agentId, workspaceId, chatId: chat.id };
  await endEarlierChatGrants({
    subject: { type: "agent", agentId },
    binding: "REQUESTS",
  });
  const asked = await requestPermission(
    env,
    fx.ada,
    {
      subject: { type: "agent", agentId: agent.agentId },
      object: { type: "app", appId: fx.app },
      actions: ["write"],
      binding: "REQUESTS",
    },
    rolesOf(fx.ada)
  );
  await grantPermission(env, fx.admin, asked.id, { version: null });
  return { agent, permissionId: asked.id };
};

/**
 * A real chat of Bob's whose code queried the fixture's App, and its
 * agent, granted `write` on that App and `read` (`readId`), which the
 * query rests on.
 */
const chatThatRead = async (fx: Fixture) => {
  const { agent } = await agentOf(fx);
  const stub = workspace(env, agent.workspaceId);
  const created = { id: agent.chatId };
  const read = appRead("query", fx.app);
  // Its tables made as the chat's object first serves the chat.
  await chatObjectOf(stub, created.id).holdsChat();
  await runInDurableObject(chatObjectOf(stub, created.id), (_object, state) => {
    state.storage.sql.exec(
      "INSERT INTO run_sources (run_id, source_id, withheld_at) VALUES ('run-1', ?, NULL)",
      read
    );
  });
  await endEarlierChatGrants({
    subject: { type: "agent", agentId: agent.agentId },
    binding: "REQUESTS_READ",
  });
  const asked = await requestPermission(
    env,
    fx.ada,
    {
      subject: { type: "agent", agentId: agent.agentId },
      object: { type: "app", appId: fx.app },
      actions: ["read"],
      binding: "REQUESTS_READ",
    },
    rolesOf(fx.ada)
  );
  await grantPermission(env, fx.admin, asked.id, { version: null });
  return {
    agent,
    stub,
    chat: { id: created.id, read },
    readId: asked.id,
  };
};

/**
 * The most values one D1 statement may bind
 * (https://developers.cloudflare.com/d1/platform/limits/): past it the
 * statement fails whole.
 */
const d1BoundValuesMax = 100;

/**
 * Core's database, keeping how many values each statement `writes`
 * matches binds.
 */
const countingDb = (writes: RegExp, bound: number[]): D1Database =>
  new Proxy(env.DB, {
    get: (target, property): unknown => {
      if (property === "prepare") {
        return (text: string) => {
          const statement = target.prepare(text);
          if (!writes.test(text)) {
            return statement;
          }
          return new Proxy(statement, {
            get: (prepared, key): unknown => {
              const value: unknown = Reflect.get(prepared, key);
              if (key === "bind" && typeof value === "function") {
                return (...values: unknown[]): unknown => {
                  bound.push(values.length);
                  return Reflect.apply(value, prepared, values);
                };
              }
              return typeof value === "function"
                ? (...args: unknown[]): unknown =>
                    Reflect.apply(value, prepared, args)
                : value;
            },
          });
        };
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });

describe("what a start rechecks, and records", () => {
  settledAfterEach();

  it("admits the start an agent's call in its chat staged, the most a start's admission checks, in one statement within D1's bound values", async () => {
    const fx = await fixture();
    const { agent } = await agentOf(fx);
    const bound: number[] = [];
    const answer = await dispatched(
      {
        ...env,
        DB: countingDb(/insert into "workflow_start_receipts"/iu, bound),
      },
      entryOf(fx, fx.bob, { agent })
    );
    expect({
      answer,
      bound: bound.map((count) =>
        count <= d1BoundValuesMax
          ? "within"
          : `binds ${count} values, past D1's ${d1BoundValuesMax}: bind repeated values once`
      ),
    }).toStrictEqual({ answer: "delivered", bound: ["within"] });
  });

  it("starts nothing from a revoked release's commits, nor for an agent that lost its permission, and names the agent", async () => {
    const fx = await fixture();
    const { agent, permissionId } = await agentOf(fx);
    // An agent's start, while it holds its permission: admitted, naming it.
    const kept = await call(
      fx,
      fx.bob,
      "requests.kickOff",
      { who: "Bob" },
      { agent }
    );
    const staged = await call(
      fx,
      fx.bob,
      "requests.submit",
      { who: "Bob" },
      { agent }
    );
    await revokePermission(env, fx.admin, permissionId);
    await delivered(fx.store);
    const afterAgent = await settledOf(fx.store);
    const admitted = await detailsOf("workflow.start.admitted", fx.workflowId);
    const refused = await detailsOf("workflow.start_intent.refused", fx.app);

    // The App's release revoked after a commit: its start runs no more.
    const before = await call(fx, fx.bob, "requests.submit", { who: "Bob" });
    await env.DB.prepare(
      "UPDATE sdk_release_manifests SET revoked_at = ? WHERE app_id = ? AND version = 1"
    )
      .bind(Date.now(), fx.app)
      .run();
    await delivered(fx.store);
    expect({
      kept: kept.ok,
      staged: staged.ok,
      before: before.ok,
      afterAgent,
      admittedAgents: admitted.map((detail) => detail?.agent),
      refusedAgents: refused.map((detail) => detail?.agent),
      outbox: await settledOf(fx.store),
      receipts: await receiptCount(fx.app),
    }).toStrictEqual({
      kept: true,
      staged: true,
      before: true,
      afterAgent: [{ settled: true, undeliverable: "workflow.start_denied" }],
      admittedAgents: [agent.agentId],
      refusedAgents: [agent.agentId],
      outbox: [
        { settled: true, undeliverable: "workflow.start_denied" },
        { settled: true, undeliverable: "workflow.start_denied" },
      ],
      receipts: 1,
    });
  });

  it("pins a staged workflow to the confirmed App request when the chat has continued", async () => {
    const fx = await fixture();
    const { agent, stub, chat } = await chatThatRead(fx);
    const object = chatObjectOf(stub, chat.id);
    const input = { who: "Bob" };
    const request = JSON.stringify(input);
    const held = await object.holdAppCall(
      fx.bob.userId,
      {
        agentId: agent.agentId,
        appId: fx.app,
        function: "requests.submit",
        kind: "mutation",
        request,
        requestHash: await sha256Hex(request),
      },
      Date.now()
    );
    const run = await openTestRun(stub, agent.chatId, fx.bob.userId);
    await expect(
      object.recordRunReads(fx.bob.userId, run, [appRead("build", fx.app)])
    ).resolves.toBe("open");
    await object.endTurnRun(fx.bob.userId, run, "completed");
    const staged = await call(fx, fx.bob, "requests.submit", input, {
      agent: { ...agent, heldAppCallId: held.id },
    });
    expect(staged.ok).toBeTruthy();
    await delivered(fx.store);
    const pinned = await env.DB.prepare(
      "SELECT source_id AS source FROM run_chat_sources WHERE chat_id = ?"
    )
      .bind(chat.id)
      .all();
    expect(pinned.results).toStrictEqual([{ source: chat.read }]);
  });

  it("delivers no start an agent's call staged once its chat is deleted, as its sources went with it", async () => {
    const fx = await fixture();
    const { agent } = await agentOf(fx);
    const kept = await call(
      fx,
      fx.bob,
      "requests.submit",
      { who: "Bob" },
      { agent }
    );
    await delivered(fx.store);
    const before = await settledOf(fx.store);
    const staged = await call(
      fx,
      fx.bob,
      "requests.submit",
      { who: "Bob" },
      { agent }
    );
    // Deleted by its person between the commit and the start's delivery.
    await workspace(env, agent.workspaceId).deleteChat(
      agent.chatId,
      fx.bob.userId,
      await personOf(env, fx.bob),
      { type: "person", userId: fx.bob.userId }
    );
    await delivered(fx.store);

    expect({
      calls: [kept.ok, staged.ok],
      before,
      after: await settledOf(fx.store),
      receipts: await receiptCount(fx.app),
    }).toStrictEqual({
      calls: [true, true],
      // Its chat still there: delivered.
      before: [{ settled: true, undeliverable: null }],
      // Gone since: refused, never admitted unheld.
      after: [
        { settled: true, undeliverable: null },
        { settled: true, undeliverable: "workflow.start_denied" },
      ],
      receipts: 1,
    });
  });

  it("holds the run an agent's call started to what its chat had read: refused once the agent may no longer read it", async () => {
    const fx = await fixture();
    const { agent, stub, chat, readId } = await chatThatRead(fx);
    /** A run of the App's follow-up, as the agent's call starts it. */
    const ranFor = async () => {
      const started = await call(
        fx,
        fx.bob,
        "requests.kickOff",
        { who: "Bob" },
        { agent }
      );
      const handle = started.ok
        ? handleSchema["~standard"].validate(started.value)
        : undefined;
      const runId =
        handle !== undefined && "value" in handle ? handle.value.runId : null;
      const run = await ended(fx, runId);
      return {
        status: run.status,
        code: run.status === "failed" ? (run.error?.code ?? null) : null,
      };
    };

    const kept = await ranFor();
    await revokePermission(env, fx.admin, readId);
    const revoked = await ranFor();
    // A concurrent turn of the chat sees the revoke and withholds what it
    // read under the grant, after the agent's call already took it.
    await runInDurableObject(chatObjectOf(stub, chat.id), (_object, state) => {
      state.storage.sql.exec(
        "UPDATE run_sources SET withheld_at = ?",
        Date.now()
      );
    });
    const withheld = await ranFor();
    const pinned = await env.DB.prepare(
      "SELECT DISTINCT source_id AS source, chat_id AS chat FROM run_chat_sources WHERE agent_id = ? AND chat_id = ?"
    )
      .bind(agent.agentId, chat.id)
      .all<{ source: string; chat: string }>();

    expect({ kept, revoked, withheld, pinned: pinned.results }).toStrictEqual({
      // Its chat's reads still readable: it runs to its end.
      kept: { status: "completed", code: null },
      // The agent's grant on what its chat read revoked: its output, which
      // its input may have carried, never leaves it.
      revoked: { status: "failed", code: "brain.revoked" },
      // Withheld from its chat since: still held to it, so refused too.
      withheld: { status: "failed", code: "brain.revoked" },
      pinned: [{ source: chat.read, chat: chat.id }],
    });
  });

  it("refuses a run an agent's call started once its chat's read is revoked while it waits, before its output leaves", async () => {
    const fx = await fixture(true);
    const { agent, readId } = await chatThatRead(fx);
    const started = await call(
      fx,
      fx.bob,
      "requests.kickOff",
      { who: "Bob" },
      { agent }
    );
    const handle = started.ok
      ? handleSchema["~standard"].validate(started.value)
      : undefined;
    const runId =
      handle !== undefined && "value" in handle ? handle.value.runId : null;
    if (runId === null) {
      throw new Error("No run");
    }
    // Admitted and asleep, its source still readable.
    await sleeping(runId, sleepStep);
    await revokePermission(env, fx.admin, readId);
    await woken(runId, sleepStep);
    const run = await ended(fx, runId);

    expect({
      status: run.status,
      code: run.status === "failed" ? (run.error?.code ?? null) : null,
      output: run.result ?? null,
    }).toStrictEqual({
      // Revoked mid-run: what its input may carry never leaves it.
      status: "failed",
      code: "brain.revoked",
      output: null,
    });
  });

  it("admits no start of an agent's commit once its permission is revoked after the check, before the receipt", async () => {
    const fx = await fixture();
    const { agent, permissionId } = await agentOf(fx);
    const db = racingDb(async () => {
      await revokePermission(env, fx.admin, permissionId);
    }, /insert into "workflow_start_receipts"/iu);
    const answer = await dispatched(
      { ...env, DB: db },
      entryOf(fx, fx.bob, { agent })
    );
    expect({
      answer,
      receipts: await receiptCount(fx.app),
    }).toStrictEqual({
      answer: { undeliverable: "workflow.start_denied" },
      receipts: 0,
    });
  });

  it("decides again when a parameter edit makes its decision stale, and starts it", async () => {
    const fx = await fixture();
    const db = racingDb(
      async () =>
        await setWorkflowParams(env, fx.ada, fx.workflowId, {
          expectedRevision: 0,
          values: { greeting: "Hi" },
        }),
      /insert into "workflow_start_receipts"/iu
    );
    const answer = await dispatched({ ...env, DB: db }, entryOf(fx, fx.bob));
    expect({
      answer,
      receipts: await receiptCount(fx.app),
    }).toStrictEqual({ answer: "delivered", receipts: 1 });
  });

  it("reads the App's binding again when it is approved again as an action's start is admitted, and starts it once", async () => {
    const fx = await fixture();
    // The binding is approved again (a new row, the same workflow) after
    // the first try read it, before that try's admission.
    const db = racingDb(async () => {
      await env.DB.prepare(
        "UPDATE app_workflow_bindings SET status = 'removed', removed_by = ?, removed_at = ? WHERE id = ?"
      )
        .bind(fx.ada.userId, Date.now(), fx.bindingId)
        .run();
      await standInBinding(fx.app, "followUp", fx.workflowId, fx.ada);
    }, /insert into "workflow_start_receipts"/iu);
    const started = await outcome(
      appWorkflowStarts({ ...env, DB: db }, appAuthority(fx, fx.bob)).start(
        "followUp",
        { who: "Bob" },
        `kick-${unique()}`
      )
    );
    expect({
      started,
      receipts: await receiptCount(fx.app),
      refused: await detailsOf("workflow.start.refused", fx.workflowId),
    }).toStrictEqual({ started: "ok", receipts: 1, refused: [] });
  });

  it("refuses an action's start whose every decision goes stale with one audited refusal", async () => {
    const fx = await fixture();
    const edits = { revision: 0 };
    const db = racingDb(
      async () => {
        await setWorkflowParams(env, fx.ada, fx.workflowId, {
          expectedRevision: edits.revision,
          values: { greeting: `Hi ${edits.revision}` },
        });
        edits.revision += 1;
      },
      /insert into "workflow_start_receipts"/iu,
      Number.POSITIVE_INFINITY
    );
    const started = await outcome(
      appWorkflowStarts({ ...env, DB: db }, appAuthority(fx, fx.bob)).start(
        "followUp",
        { who: "Bob" },
        `kick-${unique()}`
      )
    );
    const refused = await detailsOf("workflow.start.refused", fx.workflowId);
    expect({
      started,
      // Each try decided again, as an edit landed before each admission.
      tries: edits.revision,
      receipts: await receiptCount(fx.app),
      refused: refused.map((detail) => detail?.reason),
    }).toStrictEqual({
      started: "workflow.start_denied",
      tries: 3,
      receipts: 0,
      refused: ["workflow.start_denied"],
    });
  });

  it("decides again when a parameter edit lands as the start is decided, before its admission", async () => {
    const fx = await fixture();
    const real = env.DB;
    const raced = { done: false };
    // The edit lands just before the decision's last read of what it was
    // decided on.
    const racing = async (): Promise<void> => {
      if (!raced.done) {
        raced.done = true;
        await setWorkflowParams(env, fx.ada, fx.workflowId, {
          expectedRevision: 0,
          values: { greeting: "Hi" },
        });
      }
    };
    const deciding = /config_revision[\s\S]*as holds/iu;
    const db: D1Database = {
      prepare: (statement) => {
        const prepared = real.prepare(statement);
        if (!deciding.test(statement)) {
          return prepared;
        }
        return new Proxy(prepared, {
          get: (target, property) => {
            if (property === "bind") {
              return (...values: unknown[]) => {
                const bound = target.bind(...values);
                return new Proxy(bound, {
                  get: (inner, method) => {
                    const value: unknown = Reflect.get(inner, method);
                    if (typeof value !== "function") {
                      return value;
                    }
                    return async (...rest: unknown[]): Promise<unknown> => {
                      await racing();
                      const result: unknown = await Reflect.apply(
                        value,
                        inner,
                        rest
                      );
                      return result;
                    };
                  },
                });
              };
            }
            const value: unknown = Reflect.get(target, property);
            return typeof value === "function"
              ? (...rest: unknown[]): unknown =>
                  Reflect.apply(value, target, rest)
              : value;
          },
        });
      },
      batch: async (statements) => await real.batch(statements),
      exec: async (statement) => await real.exec(statement),
      // oxlint-disable-next-line typescript/no-deprecated -- D1Database still has it
      dump: async () => await real.dump(),
      withSession: (constraint) => real.withSession(constraint),
    };
    const answer = await dispatched({ ...env, DB: db }, entryOf(fx, fx.bob));
    expect({
      raced: raced.done,
      answer,
      receipts: await receiptCount(fx.app),
    }).toStrictEqual({ raced: true, answer: "delivered", receipts: 1 });
  });

  it("hands a refused start back to its outbox when what it was decided on can't be read again", async () => {
    const fx = await fixture();
    const real = env.DB;
    const seen = { decided: false, failed: false };
    const deciding = /config_revision[\s\S]*as holds/iu;
    const rereading = /left join "workflow_resource_versions"/iu;
    // The decision refuses, then D1 fails for a moment as what it was
    // decided on is read again.
    const db: D1Database = {
      prepare: (statement) => {
        if (!seen.decided && deciding.test(statement)) {
          seen.decided = true;
          const refusing = real.prepare("SELECT 0 AS holds");
          const prepared = real.prepare(statement);
          return new Proxy(prepared, {
            get: (target, property) => {
              if (property === "bind") {
                return () => refusing;
              }
              const value: unknown = Reflect.get(target, property);
              return typeof value === "function"
                ? (...rest: unknown[]): unknown =>
                    Reflect.apply(value, target, rest)
                : value;
            },
          });
        }
        if (seen.decided && !seen.failed && rereading.test(statement)) {
          seen.failed = true;
          return real.prepare("SELECT * FROM d1_unavailable_for_a_moment");
        }
        return real.prepare(statement);
      },
      batch: async (statements) => await real.batch(statements),
      exec: async (statement) => await real.exec(statement),
      // oxlint-disable-next-line typescript/no-deprecated -- D1Database still has it
      dump: async () => await real.dump(),
      withSession: (constraint) => real.withSession(constraint),
    };
    const first = await dispatched({ ...env, DB: db }, entryOf(fx, fx.bob));
    const again = await dispatched(env, entryOf(fx, fx.bob));
    expect({
      failed: seen.failed,
      settled: typeof first === "object" && first !== null,
      again,
      receipts: await receiptCount(fx.app),
    }).toStrictEqual({
      failed: true,
      settled: false,
      again: "delivered",
      receipts: 1,
    });
  });

  it("hands a start back to its outbox while every decision goes stale, and starts it once the edits stop", async () => {
    const fx = await fixture();
    const edits = { revision: 0 };
    const db = racingDb(
      async () => {
        await setWorkflowParams(env, fx.ada, fx.workflowId, {
          expectedRevision: edits.revision,
          values: { greeting: `Hi ${edits.revision}` },
        });
        edits.revision += 1;
      },
      /insert into "workflow_start_receipts"/iu,
      Number.POSITIVE_INFINITY
    );
    const entry = entryOf(fx, fx.bob);
    const busy = await dispatched({ ...env, DB: db }, entry);
    const later = await dispatched(env, { ...entry, attempts: 1 });
    expect({
      busy,
      later,
      refused: await detailsOf("workflow.start_intent.refused", fx.app),
      receipts: await receiptCount(fx.app),
    }).toStrictEqual({
      busy: "workflow.start_denied",
      later: "delivered",
      refused: [],
      receipts: 1,
    });
  });

  it("starts with the workflow's declared default when an action or a commit gives no args", async () => {
    const fx = await fixture();
    const started = await call(fx, fx.bob, "requests.kickOffPlain", {});
    const staged = await call(fx, fx.bob, "requests.submitPlain", {});
    await delivered(fx.store);
    const { results } = await env.DB.prepare(
      "SELECT input FROM workflow_start_receipts WHERE invoker_type = 'app' AND invoker_id = ? ORDER BY created_at, id"
    )
      .bind(fx.app)
      .all<{ input: string }>();
    expect({
      started: started.ok,
      staged: staged.ok,
      inputs: results.map(({ input }) => input),
    }).toStrictEqual({
      started: true,
      staged: true,
      inputs: [
        JSON.stringify({ who: "Anyone" }),
        JSON.stringify({ who: "Anyone" }),
      ],
    });
  });

  it("recovers an action's start under its key after an App upgrade that changed nothing of the start", async () => {
    const fx = await fixture();
    await env.DB.prepare(
      "INSERT INTO app_versions (app_id, version, tree, definition, definition_hash, files, author_id, created_at) VALUES (?, 2, 'tree', '{}', 'hash', 0, ?, ?)"
    )
      .bind(fx.app, fx.ada.userId, Date.now())
      .run();
    const key = `kick-${unique()}`;
    const before = await appWorkflowStarts(env, appAuthority(fx, fx.bob)).start(
      "followUp",
      { who: "Bob" },
      key
    );
    // The reply was lost; the App moved on to version 2, and the call is
    // made again under the same key.
    const upgraded = appWorkflowStarts(env, {
      ...appAuthority(fx, fx.bob),
      appVersion: 2,
    });
    const again = await outcome(
      upgraded.start("followUp", { who: "Bob" }, key)
    );
    const otherInput = await outcome(
      upgraded.start("followUp", { who: "Eve" }, key)
    );
    expect({
      again,
      sameHandle:
        JSON.stringify(
          await upgraded.start("followUp", { who: "Bob" }, key)
        ) === JSON.stringify(before),
      otherInput,
      receipts: await receiptCount(fx.app),
    }).toStrictEqual({
      again: "ok",
      sameHandle: true,
      otherInput: "workflow.start_conflict",
      receipts: 1,
    });
  });

  it("keys each commit's start by its outbox entry, so a later commit under a reused mutation key starts anew", async () => {
    const fx = await fixture();
    const receipt = unique();
    const first = await dispatched(
      env,
      entryOf(fx, fx.bob, { id: `${receipt}:1:0` })
    );
    const later = await dispatched(
      env,
      entryOf(fx, fx.bob, { id: `${receipt}:2:0` })
    );
    const receipts = await receiptsOf(fx.app);
    expect({
      first,
      later,
      receipts: receipts.map(({ idempotency_key }) => idempotency_key),
    }).toStrictEqual({
      first: "delivered",
      later: "delivered",
      receipts: [
        `grasp:after-commit:${receipt}:1:0`,
        `grasp:after-commit:${receipt}:2:0`,
      ],
    });
  });

  it("refuses a start past a commit's bound before it reads anything more", async () => {
    const fx = await fixture();
    const gate = { passes: 0 };
    const flooded = await call(fx, fx.bob, "requests.flood", {}, { gate });
    expect({
      refused: answerOf(flooded),
      // The call's own, one per start a commit may hold, and the commit's.
      passes: gate.passes,
    }).toStrictEqual({ refused: 24, passes: 18 });
  });

  it("refuses a start its commit has no room for where the handler may catch it, and commits the rest", async () => {
    const fx = await fixture();
    const staged = await call(fx, fx.bob, "requests.bulky", {});
    const refused = answerOf(staged);
    const outbox = await settledOf(fx.store);
    expect({
      committed: staged.ok,
      someRefused: typeof refused === "number" && refused > 0 && refused < 9,
      stagedTheRest: outbox.length === 9 - Number(refused),
    }).toStrictEqual({
      committed: true,
      someRefused: true,
      stagedTheRest: true,
    });
  });

  it("bounds the gate's reads by how often a mutation asks to start, whatever it catches", async () => {
    const fx = await fixture();
    const gate = { passes: 0 };
    const retried = await call(fx, fx.bob, "requests.retrying", {}, { gate });
    expect({
      committed: retried.ok,
      // The call's own, one per place a commit has, and the commit's.
      passes: gate.passes,
    }).toStrictEqual({ committed: true, passes: 18 });
  });

  it("starts nothing for an action cancelled as its start's gate was read", async () => {
    const fx = await fixture();
    const controller = new AbortController();
    // The call's own gate, then the start's: cancelled as it is read.
    const gate = {
      passes: 0,
      onPass: (passes: number) => {
        if (passes === 2) {
          controller.abort();
        }
      },
    };
    const started = await call(
      fx,
      fx.bob,
      "requests.kickOff",
      { who: "Bob" },
      { gate, cancelled: controller.signal }
    );
    expect({
      answer: answerOf(started),
      receipts: await receiptCount(fx.app),
    }).toStrictEqual({ answer: "function.cancelled", receipts: 0 });
  });

  it.each([false, true])(
    "reconciles a lost final admission reply (receipt unavailable: %s)",
    async (unavailable) => {
      const fx = await fixture();
      const entry = entryOf(fx, fx.bob, { attempts: defaultMaxAttempts - 1 });
      const { db, lost } = losingDb(/insert into "workflow_start_receipts"/iu);
      const interrupted = new Proxy(db, {
        get: (target, property): unknown => {
          if (property === "prepare") {
            return (statement: string) => {
              if (
                unavailable &&
                lost() > 0 &&
                /from "workflow_start_receipts"/iu.test(statement)
              ) {
                throw new Error("Receipt unavailable");
              }
              return target.prepare(statement);
            };
          }
          return Reflect.get(target, property);
        },
      });
      const first = await dispatchStartIntent(
        { ...env, DB: interrupted },
        entry
      ).catch((error: unknown) =>
        error instanceof UnconfirmedDeliveryError ? "unconfirmed" : "failed"
      );
      expect(first).toBe(unavailable ? "unconfirmed" : "delivered");
      expect(lost()).toBe(1);
      await expect(
        dispatchStartIntent(env, {
          ...entry,
          attempts: defaultMaxAttempts,
        })
      ).resolves.toBe("delivered");
      await expect(receiptCount(fx.app)).resolves.toBe(1);
      await expect(
        detailsOf("workflow.start_intent.abandoned", fx.app)
      ).resolves.toHaveLength(0);
    }
  );

  it("reconciles an admitted start when its last hand-over never replies", async () => {
    const fx = await fixture();
    const staged = await call(fx, fx.bob, "requests.submit", { who: "Bob" });
    expect(staged.ok).toBeTruthy();
    const now = Date.now();
    await drainWith(
      fx.store,
      async (entry) => {
        await dispatchStartIntent(env, entry);
        return await whenAborted(entry.signal);
      },
      now,
      { maxAttempts: 1, timeoutMs: 1000 }
    );
    await expect(receiptCount(fx.app)).resolves.toBe(1);
    await expect(settledOf(fx.store)).resolves.toStrictEqual([
      { settled: false, undeliverable: null },
    ]);
    await drainWith(fx.store, dispatch, now + hour, { maxAttempts: 1 });
    await expect(settledOf(fx.store)).resolves.toStrictEqual([
      { settled: true, undeliverable: null },
    ]);
    await expect(receiptCount(fx.app)).resolves.toBe(1);
  });

  it.each([false, true])(
    "keeps a refusal after access returns and its audit acknowledgement is lost (final timeout: %s)",
    async (final) => {
      const fx = await fixture();
      const staged = await call(fx, fx.bob, "requests.submit", { who: "Bob" });
      await env.DB.prepare(
        "DELETE FROM app_members WHERE app_id = ? AND member_id = ?"
      )
        .bind(fx.app, fx.bob.userId)
        .run();
      const { db, lost } = losingDb(
        /insert into "audit_outbox".*workflow_start_receipts/isu
      );
      const now = Date.now();
      const maxAttempts = final ? 1 : defaultMaxAttempts;
      await drainWith(
        fx.store,
        async (entry) => {
          try {
            return await dispatchStartIntent({ ...env, DB: db }, entry);
          } catch (error) {
            if (!final) {
              throw error;
            }
            // The audit committed, but even the failure reply never arrives.
            return await whenAborted(entry.signal);
          }
        },
        now,
        { maxAttempts, timeoutMs: 1000 }
      );
      expect({ staged: staged.ok, lost: lost() }).toStrictEqual({
        staged: true,
        lost: 1,
      });
      await expect(settledOf(fx.store)).resolves.toStrictEqual([
        { settled: false, undeliverable: "workflow.start_denied" },
      ]);
      // Drain the audit outbox before retrying against restored access.
      await expect(
        detailsOf("workflow.start_intent.refused", fx.app)
      ).resolves.toHaveLength(1);
      await env.DB.prepare(
        "INSERT INTO app_members (app_id, member_type, member_id, role, added_by, added_at) VALUES (?, 'person', ?, 'user', ?, ?)"
      )
        .bind(fx.app, fx.bob.userId, fx.ada.userId, Date.now())
        .run();
      await drainWith(
        fx.store,
        async (entry) => await dispatchStartIntent(env, entry),
        now + hour,
        { maxAttempts }
      );
      await expect(settledOf(fx.store)).resolves.toStrictEqual([
        { settled: true, undeliverable: "workflow.start_denied" },
      ]);
      const refused = await detailsOf("workflow.start_intent.refused", fx.app);
      expect({
        receipts: await receiptCount(fx.app),
        refused: refused.map(({ reason }) => reason),
        abandoned: await detailsOf("workflow.start_intent.abandoned", fx.app),
      }).toStrictEqual({
        receipts: 0,
        refused: ["workflow.start_denied"],
        abandoned: [],
      });
    }
  );

  it("repairs a final refusal with its reason when the receipt read fails", async () => {
    const fx = await fixture();
    const entry = entryOf(fx, fx.bob, { attempts: defaultMaxAttempts - 1 });
    await revokePermission(env, fx.admin, fx.permissionId);
    const db = steppedDb([
      [
        /from "workflow_start_receipts"/iu,
        () => {
          throw new Error("Receipt unavailable");
        },
      ],
    ]);
    const failure: unknown = await dispatchStartIntent(
      { ...env, DB: db },
      entry
    ).catch((error: unknown) => error);
    if (!(failure instanceof UnconfirmedDeliveryError)) {
      throw new TypeError("Expected an unconfirmed receipt");
    }
    expect(failure.pendingRefusal).toBe("workflow.start_denied");
    await expect(
      dispatchStartIntent(env, {
        ...entry,
        attempts: defaultMaxAttempts,
        pendingRefusal: failure.pendingRefusal,
      })
    ).resolves.toStrictEqual({ undeliverable: "workflow.start_denied" });
    const refused = await detailsOf("workflow.start_intent.refused", fx.app);
    expect(refused.map((detail) => detail.reason)).toStrictEqual([
      "workflow.start_denied",
    ]);
    await expect(
      detailsOf("workflow.start_intent.abandoned", fx.app)
    ).resolves.toHaveLength(0);
  });

  it("abandons once after the last write fails before commit and never retries admission during repair", async () => {
    const fx = await fixture();
    const entry = entryOf(fx, fx.bob, { attempts: defaultMaxAttempts - 1 });
    const db = racingDb(() => {
      throw new Error("Admission interrupted");
    }, /insert into "workflow_start_receipts"/iu);
    let pendingRefusal: string | undefined;
    const abandoned = { undeliverable: "outbox.attempts_exhausted" };
    await expect(
      dispatchStartIntent(
        { ...env, DB: db },
        {
          ...entry,
          rememberRefusal: (code) => {
            pendingRefusal = code;
          },
        }
      )
    ).resolves.toStrictEqual(abandoned);
    // The audit landed, then the store died before settling the entry.
    // The next lease sees the saved outcome but the same attempt count.
    await expect(
      dispatchStartIntent(env, { ...entry, pendingRefusal })
    ).resolves.toStrictEqual(abandoned);
    await expect(receiptCount(fx.app)).resolves.toBe(0);
    await expect(
      detailsOf("workflow.start_intent.abandoned", fx.app)
    ).resolves.toHaveLength(1);
  });

  it("keeps one refusal when a timed-out audit lands after its retry drained", async () => {
    const fx = await fixture();
    const entry = entryOf(fx, fx.bob);
    entry.intent.data = appWorkflowStarts(env, appAuthority(fx, fx.bob)).intent(
      "followUp",
      { who: 42 }
    );
    const timedOut = new AbortController();
    let pendingRefusal: string | undefined;
    const refused = { undeliverable: "workflow.start_invalid" };
    const db = racingDb(async () => {
      // The first batch is in flight when the next lease takes over.
      timedOut.abort();
      await expect(
        dispatchStartIntent(env, { ...entry, attempts: 1, pendingRefusal })
      ).resolves.toStrictEqual(refused);
      await expect(
        detailsOf("workflow.start_intent.refused", fx.app)
      ).resolves.toHaveLength(1);
    }, /insert into "audit_outbox"/iu);
    await expect(
      dispatchStartIntent(
        { ...env, DB: db },
        {
          ...entry,
          signal: timedOut.signal,
          rememberRefusal: (code) => {
            pendingRefusal = code;
          },
        }
      )
    ).resolves.toStrictEqual(refused);
    expect(timedOut.signal.aborted).toBeTruthy();
    const events = await allEvents();
    expect(
      events.filter(
        ({ action: name, target }) =>
          name === "audit.gap" ||
          (name === "workflow.start.refused" && target?.id === fx.workflowId) ||
          (name === "workflow.start_intent.refused" && target?.id === fx.app)
      )
    ).toMatchObject([
      {
        action: "workflow.start_intent.refused",
        at: new Date(entry.createdAt).toISOString(),
        detail: { entry: entry.id, reason: refused.undeliverable },
      },
    ]);
  });

  it("reconciles an abandonment whose audit reply was lost without appending a conflicting duplicate", async () => {
    const fx = await fixture();
    const repair = entryOf(fx, fx.bob, { attempts: defaultMaxAttempts });
    const { db, lost } = losingDb(/insert into "audit_outbox"/iu);
    let pendingRefusal: string | undefined;
    await expect(
      dispatchStartIntent(
        { ...env, DB: db },
        {
          ...repair,
          rememberRefusal: (code) => {
            pendingRefusal = code;
          },
        }
      )
    ).rejects.toBeInstanceOf(UnconfirmedDeliveryError);
    expect(lost()).toBe(1);
    const before = await allEvents();
    await expect(
      dispatchStartIntent(env, { ...repair, pendingRefusal })
    ).resolves.toStrictEqual({ undeliverable: "outbox.attempts_exhausted" });
    const after = await allEvents();
    const relevant = (events: typeof before) =>
      events.filter(
        ({ action: name, target }) =>
          name === "audit.gap" ||
          (name === "workflow.start_intent.abandoned" && target?.id === fx.app)
      );
    expect(relevant(before)).toMatchObject([
      {
        action: "workflow.start_intent.abandoned",
        at: new Date(repair.createdAt).toISOString(),
      },
    ]);
    expect(relevant(after)).toStrictEqual(relevant(before));
  });

  it("keeps one unreadable audit across a lost write reply and a retry after the drain", async () => {
    const fx = await fixture();
    await call(fx, fx.bob, "requests.submit", { who: "Bob" });
    await disarmed(fx.store);
    // The store can still read the envelope even if the workflow data no longer parses.
    const entry = await runInDurableObject(
      objectOf(fx.store),
      (_instance, state) =>
        state.storage.sql
          .exec<{ id: string; createdAt: number }>(
            "UPDATE sdk_change_outbox SET intent = ? RETURNING id, created_at AS createdAt",
            JSON.stringify({ kind: "workflow.start", data: {} })
          )
          .one()
    );
    const { db, lost } = losingDb(/insert into "audit_outbox"/iu);
    const now = Date.now();
    await drainWith(
      fx.store,
      async (leased) => await dispatchStartIntent({ ...env, DB: db }, leased),
      now
    );
    expect(lost()).toBe(1);
    await drainWith(fx.store, killedDispatch, now + hour);
    const before = await allEvents();
    await drainWith(fx.store, dispatch, now + 2 * hour);
    await expect(outboxOf(fx.store)).resolves.toMatchObject([
      { attempts: 2, undeliverable: "outbox.unreadable" },
    ]);
    const relevant = (events: typeof before) =>
      events.filter(
        ({ action: name, target }) =>
          name === "audit.gap" || target?.id === entry.id
      );
    expect(relevant(before)).toMatchObject([
      {
        action: "workflow.start_intent.unreadable",
        at: new Date(entry.createdAt).toISOString(),
      },
    ]);
    expect(relevant(await allEvents())).toStrictEqual(relevant(before));
  });

  it("records an unreadable intent, and one whose last attempt fails, as it gives them up", async () => {
    const fx = await fixture(true);
    let reconcile = false;
    const unreadable = await dispatched(env, {
      reconcileOnTimeout: () => {
        reconcile = true;
      },
      id: `${unique()}:1:0`,
      createdAt: Date.now(),
      endsAt: Number.MAX_SAFE_INTEGER,
      intent: { kind: "workflow.start", data: { app: fx.app } },
      attempts: 0,
      signal: new AbortController().signal,
    });
    const unreadableEvents = await allEvents();
    // Bob's live runs at their limit: each attempt fails, the last audited.
    const starts = appWorkflowStarts(env, appAuthority(fx, fx.bob));
    for (let index = 0; index < maxLiveRunsPerPrincipal; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one start after the other
      await starts.start("followUp", { who: "Bob" }, `fill-${index}`);
    }
    const early = await dispatched(env, entryOf(fx, fx.bob));
    const last = await dispatched(
      env,
      entryOf(fx, fx.bob, { attempts: defaultMaxAttempts - 1 })
    );
    const { length: abandoned } = await detailsOf(
      "workflow.start_intent.abandoned",
      fx.app
    );
    expect({
      unreadable,
      reconcile,
      unreadableAudited: unreadableEvents.some(
        (event) => event.action === "workflow.start_intent.unreadable"
      ),
      early,
      last,
      abandoned,
    }).toStrictEqual({
      unreadable: { undeliverable: "outbox.unreadable" },
      reconcile: false,
      unreadableAudited: true,
      early: "workflow.run_limit",
      last: { undeliverable: "outbox.attempts_exhausted" },
      abandoned: 1,
    });
  });

  it("hands a staged start over again while what its workflow keeps can't be checked, and delivers it once it can", async () => {
    const fx = await fixture();
    await keptFromTheBrain(env, fx.workflowId);
    const id = `${unique()}:1:0`;
    const away = await dispatched(brainAway(env), entryOf(fx, fx.bob, { id }));
    const back = await dispatched(
      env,
      entryOf(fx, fx.bob, { id, attempts: 1 })
    );
    expect({ away, back, receipts: await receiptCount(fx.app) }).toStrictEqual({
      away: "workflow.state_unchecked",
      back: "delivered",
      receipts: 1,
    });
  });

  it("settles a re-dispatch as delivered when an earlier one admitted the start before authority changed", async () => {
    const fx = await fixture();
    const entry = entryOf(fx, fx.bob);
    const first = await dispatched(env, entry);
    await revokePermission(env, fx.admin, fx.permissionId);
    const again = await dispatched(env, entry);
    expect({
      first,
      again,
      refused: await detailsOf("workflow.start_intent.refused", fx.app),
      receipts: await receiptCount(fx.app),
    }).toStrictEqual({
      first: "delivered",
      again: "delivered",
      refused: [],
      receipts: 1,
    });
  });

  it("stops, starting nothing, once its hand-over's time runs out as an agent's permission is read", async () => {
    const fx = await fixture();
    const { agent } = await agentOf(fx);
    const timedOut = new AbortController();
    const real = env.DB;
    // The hand-over runs out just as the agent's permission is read.
    const db: D1Database = {
      prepare: (statement) => {
        if (/from "permissions"/iu.test(statement)) {
          timedOut.abort();
        }
        return real.prepare(statement);
      },
      batch: async (statements) => await real.batch(statements),
      exec: async (statement) => await real.exec(statement),
      // oxlint-disable-next-line typescript/no-deprecated -- D1Database still has it
      dump: async () => await real.dump(),
      withSession: (constraint) => real.withSession(constraint),
    };
    const answer = await dispatched(
      { ...env, DB: db },
      entryOf(fx, fx.bob, { agent, signal: timedOut.signal })
    );
    expect({
      stopped: answer !== "delivered",
      receipts: await receiptsOf(fx.app),
    }).toStrictEqual({ stopped: true, receipts: [] });
  });

  it("leaves an invalid input refusal to the retry when the binding read outlives the hand-over", async () => {
    const fx = await fixture();
    const timedOut = new AbortController();
    const entry = entryOf(fx, fx.bob);
    entry.intent.data = appWorkflowStarts(env, appAuthority(fx, fx.bob)).intent(
      "followUp",
      { who: 42 }
    );
    const db = steppedDb([
      [
        /from "app_workflow_bindings"/iu,
        async (run) => {
          const row = await run();
          timedOut.abort();
          return row;
        },
      ],
    ]);
    await expect(
      dispatchStartIntent(
        { ...env, DB: db },
        { ...entry, signal: timedOut.signal }
      )
    ).rejects.toThrow("hand-over's time ran out");
    await expect(
      dispatchStartIntent(env, { ...entry, attempts: 1 })
    ).resolves.toStrictEqual({ undeliverable: "workflow.start_invalid" });
    await expect(
      detailsOf("workflow.start_intent.refused", fx.app)
    ).resolves.toMatchObject([
      { entry: entry.id, reason: "workflow.start_invalid" },
    ]);
    await expect(
      detailsOf("workflow.start.refused", fx.workflowId)
    ).resolves.toStrictEqual([]);
  });

  it("rejects an admission that reaches D1 after a later hand-over already abandoned the start", async () => {
    const fx = await fixture();
    const entry = entryOf(fx, fx.bob);
    const timedOut = new AbortController();
    const db = racingDb(async () => {
      // The first batch left before the timer fired. A later hand-over
      // finishes reconciliation before D1 executes that batch.
      timedOut.abort();
      await dispatchStartIntent(env, {
        ...entry,
        attempts: defaultMaxAttempts,
      });
    }, /insert into "workflow_start_receipts"/iu);
    const late = {
      ...entry,
      endsAt: entry.createdAt + 30_000,
      signal: timedOut.signal,
    };
    await expect(dispatchStartIntent({ ...env, DB: db }, late)).rejects.toThrow(
      "hand-over's time ran out"
    );
    await expect(
      detailsOf("workflow.start_intent.abandoned", fx.app)
    ).resolves.toMatchObject([{ entry: entry.id }]);
    await expect(receiptCount(fx.app)).resolves.toBe(0);
  });

  it("stops before auditing a stale final decision when the admission batch outlives the hand-over", async () => {
    const fx = await fixture();
    const timedOut = new AbortController();
    let revision = 0;
    const db = racingDb(
      async () => {
        await setWorkflowParams(env, fx.ada, fx.workflowId, {
          expectedRevision: revision,
          values: { greeting: `Hi ${revision}` },
        });
        revision += 1;
        if (revision === 3) {
          timedOut.abort();
        }
      },
      /insert into "workflow_start_receipts"/iu,
      Number.POSITIVE_INFINITY
    );
    const entry = entryOf(fx, fx.bob);
    await expect(
      dispatchStartIntent(
        { ...env, DB: db },
        { ...entry, signal: timedOut.signal }
      )
    ).rejects.toThrow("hand-over's time ran out");
    await expect(
      dispatchStartIntent(env, { ...entry, attempts: 1 })
    ).resolves.toBe("delivered");
    await expect(
      detailsOf("workflow.start.refused", fx.workflowId)
    ).resolves.toStrictEqual([]);
  });

  it("stops, starting nothing, once its hand-over's time runs out as the start is decided", async () => {
    const fx = await fixture();
    const timedOut = new AbortController();
    const real = env.DB;
    // The hand-over runs out as the start's binding is read, past every
    // check before it.
    const db: D1Database = {
      prepare: (statement) => {
        if (/from "app_workflow_bindings"/iu.test(statement)) {
          timedOut.abort();
        }
        return real.prepare(statement);
      },
      batch: async (statements) => await real.batch(statements),
      exec: async (statement) => await real.exec(statement),
      // oxlint-disable-next-line typescript/no-deprecated -- D1Database still has it
      dump: async () => await real.dump(),
      withSession: (constraint) => real.withSession(constraint),
    };
    const answer = await dispatched(
      { ...env, DB: db },
      entryOf(fx, fx.bob, { signal: timedOut.signal })
    );
    expect({
      stopped: answer !== "delivered",
      receipts: await receiptsOf(fx.app),
    }).toStrictEqual({ stopped: true, receipts: [] });
  });

  it("starts nothing for an action past its deadline as its start's gate was read", async () => {
    const fx = await fixture();
    const restores: (() => void)[] = [];
    // The call's own gate, then the start's: the deadline passes as it is
    // read.
    const gate = {
      passes: 0,
      onPass: (passes: number) => {
        if (passes === 2) {
          const later = vi
            .spyOn(Date, "now")
            .mockReturnValue(Date.now() + 120_000);
          restores.push(() => {
            later.mockRestore();
          });
        }
      },
    };
    let started: FunctionResult;
    try {
      started = await call(
        fx,
        fx.bob,
        "requests.kickOff",
        { who: "Bob" },
        {
          gate,
        }
      );
    } finally {
      for (const restore of restores) {
        restore();
      }
    }
    expect({
      refused: !started.ok,
      receipts: await receiptCount(fx.app),
    }).toStrictEqual({ refused: true, receipts: 0 });
  });

  it("decides an action's start again when a parameter edit lands as it is decided, and starts it", async () => {
    const fx = await fixture();
    const real = env.DB;
    const raced = { done: false };
    // The edit lands just before the decision's last read of what it was
    // decided on.
    const deciding = /config_revision[\s\S]*as holds/iu;
    const db: D1Database = {
      prepare: (statement) => {
        const prepared = real.prepare(statement);
        if (raced.done || !deciding.test(statement)) {
          return prepared;
        }
        raced.done = true;
        return new Proxy(prepared, {
          get: (target, property) => {
            const value: unknown = Reflect.get(target, property);
            if (property !== "bind" || typeof value !== "function") {
              return typeof value === "function"
                ? (...rest: unknown[]): unknown =>
                    Reflect.apply(value, target, rest)
                : value;
            }
            return (...values: unknown[]) => {
              const bound = target.bind(...values);
              return new Proxy(bound, {
                get: (inner, method) => {
                  const run: unknown = Reflect.get(inner, method);
                  if (typeof run !== "function") {
                    return run;
                  }
                  return async (...rest: unknown[]): Promise<unknown> => {
                    await setWorkflowParams(env, fx.ada, fx.workflowId, {
                      expectedRevision: 0,
                      values: { greeting: "Hi" },
                    });
                    const read: unknown = await Reflect.apply(run, inner, rest);
                    return read;
                  };
                },
              });
            };
          },
        });
      },
      batch: async (statements) => await real.batch(statements),
      exec: async (statement) => await real.exec(statement),
      // oxlint-disable-next-line typescript/no-deprecated -- D1Database still has it
      dump: async () => await real.dump(),
      withSession: (constraint) => real.withSession(constraint),
    };
    const started = await call(
      fx,
      fx.bob,
      "requests.kickOff",
      { who: "Bob" },
      { runEnv: { ...env, DB: db } }
    );
    expect({
      raced: raced.done,
      started: started.ok,
      receipts: await receiptCount(fx.app),
    }).toStrictEqual({ raced: true, started: true, receipts: 1 });
  });

  it("tells an action its start stopped at its deadline as it was decided, never an unexpected failure", async () => {
    const fx = await fixture();
    const restores: (() => void)[] = [];
    const real = env.DB;
    // The deadline passes as the start's binding is read, past the
    // action's own check of it.
    const db: D1Database = {
      prepare: (statement) => {
        if (/from "app_workflow_bindings"/iu.test(statement)) {
          const later = vi
            .spyOn(Date, "now")
            .mockReturnValue(Date.now() + 120_000);
          restores.push(() => {
            later.mockRestore();
          });
        }
        return real.prepare(statement);
      },
      batch: async (statements) => await real.batch(statements),
      exec: async (statement) => await real.exec(statement),
      // oxlint-disable-next-line typescript/no-deprecated -- D1Database still has it
      dump: async () => await real.dump(),
      withSession: (constraint) => real.withSession(constraint),
    };
    let started: FunctionResult;
    try {
      started = await call(
        fx,
        fx.bob,
        "requests.kickOff",
        { who: "Bob" },
        { runEnv: { ...env, DB: db } }
      );
    } finally {
      for (const restore of restores) {
        restore();
      }
    }
    expect({
      answer: answerOf(started),
      receipts: await receiptCount(fx.app),
    }).toStrictEqual({ answer: "function.deadline_exceeded", receipts: 0 });
  });

  it("stops once its hand-over's time is up, starting nothing", async () => {
    const fx = await fixture();
    const timedOut = new AbortController();
    timedOut.abort();
    const answer = await dispatched(
      env,
      entryOf(fx, fx.bob, { signal: timedOut.signal })
    );
    expect({
      stopped: typeof answer === "string" && answer !== "delivered",
      receipts: await receiptsOf(fx.app),
    }).toStrictEqual({ stopped: true, receipts: [] });
  });

  it("keeps core's start keys from any key a person chooses", async () => {
    const fx = await fixture();
    const taken = await outcome(
      startWorkflow(env, { type: "person", person: fx.ada }, fx.workflowId, {
        expected: 1,
        args: { who: "Ada" },
        key: `grasp:after-commit:${unique()}`,
      })
    );
    expect(taken).toBe("workflow.start_invalid");
  });
});
