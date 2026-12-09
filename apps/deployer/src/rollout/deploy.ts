/**
 * How an organization's deploy ends, whoever ends it: its rollout's run
 * (src/rollout/org-rollout.ts), or the rollout pass settling one whose
 * run ended without saying so (src/rollout/scheduler.ts). Recorded on
 * `client_deploys`, audited and alerted once, and the client's claim
 * given back (`recordEnd`). Its own module, so the run and the pass both
 * import it without importing each other.
 */
import { and, eq, not, sql } from "drizzle-orm";

import { alert } from "../alerts/alert.ts";
import { actIfChanged } from "../db/act.ts";
import type { AdminDatabase } from "../db/act.ts";
import { clientDeploys, clientProvisions, clients } from "../db/schema.ts";
import { ranNothing } from "../deploy/errors.ts";
import { waitsForAdmin } from "../failure-kind.ts";
import {
  databasesAtOf,
  hasGoneLive,
  restoreDue,
  lostAttemptOf,
  provisionOf,
  uploadsSeen,
} from "../hosting/operation.ts";
import { releaseRun, stillHolds } from "../runners.ts";
import type { HeldClient } from "../runners.ts";
import { stopReason } from "../workflow-steps.ts";
import { runningRelease, targetClient } from "./targets.ts";

/** The code at the front of a stop's reason (`<code>: <words>`). */
export const codeOf = (reason: string): string =>
  reason.split(":", 1)[0] ?? reason;

/**
 * The stops whose words need one name beside the code: a secret missing
 * from Secrets Store, and the step a lost attempt reached
 * (@grasp-os/shared/deployer/stop-words).
 */
const namedStop = /^(?:store_secret_missing|attempt_lost): \w+/u;

/**
 * The code a stop's `reason` records and tells: its code alone, or, for a
 * stop whose words need a name (`namedStop`), the code with that name,
 * never anything else of its words.
 */
export const stopCodeOf = (reason: string): string =>
  namedStop.exec(reason)?.[0] ?? codeOf(reason);

/**
 * What the engine fails a step with when its last attempt ended without
 * an outcome of its own: cut off (its isolate killed) or timed out, as
 * Cloudflare Workflows names them.
 */
const lostAttemptErrors: ReadonlySet<string> = new Set([
  "WorkflowInternalError",
  "WorkflowTimeoutError",
]);

/**
 * The code run `runId`'s deploy of `clientId` failed with: for an
 * attempt the engine cut off, the step the operation was left in
 * (`lostAttemptOf`), not the engine's own words; otherwise the stop's.
 */
export const failureCodeOf = async (
  db: AdminDatabase,
  { clientId, runId }: { clientId: string; runId: string },
  error: unknown
): Promise<string> => {
  const lost =
    error instanceof Error && lostAttemptErrors.has(error.name)
      ? await lostAttemptOf(db, clientId, runId)
      : null;
  return lost ?? stopCodeOf(stopReason(error));
};

/**
 * How a failed deploy ended, beyond its code: put back on the release
 * before (`restored`), or the failure (`cause`) a restore was refused or
 * failed after (src/rollout/org-rollout.ts).
 */
export interface DeployEnd {
  restored?: boolean;
  cause?: string;
  /** The failure's own words, where it keeps them (src/hosting/operation.ts `detailOf`). */
  detail?: string | null;
  /** Why a restore was refused or failed: its own code and words. */
  restoreCode?: string;
  restoreDetail?: string | null;
  /**
   * The attempt that records it, which must still hold the client: one
   * that timed out records nothing over the attempt after it, nor gives
   * that one's claim back.
   */
  held?: HeldClient;
  /**
   * Whether the run gave the client back already, as finishing its
   * operation does: then recorded only while the run holds the client no
   * more and its operation is still done on the run's release, never over
   * a restore that claimed it back since (staff terminating the run just
   * after), whose claim it leaves be, nor once that restore put the
   * release before back.
   */
  gaveBack?: boolean;
}

/** The codes of a restore that didn't put the release before back: each tells staff at once. */
const unrestored = ["restore_refused", "restore_failed"] as const;
const isUnrestored = (error: string): error is (typeof unrestored)[number] =>
  unrestored.some((code) => code === error);

/**
 * Client `clientId`'s leave to deploy `releaseId` outside its maintenance
 * window taken back, once run `runId` deployed it: as a statement after
 * the one that records the deploy done.
 */
const doneOutsideWindow = (
  db: AdminDatabase,
  clientId: string,
  runId: string,
  releaseId: string
) =>
  db
    .update(clients)
    .set({ outsideWindowReleaseId: null })
    .where(
      and(
        eq(clients.id, clientId),
        eq(clients.outsideWindowReleaseId, releaseId),
        sql`EXISTS (SELECT 1 FROM ${clientDeploys} WHERE ${clientDeploys.clientId} = ${clientId} AND ${clientDeploys.runId} = ${runId} AND ${clientDeploys.status} = 'done')`
      )
    );

/**
 * The release client `clientId` still runs whole after run `runId`'s
 * restore failed (`runs`): every Worker recorded on one release, not
 * `releaseId` (the one that failed), its databases at that release
 * (`databasesAtOf`), not changed by the one that failed;
 * the restore stopped on Cloudflare
 * refusing a call outright (`ranNothing`); and no upload of the deploy or
 * the restore went out without being seen (`uploadsSeen`), so nothing
 * took the place of what was recorded. None otherwise, which says it may
 * serve nothing: the urgent case is the one to fall back to.
 */
const stillRunning = async (
  db: AdminDatabase,
  {
    clientId,
    runId,
    releaseId,
  }: { clientId: string; runId: string; releaseId: string }
): Promise<{ runs?: string }> => {
  const [operation, client] = await Promise.all([
    provisionOf(db, clientId),
    targetClient(db, clientId),
  ]);
  const running = client === undefined ? null : runningRelease(client);
  return operation?.runId === runId &&
    databasesAtOf(operation) === running &&
    operation.error !== null &&
    ranNothing(operation.error) &&
    running !== null &&
    running !== releaseId &&
    uploadsSeen(operation, client?.workers.map(({ worker }) => worker) ?? [])
    ? { runs: running }
    : {};
};

/** Whether a text a deploy's end may carry is there. */
const isGiven = (text: string | null | undefined): text is string =>
  text !== null && text !== undefined;

/**
 * Alerts staff that run `runId`'s deploy of client `clientId` ended, as
 * `recordEnd` recorded it: a failure, with its own words and, for a
 * restore that didn't put the release before back, the restore's; one put
 * back on the release before, with the release it runs; or the deploy
 * that worked. Never a deploy that only waits for the admin
 * (`waitsForAdmin`).
 */
const alertEnd = async (
  db: AdminDatabase,
  ending: { clientId: string; runId: string; releaseId: string },
  error: string | null,
  { cause, detail, restored, restoreCode, restoreDetail }: DeployEnd
): Promise<void> => {
  const { clientId, releaseId } = ending;
  // Only waiting for the admin to be updated: nobody's to act on, so
  // nobody is told (the rollout goes on by itself once it is).
  if (error !== null && waitsForAdmin(codeOf(error))) {
    return;
  }
  if (error === null) {
    await alert(db, { kind: "deployed", clientId, releaseId });
  } else if (isUnrestored(error)) {
    await alert(db, {
      kind: error,
      clientId,
      releaseId,
      code: stopCodeOf(cause ?? error),
      ...(isGiven(detail) ? { detail } : {}),
      ...(isGiven(restoreCode) ? { restoreCode } : {}),
      ...(error === "restore_failed"
        ? {
            ...(isGiven(restoreDetail) ? { restoreDetail } : {}),
            ...(await stillRunning(db, ending)),
          }
        : {}),
    });
  } else {
    const client =
      restored === true ? await targetClient(db, clientId) : undefined;
    const runs = client === undefined ? null : runningRelease(client);
    await alert(db, {
      kind: "deploy_failed",
      clientId,
      releaseId,
      code: stopCodeOf(error),
      ...(isGiven(detail) ? { detail } : {}),
      ...(restored === true
        ? { restored, ...(isGiven(runs) ? { runs } : {}) }
        : {}),
    });
  }
};

/**
 * Records run `runId`'s deploy of client `clientId` ended, `error` null
 * when it worked, and gives the client back, audited once, and alerted:
 * only while the client's deploy is still this run's. A failure is told
 * once a release, restored to the release before or not; one whose
 * restore was refused or failed tells staff as urgent, with the
 * restore's own reason.
 */
export const recordEnd = async (
  db: AdminDatabase,
  {
    clientId,
    runId,
    releaseId,
  }: { clientId: string; runId: string; releaseId: string },
  error: string | null,
  end: DeployEnd = {}
): Promise<void> => {
  const { restored = false, cause, held, gaveBack = false } = end;
  const recorded = await actIfChanged(
    db,
    "system",
    db
      .update(clientDeploys)
      .set({
        status: error === null ? "done" : "failed",
        error,
        endedAt: new Date(),
      })
      .where(
        and(
          eq(clientDeploys.clientId, clientId),
          eq(clientDeploys.runId, runId),
          eq(clientDeploys.status, "deploying"),
          held === undefined ? undefined : stillHolds(held),
          gaveBack
            ? and(
                not(stillHolds({ clientId, runId })),
                sql`EXISTS (SELECT 1 FROM ${clientProvisions} WHERE ${clientProvisions.clientId} = ${clientId} AND ${clientProvisions.runId} = ${runId} AND ${clientProvisions.releaseId} = ${releaseId} AND ${clientProvisions.status} = 'done')`
              )
            : undefined
        )
      ),
    error === null
      ? {
          action: "deploy.done",
          clientId,
          target: releaseId,
          detail: { run: runId },
        }
      : {
          action: "deploy.fail",
          clientId,
          target: releaseId,
          detail: {
            run: runId,
            error,
            ...(restored ? { restored } : {}),
            ...(cause === undefined ? {} : { cause }),
            ...(isGiven(end.detail) ? { detail: end.detail } : {}),
            ...(isGiven(end.restoreCode)
              ? { restoreCode: end.restoreCode }
              : {}),
            ...(isGiven(end.restoreDetail)
              ? { restoreDetail: end.restoreDetail }
              : {}),
          },
        },
    [
      ...(gaveBack
        ? []
        : [releaseRun(db, clientId, runId, held?.attempt, held?.attemptKey)]),
      // A release staff let deploy outside the client's window, once it's
      // done: a later deploy of it (shared secrets, a set-back) waits for
      // the window again (src/rollout/channels.ts, `deployOutsideWindow`).
      ...(error === null
        ? [doneOutsideWindow(db, clientId, runId, releaseId)]
        : []),
    ]
  );
  // A failed deploy of each release alerts staff once, restored or not,
  // and the next one that works says it recovered (src/alerts/alert.ts).
  if (!recorded) {
    return;
  }
  await alertEnd(db, { clientId, runId, releaseId }, error, end);
};

/**
 * Records run `runId`'s deploy of client `clientId` failed, its run ended
 * without recording how, and returns its code: `restore_failed`, which
 * tells staff at once, when its restore was under way (it aimed the
 * operation back at the release before) or should have been (the run
 * failed, not `terminated` by staff, and isn't done, once a release to
 * another reached its migrate step, or a run of the release it runs
 * again took a Worker live), so the organization may run a release that
 * failed its probe, be split between it and the one before, be on
 * databases it changed, or be part way back, whatever stopped the restore: its reads
 * failing on every try, its tries timing out, its retries spent.
 * Otherwise `run_ended`.
 */
export const recordRunEnded = async (
  db: AdminDatabase,
  ending: { clientId: string; runId: string; releaseId: string },
  { terminated }: { terminated: boolean }
): Promise<string> => {
  const operation = await provisionOf(db, ending.clientId);
  if (
    operation?.runId === ending.runId &&
    operation.status !== "done" &&
    (operation.releaseId !== ending.releaseId ||
      (!terminated &&
        (operation.what === "release" ? restoreDue : hasGoneLive)(
          operation.step
        )))
  ) {
    // Under way, the operation's last failure is the restore's own.
    const restoring = operation.releaseId !== ending.releaseId;
    await recordEnd(db, ending, "restore_failed", {
      cause: "run_ended",
      ...(restoring && operation.error !== null
        ? { restoreCode: operation.error, restoreDetail: operation.errorDetail }
        : {}),
    });
    return "restore_failed";
  }
  await recordEnd(db, ending, "run_ended");
  return "run_ended";
};
