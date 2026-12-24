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
 * Failures are recorded as codes, never messages; secret values never
 * reach a row, an audit event or a log line, only their keyed
 * fingerprints.
 */
import type { CoreAddress } from "@grasp-os/shared/deployer/core-address";
import { operationPhases } from "@grasp-os/shared/deployer/hosting";
import type {
  OperationPhase,
  OperationState,
} from "@grasp-os/shared/deployer/hosting";
import { targetRefusalCodes } from "@grasp-os/shared/deployer/stop-codes";
import type {
  ProvisionOperationErrorCode,
  TargetRefusal,
} from "@grasp-os/shared/deployer/stop-codes";
import { coreConfigShape } from "@grasp-os/shared/deployment-config";
import { errorName, log } from "@grasp-os/shared/log";
import {
  deploymentPrefix,
  platformWorkerName,
  stageOfNamespace,
} from "@grasp-os/shared/names";
import type { Stage } from "@grasp-os/shared/names";
import type { ProvisionProbe } from "@grasp-os/shared/provision-probe";
import type { ReleaseManifest, WorkerEntry } from "@grasp-os/shared/release";
import { canMove } from "@grasp-os/shared/release-apply";
import { deriveRouterSecret } from "@grasp-os/shared/router";
import { and, eq, gt, isNotNull, isNull, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { z } from "zod";

import { alertStatements, safeText } from "../alerts/alert.ts";
import { teamsBotOf, teamsBotVars } from "../clients/teams-bot.ts";
import { findD1Database } from "../cloudflare/accounts.ts";
import { CloudflareApiError, isRefusedOutright } from "../cloudflare/api.ts";
import type { CloudflareApi } from "../cloudflare/api.ts";
import { d1Bookmark } from "../cloudflare/d1-bookmark.ts";
import {
  appliedMigrationNames,
  isUploadReplay,
  removeTargetSecrets,
  secretNamesOf,
  targetMigrationState,
  targetSettings,
  uploadTargetAssets,
  uploadTargetScript,
} from "../cloudflare/workers.ts";
import type {
  ScriptTarget,
  TargetSettings,
  TargetState,
  WorkerUpload,
} from "../cloudflare/workers.ts";
import { actIfChanged } from "../db/act.ts";
import type { Actor, AdminDatabase } from "../db/act.ts";
import { clientProvisions, clients, clientWorkers } from "../db/schema.ts";
import { coreAddressOf } from "../deploy/core-address.ts";
import type { ClientDispatcher } from "../deploy/core-address.ts";
import {
  clientRuntimeProfile,
  derivedCoreConfig,
} from "../deploy/core-config.ts";
import { configuredCoreVars } from "../deploy/core-vars.ts";
import { DeployError, errorCode, startupRefusal } from "../deploy/errors.ts";
import { databaseMigrations, migrateDatabases } from "../deploy/migrations.ts";
import { modelsBucketOf, syncModelFiles } from "../deploy/model-files.ts";
import type { ModelFilesSynced } from "../deploy/model-files.ts";
import { importedManifest, isRetiredFormat } from "../deploy/release.ts";
import type { ManifestStore } from "../deploy/release.ts";
import {
  assetsReady,
  defaultSmokeDelayMs,
  defaultWindowMs,
  registerHostname,
  smokeAnswering,
} from "../deploy/router.ts";
import type { RouterHosts, SmokeOptions } from "../deploy/router.ts";
import { sealedWorkerSecrets } from "../deploy/sealed-secrets.ts";
import {
  clientAuthSecret,
  sharedSecretPrints,
  workerSecrets,
} from "../deploy/secrets.ts";
import type { DeploySecrets } from "../deploy/secrets.ts";
import {
  checkBindingNames,
  liveDigest,
  renderedWorkerUpload,
  uploadFingerprint,
  workerAssets,
} from "../deploy/upload.ts";
import { deployOrder, pendingMigrations } from "../deploy/versions.ts";
import { reasonOf } from "../releases/import-refusals.ts";
import type { ReleaseStore } from "../releases/import.ts";
import { holdsClient, releaseRun, stillHolds } from "../runners.ts";
import type { HeldClient } from "../runners.ts";
import {
  allocateClientResources,
  clientInventory,
  destinationOf,
  InventoryError,
  placementOf,
  renderClientWorker,
  resourceRoles,
} from "./inventory.ts";
import type {
  ClientPlacement,
  ClientResource,
  RenderOptions,
} from "./inventory.ts";
import {
  connectVersionOf,
  privateBindings,
  probeCore,
  probeFault,
} from "./probe.ts";
import type { ProbeRequest } from "./probe.ts";
import { ensureClientResources } from "./provision.ts";

/** Why an operation stopped: a fixed code and identifiers only. */
export class ProvisionOperationError extends Error {
  readonly code: ProvisionOperationErrorCode;

  constructor(code: ProvisionOperationErrorCode, message: string) {
    super(message);
    this.name = "ProvisionOperationError";
    this.code = code;
  }
}

/**
 * A failure as the operation records it: its own code or the inventory's,
 * otherwise a deploy's (`errorCode`: a `DeployError`'s code,
 * `cloudflare_<status>_<codes>`, or `unexpected`).
 */
export const operationErrorCode = (error: unknown): string =>
  error instanceof ProvisionOperationError || error instanceof InventoryError
    ? error.code
    : errorCode(error);

/** The steps of an operation, in order; the row records the last that finished. */
export const provisionSteps = [
  "validated",
  "resources",
  "snapshot",
  "migrations",
  "connect",
  "core",
  "probe",
  "route",
] as const;
export type ProvisionStep = (typeof provisionSteps)[number];

/** Where `step` is in the operation's order; -1 for none or one it doesn't have. */
const stepIndexOf = (step: string | null): number => {
  const steps: readonly (string | null)[] = provisionSteps;
  return steps.indexOf(step);
};

/**
 * The step an operation left running stopped in: the one after the last
 * it finished (`step`, null before the first). A recorded step this
 * release doesn't have (records are never rewritten) is named as it was
 * recorded: where it stopped can't be told past it.
 */
export const stepReached = (step: string | null): string => {
  const done = stepIndexOf(step);
  if (step !== null && done === -1) {
    return step;
  }
  return provisionSteps[done + 1] ?? "route";
};

/**
 * Whether an operation recorded at `step` took a Worker of the client to
 * its release: connect, or core too, probed or not.
 */
export const hasGoneLive = (step: string | null): boolean =>
  stepIndexOf(step) >= stepIndexOf("connect");

/**
 * Whether an operation recorded at `step` reached its migrate step
 * (@grasp-os/shared/release-apply `restoresFrom`), which starts once
 * `snapshot` is recorded: its databases may be its release's, and a
 * failure from there puts the release before back.
 */
export const restoreDue = (step: string | null): boolean =>
  stepIndexOf(step) >= stepIndexOf("snapshot");

/** What a lost attempt is recorded as: its code and the step it reached. */
export const attemptLostCode = (step: string): string =>
  `attempt_lost: ${step}`;

/** What an attempt that finds the one before it lost audits. */
export const attemptLostAction = "provision.attempt_lost";

/** What an operation works with: a deploy's context, without its runner. */
export interface ProvisionContext {
  api: CloudflareApi;
  db: AdminDatabase;
  store: ReleaseStore;
  secrets: DeploySecrets;
  usualHosts?: string;
  now?: () => Date;
  router: {
    hosts: RouterHosts;
    domain: string;
    smoke?: SmokeOptions;
    /**
     * The clients' dispatch namespace, as the router binds it: how a core
     * placed on Workers for Platforms is reached (GRA-283).
     */
    dispatcher?: ClientDispatcher;
    /**
     * The namespace `dispatcher` binds: its stage's
     * (@grasp-os/shared/names, `clientsNamespace`). A core in any other
     * isn't reachable through it. Without it, or with one that is neither
     * stage's, no operation runs (`stage_unset`).
     */
    namespace?: string;
    /** Relay mode for its core's sign-in (src/deploy/context.ts, `oauthRelayOf`). */
    oauthRelay?: Stage;
  };
  /** Reading back what a step wrote (`observed`); tests pass a wait of 0. */
  observe?: { retryDelayMs?: number };
  /** How long a call that changes a client's Workers may wait (`sendHolding`). */
  sendTimeoutMs?: number;
  /** How long a Worker's static files may take to upload (`defaultAssetsTimeoutMs`). */
  assetsTimeoutMs?: number;
}

/**
 * Tries of reading back what a step just wrote. Cloudflare's API can
 * answer from before a write for a moment after it (read-after-write lag),
 * so a script just uploaded can read as missing.
 */
const observeAttempts = 6;
/** The first wait between tries, doubling after: about 31 s in all. */
const defaultObserveDelayMs = 1000;

/**
 * What `read` answers once `holds` accepts it, tried again with a
 * doubling wait while it doesn't, up to `observeAttempts` tries; then the
 * last answer, for the caller to refuse.
 */
const observed = async <T>(
  context: ProvisionContext,
  read: () => Promise<T>,
  holds: (value: T) => boolean
): Promise<T> => {
  const delayMs = context.observe?.retryDelayMs ?? defaultObserveDelayMs;
  let value = await read();
  for (
    let attempt = 1;
    attempt < observeAttempts && !holds(value);
    attempt += 1
  ) {
    // oxlint-disable-next-line no-await-in-loop -- waits between tries
    await scheduler.wait(delayMs * 2 ** (attempt - 1));
    // oxlint-disable-next-line no-await-in-loop -- tries in turn
    value = await read();
  }
  return value;
};

/** What the operation's steps observed, as its row keeps it. */
const progressSchema = z.object({
  /**
   * Each Worker's last upload observed live: the fingerprint of everything
   * in it (`uploadFingerprint`). Cleared before an upload is sent, so one
   * whose answer is lost never leaves the one before it on record.
   */
  uploads: z.record(z.string(), z.string()).default({}),
  /**
   * Each Worker's script as read back after that upload (`liveDigest`): its
   * code's digest, when it was modified, and its bindings and settings. A
   * script that reads otherwise since was changed beside the admin, and no
   * longer runs what `uploads` records. Kept and cleared with `uploads`.
   */
  live: z.record(z.string(), z.string()).default({}),
  /**
   * Each Worker's startup time as Cloudflare measured that upload, in
   * milliseconds, null when its answer didn't say: recorded on what the
   * client runs (`recordWorkerLive`), by a retry too, after a run that
   * stopped between. Kept and cleared with `uploads`.
   */
  startupTimes: z.record(z.string(), z.number().nullable()).default({}),
  /**
   * Each Worker's shared secrets as last uploaded, each by name with its
   * own keyed fingerprint (`sharedSecretPrints`): what proves a rotated
   * shared secret reached the client (src/rollout/shared-secrets.ts).
   */
  shared: z.record(z.string(), z.record(z.string(), z.string())).default({}),
  /**
   * Each Worker's secrets being removed, by name: noted before the upload
   * that no longer gives them is sent, and before their removal after it
   * (`removeStrays`); each recorded as revoked (`recordRevoked`) and
   * cleared once read back gone. One still read back held stays here. A
   * run that dies between leaves them for the next run, which records
   * those it reads gone, and removes the rest again.
   */
  revoking: z.record(z.string(), z.array(z.string())).default({}),
  /**
   * Each Worker in a namespace whose version this run is about to change
   * with an upload, by app: the version recorded live before it, which the
   * probe never records again (`freshConnectVersion`): an isolate of it
   * still answering runs the release and secrets it replaced. Cleared when
   * the probe records a version.
   */
  superseded: z.record(z.string(), z.string()).default({}),
  /**
   * Each Worker in a namespace's version recorded live as this run reached
   * its upload step, by app, before the run's record of it cleared it
   * (`provision.worker_live`), whether or not it uploads: what a later
   * write of this run notes as superseded. Cleared with `superseded`.
   */
  recordedBefore: z.record(z.string(), z.string()).default({}),
  /** The core origin the probe passed at. */
  origin: z.string().optional(),
  /**
   * What core went live with in change `change`, as its upload step read
   * the client: its secrets generation, and since when its company starts
   * closed (ISO; null where it starts open). The probe, the route and the
   * record hold the client to these, never to the client as it reads
   * later: a rotation since is the next change's to deliver.
   */
  delivered: z
    .object({
      change: z.int(),
      generation: z.int(),
      closedFrom: z.string().nullable(),
    })
    .optional(),
  /**
   * When the settings core last went live with were read (ISO): a change
   * to them after it waits for the next run (src/rollout/targets.ts).
   */
  configuredAt: z.string().optional(),
  /**
   * Each Worker's last Durable Object migration as its script was observed
   * at (null for none): what a later release or rollback may not go back
   * past, rather than what a release that never uploaded declared.
   */
  migrated: z.record(z.string(), z.string().nullable()).default({}),
  /**
   * The release whose migrations the client's databases may have: set to
   * the operation's release before its migrate step sends any (`migrate`),
   * the worst case, as `migrated` is for scripts, and kept across changes.
   * Unset when no migration was ever sent to them: nothing holds a move
   * back (apps/deployer/src/db/migrations/0003_databases_at.sql set it on
   * every operation from before it).
   */
  databasesAt: z.string().optional(),
  /**
   * Each database's last restore point, by its name in the release: the
   * D1 Time Travel bookmark taken before the change `change` migrated it
   * to release `release`, at `at` (ISO). For a person to restore its data
   * with, never the admin (`snapshot`).
   */
  bookmarks: z
    .record(
      z.string(),
      z.object({
        bookmark: z.string(),
        change: z.int(),
        release: z.string(),
        at: z.string(),
      })
    )
    .default({}),
});
type Progress = z.infer<typeof progressSchema>;

/** The release `operation`'s databases may be at (`databasesAt`): none when never migrated. */
export const databasesAtOf = (operation: {
  progress: string | null;
}): string | undefined =>
  progressSchema.parse(JSON.parse(operation.progress ?? "{}")).databasesAt;

const apps = ["connect", "core"] as const;
type App = (typeof apps)[number];
const appSchema = z.enum(apps);

/**
 * Binding kinds Cloudflare documents for Workers for Platforms user
 * Workers: D1, R2 and Durable Objects (configuration/bindings), and static assets
 * (configuration/static-assets), and what the GRA-430 run
 * on a real namespace (28 Oct) qualified: the Worker Loader, version
 * metadata and a service binding, which renders to the gateway (a user
 * Worker can't bind another, 10143; `renderOptionsOf`), with a named
 * entrypoint and props too (qualified on a real namespace, 3 Dec, with a
 * throwaway pair), and so does a `send_email` binding: to the gateway's
 * `Mail`. The vars and secrets the admin adds go in the upload's own
 * metadata.
 */
const wfpBindings: ReadonlySet<string> = new Set([
  "d1",
  "r2_bucket",
  "durable_object_namespace",
  "assets",
  "worker_loader",
  "version_metadata",
  "service",
  "send_email",
]);

/** The stage of the deployer's own namespace; an operation runs only with one (`stage_unset`). */
const ownStageOf = (loaded: Loaded): Stage => {
  const stage = stageOfNamespace(loaded.ownNamespace);
  if (stage === undefined) {
    throw new ProvisionOperationError(
      "stage_unset",
      "The deployer's STAGE is neither staging nor production: it runs no operation"
    );
  }
  return stage;
};

/**
 * How `loaded`'s destination takes a Worker's bindings: in a Workers for
 * Platforms namespace, a service binding binds the gateway, with props
 * naming the client's own connect (GRA-1217), and a `send_email` binding
 * the gateway's `Mail`, with props naming the client.
 */
const renderOptionsOf = (loaded: Loaded): RenderOptions => ({
  gateway: platformWorkerName("gateway", ownStageOf(loaded)),
  durableObjects: loaded.client.jurisdiction,
});

/** Throws `runner_replaced` unless `held` still holds its client. */
const assertHolds = async (
  db: AdminDatabase,
  held: HeldClient
): Promise<void> => {
  if (
    !(await holdsClient(
      db,
      held.clientId,
      held.runId,
      held.attempt,
      held.attemptKey
    ))
  ) {
    throw new ProvisionOperationError(
      "runner_replaced",
      `${held.runId} no longer holds ${held.clientId}`
    );
  }
};

const actorName = (actor: Actor): string =>
  actor === "system" ? actor : actor.email;

/** What a change takes live, as a client's core records it. */
export type ChangeKind = NonNullable<
  (typeof clientProvisions.$inferSelect)["what"]
>;

/**
 * Whether `operation` has, for each of `workers`, an upload on record as
 * live (`uploads`): none sent whose outcome no one saw, or that landed
 * before what the client runs was recorded (`uploadCountedAsRun`). Only
 * then do the client's recorded Workers say what it runs.
 */
export const uploadsSeen = (
  operation: { progress: string | null },
  workers: readonly string[]
): boolean => {
  const { uploads } = progressSchema.parse(
    JSON.parse(operation.progress ?? "{}")
  );
  return workers.every((worker) => uploads[worker] !== undefined);
};

/** Client `clientId`'s operation, if it has one. */
export const provisionOf = async (db: AdminDatabase, clientId: string) =>
  await db
    .select()
    .from(clientProvisions)
    .where(eq(clientProvisions.clientId, clientId))
    .get();

/**
 * Whether the client whose operation is `operation` has been live before:
 * its first provisioning completed. True because of how an operation
 * counts its changes: its first provisioning records change 1
 * (`startClientProvision`), which resuming it or switching its release
 * keeps, and only a release start raises it (`startClientRelease`),
 * which refuses a client that hasn't been live, as only completing the
 * first provisioning (`complete`) makes a client active. So an operation
 * at change 1 done, or past change 1, has been live; at change 1 not done
 * (going, or stopped part way, whatever it uploaded), or none, never.
 * What tells a client that has served people, and keeps their data, from
 * a new one, whatever its status says: a client taken back from
 * offboarded is provisioning again (src/hosting/offboarding.ts).
 *
 * One narrow window it reads as never live: a first provisioning whose
 * route step published its address, and that died before `complete`
 * recorded it done. Its people could have reached it for that moment;
 * its resume completes it as a first provisioning, without a restore
 * point, as it would have.
 */
export const hasBeenLive = (
  operation: { change: number; status: string } | undefined
): boolean =>
  operation !== undefined &&
  (operation.change > 1 || operation.status === "done");

/**
 * What client status `status` and its operation `operation` mean together
 * (`OperationState`): whether it's live, whether a first setup or a take-back
 * is under way, and how its last change stands. A take-back starts its own
 * change in the batch that claims it (src/hosting/offboarding.ts), so a
 * client being provisioned never carries a change from before. Every view
 * reads this; none works out what an operation means from its status
 * itself.
 */
export const operationStateOf = (
  status: "provisioning" | "active" | "offboarded",
  operation:
    | {
        change: number;
        status: "running" | "done" | "failed";
        step: string | null;
      }
    | undefined
): OperationState => {
  let setup: OperationState["setup"] = null;
  if (status === "provisioning") {
    setup = hasBeenLive(operation) ? "returning" : "first";
  }
  return {
    live: status === "active",
    setup,
    last:
      operation === undefined
        ? null
        : { state: operation.status, step: operation.step },
  };
};

/**
 * Refuses release `releaseId` (its `manifest`) unless its core reads
 * exactly the shape of the config the deployer writes
 * (deployment-config.ts `coreConfigShape`): a core that reads another
 * couldn't parse its `SIGN_IN`, and nobody could sign in. An older core
 * waits for a deploy of a current release (`release_older_than_config`);
 * a newer one, for the deployer to be updated to its shape
 * (`admin_older_than_release`), which happens by itself.
 */
const requireConfigShape = (
  manifest: Pick<ReleaseManifest, "coreConfigShape">,
  releaseId: string
): void => {
  const reads = manifest.coreConfigShape;
  if (reads < coreConfigShape) {
    throw new ProvisionOperationError(
      "release_older_than_config",
      `Release ${releaseId} reads config shape ${String(reads)}, older than the deployer's ${String(coreConfigShape)}`
    );
  }
  if (reads > coreConfigShape) {
    throw new ProvisionOperationError(
      "admin_older_than_release",
      `Release ${releaseId} reads config shape ${String(reads)}, newer than the deployer's ${String(coreConfigShape)}`
    );
  }
};

/**
 * Release `releaseId`'s manifest, as an operation may go to it: imported
 * (`release_not_imported`), in a format this deployer reads
 * (`release_format_retired`, `storedManifest`), held to the hash its
 * import recorded (`release_blob_mismatch`), and its core reading the
 * config it would be sent (`requireConfigShape`). What every start
 * checks before it records anything, and every phase again; what placing
 * a client checks before it claims or places anything
 * (src/hosting/placement.ts).
 */
export const targetManifest = async (
  db: AdminDatabase,
  store: ManifestStore,
  releaseId: string
): Promise<ReleaseManifest> => {
  const manifest = await importedManifest(db, store, releaseId);
  if (manifest === null) {
    throw new ProvisionOperationError(
      "release_not_imported",
      `Release ${releaseId} isn't imported`
    );
  }
  requireConfigShape(manifest, releaseId);
  return manifest;
};

/**
 * Why release `releaseId` can't be what an operation goes to
 * (`targetManifest`, `TargetRefusal`), or null when it can: what keeps a
 * client's setup from starting until staff choose another release or
 * it's fixed (src/provision/queries.ts `notStartedOf`). Null too, logged,
 * when it can't be read now (R2 didn't answer): what the pages show goes
 * on, and the start that meets it, which reads it again before it claims
 * anything, fails.
 */
export const targetRefusalOf = async (
  db: AdminDatabase,
  store: ManifestStore,
  releaseId: string
): Promise<TargetRefusal | null> => {
  try {
    await targetManifest(db, store, releaseId);
    return null;
  } catch (error) {
    const code =
      error instanceof DeployError || error instanceof ProvisionOperationError
        ? targetRefusalCodes.find((refusal) => refusal === error.code)
        : undefined;
    if (code === undefined) {
      log.warn("release.manifest_unread", {
        releaseId,
        error: errorCode(error),
      });
      return null;
    }
    return code;
  }
};

/**
 * Whether client `clientId` was seen running release `manifest.releaseId`
 * whole: every Worker of it observed live on it (`client_workers`, written
 * once an upload is observed), none of the client's on another, and its
 * databases at most at it (`databasesAt`, set before any migration is
 * sent). A Worker with no row, or a row of another release, is a deploy
 * that stopped part way, or never reached it.
 */
const runsWhole = async (
  db: AdminDatabase,
  clientId: string,
  manifest: ReleaseManifest,
  operation: { progress: string | null }
): Promise<boolean> => {
  const rows = await db
    .select({
      worker: clientWorkers.worker,
      releaseId: clientWorkers.releaseId,
    })
    .from(clientWorkers)
    .where(eq(clientWorkers.clientId, clientId));
  const on = new Map<string, string | null>(
    rows.map(({ worker, releaseId }) => [worker, releaseId])
  );
  const databasesAt = databasesAtOf(operation);
  return (
    rows.every(({ releaseId }) => releaseId === manifest.releaseId) &&
    Object.keys(manifest.workers).every(
      (app) => on.get(app) === manifest.releaseId
    ) &&
    (databasesAt === undefined || databasesAt === manifest.releaseId)
  );
};

/**
 * Throws unless the client of `operation` may go to `target` (a rollback
 * when `rollback`): both imported, and the move allowed (`canMove`):
 * `target` with every Durable Object migration a script ran, every
 * migration the client's databases may have, and reading every chat the
 * client stores. What a script ran is what it was observed at
 * (`migrated`); a Worker never observed counts at the last migration of
 * the release the operation has, which may have reached it. The
 * databases are at the release recorded before they were last migrated
 * (`databasesAt`; none, never migrated), and the chats count as the operation's release stores
 * them, whether or not its core went live: every release the operation
 * went to passed this, so none stores chats in a newer way. Checked for
 * every target before anything is uploaded: the upload refuses one per
 * script too, but only once connect may have gone.
 */
const assertCanGo = async (
  db: AdminDatabase,
  store: ManifestStore,
  operation: { releaseId: string; progress: string | null },
  target: string,
  rollback: boolean
): Promise<void> => {
  const running = operation.releaseId;
  const progress = progressSchema.parse(JSON.parse(operation.progress ?? "{}"));
  const migratedBy = progress.databasesAt;
  // Settings applied again, a retry, a rollback or a pin onto a release
  // whose core can't parse the config it would be sent: refused before
  // anything is uploaded.
  const to = await targetManifest(db, store, target);
  // What runs, and what its databases may be at, read as strictly: one of
  // a format this deployer no longer reads (`release_format_retired`) or
  // changed since its import is refused, never read as having nothing
  // that holds the move back.
  const [from, other] = await Promise.all([
    importedManifest(db, store, running),
    migratedBy === undefined || migratedBy === running
      ? null
      : importedManifest(db, store, migratedBy),
  ]);
  const databasesAt = migratedBy === running ? from : other;
  // Without what runs, what the target would go back past is unknown.
  if (from === null) {
    throw new ProvisionOperationError(
      "release_not_imported",
      `Release ${running}, which runs, isn't imported`
    );
  }
  // Nor what its databases may have.
  if (migratedBy !== undefined && databasesAt === null) {
    throw new ProvisionOperationError(
      "release_not_imported",
      `Release ${migratedBy}, which its databases may be at, isn't imported`
    );
  }
  const observedTags = progress.migrated;
  // Every Worker observed, the running release's or not, and the running
  // release's others at its last migration.
  const ran = {
    ...Object.fromEntries(
      Object.entries(from.workers).map(([name, worker]) => [
        name,
        worker.durableObjectMigrations.at(-1)?.tag ?? null,
      ])
    ),
    ...observedTags,
  };
  const refusal = canMove(from, to, { migrated: ran, databasesAt });
  if (refusal?.reason === "behind_migration") {
    throw new ProvisionOperationError(
      rollback ? "rollback_past_migration" : "release_behind_migration",
      `${refusal.worker} ran a Durable Object migration ${target} doesn't have`
    );
  }
  if (refusal?.reason === "behind_database") {
    throw new ProvisionOperationError(
      rollback ? "rollback_past_database" : "release_behind_database",
      `${target} lacks a migration ${refusal.database} may have`
    );
  }
  if (refusal?.reason === "behind_chat_storage") {
    throw new ProvisionOperationError(
      rollback ? "rollback_past_chat_storage" : "release_behind_chat_storage",
      `${target} can't read the chats ${running} stores`
    );
  }
};

/**
 * Whether a client of `status`, with `operation`, takes a release: active,
 * or provisioning again after it was live (`hasBeenLive`): taken back.
 */
const releasable = (
  status: string | undefined,
  operation: { change: number; status: string } | undefined
): boolean =>
  status === "active" || (status === "provisioning" && hasBeenLive(operation));

/**
 * Throws unless client `clientId`'s operation may go to `releaseId`
 * (`assertCanGo`): what a start checks under its claim, for a caller that
 * checks before it claims, so a refusal records nothing.
 */
export const assertReleaseCanGo = async (
  db: AdminDatabase,
  store: ManifestStore,
  clientId: string,
  releaseId: string
): Promise<void> => {
  const operation = await provisionOf(db, clientId);
  if (operation === undefined) {
    throw new ProvisionOperationError(
      "client_not_active",
      `${clientId} has no operation`
    );
  }
  await assertCanGo(db, store, operation, releaseId, false);
};

/**
 * Whether `operation` is a first setup that stopped having sent nothing
 * any client's Worker, database or address could have taken, as runner
 * `held` finds it holding the client: at its first change, failed, or
 * left running by another runner, which lost the client (its attempt
 * ended, or never started: every write of it is conditional on its
 * claim), with no call to one of its Workers ever marked
 * (`sending`, written before every upload and every removal of a secret
 * is sent: `sendHolding`) and no progress ever recorded (`progress`,
 * which the migrate step writes before it sends a migration:
 * `databasesAt`). Neither is ever cleared back to none, and a switch
 * keeps both, so this holds for every release it was on. Its route is
 * published only after its core's upload, so nothing of it was live.
 * What its release says can then hold no move back.
 */
const untouchedFirstSetup = (operation: Operation, held: HeldClient): boolean =>
  operation.change === 1 &&
  (operation.status === "failed" ||
    (operation.status === "running" && operation.runId !== held.runId)) &&
  operation.progress === null &&
  operation.sending === null;

/**
 * Whether release `releaseId`'s manifest is of a retired format
 * (`release_format_retired`); one changed since its import is refused
 * (`release_blob_mismatch`), and one not imported isn't.
 */
const isRetired = async (
  db: AdminDatabase,
  store: ManifestStore,
  releaseId: string
): Promise<boolean> => {
  try {
    await importedManifest(db, store, releaseId);
    return false;
  } catch (error) {
    if (isRetiredFormat(error)) {
      return true;
    }
    throw error;
  }
};

/**
 * Switches client `held.clientId`'s provisioning `operation` to release
 * `releaseId`, newer or older, as `actor`, audited
 * (`provision.switch_release`): only while the client is still being
 * provisioned and its operation isn't done, so nothing of it is live, and
 * only to a release that has every Durable Object migration its scripts
 * ran (`assertCanGo`, the rule a rollback goes by), so a channel set back
 * mid-setup is followed. A first setup that stopped untouched
 * (`untouchedFirstSetup`) on a release of a retired format
 * (`release_format_retired`) is checked against its target alone
 * (`targetManifest`): nothing of that release reached the client, so it
 * doesn't keep it from a current one. That it is still untouched is part
 * of the switch's own statement. Its next run starts again from its first
 * step on the new release: every step finds what an earlier one did. A
 * client that's live is refused (`operation_release_changed`).
 */
const switchProvisionRelease = async (
  db: AdminDatabase,
  store: ManifestStore,
  actor: Actor,
  held: HeldClient,
  operation: Operation,
  releaseId: string
): Promise<void> => {
  const { clientId } = held;
  const changed = new ProvisionOperationError(
    "operation_release_changed",
    `${clientId} is being provisioned with ${operation.releaseId}, and can't take ${releaseId}`
  );
  const client = await db
    .select({ status: clients.status })
    .from(clients)
    .where(eq(clients.id, clientId))
    .get();
  if (client?.status !== "provisioning" || operation.status === "done") {
    throw changed;
  }
  // Checked against its target alone only when nothing of it was sent and
  // what it's on can't be read for its age: otherwise as every move.
  const untouched =
    untouchedFirstSetup(operation, held) &&
    (await isRetired(db, store, operation.releaseId));
  await (untouched
    ? targetManifest(db, store, releaseId)
    : assertCanGo(db, store, operation, releaseId, false));
  await actIfChanged(
    db,
    actor,
    db
      .update(clientProvisions)
      .set({
        releaseId,
        status: "running",
        // Started again from its first step on the new release: no step of
        // the release before counts for it (`runOperationPhase`).
        step: null,
        error: null,
        errorDetail: null,
        runId: held.runId,
        startedBy: actorName(actor),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(clientProvisions.id, operation.id),
          eq(clientProvisions.releaseId, operation.releaseId),
          untouched
            ? and(
                eq(clientProvisions.change, 1),
                eq(clientProvisions.status, operation.status),
                sql`${clientProvisions.runId} IS ${operation.runId}`,
                isNull(clientProvisions.progress),
                isNull(clientProvisions.sending)
              )
            : undefined,
          stillHolds(held)
        )
      ),
    {
      action: "provision.switch_release",
      clientId,
      target: releaseId,
      detail: { operation: operation.id, from: operation.releaseId },
    }
  );
  // A start that lost the client, or another switch first, changed nothing.
  const after = await provisionOf(db, clientId);
  if (after?.releaseId !== releaseId) {
    throw changed;
  }
};

/** How a release start is audited: a rollback, a run again of what runs, or a release. */
const releaseAction = ({
  rollback,
  again,
}: {
  rollback?: boolean;
  again?: boolean;
}): string => {
  if (rollback === true) {
    return "release.rollback";
  }
  return again === true ? "release.again" : "release.start";
};

type Operation = NonNullable<Awaited<ReturnType<typeof provisionOf>>>;

/**
 * Whether `operation` has `target` already, so starting it is no change of
 * its own: done on it, unless asked to run it `again` (its settings or
 * secrets as they are now); failed on it, or left running by a runner
 * that ended, which the holder runs again to resume it. A rollback onto
 * what it runs done is refused (`nothing_to_roll_back`).
 */
const hasAlready = (
  operation: { releaseId: string; status: string; clientId: string },
  target: string,
  { rollback, again }: { rollback?: boolean; again?: boolean }
): boolean => {
  if (operation.releaseId !== target) {
    return false;
  }
  if (rollback === true && operation.status === "done") {
    throw new ProvisionOperationError(
      "nothing_to_roll_back",
      `${operation.clientId} runs ${target} already`
    );
  }
  return again !== true || operation.status !== "done";
};

/**
 * The one release every Worker of client `clientId` was seen running
 * (`client_workers`, written once an upload is observed), or null when
 * they run different releases or none: what a release started now goes
 * on from, and so what a rollback of it goes back to.
 */
const observedRelease = async (
  db: AdminDatabase,
  clientId: string
): Promise<string | null> => {
  const rows = await db
    .select({ releaseId: clientWorkers.releaseId })
    .from(clientWorkers)
    .where(eq(clientWorkers.clientId, clientId));
  const ids = new Set(rows.map(({ releaseId }) => releaseId));
  const [only = null] = ids.size === 1 ? ids : [];
  return only;
};

/**
 * Whether client operation `started.operationId` is at change
 * `started.change`: the condition a record made alongside a start
 * (`startClientRelease`) lands on, so it lands only with that start.
 */
export const startedAs = (started: {
  operationId: string;
  change: number;
}): SQL =>
  sql`EXISTS (SELECT 1 FROM ${clientProvisions} WHERE ${clientProvisions.id} = ${started.operationId} AND ${clientProvisions.change} = ${started.change})`;

/**
 * `operation`, not done, resumed by runner `held`, the one that holds its
 * client: running from `now`, so how long it goes without a step recorded
 * is this run's (src/hosting/reconcile.ts), and what it records is its
 * own, its last error gone. Never over a newer runner's: only while this
 * one holds the client. One this runner runs already, or done, is left.
 */
const resumedBy = async (
  db: AdminDatabase,
  actor: Actor,
  held: HeldClient,
  operation: Operation,
  now: Date
): Promise<void> => {
  if (operation.runId === held.runId || operation.status === "done") {
    return;
  }
  await db
    .update(clientProvisions)
    .set({
      status: "running",
      error: null,
      errorDetail: null,
      runId: held.runId,
      startedBy: actorName(actor),
      updatedAt: now,
    })
    .where(and(eq(clientProvisions.id, operation.id), stillHolds(held)));
};

/**
 * Takes active client `held.clientId`'s one operation to release
 * `releaseId`, as `actor`, and returns its id (spec 40.3): a later
 * release, or with `rollback` the one it ran before (spec 40.4). Every
 * step of the operation then runs again for that release, onto the same
 * stable scripts and the client's own resources, each finding what an
 * earlier run did: an interrupted release is resumed by starting it
 * again.
 *
 * Only by the runner holding the client (`held`), which a start claims
 * first (src/hosting/workflow.ts): every write is conditional on that
 * claim in the same statement, so a start that lost the client changes
 * nothing, and the operation is never changed under the runner that
 * runs it. Holding the client, an operation left `running` by a runner
 * that ended is the holder's to resume or take elsewhere.
 *
 * What it goes back to is observed, never inferred from how the last run
 * ended: a new release records the release every Worker was seen running
 * as the one before it (`observedRelease`), and every target is checked
 * against the Durable Object migrations each script was seen at
 * (`assertCanGo`), before anything is uploaded.
 *
 * Refused for a client that isn't active, or provisioning again after it
 * was live (`hasBeenLive`: taken back), (`client_not_active`), for a
 * rollback with nothing before (`nothing_to_roll_back`), when the release
 * it runs isn't imported (`release_not_imported`), past a migration a
 * script ran (`rollback_past_migration`, `release_behind_migration`), to
 * one that lacks a migration of a database the client's release changed
 * (`rollback_past_database`, `release_behind_database`), to
 * one that can't read the chats the client stores
 * (`rollback_past_chat_storage`, `release_behind_chat_storage`), to one
 * whose core can't parse the config it would be sent
 * (`release_older_than_config`), and when
 * the claim or the operation changed as it started
 * (`operation_running`). `cause` goes in the audit event, as when a
 * failed rollout restores the release before (src/rollout/org-rollout.ts).
 */
export const startClientRelease = async (
  db: AdminDatabase,
  store: ManifestStore,
  actor: Actor,
  held: HeldClient,
  {
    releaseId,
    rollback,
    again,
    what,
    cause,
    alongside,
  }: {
    releaseId?: string;
    rollback?: boolean;
    again?: boolean;
    /** What a run again takes live: its settings unless said. */
    what?: ChangeKind;
    cause?: string;
    /**
     * What the starter records of the change in the same batch as its
     * start, given the operation and the change it starts: never a start
     * without its record, nor a record without its start, so the caller
     * conditions each on the start having landed. Not run when the change
     * started already (`hasAlready`).
     */
    alongside?: (started: {
      operationId: string;
      change: number;
    }) => BatchItem<"sqlite">[];
  }
): Promise<{ operationId: string; releaseId: string; change: number }> => {
  const { clientId } = held;
  const [client, operation] = await Promise.all([
    db
      .select({ status: clients.status })
      .from(clients)
      .where(eq(clients.id, clientId))
      .get(),
    provisionOf(db, clientId),
  ]);
  if (!releasable(client?.status, operation)) {
    throw new ProvisionOperationError(
      "client_not_active",
      `${clientId} isn't active`
    );
  }
  if (operation === undefined) {
    throw new ProvisionOperationError(
      "client_not_active",
      `${clientId} has no operation: it wasn't provisioned as a placement`
    );
  }
  if (
    !(await holdsClient(
      db,
      clientId,
      held.runId,
      held.attempt,
      held.attemptKey
    ))
  ) {
    throw new ProvisionOperationError(
      "operation_running",
      `${held.runId} doesn't hold ${clientId}`
    );
  }
  const target =
    releaseId ??
    (rollback === true ? operation.previousReleaseId : null) ??
    (again === true ? operation.releaseId : null);
  if (target === null) {
    throw new ProvisionOperationError(
      "nothing_to_roll_back",
      `${clientId} has no release before ${operation.releaseId}`
    );
  }
  if (hasAlready(operation, target, { rollback, again })) {
    await resumedBy(db, actor, held, operation, new Date());
    return {
      operationId: operation.id,
      releaseId: target,
      change: operation.change,
    };
  }
  await assertCanGo(db, store, operation, target, rollback === true);
  // Run again, it goes on from what it went on from; a new release, from
  // what every Worker was seen running, or, split between releases (a
  // change that stopped part way), the last whole release carried forward,
  // so a client never loses its way back. A client split mid-rollback
  // carries R, the release it was being rolled away from: the last it ran
  // whole, so going back from there takes it to R, not further.
  const before =
    (await observedRelease(db, clientId)) ?? operation.previousReleaseId;
  let previousReleaseId = before === target ? null : before;
  if (target === operation.releaseId) {
    ({ previousReleaseId } = operation);
  }
  const now = new Date();
  // Conditional on the claim, and the operation as read: a start that lost
  // either starts nothing.
  const started = await actIfChanged(
    db,
    actor,
    db
      .update(clientProvisions)
      .set({
        releaseId: target,
        previousReleaseId,
        status: "running",
        step: null,
        error: null,
        errorDetail: null,
        // The run it's started for, from the start: a run whose every
        // attempt is lost before its first step is still its own
        // (`lostAttemptOf`).
        runId: held.runId,
        // A change of its own, counted.
        change: operation.change + 1,
        // A run again of what runs is never a release, whatever the
        // operation last went to (a failed release of another).
        what: again === true ? (what ?? "settings") : "release",
        startedBy: actorName(actor),
        createdAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(clientProvisions.id, operation.id),
          eq(clientProvisions.status, operation.status),
          eq(clientProvisions.releaseId, operation.releaseId),
          eq(clientProvisions.change, operation.change),
          stillHolds(held)
        )
      ),
    {
      action: releaseAction({ rollback, again }),
      clientId,
      target,
      detail: {
        operation: operation.id,
        from: operation.releaseId,
        ...(cause === undefined ? {} : { cause }),
      },
    },
    alongside?.({ operationId: operation.id, change: operation.change + 1 }) ??
      []
  );
  if (!started) {
    throw new ProvisionOperationError(
      "operation_running",
      `${clientId}'s operation or its claim changed as the release started`
    );
  }
  return {
    operationId: operation.id,
    releaseId: target,
    change: operation.change + 1,
  };
};

/**
 * Records the operation that provisions client `held.clientId` with
 * release `releaseId`, as `actor`, and returns its id: the one it has
 * already when it has one, so starting again resumes it (spec 40.1).
 * Only to a release an operation may go to (`targetManifest`), checked
 * before anything is recorded: a refusal leaves no operation on a
 * release no run could start, nor its last one resumed onto it. One
 * of another release is switched to `releaseId` while nothing of the
 * client is live (`switchProvisionRelease`), so a client started on a
 * release that can't finish takes a fixed one, and one whose channel was
 * set back follows it; a live client's is refused
 * (`operation_release_changed`). Only while runner `held` holds the
 * client, in the same statement: a start that lost the client writes
 * nothing. A client that has been live (`hasBeenLive`) goes to the
 * release as a live one does (`startClientRelease`).
 */
export const startClientProvision = async (
  db: AdminDatabase,
  store: ManifestStore,
  actor: Actor,
  held: HeldClient,
  releaseId: string
): Promise<string> => {
  const { clientId } = held;
  await targetManifest(db, store, releaseId);
  const now = new Date();
  const id = crypto.randomUUID();
  await actIfChanged(
    db,
    actor,
    db
      .insert(clientProvisions)
      .select(
        sql`SELECT ${id}, ${clientId}, ${releaseId}, NULL, 'running', NULL, NULL, NULL, NULL, ${held.runId}, NULL, 1, 'release', ${actorName(actor)}, ${now.getTime()}, ${now.getTime()} WHERE ${stillHolds(held)}`
      )
      .onConflictDoNothing(),
    {
      action: "provision.start",
      clientId,
      target: releaseId,
      detail: { operation: id },
    }
  );
  const operation = await provisionOf(db, clientId);
  if (operation === undefined) {
    throw new Error(`${clientId} has no operation after starting one`);
  }
  // One that has been live, taken back from offboarded, keeps what it
  // stored: it goes to the release as a live client does, its databases
  // snapshotted before they're migrated, and resumes as one does.
  if (hasBeenLive(operation)) {
    const client = await db
      .select({ status: clients.status })
      .from(clients)
      .where(eq(clients.id, clientId))
      .get();
    // Never what a live client runs: provisioning is for one not live.
    if (client?.status !== "provisioning") {
      throw new ProvisionOperationError(
        "operation_release_changed",
        `${clientId} is ${client?.status ?? "unknown"}: provisioning never changes what it runs`
      );
    }
    const started = await startClientRelease(db, store, actor, held, {
      releaseId,
      again: releaseId === operation.releaseId,
    });
    // Its change already started, as one that stopped part way: resumed.
    if (started.change === operation.change) {
      await resumedBy(db, actor, held, operation, now);
    }
    return started.operationId;
  }
  await (operation.releaseId === releaseId
    ? resumedBy(db, actor, held, operation, now)
    : switchProvisionRelease(db, store, actor, held, operation, releaseId));
  return operation.id;
};

/** What a run of the operation works on, loaded once. */
interface Loaded {
  operation: Operation;
  held: HeldClient;
  manifest: ReleaseManifest;
  placement: ClientPlacement;
  destination: Awaited<ReturnType<typeof destinationOf>>;
  accountId: string;
  /** Its Workers for Platforms dispatch namespace. */
  namespace: string;
  client: {
    /** The name staff gave it. */
    name: string;
    generation: number;
    rotationLiveAt: Date | null;
    signIn: string | null;
    /** The onboarding its company starts with, by name; null for all of it. */
    startingFlow: string | null;
    /** When it was added, where it starts closed; null where it starts open. */
    closedFrom: Date | null;
    /**
     * Its address was never published: where it starts closed, core has
     * to say it does before it is (`probe`).
     */
    unpublished: boolean;
    teamsBot: string | null;
    /** Where its data is kept: what its Durable Objects are made in. */
    jurisdiction: "eu" | "none";
  };
  /**
   * When `client` and the settings were about to be read: what core runs
   * once this run's upload of it is observed, as `configuredAt` records it.
   */
  readAt: Date;
  /**
   * The clients' namespace of the admin's own stage (`router.namespace`):
   * the only one it places a client in on Workers for Platforms.
   */
  ownNamespace: string;
}

/** The operation's progress, read afresh. */
const progressNow = async (
  db: AdminDatabase,
  id: string
): Promise<Progress> => {
  const row = await db
    .select({ progress: clientProvisions.progress })
    .from(clientProvisions)
    .where(eq(clientProvisions.id, id))
    .get();
  return progressSchema.parse(JSON.parse(row?.progress ?? "{}"));
};

/**
 * Records `step` finished, with `progress` when given and what it did,
 * audited, while `held` holds the client; `runner_replaced` otherwise.
 */
const recordStep = async (
  db: AdminDatabase,
  loaded: Loaded,
  step: ProvisionStep,
  detail: Record<string, number | string> = {},
  progress?: Progress
): Promise<void> => {
  const { operation, held } = loaded;
  const recorded = await actIfChanged(
    db,
    "system",
    db
      .update(clientProvisions)
      .set({
        step,
        status: "running",
        error: null,
        errorDetail: null,
        runId: held.runId,
        updatedAt: new Date(),
        ...(progress === undefined
          ? {}
          : { progress: JSON.stringify(progress) }),
      })
      .where(and(eq(clientProvisions.id, operation.id), stillHolds(held))),
    {
      action: `provision.${step}`,
      clientId: held.clientId,
      target: operation.releaseId,
      detail: { operation: operation.id, run: held.runId, ...detail },
    }
  );
  if (!recorded) {
    await assertHolds(db, held);
    throw new Error(`Operation ${operation.id} is gone`);
  }
};

/**
 * Records progress `progress` alone, while `held` holds the client:
 * what an upload or a delivery observed, before its step finishes.
 */
const recordProgress = async (
  db: AdminDatabase,
  { operation, held }: Loaded,
  progress: Progress
): Promise<void> => {
  const recorded = await actIfChanged(
    db,
    "system",
    db
      .update(clientProvisions)
      .set({ progress: JSON.stringify(progress), updatedAt: new Date() })
      .where(and(eq(clientProvisions.id, operation.id), stillHolds(held))),
    {
      action: "provision.progress",
      clientId: held.clientId,
      target: operation.releaseId,
      detail: { operation: operation.id, run: held.runId },
    }
  );
  if (!recorded) {
    await assertHolds(db, held);
  }
};

/** `notes` without the apps `dropped` names. */
const withoutApps = <T>(
  notes: Readonly<Record<string, T>>,
  dropped: readonly string[]
): Record<string, T> =>
  Object.fromEntries(
    Object.entries(notes).filter(([app]) => !dropped.includes(app))
  );

/** The version recorded live for `app` of the client `loaded` holds; null when none. */
const recordedVersionOf = async (
  db: AdminDatabase,
  loaded: Loaded,
  app: App
): Promise<string | null> => {
  const row = await db
    .select({ versionId: clientWorkers.versionId })
    .from(clientWorkers)
    .where(
      and(
        eq(clientWorkers.clientId, loaded.held.clientId),
        eq(clientWorkers.worker, app)
      )
    )
    .get();
  return row?.versionId ?? null;
};

/**
 * Notes on `progress` the version recorded live for `app` in a namespace
 * as this run reaches its upload step (`recordedBefore`), and records it:
 * the step clears the record whether or not it uploads, so a later run's
 * upload still finds what it supersedes.
 */
const noteRecordedBefore = async (
  db: AdminDatabase,
  loaded: Loaded,
  progress: Progress,
  app: App
): Promise<void> => {
  const versionId = await recordedVersionOf(db, loaded, app);
  if (versionId === null || progress.recordedBefore[app] === versionId) {
    return;
  }
  progress.recordedBefore = { ...progress.recordedBefore, [app]: versionId };
  await recordProgress(db, loaded, progress);
};

/**
 * Notes on `progress` the version recorded live for `app`, before this run
 * changes a script in a namespace (`superseded`), and records it: the one
 * recorded now, or, cleared by this run's upload step, the one recorded
 * before it (`recordedBefore`). Kept as noted when neither is: an earlier
 * run already changed it, and the record went with that change.
 */
const noteSuperseded = async (
  db: AdminDatabase,
  loaded: Loaded,
  progress: Progress,
  app: App
): Promise<void> => {
  const versionId =
    (await recordedVersionOf(db, loaded, app)) ??
    progress.recordedBefore[app] ??
    null;
  if (versionId === null || progress.superseded[app] === versionId) {
    return;
  }
  progress.superseded = { ...progress.superseded, [app]: versionId };
  await recordProgress(db, loaded, progress);
};

/**
 * How long after it was sent a call that changes a client's Workers is
 * taken to have landed or gone with the run that sent it. An upload
 * answers in seconds; a run whose isolate died holds no request open, and
 * its mark stays behind until then (`othersSettled`).
 *
 * What's left: Cloudflare may still apply a call whose sender died, or one
 * still unanswered past this bound, after a rollback that waited it out
 * has made its own. Nothing here can see that call land; the client would
 * then run the deploy's Worker while the deployer records the rollback's,
 * until drift (src/rollout/drift.ts) shows it and the next run replaces it.
 */
const sendSettleMs = 5 * 60_000;

/**
 * How long a call that changes a client's Workers may wait for its answer
 * before it's aborted: well inside `sendSettleMs`, so no run's call is
 * still open, waited for, when a runner that took the client over goes on.
 */
const defaultSendTimeoutMs = 150_000;

/**
 * How long a Worker's static files may take to upload, all of them,
 * before they're aborted (`assets_upload_timed_out`): each is read from R2
 * as it goes out, so thousands take minutes (a release's 3,856 new files
 * outlasted 150 s on staging, 29 November 2026). Inside `install`'s 10
 * minutes (src/rollout/org-rollout.ts), whose timeout ends an attempt in
 * the run's journal but cancels nothing it still has on its way.
 */
const defaultAssetsTimeoutMs = 8 * 60_000;

/**
 * One sender's mark: the change it sent for, and when (ms). A null change
 * stands for marks that couldn't be read (`sendMarksOf`), and holds every
 * change.
 */
const sendMarkSchema = z.object({
  change: z.int().nullable(),
  at: z.number(),
  /** The script it changes. */
  script: z.string().optional(),
  /**
   * The fingerprint of the upload it sent (`uploadFingerprint`): one with
   * the same is the same call, landing late or not.
   */
  fingerprint: z.string().optional(),
});

/** An upload as its mark names it: its script, and its fingerprint. */
interface MarkedUpload {
  script: string;
  fingerprint: string;
}

/** The marks on an operation (`clientProvisions.sending`), by sender. */
const sendMarksSchema = z.record(z.string(), sendMarkSchema);

/**
 * The marks in `stored`, last written at `updatedAt`. What doesn't parse
 * counts as a call still on its way, for any change, until it ages out
 * from that write: never as none, which would let a rollback or a retry
 * send past a call it can't see.
 */
const sendMarksOf = (
  stored: string | null,
  updatedAt: Date
): z.infer<typeof sendMarksSchema> => {
  if (stored === null) {
    return {};
  }
  const unreadable = { unreadable: { change: null, at: updatedAt.getTime() } };
  try {
    const parsed = sendMarksSchema.safeParse(JSON.parse(stored));
    return parsed.success ? parsed.data : unreadable;
  } catch {
    return unreadable;
  }
};

/**
 * Whether a call marked in `marks` by a sender other than `except`, for
 * change `change` or one before it, may still land: sent less than
 * `sendSettleMs` ago. With `sameUpload`, a mark of this change for that
 * upload's script with its fingerprint doesn't count, as it is the same
 * call, nor one of this change for another script, which it doesn't
 * change. An earlier change's counts too: a release or a
 * rollback that took the client over must not send before what the
 * change it replaced sent has landed, or that call would land after it
 * and undo it.
 */
const othersSending = (
  marks: z.infer<typeof sendMarksSchema>,
  change: number,
  except: string,
  now: number,
  sameUpload?: MarkedUpload
): boolean =>
  Object.entries(marks).some(
    ([sender, mark]) =>
      sender !== except &&
      (mark.change === null || mark.change <= change) &&
      now - mark.at < sendSettleMs &&
      !(
        sameUpload !== undefined &&
        mark.change === change &&
        mark.script !== undefined &&
        (mark.script !== sameUpload.script ||
          mark.fingerprint === sameUpload.fingerprint)
      )
  );

/** The marks on client `clientId`'s operation, as stored now. */
const sendMarks = async (db: AdminDatabase, clientId: string) => {
  const row = await db
    .select({
      sending: clientProvisions.sending,
      updatedAt: clientProvisions.updatedAt,
    })
    .from(clientProvisions)
    .where(eq(clientProvisions.clientId, clientId))
    .get();
  return row === undefined ? {} : sendMarksOf(row.sending, row.updatedAt);
};

/** Who marks a call `held` sends: its attempt at its step, or the runner. */
const senderOf = (held: HeldClient): string =>
  `${held.attemptKey ?? held.runId}#${String(held.attempt ?? 0)}`;

/**
 * `sender`'s path in an operation's marks, as SQLite's JSON functions take
 * it. Stripping quotes changes no key in practice: a sender is
 * `${attemptKey ?? runId}#${attempt}`, and neither Workerflow's
 * idempotency keys nor the deployer's run ids (UUIDs, `apply-…`,
 * `rollback-…`, `<client>-p…`) hold a double quote. It only keeps the
 * path's syntax whole.
 */
const markPath = (sender: string): string =>
  `$."${sender.replaceAll('"', "")}"`;

/**
 * Waits until no other sender (an attempt that timed out and went on, or
 * a run of an earlier change) has a call to client `loaded.held.clientId`'s
 * Workers on its way for this change or one before it: each mark cleared,
 * or aged out under `sendSettleMs`. A step
 * waits here before it reads what its call is built from, so a call that
 * lands meanwhile is read, never sent over (`upload`), and again right
 * before it sends (`sendHolding`).
 */
const othersSettled = async (
  context: ProvisionContext,
  { operation, held }: Pick<Loaded, "operation" | "held">,
  sameUpload?: MarkedUpload
): Promise<void> => {
  const sender = senderOf(held);
  const delayMs = context.observe?.retryDelayMs ?? defaultObserveDelayMs;
  // oxlint-disable no-await-in-loop -- reads in turn, waiting between
  while (
    othersSending(
      await sendMarks(context.db, held.clientId),
      operation.change,
      sender,
      Date.now(),
      sameUpload
    )
  ) {
    await scheduler.wait(delayMs);
  }
  // oxlint-enable no-await-in-loop
};

/**
 * Waits until no call any runner sent to client `clientId`'s Workers may
 * still land: every mark on its operation (`clientProvisions.sending`)
 * cleared, or aged out under `sendSettleMs`, whatever change it's for.
 * What stopping the client (src/hosting/offboarding.ts) waits for, holding
 * the client, so an upload a timed-out attempt still had on its way lands
 * before the stop, never after it. Holding it, no runner sends anew: each
 * marks its call conditional on its claim (`sendHolding`).
 */
export const sendsSettled = async (
  db: AdminDatabase,
  clientId: string,
  delayMs = defaultObserveDelayMs
): Promise<void> => {
  // oxlint-disable no-await-in-loop -- reads in turn, waiting between
  while (
    othersSending(
      await sendMarks(db, clientId),
      Number.MAX_SAFE_INTEGER,
      "",
      Date.now()
    )
  ) {
    await scheduler.wait(delayMs);
  }
  // oxlint-enable no-await-in-loop
};

/**
 * Sends `send`, a call that changes client `loaded.held.clientId`'s
 * Workers, while `loaded.held` holds the client, marked on its operation
 * under its own sender (`clientProvisions.sending`: this attempt at its
 * step) from before it's sent until Cloudflare answers it. `send` is given
 * the signal that aborts it after `sendTimeoutMs`.
 *
 * A call already sent can't be stopped, only waited for, so it lands
 * before anything sent after it:
 * - a release or a rollback that took the client waits, before it sends,
 *   for every mark of the changes before it (`othersSettled`);
 * - a retry of a step waits, before it sends, for any call another
 *   attempt (one that timed out and went on, or died) still has on its
 *   way, but the very upload it makes itself, once its script is at the
 *   release's last migration (`upload`). Each mark names its upload's
 *   script and fingerprint for this.
 *
 * Marked in the same statement that checks the claim, so a call is sent
 * only marked; cleared by the sender alone, and by the change, not the
 * claim, so a call answered after its runner lost the client still clears
 * its own mark, never another's. A call with no answer (aborted, or the
 * connection lost) may still land, so its mark stays until it ages out.
 *
 * A removal of a Worker's stray secrets (`removal`, `removeStrays`) is
 * marked under a key of its own for that Worker: an attempt goes on past
 * one with no answer, and its next upload, another Worker's, must not
 * take that mark's place. A later upload of that Worker that gives a
 * secret back (another fingerprint) waits for it, so the removal can't
 * land after it and take the secret away.
 */
const sendHolding = async (
  context: ProvisionContext,
  { operation, held }: Loaded,
  send: (signal: AbortSignal) => Promise<void>,
  {
    upload,
    same,
    removal = false,
  }: { upload: MarkedUpload; same: boolean; removal?: boolean }
): Promise<void> => {
  const { db } = context;
  const sender = removal
    ? `${senderOf(held)}:removal:${upload.script}`
    : senderOf(held);
  await othersSettled(context, { operation, held }, same ? upload : undefined);
  const marked = await db
    .update(clientProvisions)
    .set({
      sending: sql`json_set(coalesce(${clientProvisions.sending}, '{}'), ${markPath(sender)}, json(${JSON.stringify({ change: operation.change, at: Date.now(), ...upload })}))`,
    })
    .where(and(eq(clientProvisions.id, operation.id), stillHolds(held)))
    .returning({ id: clientProvisions.id });
  if (marked.length === 0) {
    throw new ProvisionOperationError(
      "runner_replaced",
      `${held.runId} no longer holds ${held.clientId}`
    );
  }
  const clear = async (): Promise<void> => {
    await db
      .update(clientProvisions)
      .set({
        sending: sql`json_remove(${clientProvisions.sending}, ${markPath(sender)})`,
      })
      .where(
        and(
          eq(clientProvisions.id, operation.id),
          eq(clientProvisions.change, operation.change)
        )
      );
  };
  try {
    await send(
      AbortSignal.timeout(context.sendTimeoutMs ?? defaultSendTimeoutMs)
    );
  } catch (error) {
    // Answered, refused or not: it won't land later.
    if (error instanceof CloudflareApiError && error.status > 0) {
      await clear();
    }
    throw error;
  }
  await clear();
};

/** The release's Worker `app`. */
const workerOf = (manifest: ReleaseManifest, app: App): WorkerEntry => {
  const worker = manifest.workers[app];
  if (worker === undefined) {
    throw new ProvisionOperationError(
      "unknown_worker",
      `The release has no ${app} Worker`
    );
  }
  return worker;
};

/** The release's Workers in the order they go live: connect, then core. */
const appsOf = (manifest: ReleaseManifest): App[] =>
  deployOrder(manifest.workers).map((app) => {
    const parsed = appSchema.safeParse(app);
    if (!parsed.success) {
      throw new ProvisionOperationError(
        "unknown_worker",
        `The admin doesn't provision the Worker ${app}`
      );
    }
    return parsed.data;
  });

/** Where Worker `app`'s script is in the client's destination. */
const targetOf = (
  loaded: Loaded,
  inventory: readonly ClientResource[],
  app: App
): ScriptTarget => {
  const worker = workerOf(loaded.manifest, app);
  return {
    accountId: loaded.accountId,
    scriptName: renderClientWorker(
      worker,
      loaded.placement,
      inventory,
      renderOptionsOf(loaded)
    ).scriptName,
    namespace: loaded.namespace,
  };
};

/**
 * Throws unless the destination can run `worker` as the release declares
 * it: in a Workers for Platforms namespace only documented bindings and
 * no cron triggers.
 */
const assertRunnable = (loaded: Loaded, worker: WorkerEntry): void => {
  // The admin's own stage's namespace alone: a staging admin never places
  // a client among production's, nor production's among staging's, with
  // the deployer token they'd share (@grasp-os/shared/names).
  if (loaded.namespace !== loaded.ownNamespace) {
    throw new ProvisionOperationError(
      "destination_other_stage",
      `${loaded.destination.id}'s namespace ${loaded.namespace} isn't the deployer's own, ${loaded.ownNamespace}`
    );
  }
  const unqualified = worker.bindings.find(
    ({ type }) => !wfpBindings.has(type)
  );
  if (unqualified !== undefined) {
    throw new ProvisionOperationError(
      "wfp_binding_unqualified",
      `${worker.name}'s ${unqualified.name} is a ${unqualified.type} binding, which Workers for Platforms doesn't document for user Workers`
    );
  }
  if (worker.crons.length > 0) {
    throw new ProvisionOperationError(
      "wfp_schedule_unqualified",
      `${worker.name} has cron triggers, which Workers for Platforms doesn't document for user Workers`
    );
  }
};

/**
 * Core's vars: its derived sign-in and runtime profile, the platform's AI
 * settings, checked against the AI provider keys connect gets, and the
 * change core records.
 */
const coreVarsOf = (
  context: ProvisionContext,
  loaded: Loaded
): Record<string, unknown> => {
  const derived = derivedCoreConfig({
    clientId: loaded.held.clientId,
    name: loaded.client.name,
    stage: ownStageOf(loaded),
    signIn: loaded.client.signIn,
    startingFlow: loaded.client.startingFlow,
    closedFrom: loaded.client.closedFrom,
    domain: context.router.domain,
    ...(context.router.oauthRelay === undefined
      ? {}
      : { oauthRelay: context.router.oauthRelay }),
  });
  return configuredCoreVars(loaded.held.clientId, derived, {
    by: loaded.operation.startedBy,
    // What started it: a release, or new settings or secrets on the
    // release it runs, as its core records it in its Activity.
    what: loaded.operation.what ?? "release",
    release: loaded.operation.releaseId,
    // When the operation started: the same however often it's resumed.
    at: loaded.operation.createdAt.toISOString(),
  });
};

/** Only an unrestricted client may use standard processing. */
const webSearchVars = (secrets: DeploySecrets, jurisdiction: "eu" | "none") => {
  if (
    secrets.shared.connect?.LINKUP_API_KEY === undefined ||
    (jurisdiction !== "none" && secrets.linkupEuZdrApproved !== true)
  ) {
    return {};
  }
  return {
    LINKUP_PROCESSING_POLICY:
      jurisdiction === "none" ? "standard" : "eu-zdr-approved",
    // $2 per organization per UTC day, metered by Connect.
    WEB_SEARCH_DAILY_MILLIDOLLARS: "2000",
  };
};

/**
 * The vars Worker `app` runs with: core's (`coreVarsOf`, read once and
 * passed as `core`), connect's runtime profile, which it runs client
 * connectors only under, the client's Teams bot on connect and core, as
 * a deploy gives them (src/clients/teams-bot.ts), and, on staging set up
 * for it, the providers whose platform features go to their usual host
 * (`ProvisionContext.usualHosts`). Every deploy uploads both Workers with
 * these, so a client's connect has them from its next release on.
 */
const varsOf = (
  context: ProvisionContext,
  loaded: Loaded,
  app: App,
  core: Readonly<Record<string, unknown>>
): Record<string, unknown> => ({
  ...(app === "core"
    ? core
    : {
        RUNTIME_PROFILE: clientRuntimeProfile,
        ...webSearchVars(context.secrets, loaded.client.jurisdiction),
      }),
  // On both Workers alike: core routes a platform feature by it and
  // connect pins the request to the same host.
  ...(context.usualHosts === undefined
    ? {}
    : { PLATFORM_AI_USUAL_HOSTS: context.usualHosts }),
  ...teamsBotVars(app, teamsBotOf(loaded.client.teamsBot)),
});

/** The secrets Worker `app` runs with: the client's derived and sealed ones, and the shared ones it needs. */
const secretsOf = async (context: ProvisionContext, loaded: Loaded, app: App) =>
  await workerSecrets(
    app,
    workerOf(loaded.manifest, app),
    context.secrets,
    {
      id: loaded.held.clientId,
      generation: loaded.client.generation,
      rotationLiveAt: loaded.client.rotationLiveAt,
    },
    context.now?.() ?? new Date(),
    await sealedWorkerSecrets(
      context.db,
      context.secrets.clientKey,
      loaded.held.clientId,
      app
    )
  );

/**
 * Loads client `held.clientId`'s `operation` to run. Refused unless the
 * client is recorded, placed in a Cloudflare destination and its release
 * imported.
 */
const load = async (
  db: AdminDatabase,
  store: ManifestStore,
  held: HeldClient,
  operation: Operation
): Promise<Omit<Loaded, "ownNamespace">> => {
  // Before any setting is read, so one changed while this run goes on
  // reads as changed after it (`configuredAt`).
  const readAt = new Date();
  const row = await db
    .select({
      status: clients.status,
      name: clients.name,
      generation: clients.generation,
      rotationLiveAt: clients.rotationLiveAt,
      signIn: clients.signIn,
      startingFlow: clients.startingFlow,
      closedFrom: clients.closedFrom,
      teamsBot: clients.teamsBot,
      jurisdiction: clients.jurisdiction,
    })
    .from(clients)
    .where(eq(clients.id, held.clientId))
    .get();
  if (row === undefined) {
    throw new ProvisionOperationError(
      "client_unknown",
      `No client ${held.clientId}`
    );
  }
  // An offboarded client is served no more: no attempt runs for it, so
  // none puts its hostname back (src/hosting/offboarding.ts).
  const { status, ...settings } = row;
  // One that has never been live has served nobody: nothing of it to keep
  // (`hasBeenLive`), whatever its status.
  const client = { ...settings, unpublished: !hasBeenLive(operation) };
  if (status === "offboarded") {
    throw new ProvisionOperationError(
      "client_not_active",
      `${held.clientId} is offboarded`
    );
  }
  // Every phase of every operation, however it started (a client's first
  // provisioning too): never a config its core can't parse.
  const manifest = await targetManifest(db, store, operation.releaseId);
  const placement = await placementOf(db, held.clientId);
  if (placement === undefined) {
    throw new InventoryError("not_placed", `${held.clientId} isn't placed`);
  }
  const destination = await destinationOf(db, placement.destinationId);
  if (destination.accountId === null || destination.namespace === null) {
    throw new InventoryError(
      "destination_unsupported",
      `${destination.id} has no Cloudflare account and namespace recorded`
    );
  }
  return {
    operation,
    held,
    manifest,
    placement,
    destination,
    accountId: destination.accountId,
    namespace: destination.namespace,
    client,
    readAt,
  };
};

/**
 * Throws unless the destination can run each of the release's Workers,
 * and its vars and secrets, as `loaded` read them, can be bound: what
 * step 1 checks, and the upload phase again, as it reads the settings
 * afresh.
 */
const checkWorkers = async (
  context: ProvisionContext,
  loaded: Loaded
): Promise<void> => {
  const vars = coreVarsOf(context, loaded);
  for (const app of appsOf(loaded.manifest)) {
    const worker = workerOf(loaded.manifest, app);
    assertRunnable(loaded, worker);
    // oxlint-disable-next-line no-await-in-loop -- two Workers
    const secrets = await secretsOf(context, loaded, app);
    checkBindingNames(worker, varsOf(context, loaded, app, vars), secrets);
  }
};

/**
 * Step 1: everything checked before the client's destination is changed,
 * then its resources allocated in its inventory.
 */
const validate = async (
  context: ProvisionContext,
  loaded: Loaded
): Promise<void> => {
  const { db } = context;
  const { manifest, held } = loaded;
  const order = appsOf(manifest);
  await checkWorkers(context, loaded);
  await assertHolds(db, held);
  await allocateClientResources(db, "system", {
    clientId: held.clientId,
    manifest,
    operationId: loaded.operation.id,
  });
  await recordStep(db, loaded, "validated", { workers: order.length });
};

/**
 * The ids of the databases the release names, by its names, each checked
 * against what the provider reports under its recorded name first: an id
 * that isn't the client's own database (recorded wrongly, or since
 * replaced) or one gone from the account stops the operation before
 * anything binds or migrates it. A database the inventory still holds
 * that the release doesn't name is neither bound nor migrated by it, so
 * it isn't looked up: once no release names it, a person may delete it.
 */
const observedDatabases = async (
  context: ProvisionContext,
  loaded: Loaded,
  inventory: readonly ClientResource[]
): Promise<Map<string, string>> => {
  const named = new Set(resourceRoles(loaded.manifest).map(({ role }) => role));
  const databases = new Map<string, string>();
  for (const row of inventory) {
    if (
      row.kind !== "d1_database" ||
      row.lifecycle !== "allocated" ||
      !named.has(row.role)
    ) {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- a few databases
    const found = await findD1Database(
      context.api,
      loaded.accountId,
      row.physicalName
    );
    // Never made again: a new database would be empty.
    if (found === undefined) {
      throw new InventoryError(
        "foreign_resource",
        `${loaded.held.clientId}'s ${row.role}, ${row.physicalName}, is missing from its account`
      );
    }
    if (row.providerId === null || found.uuid !== row.providerId) {
      throw new InventoryError(
        "foreign_resource",
        `${loaded.held.clientId}'s ${row.role}: ${row.physicalName} is another database than the one recorded`
      );
    }
    databases.set(row.role.slice("d1:".length), row.providerId);
  }
  return databases;
};

/**
 * Step 3: a restore point of each database the release migrates and that
 * lacks one of its migrations, before any migration runs: its D1 Time
 * Travel bookmark now (src/cloudflare/d1-bookmark.ts), kept in `progress`
 * by database (`bookmarks`) with the change and release it was taken
 * before. One kept for this change already stands: a retry after a
 * migration partly ran keeps the one from before it; a take-back is a
 * change of its own (src/hosting/offboarding.ts), so it takes its own. A
 * client that has never been live (`hasBeenLive`), and a database with no
 * migration recorded yet, have nothing to keep: neither has served
 * anyone. Cloudflare giving
 * none stops the step (`snapshot_unavailable`), and so the migrations
 * after it. It is for a person to restore data with, never the admin:
 * migrations are never undone.
 */
const snapshot = async (
  context: ProvisionContext,
  loaded: Loaded,
  inventory: readonly ClientResource[]
): Promise<void> => {
  const { api, db } = context;
  const { operation } = loaded;
  // Never live, it has served nobody: nothing to keep.
  const databases = loaded.client.unpublished
    ? new Map<string, string>()
    : await observedDatabases(context, loaded, inventory);
  const progress = await progressNow(db, operation.id);
  for (const [name, files] of databaseMigrations(loaded.manifest)) {
    const id = databases.get(name);
    // None looked up, or one the inventory lacks, which the migration
    // step refuses.
    if (
      id === undefined ||
      progress.bookmarks[name]?.change === operation.change
    ) {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- a few databases
    const applied = await appliedMigrationNames(api, loaded.accountId, id);
    if (applied.size === 0 || files.every((file) => applied.has(file.name))) {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- a few databases
    const bookmark = await d1Bookmark(api, loaded.accountId, id);
    if (bookmark === undefined) {
      throw new ProvisionOperationError(
        "snapshot_unavailable",
        `Cloudflare gave no Time Travel bookmark of ${loaded.held.clientId}'s ${name}`
      );
    }
    progress.bookmarks = {
      ...progress.bookmarks,
      [name]: {
        bookmark,
        change: operation.change,
        release: operation.releaseId,
        at: (context.now?.() ?? new Date()).toISOString(),
      },
    };
    // oxlint-disable-next-line no-await-in-loop -- kept before the next
    await recordProgress(db, loaded, progress);
  }
  // Every one kept for this change, an earlier attempt's too, and the
  // bookmarks themselves: the audit log outlives the progress.
  const kept = Object.entries(progress.bookmarks).filter(
    ([, point]) => point.change === operation.change
  );
  await recordStep(db, loaded, "snapshot", {
    bookmarks: kept.length,
    ...Object.fromEntries(
      kept.map(([name, { bookmark }]) => [`bookmark:${name}`, bookmark])
    ),
  });
};

/**
 * The later of Durable Object migrations `recorded` and `seen`, in the
 * order `history` runs them. Migrations only move forward, and a read may
 * be stale, so an observation never lowers what's recorded: one this
 * history doesn't know is kept as the later.
 */
const laterMigration = (
  recorded: string | null | undefined,
  seen: string | null,
  history: WorkerEntry["durableObjectMigrations"]
): string | null => {
  if (recorded === undefined || recorded === null) {
    return seen;
  }
  if (seen === null) {
    return recorded;
  }
  const at = (tag: string) => history.findIndex((step) => step.tag === tag);
  if (at(recorded) === -1) {
    return recorded;
  }
  return at(seen) === -1 || at(seen) > at(recorded) ? seen : recorded;
};

/**
 * Records Worker `app` observed at Durable Object migration `tag` before
 * its upload, in `progress` (which it updates): only moving what's
 * recorded forward (`laterMigration`), as a read may be stale. The
 * observation after a confirmed upload is what sets it as it is.
 */
const recordMigrated = async (
  db: AdminDatabase,
  loaded: Loaded,
  progress: Progress,
  app: App,
  tag: string | undefined,
  history: WorkerEntry["durableObjectMigrations"]
): Promise<void> => {
  const later = laterMigration(progress.migrated[app], tag ?? null, history);
  if (progress.migrated[app] === later) {
    return;
  }
  progress.migrated = { ...progress.migrated, [app]: later };
  await recordProgress(db, loaded, progress);
};

/**
 * Sends Worker `app`'s upload (`send`) with its migrations counted as run
 * from just before, and the upload on record as live (`uploads`, `live`,
 * `startupTimes`) cleared: an upload whose answer is lost may have run
 * them and replaced it, so what's recorded moves forward to the release's
 * last migration (`laterMigration`) and is trusted lower again only once
 * observed. An upload Cloudflare never took puts back what was recorded
 * before, as nothing of it ran: one that never went out whole (`send`
 * calls `sent` once it has: its files are read as it goes, and one that
 * can't be read stops it), or one the API refused outright
 * (`isRefusedOutright`). So it never blocks a rollback it couldn't have
 * made unsafe, and the upload on record goes on counting as live: a
 * Worker with none on record has an upload whose outcome no one saw
 * (`uploadsSeen`).
 */
const uploadCountedAsRun = async (
  db: AdminDatabase,
  loaded: Loaded,
  progress: Progress,
  {
    app,
    history,
  }: { app: App; history: WorkerEntry["durableObjectMigrations"] },
  send: (sent: () => void) => Promise<void>
): Promise<void> => {
  const { [app]: recorded, ...others } = progress.migrated;
  const live = {
    uploads: progress.uploads[app],
    live: progress.live[app],
    startupTimes: progress.startupTimes[app],
  };
  progress.migrated = {
    ...others,
    [app]: laterMigration(recorded, history.at(-1)?.tag ?? null, history),
  };
  progress.uploads = withoutApps(progress.uploads, [app]);
  progress.live = withoutApps(progress.live, [app]);
  progress.startupTimes = withoutApps(progress.startupTimes, [app]);
  await recordProgress(db, loaded, progress);
  let wentOut = false;
  try {
    await send(() => {
      wentOut = true;
    });
  } catch (error) {
    // Only Cloudflare's own refusal (`isRefusedOutright`): a 4xx with no
    // answer it wrote, or a timeout or rate limit a proxy may send after
    // passing the upload on, keeps the worst case.
    if (!wentOut || isRefusedOutright(error)) {
      progress.migrated =
        recorded === undefined ? others : { ...others, [app]: recorded };
      const putBack = <T>(
        map: Record<string, T>,
        value: T | undefined
      ): Record<string, T> =>
        value === undefined ? map : { ...map, [app]: value };
      progress.uploads = putBack(progress.uploads, live.uploads);
      progress.live = putBack(progress.live, live.live);
      progress.startupTimes = putBack(progress.startupTimes, live.startupTimes);
      await recordProgress(db, loaded, progress);
    }
    throw error;
  }
};

/**
 * What the release before `loaded.operation`'s names of model files, for
 * the sync to keep (`syncModelFiles`): none before a first release. One
 * of a retired format (`release_format_retired`) keeps nothing once the
 * client was seen running the operation's release whole (`runsWhole`):
 * nothing runs it, and nothing rolls back to it. Until then it may still
 * be live (a release under way, split, or checked by a deployer that
 * still read it), so nothing there is removed (`unread`). A changed one
 * is still refused.
 */
const previousModels = async (
  context: ProvisionContext,
  { operation, manifest, held }: Loaded
): Promise<ReleaseManifest | null | "unread"> => {
  const before = operation.previousReleaseId;
  if (before === null) {
    return null;
  }
  try {
    return await importedManifest(context.db, context.store, before);
  } catch (error) {
    if (!isRetiredFormat(error)) {
      throw error;
    }
    return (await runsWhole(context.db, held.clientId, manifest, operation))
      ? null
      : "unread";
  }
};

/**
 * Step 3's other half: the model files the release names, in the client's
 * models bucket before core goes live (src/deploy/model-files.ts), and
 * every other model file there removed unless the release running before
 * (what a failed rollout restores) names it.
 */
const syncClientModelFiles = async (
  context: ProvisionContext,
  loaded: Loaded,
  inventory: readonly ClientResource[]
): Promise<ModelFilesSynced> => {
  const { manifest, held } = loaded;
  const bucketName = modelsBucketOf(manifest);
  if (bucketName === undefined) {
    return { copied: 0, removed: 0 };
  }
  const row = inventory.find(
    (resource) =>
      resource.kind === "r2_bucket" &&
      resource.role === `r2:${bucketName}` &&
      resource.lifecycle === "allocated"
  );
  if (row === undefined) {
    throw new InventoryError(
      "resource_missing",
      `${held.clientId} has no ${bucketName} in its inventory`
    );
  }
  const previous = await previousModels(context, loaded);
  return await syncModelFiles(
    context,
    {
      accountId: loaded.accountId,
      name: row.physicalName,
      jurisdiction: row.jurisdiction,
    },
    { manifest, previous },
    async () => {
      await assertHolds(context.db, held);
    }
  );
};

/**
 * Step 4: the release's D1 migrations, on the client's own databases, its
 * release recorded as theirs first (`databasesAt`): a migration whose
 * answer is lost, or one of several that fails, may have run.
 */
const migrate = async (
  context: ProvisionContext,
  loaded: Loaded,
  inventory: readonly ClientResource[]
): Promise<void> => {
  const databases = await observedDatabases(context, loaded, inventory);
  await assertHolds(context.db, loaded.held);
  const progress = await progressNow(context.db, loaded.operation.id);
  if (progress.databasesAt !== loaded.operation.releaseId) {
    progress.databasesAt = loaded.operation.releaseId;
    await recordProgress(context.db, loaded, progress);
  }
  // Checked before each migration too: an attempt that timed out, and goes
  // on beside its retry (src/runners.ts, `takeAttempt`), applies nothing.
  const applied = await migrateDatabases(
    context.api,
    loaded.accountId,
    databases,
    loaded.manifest,
    context.store,
    async () => {
      await assertHolds(context.db, loaded.held);
    }
  );
  const models = await syncClientModelFiles(context, loaded, inventory);
  await recordStep(context.db, loaded, "migrations", {
    applied: [...applied.values()].reduce((sum, count) => sum + count, 0),
    modelFilesCopied: models.copied,
    modelFilesRemoved: models.removed,
  });
};

/**
 * Records each secret of `removed` as removed from `target`'s script,
 * read back gone after the upload that no longer gives it, by name only,
 * while `held` holds the client (`provision.secret_revoked`).
 */
const recordRevoked = async (
  db: AdminDatabase,
  { operation, held }: Loaded,
  target: ScriptTarget,
  removed: readonly string[]
): Promise<void> => {
  for (const name of removed) {
    // oxlint-disable-next-line no-await-in-loop -- a few at most
    const recorded = await actIfChanged(
      db,
      "system",
      db
        .update(clientProvisions)
        .set({ updatedAt: new Date() })
        .where(and(eq(clientProvisions.id, operation.id), stillHolds(held))),
      {
        action: "provision.secret_revoked",
        clientId: held.clientId,
        target: operation.releaseId,
        detail: {
          operation: operation.id,
          run: held.runId,
          script: target.scriptName,
          name,
        },
      }
    );
    if (!recorded) {
      // oxlint-disable-next-line no-await-in-loop -- stops at the first
      await assertHolds(db, held);
    }
  }
};

/**
 * Whether `present`, the names of a script's secrets, are exactly
 * `given`: every one given there, and nothing else. By name both ways,
 * never by count alone.
 */
const holdsExactly = (
  given: ReadonlySet<string>,
  present: ReadonlySet<string>
): boolean =>
  given.size === present.size && [...given].every((name) => present.has(name));

/**
 * Whether Worker `app`'s script, read as `state` (`digest`, `liveDigest`),
 * runs the upload `fingerprint` names already, for a change of kind
 * `what` that leaves such a Worker be: a release (a rollback too) and its
 * retries alone. A run of settings or secrets on the release it runs
 * (Apply settings now, a secrets rollout) uploads every Worker whole: it
 * is how staff repair a client, and what reads back of a script doesn't
 * show everything it runs (a secret's value set by hand). Otherwise: that
 * upload recorded live in `progress`, the script reading back as it did
 * after it, at the release's last Durable Object migration (`lastTag`),
 * and holding exactly the secrets `given` by name (`present`).
 */
const runsAlready = (
  progress: Progress,
  app: App,
  {
    what,
    fingerprint,
    state,
    digest,
    lastTag,
    secrets,
  }: {
    what: ChangeKind | null;
    fingerprint: string;
    state: TargetState;
    digest: string | undefined;
    lastTag: string | undefined;
    secrets: { given: ReadonlySet<string>; present: ReadonlySet<string> };
  }
): boolean =>
  (what ?? "release") === "release" &&
  progress.uploads[app] === fingerprint &&
  digest !== undefined &&
  progress.live[app] === digest &&
  state.exists &&
  state.migrationTag === lastTag &&
  holdsExactly(secrets.given, secrets.present);

/**
 * Records `revoked`, the secrets an observed upload of Worker `app`
 * dropped (`recordRevoked`), and clears them from `progress`'s
 * `revoking`, which the caller records.
 */
const recordDropped = async (
  db: AdminDatabase,
  loaded: Loaded,
  progress: Progress,
  {
    app,
    target,
    revoked,
    held = [],
  }: {
    app: App;
    target: ScriptTarget;
    revoked: readonly string[];
    /** Those still read back on the script: kept for the next run. */
    held?: readonly string[];
  }
): Promise<void> => {
  await recordRevoked(db, loaded, target, revoked);
  const { [app]: _recorded, ...revoking } = progress.revoking;
  progress.revoking =
    held.length === 0 ? revoking : { ...revoking, [app]: [...held] };
};

/**
 * Whether `state`, read after an upload to a script read as `before`, has
 * that upload live: the script at its release's last Durable Object
 * migration (`lastTag`), and modified since `before` was read.
 */
const isUploadLive = (
  state: TargetState,
  before: TargetState,
  lastTag: string | undefined
): boolean =>
  state.exists &&
  state.migrationTag === lastTag &&
  state.modifiedOn !== undefined &&
  state.modifiedOn !== before.modifiedOn;

/**
 * Removes from `target`'s script, just uploaded, every secret `given`
 * doesn't name, as an upload leaves each one the version before held on
 * the script: all in one call, one version more, and only when there is
 * one (`removeTargetSecrets`), marked as the upload was (`sendHolding`,
 * `mark`), and noted in `progress` first (`revoking`), so a run that dies
 * after it still has them recorded. Cloudflare refusing it, or not
 * answering, leaves them for the next run, never failing the deploy. The
 * strays it found, whether it removed them, and the script's
 * settings as read back after,
 * until no such secret is left or the read gives up (`observed`): a
 * secret still read there stays on record as held, for the next run to
 * remove.
 */
const removeStrays = async (
  context: ProvisionContext,
  loaded: Loaded,
  progress: Progress,
  {
    app,
    target,
    given,
    mark,
  }: {
    app: App;
    target: ScriptTarget;
    given: ReadonlySet<string>;
    mark: { upload: MarkedUpload; same: boolean };
  }
): Promise<{
  strays: readonly string[];
  removed: boolean;
  settings: TargetSettings;
}> => {
  const { api, db } = context;
  const read = async () => await targetSettings(api, target);
  const straysOf = (settings: TargetSettings): string[] =>
    [...secretNamesOf(settings)].filter((name) => !given.has(name));
  const settings = await read();
  const strays = straysOf(settings);
  if (strays.length === 0) {
    return { strays, removed: false, settings };
  }
  progress.revoking = {
    ...progress.revoking,
    [app]: [...new Set([...(progress.revoking[app] ?? []), ...strays])],
  };
  await recordProgress(db, loaded, progress);
  try {
    await sendHolding(
      context,
      loaded,
      async (signal) => {
        await removeTargetSecrets(api, target, strays, signal);
      },
      { ...mark, removal: true }
    );
  } catch (error) {
    // Only losing the client stops the attempt.
    if (error instanceof ProvisionOperationError) {
      throw error;
    }
    // A cleanup never fails a deploy whose upload is live: refused, not
    // answered or past its time, the strays stay noted, and on record with
    // the step (`unremovedNames`), for the next run to remove; one that may
    // still land stays marked (`sendHolding`).
    log.warn("deploy.secrets_unremoved", {
      script: target.scriptName,
      code: errorCode(error),
      error: errorName(error),
      names: strays.join(","),
    });
    return { strays, removed: false, settings };
  }
  return {
    strays,
    removed: true,
    settings: await observed(
      context,
      read,
      (now) => straysOf(now).length === 0
    ),
  };
};

/**
 * What an upload was observed at: its script's last migration (null for
 * none), the script as read back after it (`liveDigest`), unless the
 * read lagged behind it, the secrets it dropped, each read back gone, and
 * those it meant to drop that still read back held;
 * and its startup time as Cloudflare measured it, null when its answer
 * didn't say (`uploadTargetScript`).
 */
interface UploadObserved {
  migrationTag: string | null;
  live?: string;
  dropped: readonly string[];
  kept: readonly string[];
  startupTimeMs: number | null;
}

/**
 * Sends Worker `app`'s `upload` to `target`, its script read as `before`,
 * and observes it: its static files first, then, with the secrets it
 * drops (`revoked`) noted in `progress` (`revoking`) and what's on record
 * as live cleared, the script itself, marked (`sendHolding`) and counted
 * as run (`uploadCountedAsRun`); then read back at its release's last
 * Durable Object migration, every secret it doesn't give removed
 * (`removeStrays`, `UploadObserved`). A retry of the upload that
 * Cloudflare refuses as a replay of the attempt before it, whose answer
 * was lost, is that attempt's upload once the script reads as it live
 * (`isUploadLive`): nothing else sends to it meanwhile (`sendHolding`).
 */
const sendUpload = async (
  context: ProvisionContext,
  loaded: Loaded,
  progress: Progress,
  {
    app,
    worker,
    target,
    upload,
    before,
    given,
    revoked,
    fingerprint,
    sameUpload,
  }: {
    app: App;
    worker: WorkerEntry;
    target: ScriptTarget;
    upload: WorkerUpload;
    before: TargetState;
    /** The secrets it gives, by name: the script holds these alone after it. */
    given: ReadonlySet<string>;
    revoked: readonly string[];
    /** The upload's fingerprint, marked with it (`sendHolding`). */
    fingerprint: string;
    /** Whether another attempt's same upload on its way needn't be waited for. */
    sameUpload: boolean;
  }
): Promise<UploadObserved> => {
  const { api, db, store } = context;
  const lastTag = worker.durableObjectMigrations.at(-1)?.tag;
  const observedLive = async (): Promise<TargetState> =>
    await observed(
      context,
      async () => await targetMigrationState(api, target),
      (state) => isUploadLive(state, before, lastTag)
    );
  // Its static files first: they're named by their content and change
  // nothing a script runs until its upload names them, so they need no
  // mark (`sendHolding`) nor its limit, which thousands of them outlast.
  // They have a deadline of their own, which aborts every request still
  // out, and each request checks this attempt still holds the client.
  const assets = workerAssets(store, worker);
  const assetsDeadline = AbortSignal.timeout(
    context.assetsTimeoutMs ?? defaultAssetsTimeoutMs
  );
  let assetsJwt: string | undefined;
  try {
    assetsJwt =
      assets === undefined
        ? undefined
        : await uploadTargetAssets(api, target, assets, {
            signal: assetsDeadline,
            beforeSend: async () => {
              await assertHolds(db, loaded.held);
            },
          });
  } catch (error) {
    if (assetsDeadline.aborted) {
      // Retried (src/workflow-steps.ts): the next try's session asks only
      // for the files Cloudflare doesn't hold yet.
      throw new DeployError(
        "assets_upload_timed_out",
        `${target.scriptName}'s static files didn't finish uploading in time`,
        { cause: error }
      );
    }
    throw error;
  }
  await noteSuperseded(db, loaded, progress, app);
  if (revoked.length > 0) {
    progress.revoking = { ...progress.revoking, [app]: [...revoked] };
  }
  let startupTimeMs: number | null = null;
  const mark = {
    upload: { script: target.scriptName, fingerprint },
    same: sameUpload,
  };
  try {
    await uploadCountedAsRun(
      db,
      loaded,
      progress,
      { app, history: worker.durableObjectMigrations },
      async (sent) => {
        await sendHolding(
          context,
          loaded,
          async (signal) => {
            startupTimeMs = await uploadTargetScript(
              api,
              target,
              { ...upload, ...(assetsJwt === undefined ? {} : { assetsJwt }) },
              {
                signal,
                sent,
                landed: async () =>
                  isUploadLive(await observedLive(), before, lastTag),
              }
            );
          },
          mark
        );
      }
    );
  } catch (error) {
    // Over a startup limit: retried (src/workflow-steps.ts).
    throw startupRefusal(error) ?? error;
  }
  // Cloudflare's own figure for the release's startup, upload by upload.
  log.info("deploy.startup_time", {
    script: target.scriptName,
    releaseId: loaded.manifest.releaseId,
    ...(startupTimeMs === null ? {} : { startupTimeMs }),
  });
  const after = await observedLive();
  if (!after.exists || after.migrationTag !== lastTag) {
    throw new ProvisionOperationError(
      "upload_unobserved",
      `${target.scriptName} isn't at migration ${lastTag ?? "none"} after its upload`
    );
  }
  const { strays, removed, settings } = await removeStrays(
    context,
    loaded,
    progress,
    {
      app,
      target,
      given,
      mark,
    }
  );
  // Read again once a removal changed it: a read that lags behind the
  // removal records a digest the next run won't match, which uploads the
  // Worker once more.
  const now = removed ? await targetMigrationState(api, target) : after;
  const held = secretNamesOf(settings);
  const dropping = [...new Set([...revoked, ...strays])];
  // Read as modified before it, the read lagging: none recorded, and the
  // next run uploads it again rather than trust a read it can't place.
  return {
    startupTimeMs,
    migrationTag: after.migrationTag ?? null,
    dropped: dropping.filter((name) => !held.has(name)),
    kept: dropping.filter((name) => held.has(name)),
    ...(isUploadLive(now, before, lastTag)
      ? { live: await liveDigest(now, settings) }
      : {}),
  };
};

/**
 * Sends Worker `app`'s upload (`sendUpload`), and again without its
 * Durable Object migrations when Cloudflare refuses them as run already
 * (`isUploadReplay`: an upload this run didn't see land, its read of the
 * script stale), once the script reads at the release's last migration:
 * so the client runs this upload, not whichever upload ran them.
 */
const sendOrResend = async (
  context: ProvisionContext,
  loaded: Loaded,
  progress: Progress,
  sending: Parameters<typeof sendUpload>[3]
): Promise<UploadObserved> => {
  const { upload, worker, target } = sending;
  try {
    return await sendUpload(context, loaded, progress, sending);
  } catch (error) {
    const { migrations, ...metadata } = upload.metadata;
    if (migrations === undefined || !isUploadReplay(error)) {
      throw error;
    }
    const lastTag = worker.durableObjectMigrations.at(-1)?.tag;
    const now = await observed(
      context,
      async () => await targetMigrationState(context.api, target),
      (state) => state.exists && state.migrationTag === lastTag
    );
    if (!now.exists || now.migrationTag !== lastTag) {
      throw error;
    }
    return await sendUpload(context, loaded, progress, {
      ...sending,
      upload: { ...upload, metadata },
      before: now,
    });
  }
};

/**
 * Records core live with the client as this run read it: what's pending
 * is what changed after it started reading (`readAt`), sign-in included,
 * and the later steps hold the client to what went live (`delivered`).
 */
const recordDelivered = async (
  db: AdminDatabase,
  loaded: Loaded
): Promise<void> => {
  const now = await progressNow(db, loaded.operation.id);
  await recordProgress(db, loaded, {
    ...now,
    configuredAt: loaded.readAt.toISOString(),
    delivered: {
      change: loaded.operation.change,
      generation: loaded.client.generation,
      closedFrom: loaded.client.closedFrom?.toISOString() ?? null,
    },
  });
};

/**
 * Records Worker `app` as what the client runs, as a deploy records it:
 * only while the runner holds the client, in the same statement. With the
 * startup time of the upload it runs (`startupTimes`); none on record (an
 * upload from before the deployer kept them) leaves the one recorded be.
 */
const recordWorkerLive = async (
  db: AdminDatabase,
  loaded: Loaded,
  app: App,
  scriptName: string,
  startupTimeMs: number | null | undefined
): Promise<void> => {
  const { manifest, held } = loaded;
  const recorded = await actIfChanged(
    db,
    "system",
    db
      .insert(clientWorkers)
      .select(
        sql`SELECT ${held.clientId}, ${app}, ${scriptName}, ${manifest.releaseId}, NULL, ${Date.now()}, ${startupTimeMs ?? null} WHERE ${stillHolds(held)}`
      )
      .onConflictDoUpdate({
        target: [clientWorkers.clientId, clientWorkers.worker],
        set: {
          scriptName,
          releaseId: manifest.releaseId,
          versionId: null,
          deployedAt: new Date(),
          ...(startupTimeMs === undefined ? {} : { startupTimeMs }),
        },
      }),
    {
      action: "provision.worker_live",
      clientId: held.clientId,
      target: manifest.releaseId,
      detail: { operation: loaded.operation.id, worker: app },
    }
  );
  if (!recorded) {
    await assertHolds(db, held);
  }
};

/**
 * Steps 5 and 6 for Worker `app`: rendered onto the client's inventory and
 * uploaded as its script with its secrets, unless the script runs an
 * upload with the same fingerprint already (`uploadFingerprint`): one
 * recorded live (`uploads`), the script, its bindings and settings reading
 * back as they did after it (`live`: no change made beside it that reads
 * back, a binding or setting changed or the script put by hand, or the
 * script deleted and made again), at the release's last Durable Object
 * migration and holding exactly those secrets by name. Only on a release
 * or a rollback, and their retries (`runsAlready`): a Worker whose upload
 * is the same is left be, and its Durable Objects run on.
 * Then observed at the release's last Durable Object migration, and
 * recorded as what the client runs. A secret the script held that the
 * upload no longer gives (a previous generation's key past its window, a
 * sealed or shared secret no longer given, one set by hand) is removed
 * after it (`removeStrays`), and recorded by name once read back gone
 * (`recordRevoked`). Only the secrets' keyed fingerprint is recorded.
 */
const upload = async (
  context: ProvisionContext,
  loaded: Loaded,
  inventory: readonly ClientResource[],
  app: App
): Promise<void> => {
  const { api, db, store } = context;
  const { manifest, placement } = loaded;
  const worker = workerOf(manifest, app);
  const rendered = renderClientWorker(
    worker,
    placement,
    inventory,
    renderOptionsOf(loaded)
  );
  const target = targetOf(loaded, inventory, app);
  const vars = varsOf(
    context,
    loaded,
    app,
    app === "core" ? coreVarsOf(context, loaded) : {}
  );
  const secrets = await secretsOf(context, loaded, app);
  const given = new Set(secrets.map(({ name }) => name));
  const prepared = renderedWorkerUpload(
    store,
    manifest,
    app,
    worker,
    rendered.bindings,
    vars,
    secrets,
    ownStageOf(loaded)
  );
  const fingerprint = await uploadFingerprint(context.secrets.clientKey, {
    target,
    worker,
    upload: prepared,
    secrets,
  });
  const lastTag = worker.durableObjectMigrations.at(-1)?.tag;
  // Another attempt's upload of this Worker may still be on its way
  // (`othersSettled`), or a run's of the change before. One of this change
  // with this very fingerprint, once the script is at the release's last
  // Durable Object migration, is the call this one makes: landing late, it
  // changes nothing, so it isn't waited for. Every other is, and the
  // script, and so the migrations this one sends, read again once it
  // landed. An attempt doesn't send what an earlier one did when what it
  // reads has changed since (settings, sign-in, secrets, the generation,
  // the rotation's window): its fingerprint differs then.
  let before = await targetMigrationState(api, target);
  const sameUpload = before.exists && before.migrationTag === lastTag;
  await othersSettled(
    context,
    loaded,
    sameUpload ? { script: target.scriptName, fingerprint } : undefined
  );
  if (!sameUpload) {
    before = await targetMigrationState(api, target);
  }
  const progress = await progressNow(db, loaded.operation.id);
  const settings = before.exists
    ? await targetSettings(api, target)
    : undefined;
  const present =
    settings === undefined ? new Set<string>() : secretNamesOf(settings);
  const done = runsAlready(progress, app, {
    what: loaded.operation.what,
    fingerprint,
    state: before,
    digest:
      settings === undefined ? undefined : await liveDigest(before, settings),
    lastTag,
    secrets: { given, present },
  });
  // What an earlier run's upload dropped but didn't record (`revoking`)
  // and the script no longer holds: gone already, whether given again
  // since or not, so recorded before this upload can give it back.
  const gone = (progress.revoking[app] ?? []).filter(
    (name) => !present.has(name)
  );
  if (gone.length > 0) {
    await recordDropped(db, loaded, progress, { app, target, revoked: gone });
    await recordProgress(db, loaded, progress);
  }
  // What it holds that it's no longer given: what this upload drops.
  const revoked = [...present].filter((name) => !given.has(name));
  if (before.exists) {
    // What it was observed at, whatever this upload does next.
    await recordMigrated(
      db,
      loaded,
      progress,
      app,
      before.migrationTag,
      worker.durableObjectMigrations
    );
  }
  await noteRecordedBefore(db, loaded, progress, app);
  // The startup time of the upload the script runs: this run's, or the
  // one on record with the upload it leaves be.
  let startupTimeMs = progress.startupTimes[app];
  let dropped: readonly string[] = [];
  let kept: readonly string[] = [];
  if (!done) {
    const migrations = pendingMigrations(
      worker.durableObjectMigrations,
      before.migrationTag
    );
    const landed = await sendOrResend(context, loaded, progress, {
      app,
      worker,
      target,
      upload: {
        ...prepared,
        metadata: {
          ...prepared.metadata,
          ...(migrations === undefined ? {} : { migrations }),
        },
      },
      before,
      given,
      revoked,
      fingerprint,
      sameUpload,
    });
    ({ startupTimeMs, dropped, kept } = landed);
    await recordDropped(db, loaded, progress, {
      app,
      target,
      revoked: dropped,
      held: kept,
    });
    await recordProgress(db, loaded, {
      ...progress,
      uploads: { ...progress.uploads, [app]: fingerprint },
      startupTimes: { ...progress.startupTimes, [app]: startupTimeMs },
      live:
        landed.live === undefined
          ? progress.live
          : { ...progress.live, [app]: landed.live },
      migrated: { ...progress.migrated, [app]: landed.migrationTag },
      shared: {
        ...progress.shared,
        [app]: await sharedSecretPrints(context.secrets, app),
      },
    });
  }
  if (app === "core") {
    await recordDelivered(db, loaded);
  }
  await recordWorkerLive(db, loaded, app, target.scriptName, startupTimeMs);
  // The names removed, never a value: what an operator set by hand and
  // lost here can be read back from the step. And those it couldn't
  // remove, which a stray that outlasts run after run shows by.
  const removed = [...gone, ...dropped];
  await recordStep(db, loaded, app, {
    uploaded: done ? 0 : 1,
    revoked: removed.length,
    revokedNames: removed.join(","),
    ...(kept.length === 0 ? {} : { unremovedNames: kept.join(",") }),
  });
};

/**
 * Records each Worker's version live, as its probe found it, on what the
 * client runs (`client_workers`): what drift compares against
 * (src/rollout/drift.ts). Core's is the version its probe answered as;
 * connect's, read from its script in an account's own Workers, or in a
 * namespace, whose versions Cloudflare's API doesn't list, the version
 * connect named to core in the probe (`connectVersion`), or none when it
 * named none. Only while the runner holds the client.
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
const probeOrForget = async (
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
const route = async (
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
const complete = async (db: AdminDatabase, loaded: Loaded): Promise<void> => {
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
      // A rotation it delivered is live from now, while the generation is
      // still the one it delivered (src/deploy/rotation.ts): the previous
      // keys' window counts from here (src/deploy/secrets.ts).
      db
        .update(clients)
        .set({ rotationLiveAt: now })
        .where(
          and(
            eq(clients.id, held.clientId),
            eq(clients.generation, loaded.client.generation),
            isNotNull(clients.rotatedAt),
            isNull(clients.rotationLiveAt),
            stillHolds(held)
          )
        ),
      // Only while this attempt holds the client: one that timed out and
      // finishes late leaves its retry's claim be.
      releaseRun(db, held.clientId, held.runId, held.attempt, held.attemptKey),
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

/**
 * The waits before trying again to record how an operation failed, while
 * the deployer's database is too busy for a moment (`d1_overloaded`): a
 * failure left unrecorded reads as an attempt lost.
 */
const recordRetriesMs = [250, 1000];

/**
 * Whether a stop recorded as `code` keeps its own words (`errorDetail`):
 * only a private binding that didn't answer, named in words built from
 * the release's own signed manifest alone. No other stop's are kept,
 * since they may quote what a client's Worker or a provider answered.
 */
const keepsWords = (code: string): boolean =>
  code === "probe_binding_unanswered";

/** A stop's own words, where it keeps them (`keepsWords`); null for any other. */
export const detailOf = (error: unknown): string | null =>
  error instanceof ProvisionOperationError && keepsWords(error.code)
    ? safeText(error.message)
    : null;

/**
 * The own words (`detailOf`) a step's stop reason carries, as a run reads
 * it back (`code: words`, src/workflow-steps.ts `stopReason`): what a run
 * keeps of why its step failed, whatever the operation records after.
 */
export const detailOfReason = (reason: string): string | null => {
  const at = reason.indexOf(": ");
  return at !== -1 && keepsWords(reason.slice(0, at))
    ? safeText(reason.slice(at + 2))
    : null;
};

/**
 * Records that the operation failed in `step` with `code`, while the
 * runner holds the client: one that lost it records nothing, so the
 * runner that holds it now keeps the record. Tried again while the
 * database is too busy (`recordRetriesMs`); a failure to record it after
 * that is logged, not thrown.
 */
const recordFailure = async (
  db: AdminDatabase,
  { operation, held }: Pick<Loaded, "operation" | "held">,
  step: ProvisionStep,
  code: string,
  detail: string | null = null
): Promise<void> => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- tried in turn
      await actIfChanged(
        db,
        "system",
        db
          .update(clientProvisions)
          .set({
            status: "failed",
            error: code,
            errorDetail: detail,
            updatedAt: new Date(),
          })
          .where(and(eq(clientProvisions.id, operation.id), stillHolds(held))),
        {
          action: "provision.fail",
          clientId: held.clientId,
          target: operation.releaseId,
          detail: {
            operation: operation.id,
            run: held.runId,
            step,
            error: code,
          },
        }
      );
      return;
    } catch (recordError) {
      const wait = recordRetriesMs[attempt];
      if (wait === undefined || errorCode(recordError) !== "d1_overloaded") {
        log.error("provision.fail_unrecorded", {
          operation: operation.id,
          error: operationErrorCode(recordError),
        });
        return;
      }
      // oxlint-disable-next-line no-await-in-loop -- waits between tries
      await scheduler.wait(wait);
    }
  }
};

/**
 * Records client `held.clientId`'s operation failed with `code` at its
 * first step, audited, when runner `held` stopped before it could run it:
 * what it works with couldn't be read (a secret missing from Secrets
 * Store, no client domain). Only while that attempt of the runner
 * (`held.attempt`, taken first) still holds the client and the operation
 * is running: never over another runner's, nor a retry's that took the
 * client over, nor what a run recorded. Staff then read why on its Setup, rather than an
 * operation left running by a run that's gone.
 */
export const recordUnstarted = async (
  db: AdminDatabase,
  held: HeldClient,
  code: string
): Promise<void> => {
  const operation = await provisionOf(db, held.clientId);
  if (operation?.status !== "running") {
    return;
  }
  log.error("provision.failed", {
    operation: operation.id,
    clientId: held.clientId,
    step: "validated",
    error: code,
  });
  await recordFailure(db, { operation, held }, "validated", code);
};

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

/**
 * Why client `clientId`'s run failed when nothing of the operation
 * recorded it: its last attempt lost at the step it reached
 * (`attemptLostCode`), while the operation is still running as that run
 * left it; null when the operation recorded its own end.
 */
export const lostAttemptOf = async (
  db: AdminDatabase,
  clientId: string,
  runId: string
): Promise<string | null> => {
  const operation = await provisionOf(db, clientId);
  return operation?.status === "running" && operation.runId === runId
    ? attemptLostCode(stepReached(operation.step))
    : null;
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
