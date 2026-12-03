import { deploymentConfig } from "@grasp-os/shared/config";
import { log } from "@grasp-os/shared/log";
import { platformChangeSchema } from "@grasp-os/shared/platform-change";
import {
  connectVersionPurpose,
  provisionProbeMaxBytes,
  provisionProbeMaxSkewMs,
  provisionProbePurpose,
  provisionProbeRequestSchema,
} from "@grasp-os/shared/provision-probe";
import type {
  ClockRegistration,
  ProvisionProbe,
} from "@grasp-os/shared/provision-probe";

import { clock } from "./clock.ts";
import { deployerSigned } from "./console-signed.ts";
import { inJurisdiction } from "./durable-objects.ts";
import { holdsModelFiles } from "./embedder.ts";
import { startsClosed } from "./onboarding/gate.ts";
import { callSandboxed } from "./sandboxed.ts";

// The admin's provisioning probe (spec 40.2 step 7,
// @grasp-os/shared/provision-probe): before it publishes a client's
// hostname, the admin asks core whether it runs as that client, whether
// each private binding answers, and arms both durable clocks. Threat
// model, each tried in test/provision-probe.test.ts:
//
// - Anyone reaching core through the router: the router adds its secret to
//   every public request, so the probe also wants the admin's signature
//   (console-signed.ts), with a key derived from this client's auth secret
//   for the probe alone. A signature for another client, or for the
//   onboarding summary or a platform update, is made with another key and
//   doesn't verify.
// - A signed request caught and sent again: taken only within
//   `provisionProbeMaxSkewMs` of when it was signed, and all it can do
//   then is what the admin asked anyway: no-op reads and arming clocks
//   that are armed.
// - Telling the endpoint exists: a request that isn't the admin's gets
//   what any other unknown path gets, so no answer, status or header sets
//   it apart. The signature is compared in constant time.
// - Making core work for nobody: nothing is read, armed or called before
//   the signature verifies.
// - Leaking what the answer is about: binding and task names from core's
//   own code, each with a yes or no, core's and connect's version ids, the
//   release and the client id the admin deployed, the name of the last
//   migration of each database, a file of core's own release, and how
//   many members may use it. No resource id, no error message, no secret,
//   nothing a client's people entered and no one by name.

/** What a bucket is asked for: a key nothing writes, so the answer is "none". */
const absentKey = "platform/probe";

/** Whether `call` settled; why it didn't is logged, by its error's kind only. */
const answers = async (
  binding: string,
  call: () => Promise<unknown>
): Promise<boolean> => {
  try {
    await call();
    return true;
  } catch (error) {
    log.warn("probe.binding_failed", {
      binding,
      errorName: error instanceof Error ? error.name : typeof error,
    });
    return false;
  }
};

/**
 * Connect's private bindings, each as connect answered its no-op; none
 * when connect didn't answer, which leaves each unanswered.
 */
const connectProbe = async (env: Env): Promise<Record<string, boolean>> => {
  try {
    return await env.CONNECT.probeBindings();
  } catch (error) {
    log.warn("probe.binding_failed", {
      binding: "CONNECT",
      errorName: error instanceof Error ? error.name : typeof error,
    });
    return {};
  }
};

/** The version connect answers as; null when it has none or didn't answer. */
export const connectVersion = async (env: Env): Promise<string | null> => {
  try {
    const version: unknown = await env.CONNECT.version();
    return typeof version === "string" && version !== "" ? version : null;
  } catch (error) {
    log.warn("probe.connect_version_failed", {
      errorName: error instanceof Error ? error.name : typeof error,
    });
    return null;
  }
};

/** A clock's registration, or null when it didn't answer. */
const registration = async (
  name: string,
  ensure: () => Promise<ClockRegistration>
): Promise<ClockRegistration | null> => {
  try {
    const { armed, tasks } = await ensure();
    return { armed, tasks };
  } catch (error) {
    log.warn("probe.clock_failed", {
      clock: name,
      errorName: error instanceof Error ? error.name : typeof error,
    });
    return null;
  }
};

/**
 * The sandbox's no-op: an isolate of a module that answers one constant,
 * on whichever sandbox this deployment runs App code in (the Loader on
 * Cloudflare, the sandbox host elsewhere: sandboxed.ts). It reaches
 * nothing: no env, no network. Only a call proves the sandbox runs code:
 * a bound `LOADER` can still refuse to (Dynamic Workers off for the
 * account, the sandbox's limits refused), and on-prem the host is a
 * process of its own that may be down. The code keeps nothing, so the
 * Loader keeps its isolate (`kept`): the admin's probes, a few for every
 * deploy, reach one isolate, billed once a day, not one each. Only a cold
 * start proves that loading works: a probe that reaches the warm isolate
 * proves the Loader answers and that this code loaded once, under a name
 * that changes with any of the code it is handed (sandboxed.ts, and
 * shared's quiet-loader.ts).
 */
const sandboxProbe = {
  kept: "probe",
  mainModule: "probe.js",
  modules: {
    "probe.js": `import { WorkerEntrypoint } from "cloudflare:workers";
export class Probe extends WorkerEntrypoint {
  answer() {
    return "probe";
  }
}
`,
  },
};

const sandbox = (env: Env) => async () => {
  const answer = await callSandboxed(env, sandboxProbe, "Probe", "answer");
  if (answer !== "probe") {
    throw new Error("The sandbox answered something else");
  }
};

/** Every Durable Object namespace binding core has, by name, as typegen reads wrangler.jsonc. */
type NamespaceName = {
  [Name in keyof Env]-?: NonNullable<Env[Name]> extends DurableObjectNamespace<
    infer _Class
  >
    ? Name
    : never;
}[keyof Env];

/**
 * Core's Durable Object namespaces, each as core reaches it: in the
 * jurisdiction its objects are made in (durable-objects.ts). Asked for an
 * ID only, so the probe makes no object and writes nothing. Typed by
 * every namespace binding core has, so a binding added to wrangler.jsonc
 * and not here fails the type check rather than provisioning.
 */
const objectNamespaces = (
  env: Env
): Record<
  NamespaceName,
  DurableObjectNamespace<Rpc.DurableObjectBranded | undefined>
> => ({
  WORKSPACES: env.WORKSPACES,
  APPS: env.APPS,
  APP_PREVIEWS: env.APP_PREVIEWS,
  DRAFT_WATCHES: env.DRAFT_WATCHES,
  AUDIT_LOG: env.AUDIT_LOG,
  BUILTINS: env.BUILTINS,
  CLOCK: env.CLOCK,
  ONBOARDING: env.ONBOARDING,
  DATA_STORES: env.DATA_STORES,
  WORKFLOW_RUNS: env.WORKFLOW_RUNS,
  ACTION_INVOCATIONS: env.ACTION_INVOCATIONS,
  CHAT_STATE: env.CHAT_STATE,
  CHAT_SESSIONS: env.CHAT_SESSIONS,
  CHANNEL_CONVERSATIONS: env.CHANNEL_CONVERSATIONS,
  BRAIN_STORE: env.BRAIN_STORE,
  EMBEDDER: env.EMBEDDER,
});

/** A namespace's no-op: an object's ID in core's jurisdiction, made but never used. */
const objects =
  (
    env: Env,
    namespace: DurableObjectNamespace<Rpc.DurableObjectBranded | undefined>
  ) =>
  async (): Promise<void> => {
    // A namespace the deploy didn't bind, or can't restrict to the EU,
    // throws here.
    inJurisdiction(env, namespace).idFromName("platform/probe");
    await Promise.resolve();
  };

/** A database's no-op: `SELECT 1`. */
const d1 = (database: D1Database) => async () =>
  await database.prepare("SELECT 1").first();

/**
 * The name of the last migration applied to `database`, as the admin and
 * Wrangler record them (`d1_migrations`); null when none is, or the
 * database didn't answer, which is logged by its error's kind only.
 */
const lastMigration = async (
  binding: string,
  database: D1Database
): Promise<string | null> => {
  try {
    return await database
      .prepare("SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1")
      .first<string>("name");
  } catch (error) {
    log.warn("probe.schema_failed", {
      binding,
      errorName: error instanceof Error ? error.name : typeof error,
    });
    return null;
  }
};

/**
 * How many members the organization has who may use it, a suspended one
 * not (`members.suspended_at`): how many people a deploy reaches, the
 * order a rollout takes organizations in. Read from core's own database,
 * as `lastMigration` is; undefined when it didn't answer, logged by its
 * error's kind only.
 */
const memberCount = async (
  database: D1Database
): Promise<number | undefined> => {
  try {
    return (
      (await database
        .prepare(
          "SELECT count(*) AS members FROM members WHERE suspended_at IS NULL"
        )
        .first<number>("members")) ?? undefined
    );
  } catch (error) {
    log.warn("probe.members_failed", {
      errorName: error instanceof Error ? error.name : typeof error,
    });
    return undefined;
  }
};

/** A bucket's no-op: the head of a key nothing writes. */
const r2 = (bucket: R2Bucket) => async () => await bucket.head(absentKey);

/**
 * The model files bucket answers, and holds every file of the model core
 * runs at its size and, where R2 kept one, its SHA-256: the deploy copied
 * them in before core went live, so a deployment without them stops here
 * rather than at its first question.
 */
const modelFiles = (bucket: R2Bucket) => async () => {
  await bucket.head(absentKey);
  if (!(await holdsModelFiles(bucket))) {
    throw new Error("The model's files aren't in the bucket");
  }
};

/**
 * Core as the probe finds it: the release its deploy named; each private
 * binding asked its no-op; its database's last migration and how many
 * members may use it; connect asked to arm its clock, which also
 * says its binding answers; core's own clock armed.
 */
const probed = async (env: Env): Promise<ProvisionProbe> => {
  const namespaces = Object.entries(objectNamespaces(env));
  const [
    db,
    files,
    auditArchive,
    brainObjects,
    models,
    loader,
    connectBindings,
    connectAnswering,
    connect,
    core,
    dbSchema,
    people,
    ...namespaced
  ] = await Promise.all([
    answers("DB", d1(env.DB)),
    answers("FILES", r2(env.FILES)),
    answers("AUDIT_ARCHIVE", r2(env.AUDIT_ARCHIVE)),
    answers("BRAIN_OBJECTS", r2(env.BRAIN_OBJECTS)),
    answers("MODEL_FILES", modelFiles(env.MODEL_FILES)),
    answers("LOADER", sandbox(env)),
    connectProbe(env),
    connectVersion(env),
    registration("connect", async () => await env.CONNECT.ensureClock()),
    registration("core", async () => await clock(env).ensureRegistered()),
    lastMigration("DB", env.DB),
    memberCount(env.DB),
    ...namespaces.map(
      async ([name, namespace]) => await answers(name, objects(env, namespace))
    ),
  ]);
  return {
    version: env.CF_VERSION_METADATA?.id ?? null,
    connectVersion: connectAnswering,
    clientId: env.CLIENT_ID ?? null,
    release:
      deploymentConfig(
        platformChangeSchema,
        "PLATFORM_CHANGE",
        env.PLATFORM_CHANGE
      )?.release ?? null,
    schema: { DB: dbSchema },
    bindings: {
      DB: db,
      FILES: files,
      AUDIT_ARCHIVE: auditArchive,
      BRAIN_OBJECTS: brainObjects,
      MODEL_FILES: models,
      LOADER: loader,
      CONNECT: connect !== null,
      ...Object.fromEntries(
        namespaces.map(([name], index) => [name, namespaced[index] === true])
      ),
      // Connect's own, as connect answered for them; its clock, as it
      // armed it.
      ...Object.fromEntries(
        Object.entries(connectBindings).map(([name, answered]) => [
          `connect.${name}`,
          answered,
        ])
      ),
      "connect.CLOCK": connect !== null,
    },
    startsClosed: startsClosed(env),
    ...(people === undefined ? {} : { people }),
    clocks: { core, connect },
  };
};

/**
 * The admin's signed probe: 200 with what it found, once the request is
 * signed, fresh and well formed. Undefined for anything else, which core
 * then answers as it answers any path it has no route for. The body is
 * read from a copy, so that answer gets the request as it came.
 */
export const provisionProbeResponse = async (
  request: Request,
  env: Env
): Promise<Response | undefined> => {
  if (request.method !== "POST") {
    return undefined;
  }
  const asked = await deployerSigned(request.clone(), env, {
    purpose: provisionProbePurpose,
    schema: provisionProbeRequestSchema,
    maxBytes: provisionProbeMaxBytes,
    maxSkewMs: provisionProbeMaxSkewMs,
  });
  if (typeof asked === "string") {
    log.info("probe.refused", { reason: asked });
    return undefined;
  }
  return Response.json(await probed(env), {
    headers: { "cache-control": "no-store" },
  });
};

/**
 * The admin's signed request for connect's version
 * (@grasp-os/shared/provision-probe `connectVersionPath`): how it reads
 * what a connect in a Workers for Platforms namespace runs. 200 with the
 * version connect names over its binding, 503 when it names none, once
 * the request is signed with this purpose's key, fresh and well formed;
 * undefined for anything else, as the probe. Never cached: a stale answer
 * would say connect still runs what it ran.
 */
export const connectVersionResponse = async (
  request: Request,
  env: Env
): Promise<Response | undefined> => {
  if (request.method !== "POST") {
    return undefined;
  }
  const asked = await deployerSigned(request.clone(), env, {
    purpose: connectVersionPurpose,
    schema: provisionProbeRequestSchema,
    maxBytes: provisionProbeMaxBytes,
    maxSkewMs: provisionProbeMaxSkewMs,
  });
  if (typeof asked === "string") {
    log.info("connect_version.refused", { reason: asked });
    return undefined;
  }
  const version = await connectVersion(env);
  const headers = { "cache-control": "no-store" };
  return version === null
    ? Response.json({ ok: false }, { status: 503, headers })
    : Response.json({ ok: true, version }, { headers });
};
