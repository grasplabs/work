/**
 * What a client's operation is (src/hosting/operation.ts): its steps, the
 * progress its row keeps, how it stopped, and what its state means.
 */
import type { OperationState } from "@grasp-os/shared/deployer/hosting";
import type { ProvisionOperationErrorCode } from "@grasp-os/shared/deployer/stop-codes";
import { eq } from "drizzle-orm";
import { z } from "zod";

import type { AdminDatabase } from "../../db/act.ts";
import { clientProvisions } from "../../db/schema.ts";
import { errorCode } from "../../deploy/errors.ts";
import { InventoryError } from "../inventory.ts";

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
export const stepIndexOf = (step: string | null): number => {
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

/** What the operation's steps observed, as its row keeps it. */
export const progressSchema = z.object({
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
export type Progress = z.infer<typeof progressSchema>;

/** The release `operation`'s databases may be at (`databasesAt`): none when never migrated. */
export const databasesAtOf = (operation: {
  progress: string | null;
}): string | undefined =>
  progressSchema.parse(JSON.parse(operation.progress ?? "{}")).databasesAt;

const apps = ["connect", "core"] as const;
export type App = (typeof apps)[number];
export const appSchema = z.enum(apps);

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

export type Operation = NonNullable<Awaited<ReturnType<typeof provisionOf>>>;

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
