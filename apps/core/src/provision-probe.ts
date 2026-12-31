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

import { clock } from "./clock/start.ts";
import { deployerSigned } from "./http/console-signed.ts";
import { holdsModelFiles } from "./models/embedder.ts";
import { startsClosed } from "./onboarding/gate.ts";
import { builderVersion } from "./packages/builder.ts";
import { inJurisdiction } from "./platform/durable-objects.ts";
import { callSandboxed } from "./sandbox/host-client.ts";

// The admin's provisioning probe (spec 40.2 step 7,
// @grasp-os/shared/provision-probe): before it publishes a client's
// hostname, the admin asks core whether it runs as that client, whether
// each private binding answers, and arms both durable clocks. Threat
// model, each tried in test/provision-probe.test.ts:
//
// - Anyone reaching core through the router: the router adds its secret to
//   every public request, so the probe also wants the admin's signature
//   (http/console-signed.ts), with a key derived from this client's auth secret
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
 * The sandbox's no-op: a fresh isolate of a module that answers one
 * constant, on whichever sandbox this deployment runs App code in (the
 * Loader on Cloudflare, the sandbox host elsewhere: sandbox/host-client.ts). It
 * reaches nothing: no env, no network. Fresh on purpose, one billed
 * Dynamic Worker a probe: the admin probes only to let a deploy go live
 * (its provisioning step 7), and only a cold start proves the sandbox
 * can still load code. A bound `LOADER` can refuse to (Dynamic Workers
 * off for the account, the sandbox's limits refused), and a warm isolate
 * would answer all the same: it proves only that the Loader answers.
 */
const sandboxProbe = {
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
 * How many members the organization has who may use it, a suspended
 * (banned) one not (`users.banned`): how many people a deploy reaches, the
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
          "SELECT count(*) AS members FROM members JOIN users ON users.id = members.user_id WHERE NOT users.banned"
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
 * The package builder's no-op: its version (`GET /version`), which the
 * gateway's `Builder` answers without a container, only to a binding
 * whose props name an organization, and only once deployed with its
 * builder (apps/gateway/src/builder.ts); on-prem the builder the sandbox
 * supervisor serves answers it itself (packages/builder's serve.ts).
 */
const builder = (env: Env) => async () => await builderVersion(env);

/**
 * Every private binding core has, by name, as typegen reads wrangler.jsonc:
 * each database, bucket, Durable Object namespace, sandbox and service,
 * the bindings the deployer has core answer for (apps/deployer's
 * src/hosting/probe.ts, `privateBindings`). Optional ones are set per
 * topology, not by the release. `ASSETS` is typed as a service too, but is
 * the release's own files, not the client's.
 */
type PrivateBinding = Exclude<
  {
    [Name in keyof Env]-?: undefined extends Env[Name]
      ? never
      : Env[Name] extends
            | D1Database
            | R2Bucket
            | DurableObjectNamespace<Rpc.DurableObjectBranded | undefined>
            | WorkerLoader
            | Fetcher
        ? Name
        : never;
  }[keyof Env],
  "ASSETS"
>;

/**
 * Each private binding's no-op, but connect's, which answers by arming
 * its clock (`probed`). Typed by every private binding core has, so a
 * binding added to wrangler.jsonc and not here fails the type check
 * rather than the deploy. Durable Object namespaces are asked in the
 * jurisdiction core makes its objects in (platform/durable-objects.ts).
 */
const noOps = (
  env: Env
): Record<Exclude<PrivateBinding, "CONNECT">, () => Promise<unknown>> => ({
  DB: d1(env.DB),
  FILES: r2(env.FILES),
  AUDIT_ARCHIVE: r2(env.AUDIT_ARCHIVE),
  BRAIN_OBJECTS: r2(env.BRAIN_OBJECTS),
  MODEL_FILES: modelFiles(env.MODEL_FILES),
  LOADER: sandbox(env),
  PACKAGE_BUILDER: builder(env),
  WORKSPACES: objects(env, env.WORKSPACES),
  APPS: objects(env, env.APPS),
  APP_PREVIEWS: objects(env, env.APP_PREVIEWS),
  TEAMMATES: objects(env, env.TEAMMATES),
  DRAFT_WATCHES: objects(env, env.DRAFT_WATCHES),
  CONNECTOR_DRAFTS: objects(env, env.CONNECTOR_DRAFTS),
  AUDIT_LOG: objects(env, env.AUDIT_LOG),
  BUILTINS: objects(env, env.BUILTINS),
  CLOCK: objects(env, env.CLOCK),
  WORKFLOW_CLOCKS: objects(env, env.WORKFLOW_CLOCKS),
  ONBOARDING: objects(env, env.ONBOARDING),
  DATA_STORES: objects(env, env.DATA_STORES),
  WORKFLOW_RUNS: objects(env, env.WORKFLOW_RUNS),
  ACTION_INVOCATIONS: objects(env, env.ACTION_INVOCATIONS),
  CHAT_STATE: objects(env, env.CHAT_STATE),
  CHAT_SESSIONS: objects(env, env.CHAT_SESSIONS),
  CHANNEL_CONVERSATIONS: objects(env, env.CHANNEL_CONVERSATIONS),
  BRAIN_STORE: objects(env, env.BRAIN_STORE),
  EMBEDDER: objects(env, env.EMBEDDER),
});

/**
 * Core as the probe finds it: the release its deploy named; each private
 * binding asked its no-op; its database's last migration and how many
 * members may use it; connect asked to arm its clock, which also
 * says its binding answers; core's own clock armed.
 */
const probed = async (env: Env): Promise<ProvisionProbe> => {
  const checks = Object.entries(noOps(env));
  const [
    connectBindings,
    connectAnswering,
    connect,
    core,
    dbSchema,
    people,
    ...own
  ] = await Promise.all([
    connectProbe(env),
    connectVersion(env),
    registration("connect", async () => await env.CONNECT.ensureClock()),
    registration("core", async () => await clock(env).ensureRegistered()),
    lastMigration("DB", env.DB),
    memberCount(env.DB),
    ...checks.map(async ([name, check]) => await answers(name, check)),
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
      ...Object.fromEntries(
        checks.map(([name], index) => [name, own[index] === true])
      ),
      CONNECT: connect !== null,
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
