/**
 * Starting a change: which release a client may go to, and the operation
 * claimed for it. Outside the phases, which only run what was started.
 */
import { targetRefusalCodes } from "@grasp-os/shared/deployer/stop-codes";
import type { TargetRefusal } from "@grasp-os/shared/deployer/stop-codes";
import { coreConfigShape } from "@grasp-os/shared/deployment-config";
import { log } from "@grasp-os/shared/log";
import type { ReleaseManifest } from "@grasp-os/shared/release";
import { canMove } from "@grasp-os/shared/release-apply";
import { and, eq, isNull, sql } from "drizzle-orm";

import { actIfChanged } from "../../db/act.ts";
import type { Actor, AdminDatabase } from "../../db/act.ts";
import { clientProvisions, clients, clientWorkers } from "../../db/schema.ts";
import { DeployError, errorCode } from "../../deploy/errors.ts";
import { importedManifest, isRetiredFormat } from "../../deploy/release.ts";
import type { ManifestStore } from "../../deploy/release.ts";
import { oneRelease } from "../../rollout/targets.ts";
import { holdsClient, stillHolds } from "../../runners.ts";
import type { HeldClient } from "../../runners.ts";
import {
  databasesAtOf,
  hasBeenLive,
  progressSchema,
  provisionOf,
  ProvisionOperationError,
} from "./state.ts";
import type { ChangeKind, Operation } from "./state.ts";

const actorName = (actor: Actor): string =>
  actor === "system" ? actor : actor.email;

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
export const runsWhole = async (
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
export const assertCanGo = async (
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
  return oneRelease(rows);
};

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
  }: {
    releaseId?: string;
    rollback?: boolean;
    again?: boolean;
    /** What a run again takes live: its settings unless said. */
    what?: ChangeKind;
    cause?: string;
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
  if (!(await holdsClient(db, held))) {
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
    }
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
    return started.operationId;
  }
  await (operation.releaseId === releaseId
    ? resumedBy(db, actor, held, operation, now)
    : switchProvisionRelease(db, store, actor, held, operation, releaseId));
  return operation.id;
};
