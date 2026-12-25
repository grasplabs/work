/**
 * Going live: the probe, the client's hostname in the router's map, and
 * the operation recorded complete.
 */
import type { CoreAddress } from "@grasp-os/shared/deployer/core-address";
import { log } from "@grasp-os/shared/log";
import { deploymentPrefix } from "@grasp-os/shared/names";
import type { ProvisionProbe } from "@grasp-os/shared/provision-probe";
import { deriveRouterSecret } from "@grasp-os/shared/router";
import { and, eq, gt, isNull, sql } from "drizzle-orm";

import { alertStatements } from "../../alerts/alert.ts";
import type { ScriptTarget } from "../../cloudflare/workers.ts";
import { actIfChanged } from "../../db/act.ts";
import type { AdminDatabase } from "../../db/act.ts";
import { clientProvisions, clients, clientWorkers } from "../../db/schema.ts";
import { coreAddressOf } from "../../deploy/core-address.ts";
import {
  assetsReady,
  defaultSmokeDelayMs,
  defaultWindowMs,
  registerHostname,
  smokeAnswering,
} from "../../deploy/router.ts";
import { clientAuthSecret } from "../../deploy/secrets.ts";
import { releaseRun, stillHolds } from "../../runners.ts";
import type { ClientResource } from "../inventory.ts";
import {
  connectVersionOf,
  privateBindings,
  probeCore,
  probeFault,
} from "../probe.ts";
import type { ProbeRequest } from "../probe.ts";
import { appsOf, targetOf, workerOf } from "./render.ts";
import {
  assertHolds,
  observed,
  progressNow,
  recordProgress,
  recordStep,
  withoutApps,
} from "./run.ts";
import type { Loaded, ProvisionContext } from "./run.ts";
import { operationErrorCode, ProvisionOperationError } from "./state.ts";

/**
 * Records each Worker's version live, as its probe found it, on what the
 * client runs (`client_workers`): what drift compares against
 * (src/rollout/drift.ts). Core's is the version its probe answered as;
 * connect's the version connect named to core in the probe
 * (`connectVersion`), or none when it named none, as Cloudflare's API
 * doesn't list the versions of a namespace's script. Only while the
 * runner holds the client.
 */
const recordLiveVersions = async (
  context: ProvisionContext,
  loaded: Loaded,
  answered: { core: string; connect: string | null }
): Promise<void> => {
  const { db } = context;
  const { held } = loaded;
  for (const app of appsOf(loaded.manifest)) {
    const version = app === "core" ? answered.core : answered.connect;
    // oxlint-disable-next-line no-await-in-loop -- two Workers
    await db
      .update(clientWorkers)
      .set({ versionId: version })
      .where(
        and(
          eq(clientWorkers.clientId, held.clientId),
          eq(clientWorkers.worker, app),
          stillHolds(held)
        )
      );
  }
};

/**
 * Records how many members may use the client's deployment, as its core answered
 * the probe (`people`): the order a rollout takes organizations in
 * (src/rollout/plan.ts). A core that didn't count them, from a release
 * before it, leaves the last count as it was. Only while the runner holds
 * the client.
 */
const recordPeople = async (
  context: ProvisionContext,
  loaded: Loaded,
  people: number | undefined
): Promise<void> => {
  if (people === undefined) {
    return;
  }
  const { held } = loaded;
  await context.db
    .update(clients)
    .set({ people })
    .where(and(eq(clients.id, held.clientId), stillHolds(held)));
};

/**
 * The version a namespace connect answers as after this run's upload of
 * it, read twice in a row the same: `first`, what it named in the probe,
 * then asked again (`connectVersionOf`) after a wait, until two reads in a
 * row name one version, and not the one recorded before the upload
 * (`superseded`), which an isolate of it still answering would name. Two
 * reads apart the same keep an isolate of a version an earlier attempt's
 * upload made, never recorded and so never `superseded`, from being taken
 * for this one's, whose secrets a retry may have changed since. Null when
 * none settles, so none is recorded, which holds every secret connect
 * holds (src/rollout/drift.ts).
 */
const freshConnectVersion = async (
  context: ProvisionContext,
  asking: ProbeRequest,
  first: string | null,
  superseded: string | undefined
): Promise<string | null> => {
  let asked = false;
  let previous: string | null = null;
  const read = await observed(
    context,
    async () => {
      let version = first;
      if (asked) {
        version = (await connectVersionOf(asking)) ?? null;
      }
      asked = true;
      const settled =
        version !== null && version !== superseded && version === previous;
      previous = version;
      return { version, settled };
    },
    ({ settled }) => settled
  );
  return read.settled ? read.version : null;
};

/** How long core's signed probe may take, its body included. */
const probeTimeoutMs = 10_000;

/**
 * What the probe finds while another isolate than this step's upload
 * answers it: asked again inside the window. No answer fails the try at
 * once, and the step tries it again (src/rollout/org-rollout.ts).
 */
const notYet: ReadonlySet<string> = new Set([
  "probe_version_changed",
  "probe_release_mismatch",
]);

/**
 * Where the client's core answers for the probe and the router: its user
 * Worker through the dispatch namespace the router and the admin bind. A
 * namespace other than the bound one can't be reached through
 * the binding, so it is refused (`probe_unqualified`), never probed or
 * routed some other way. What the router's map entry names, too.
 */
const reachableCore = (
  context: ProvisionContext,
  loaded: Loaded,
  target: ScriptTarget
): { core: CoreAddress; script: string } => {
  const { held } = loaded;
  const script = target.scriptName;
  const core =
    target.namespace === context.router.namespace
      ? coreAddressOf(
          script,
          `${held.clientId}.${context.router.domain}`,
          context.router.dispatcher
        )
      : undefined;
  if (core === undefined) {
    throw new ProvisionOperationError(
      "probe_unqualified",
      `${target.scriptName} is in namespace ${target.namespace}, which the router doesn't bind`
    );
  }
  return { core, script };
};

/**
 * Step 7: core answers its health check, as the version live, to the
 * router secret the router will send, then the admin's signed probe as
 * this client at that version, on the operation's release and its schema
 * (a core from before it says neither, and is taken as it is), each of
 * its private bindings answering and both clocks armed, reached as the
 * router will reach it (`reachableCore`); then it serves its frontend's
 * files rather than Cloudflare's stub for them (`probe_assets_not_ready`).
 * What it answers of how many members may use it is recorded, for
 * the order a rollout takes organizations in.
 */
const probe = async (
  context: ProvisionContext,
  loaded: Loaded,
  inventory: readonly ClientResource[]
): Promise<void> => {
  const { db } = context;
  const { held } = loaded;
  const { core } = reachableCore(
    context,
    loaded,
    targetOf(loaded, inventory, "core")
  );
  const { origin } = core;
  const routerSecret = await deriveRouterSecret(
    context.secrets.routerKey,
    held.clientId,
    loaded.client.generation
  );
  // Live at once on upload, its versions not listed by the documented API,
  // so the version answering, never the one this run superseded, is the
  // one the probe is held to: an isolate of the superseded one still
  // answering is asked again until another answers. The probe then
  // answers as the same version: two reads apart the same.
  const smoke = context.router.smoke ?? {};
  const now = smoke.now ?? Date.now;
  const until = now() + (smoke.windowMs ?? defaultWindowMs);
  const { superseded } = await progressNow(db, loaded.operation.id);
  const health = async () =>
    await smokeAnswering(core, routerSecret, {
      ...smoke,
      windowMs: until - now(),
      refuses: superseded.core,
    });
  let { version, attempts } = await health();
  const asking = {
    origin,
    routerSecret,
    authSecret: await clientAuthSecret(
      context.secrets,
      held.clientId,
      loaded.client.generation
    ),
    fetch: core.fetch,
    timeoutMs: context.router.smoke?.attemptTimeoutMs ?? probeTimeoutMs,
  };
  const unanswered = {
    code: "probe_unanswered",
    message: `Core at ${origin} didn't answer the deployer's probe`,
  } as const;
  const faultOf = (answer: ProvisionProbe | undefined) =>
    answer === undefined
      ? unanswered
      : probeFault(answer, {
          clientId: held.clientId,
          version,
          release: loaded.manifest,
          bindings: privateBindings(
            workerOf(loaded.manifest, "core"),
            workerOf(loaded.manifest, "connect")
          ),
          // Only before its address is first published: once its gate was
          // read, core keeps it, whatever a later deploy asks.
          startsClosed:
            loaded.client.unpublished && loaded.client.closedFrom !== null,
        });
  let answer = await probeCore(asking);
  let fault = faultOf(answer);
  // Another isolate answering the probe (the version before, a failed
  // release's during a restore, the stray secrets' removal's) says only
  // that this step's upload hasn't answered it yet: both asked again
  // inside the same window, and the run stops with what the last look found.
  const delayMs = smoke.retryDelayMs ?? defaultSmokeDelayMs;
  // oxlint-disable no-await-in-loop -- looks in turn, waiting between
  while (fault !== null && notYet.has(fault.code) && now() + delayMs < until) {
    await scheduler.wait(delayMs);
    // A health check that no longer answers by the window's end leaves
    // the last look's fault as what the run stops with.
    const looked = await health().catch(() => null);
    if (looked === null) {
      break;
    }
    ({ version } = looked);
    attempts += looked.attempts;
    answer = await probeCore(asking);
    fault = faultOf(answer);
  }
  // oxlint-enable no-await-in-loop
  if (answer === undefined || fault !== null) {
    const { code, message } = fault ?? unanswered;
    throw new ProvisionOperationError(code, message);
  }
  // Once the upload answered, with a window of its own: its static files
  // can reach Cloudflare's edge a moment after its code does.
  if (!(await assetsReady(core, routerSecret, smoke))) {
    throw new ProvisionOperationError(
      "probe_assets_not_ready",
      `Core at ${origin} still answers Cloudflare's stub for its static files`
    );
  }
  const before = await progressNow(db, loaded.operation.id);
  const connect = await freshConnectVersion(
    context,
    asking,
    answer.connectVersion,
    before.superseded.connect
  );
  await recordLiveVersions(context, loaded, {
    core: version,
    connect,
  });
  await recordPeople(context, loaded, answer.people);
  // What this run superseded is forgotten only once a version is recorded
  // in its place: a retry after a later step fails still refuses it.
  const settled = connect === null ? [] : ["connect"];
  const progress = {
    ...before,
    superseded: withoutApps(before.superseded, ["core", ...settled]),
    recordedBefore: withoutApps(before.recordedBefore, ["core", ...settled]),
  };
  await recordStep(
    db,
    loaded,
    "probe",
    // No version of connect's recorded: none settled but the one this run
    // replaced, or none at all.
    connect === null ? { attempts, connectUnrecorded: 1 } : { attempts },
    { ...progress, origin }
  );
};

/**
 * Step 7, a failure of core's to answer it forgetting what's on record as
 * live of every Worker (`uploads`, `live`): what a script reads back as
 * doesn't show all it runs (a secret's value), so the next run, a retry or
 * the rollback, uploads each whole rather than trust that record. Not a
 * namespace the router can't reach (`probe_unqualified`): nothing was
 * asked of the Workers. A failure to forget is logged, and the probe's
 * failure is what the run stops with.
 */
export const probeOrForget = async (
  context: ProvisionContext,
  loaded: Loaded,
  inventory: readonly ClientResource[]
): Promise<void> => {
  try {
    await probe(context, loaded, inventory);
  } catch (error) {
    if (operationErrorCode(error) === "probe_unqualified") {
      throw error;
    }
    try {
      const progress = await progressNow(context.db, loaded.operation.id);
      await recordProgress(context.db, loaded, {
        ...progress,
        uploads: {},
        live: {},
        startupTimes: {},
      });
    } catch (forgetError) {
      log.error("provision.uploads_unforgotten", {
        operation: loaded.operation.id,
        error: operationErrorCode(forgetError),
      });
    }
    throw error;
  }
};

/**
 * Step 8: the client's hostname in the router's map, naming its core's
 * script as the probe reached it (`reachableCore`), only after the probe
 * passed (`phase_out_of_order`).
 */
export const route = async (
  context: ProvisionContext,
  loaded: Loaded,
  inventory: readonly ClientResource[]
): Promise<void> => {
  const { held } = loaded;
  const { generation } = loaded.client;
  const { script } = reachableCore(
    context,
    loaded,
    targetOf(loaded, inventory, "core")
  );
  // Only a script of this client's own placement (`deploymentPrefix`,
  // inventory.ts): a mis-recorded inventory never publishes another's.
  if (!script.startsWith(deploymentPrefix(loaded.placement.deploymentId))) {
    throw new ProvisionOperationError(
      "probe_unqualified",
      `${script} isn't a script of ${held.clientId}'s placement`
    );
  }
  await registerHostname(
    context.router.hosts,
    `${held.clientId}.${context.router.domain}`,
    { clientId: held.clientId, script, generation },
    // The last thing before the write: KV can't make it conditional.
    async () => {
      await assertHolds(context.db, held);
      const now = await context.db
        .select({ status: clients.status })
        .from(clients)
        .where(eq(clients.id, held.clientId))
        .get();
      if (now?.status === "offboarded") {
        throw new ProvisionOperationError(
          "client_not_active",
          `${held.clientId} was offboarded`
        );
      }
    }
  );
  // The map now has this generation, so the router sends its secret: a
  // raised generation is live from here, and its previous keys are kept
  // for a window from now (src/deploy/secrets.ts), as a deploy marks it.
  const liveAt = context.now?.() ?? new Date();
  await actIfChanged(
    context.db,
    "system",
    context.db
      .update(clients)
      .set({ rotationLiveAt: liveAt, updatedAt: liveAt })
      .where(
        and(
          eq(clients.id, held.clientId),
          eq(clients.generation, loaded.client.generation),
          gt(clients.generation, 1),
          isNull(clients.rotationLiveAt),
          stillHolds(held)
        )
      ),
    {
      action: "client.rotation_live",
      clientId: held.clientId,
      detail: {
        generation: loaded.client.generation,
        operation: loaded.operation.id,
      },
    }
  );
  await recordStep(context.db, loaded, "route", {
    generation: loaded.client.generation,
  });
};

/**
 * Step 9: the operation done, the client active and the runner's claim
 * released, in one batch, while the runner holds the client.
 */
export const complete = async (
  db: AdminDatabase,
  loaded: Loaded
): Promise<void> => {
  const { operation, held } = loaded;
  await assertHolds(db, held);
  const now = new Date();
  // Guarded, not merely checked first: a runner that loses its claim
  // between the check and the batch records nothing.
  const finished = await actIfChanged(
    db,
    "system",
    db
      .update(clientProvisions)
      .set({ status: "done", updatedAt: now })
      .where(and(eq(clientProvisions.id, operation.id), stillHolds(held))),
    {
      action: "provision.done",
      clientId: held.clientId,
      target: operation.releaseId,
      detail: { operation: operation.id, run: held.runId },
    },
    [
      db
        .update(clients)
        .set({ status: "active", updatedAt: now })
        .where(
          and(
            eq(clients.id, held.clientId),
            eq(clients.status, "provisioning"),
            stillHolds(held)
          )
        ),
      // Only while this attempt holds the client: one that timed out and
      // finishes late leaves its retry's claim be.
      releaseRun(db, held),
      // Set up, told in the same batch once it's active: only if its setup,
      // or its take-back, was told as needing a person (src/alerts/alert.ts);
      // nothing otherwise.
      ...alertStatements(
        db,
        { kind: "set_up", clientId: held.clientId },
        {
          channels: new Set(),
          now,
          when: sql`EXISTS (SELECT 1 FROM ${clients} WHERE ${clients.id} = ${held.clientId} AND ${clients.status} = 'active')`,
        }
      ),
    ]
  );
  if (!finished) {
    await assertHolds(db, held);
    throw new ProvisionOperationError(
      "operation_gone",
      `Operation ${operation.id} is gone`
    );
  }
};
