/**
 * Provisioning a client placed in a hosting destination (spec 40.2): one
 * operation per client, run by the runner that holds it (src/runners.ts),
 * through its steps in order:
 *
 * 1. `validated`: the release is imported, the move to it is allowed by
 *    what the client's scripts were observed at and the release its
 *    databases may be at (`canMove`), the
 *    destination can run every binding it uses, the client's secrets and
 *    core config can be made, and its resources are allocated in its
 *    inventory.
 * 2. `resources`: its databases and buckets exist, each id recorded
 *    (`ensureClientResources`).
 * 3. `snapshot`: a D1 Time Travel bookmark of each database the release
 *    has a migration for that it lacks, for a person to restore data
 *    with (src/cloudflare/d1-bookmark.ts), before anything migrates.
 * 4. `migrations`: the release's D1 migrations, applied to the inventory's
 *    databases, by their observed ids; and the model files it names, in
 *    the client's models bucket (src/deploy/model-files.ts).
 * 5. and 6. `connect`, then `core`: each Worker rendered onto the client's
 *    inventory (`renderClientWorker`) and uploaded as its stable script,
 *    with its Durable Object migrations and its secrets (the client's
 *    derived and sealed ones, and the shared ones it needs), then
 *    observed.
 * 7. `probe`: core answers its health check as the version live, with the
 *    router secret the router will send (`smokeAnswering`), serves its
 *    frontend's files (`assetsReady`), then the admin's signed probe
 *    (src/hosting/probe.ts): it runs as this client, on this release and
 *    its schema, each private binding the release gives core and connect
 *    answers, and its clock and connect's are armed.
 * 8. `route`: the client's hostname in the router's map.
 * 9. `done`: the operation recorded complete, the client active and the
 *    runner's claim released, in one batch.
 *
 * Steps 5 and 6 are one upload per Worker: a script is created by its
 * first upload, which carries its modules, Durable Object migrations and
 * secrets, and it goes live at once, one version with all of them. The
 * client stays unreachable until step 8.
 *
 * The steps run in phases (`operationPhases`), each of which can be run
 * alone (`runOperationPhase`), as a run's own step: it reads the
 * operation afresh, observes before it acts, does only what is missing,
 * and records how it failed. A phase runs only once the one before it
 * finished in this change (`phase_out_of_order`), so the router's map
 * never names a core the probe didn't pass. What starts a change is
 * `startClientRelease` (or `startClientProvision`), outside the phases.
 *
 * Every step can run again: a retry, by the same runner or one that took
 * the client over, runs the operation from its first step, or a phase
 * again, and each step finds what an earlier run did. Resources are found by their recorded
 * names and ids; migrations skip what a database applied, and model
 * files what the bucket holds; an upload whose
 * fingerprint (everything that went into it) is recorded, and whose
 * script is observed at the release's migration tag and holding exactly
 * its secrets by name, isn't made again. Nothing here deletes: an
 * automatic retry never removes a resource or script, and a secret goes
 * only by an upload that no longer gives it. The one thing removed is a
 * model file in the client's models bucket that neither this release
 * nor the one before names: any release deployed later copies its own
 * again.
 *
 * Every write to the deployer's records is conditional on the runner still
 * holding the client (`stillHolds`), and it checks it holds the client
 * right before each provider write: a runner that lost the client stops
 * (`runner_replaced`) and records nothing more. That is not provider-side
 * fencing: a call already in flight can still land, and the runner that
 * holds the client next finds and reconciles what it left (spec 39.1).
 *
 * Not here, on purpose:
 * - A probe of an owned workflow's run: core's probe asks its identity,
 *   every private binding of core and connect (databases, buckets,
 *   Durable Object namespaces, the sandbox with a fresh isolate's answer,
 *   connect) and both clocks, but starts no workflow.
 * - A Workers for Platforms destination: its documented upload, secrets
 *   and script details calls are used, and any binding its documentation
 *   doesn't list for user Workers is refused before an upload
 *   (`wfp_binding_unqualified`). A release's `send_email` binding is
 *   rendered as a service binding to the gateway's `Mail` entrypoint
 *   (src/hosting/inventory.ts), so no client holds a sending domain of its
 *   own. The deployer probes a user Worker in the
 *   namespace it and the router bind (`router.namespace`) through
 *   that binding, as the router then reaches it (GRA-283); one in any
 *   other namespace stops at the probe (`probe_unqualified`), its
 *   hostname unpublished. Real-account qualification is GRA-430's.
 *
 * What the phases do is in src/hosting/operation/, a file for each part,
 * with what they share in `state.ts` and `run.ts`.
 *
 * Failures are recorded as codes, never messages; secret values never
 * reach a row, an audit event or a log line, only their keyed
 * fingerprints.
 */
import { operationPhases } from "@grasp-os/shared/deployer/hosting";
import type { OperationPhase } from "@grasp-os/shared/deployer/hosting";
import { errorName, log } from "@grasp-os/shared/log";
import { stageOfNamespace } from "@grasp-os/shared/names";
import { and, eq } from "drizzle-orm";

import { safeText } from "../alerts/alert.ts";
import { actIfChanged } from "../db/act.ts";
import type { AdminDatabase } from "../db/act.ts";
import { clientProvisions } from "../db/schema.ts";
import type { ManifestStore } from "../deploy/release.ts";
import { reasonOf } from "../releases/import-refusals.ts";
import { stillHolds } from "../runners.ts";
import type { HeldClient } from "../runners.ts";
import { clientInventory, renderClientWorker } from "./inventory.ts";
import type { ClientResource } from "./inventory.ts";
import { detailOf, recordFailure } from "./operation/failure.ts";
import { complete, probeOrForget, route } from "./operation/go-live.ts";
import { migrate, snapshot } from "./operation/migrate.ts";
import { appsOf, renderOptionsOf, workerOf } from "./operation/render.ts";
import { assertHolds, progressNow, recordStep } from "./operation/run.ts";
import type { Loaded, ProvisionContext } from "./operation/run.ts";
import { assertCanGo, runsWhole } from "./operation/start.ts";
import {
  attemptLostAction,
  operationErrorCode,
  provisionOf,
  ProvisionOperationError,
  stepIndexOf,
  stepReached,
} from "./operation/state.ts";
import type { Operation, ProvisionStep } from "./operation/state.ts";
import { upload } from "./operation/upload.ts";
import { checkWorkers, load, validate } from "./operation/validate.ts";
import { ensureClientResources } from "./provision.ts";

/**
 * Notes, audited and logged, that the attempt before `held`'s ended
 * without recording how, and the step it reached. An attempt records its
 * failure on the operation (`recordFailure`) or finishes it, so one that
 * finds the operation still running after an earlier attempt of its run
 * was cut off where nothing of ours ran again: its isolate killed (past
 * its memory or CPU limit), or timed out. Workerflow only says "internal
 * workflows error"; this says where.
 */
const noteLostAttempt = async (
  db: AdminDatabase,
  operation: Operation,
  held: HeldClient
): Promise<void> => {
  if ((held.attempt ?? 1) <= 1 || operation.status !== "running") {
    return;
  }
  const step = stepReached(operation.step);
  const detail = {
    operation: operation.id,
    run: held.runId,
    attempt: held.attempt === undefined ? 0 : held.attempt - 1,
    step,
  };
  log.error(attemptLostAction, { clientId: held.clientId, ...detail });
  await actIfChanged(
    db,
    "system",
    db
      .update(clientProvisions)
      .set({ updatedAt: new Date() })
      .where(and(eq(clientProvisions.id, operation.id), stillHolds(held))),
    {
      action: attemptLostAction,
      clientId: held.clientId,
      target: operation.releaseId,
      detail,
    }
  );
};

/** Where a run of the operation stopped, recorded, and what stopped it. */
export interface Stopped {
  operation: Operation;
  step: ProvisionStep;
  code: string;
  error: unknown;
}

/** Where a phase is: the step it works on, which a failure is recorded at. */
interface Reached {
  step: ProvisionStep;
}

/**
 * The step each phase that follows another needs recorded, or one after
 * it, before it runs: the last of the phase before. A step's record goes
 * back when an earlier one runs again, and to none when a change starts,
 * so this holds only once the phase before finished since.
 */
const follows: Readonly<Partial<Record<OperationPhase, ProvisionStep>>> = {
  snapshot: "resources",
  migrate: "snapshot",
  install: "migrations",
  probe: "core",
  route: "probe",
  record: "route",
};

/** The client's inventory, as the operation's `resources` step left it. */
const inventoryOf = async (
  context: ProvisionContext,
  loaded: Loaded
): Promise<ClientResource[]> =>
  await clientInventory(context.db, loaded.held.clientId);

/**
 * Throws unless the operation may take the client from the release it
 * ran before to its own (`assertCanGo`), by what its scripts were
 * observed at now: what its start checked, checked again by every run of
 * it, as a run resumed later goes on from what's observed then. A first
 * release goes from nothing. Once the client was seen running its own
 * release whole (`runsWhole`: a run again of what runs, or a release
 * resumed past its uploads), that move was made, and it goes on from its
 * own release, checked as strictly: the release before, which a rollback
 * still goes back to, holds nothing back any more. Otherwise (nothing or
 * part of it uploaded) it goes on from the release before, and checks
 * that move again.
 */
const assertMovable = async (
  db: AdminDatabase,
  store: ManifestStore,
  { operation, manifest, held }: Loaded
): Promise<void> => {
  const before = operation.previousReleaseId;
  if (before === null || before === operation.releaseId) {
    return;
  }
  const from = (await runsWhole(db, held.clientId, manifest, operation))
    ? operation.releaseId
    : before;
  await assertCanGo(
    db,
    store,
    { releaseId: from, progress: operation.progress },
    operation.releaseId,
    false
  );
};

/** The step each phase starts at: where a failure before its work is recorded. */
const firstSteps: Readonly<Record<OperationPhase, ProvisionStep>> = {
  preflight: "validated",
  snapshot: "snapshot",
  migrate: "migrations",
  install: "connect",
  probe: "probe",
  route: "route",
  record: "route",
};

/** What each phase does, on the operation as loaded, its step kept in `at`. */
const phaseWork: Readonly<
  Record<
    OperationPhase,
    (
      context: ProvisionContext,
      loaded: Loaded,
      at: Reached,
      inventory: readonly ClientResource[]
    ) => Promise<void>
  >
> = {
  preflight: async (context, loaded, at) => {
    const { api, db } = context;
    await assertMovable(db, context.store, loaded);
    await validate(context, loaded);
    at.step = "resources";
    const inventory = await ensureClientResources(
      api,
      db,
      "system",
      loaded.held
    );
    await recordStep(db, loaded, "resources", { resources: inventory.length });
  },
  snapshot: async (context, loaded, _at, inventory) => {
    await snapshot(context, loaded, inventory);
  },
  migrate: async (context, loaded, _at, inventory) => {
    await migrate(context, loaded, inventory);
  },
  install: async (context, loaded, at, inventory) => {
    // The settings are read again here, for what goes live: checked as
    // the first step checked them.
    await checkWorkers(context, loaded);
    // Rendered before either uploads, so a binding that can't be mapped
    // onto the client's own resources stops it before anything is live.
    const order = appsOf(loaded.manifest);
    for (const app of order) {
      renderClientWorker(
        workerOf(loaded.manifest, app),
        loaded.placement,
        inventory,
        renderOptionsOf(loaded)
      );
    }
    for (const app of order) {
      at.step = app;
      // oxlint-disable-next-line no-await-in-loop -- connect, then core
      await upload(context, loaded, inventory, app);
    }
  },
  probe: async (context, loaded, _at, inventory) => {
    await probeOrForget(context, loaded, inventory);
  },
  route: async (context, loaded, _at, inventory) => {
    await route(context, loaded, inventory);
  },
  record: async (context, loaded) => {
    await complete(context.db, loaded);
  },
};

/** The phases after the upload: each holds the client to what it delivered (`asDelivered`). */
const afterInstall: ReadonlySet<OperationPhase> = new Set([
  "probe",
  "route",
  "record",
]);

/**
 * `loaded` with the client as core went live with it in this change
 * (`delivered`): its secrets generation and its closed start, which a
 * rotation or a change of the start since doesn't move. Refused when
 * nothing recorded it (`phase_out_of_order`).
 */
const asDelivered = async (
  db: AdminDatabase,
  loaded: Loaded
): Promise<Loaded> => {
  const { delivered } = await progressNow(db, loaded.operation.id);
  if (delivered?.change !== loaded.operation.change) {
    throw new ProvisionOperationError(
      "phase_out_of_order",
      `${loaded.held.clientId}'s core has no upload recorded in this change`
    );
  }
  return {
    ...loaded,
    client: {
      ...loaded.client,
      generation: delivered.generation,
      closedFrom:
        delivered.closedFrom === null ? null : new Date(delivered.closedFrom),
    },
  };
};

/**
 * Records the operation's last finished step back to `step` (none for
 * null) when a later one is recorded, while `loaded.held` holds the
 * client: a phase that starts again undoes nothing, but what it and the
 * phases after it did counts again only once it finishes.
 */
const stepBack = async (
  db: AdminDatabase,
  { operation, held }: Loaded,
  step: ProvisionStep | null
): Promise<void> => {
  if (stepIndexOf(operation.step) <= stepIndexOf(step)) {
    return;
  }
  await db
    .update(clientProvisions)
    .set({ step })
    .where(and(eq(clientProvisions.id, operation.id), stillHolds(held)));
};

/**
 * Runs phase `phase` of client `held.clientId`'s operation, as runner
 * `held`, on the operation as it is now: one done already is left as it
 * is, and one whose phase before hasn't finished in this change is
 * refused (`phase_out_of_order`), answered and left unrecorded. Any other
 * failure is recorded (its step and code, audited) and answered, never
 * thrown; so is one that stops it before it loads (`stage_unset`, a
 * client no longer held or placed). Once admitted, its steps and those
 * after it no longer count as done until it finishes again (`stepBack`).
 */
export const runOperationPhase = async (
  context: ProvisionContext,
  held: HeldClient,
  phase: OperationPhase
): Promise<Stopped | undefined> => {
  const { db } = context;
  const operation = await provisionOf(db, held.clientId);
  if (operation === undefined) {
    throw new Error(`${held.clientId} has no provisioning operation`);
  }
  if (operation.status === "done") {
    return undefined;
  }
  const at: Reached = { step: firstSteps[phase] };
  const clock = context.now ?? (() => new Date());
  const startedAt = clock().getTime();
  try {
    // Before anything is read or asked of Cloudflare: an admin whose
    // STAGE names no stage has no namespace of its own to hold a client
    // to, and never takes itself for production.
    const ownNamespace = context.router.namespace;
    const ownStage =
      ownNamespace === undefined ? undefined : stageOfNamespace(ownNamespace);
    if (ownNamespace === undefined || ownStage === undefined) {
      throw new ProvisionOperationError(
        "stage_unset",
        "The deployer's STAGE is neither staging nor production: it runs no operation"
      );
    }
    await assertHolds(db, held);
    const after = follows[phase] ?? null;
    if (stepIndexOf(operation.step) < stepIndexOf(after)) {
      throw new ProvisionOperationError(
        "phase_out_of_order",
        `${held.clientId}'s ${phase} needs its ${after ?? "first"} step done in this change first`
      );
    }
    const loaded: Loaded = {
      ...(await load(db, context.store, held, operation)),
      ownNamespace,
    };
    const working = afterInstall.has(phase)
      ? await asDelivered(db, loaded)
      : loaded;
    const inventory = await inventoryOf(context, loaded);
    // Its steps and the later ones no longer count as done, until it
    // finishes again: a phase run again that fails never leaves a later
    // phase admitted on what it did before.
    await stepBack(db, loaded, after);
    await phaseWork[phase](context, working, at, inventory);
    return undefined;
  } catch (error) {
    // Any failure, a resource outside the organization's jurisdiction
    // (src/hosting/provision.ts) included, stops the run here: recorded on
    // the operation with its step and code, audited, for its Setup to show.
    const code = operationErrorCode(error);
    // What threw too, as a code (`unexpected` above all) can't say why.
    log.error("provision.failed", {
      operation: operation.id,
      clientId: held.clientId,
      step: at.step,
      error: code,
      errorName: errorName(error),
      // Its innermost cause's words, never a query's SQL and parameters.
      errorMessage: safeText(reasonOf(error)),
      elapsedMs: clock().getTime() - startedAt,
    });
    // A phase called out of order changed nothing: the operation keeps
    // how it stands, and why it last stopped.
    if (code !== "phase_out_of_order") {
      await recordFailure(
        db,
        { operation, held },
        at.step,
        code,
        detailOf(error)
      );
    }
    return { operation, step: at.step, code, error };
  }
};

/**
 * Runs client `held.clientId`'s operation once through every phase, as
 * runner `held`, and records it done; one done already is left as it is.
 * A failure is recorded (its step and code, audited) and answered.
 */
const runOperation = async (
  context: ProvisionContext,
  held: HeldClient
): Promise<Stopped | undefined> => {
  for (const phase of operationPhases) {
    // oxlint-disable-next-line no-await-in-loop -- each after the one before
    const stopped = await runOperationPhase(context, held, phase);
    if (stopped !== undefined) {
      return stopped;
    }
  }
  return undefined;
};

/**
 * Runs client `held.clientId`'s provisioning operation, as runner `held`,
 * from its first step, and records it done; one done already is left as
 * it is. Run it again, as this runner or another that claimed the client,
 * to resume one that failed. On a failure it records the step and the
 * error's code, audited, and throws the error.
 */
export const runClientProvision = async (
  context: ProvisionContext,
  held: HeldClient
): Promise<void> => {
  const entered = await provisionOf(context.db, held.clientId);
  if (entered !== undefined) {
    await noteLostAttempt(context.db, entered, held);
  }
  const stopped = await runOperation(context, held);
  if (stopped !== undefined) {
    throw stopped.error;
  }
};
