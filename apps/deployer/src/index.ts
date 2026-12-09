/**
 * The deployer's Worker entry: the deploy pipeline, a Worker of its own
 * with no route and no workers.dev address. The admin, its one caller,
 * binds its `Deployer` entrypoint (src/deployer.ts), forwarding the staff
 * member's Access token, which every read and act verifies again here.
 *
 * Newly published releases are imported (src/releases/import.ts), each
 * taken to Edge as it's saved (src/rollout/channels.ts), as soon as R2
 * says a manifest was written, through the deployer's queue, and by the
 * cron every minute besides, one import at a time. Every minute after the
 * import, the rollout pass deploys each client whose Workers run
 * something other than its target, as its channel's rollout orders it
 * (src/rollout/scheduler.ts). Every fifth minute the cron also resumes
 * provisioning that isn't getting anywhere (src/hosting/reconcile.ts).
 * Each minute's run ends by telling staff of what failed or recovered
 * (src/alerts/alert.ts).
 *
 * `AdminRuns` holds the deployer's runs on Workerflow
 * (src/workflow-runs.ts): applying a client's settings now
 * (src/clients/apply.ts), attempts at provisioning a client placed in a
 * hosting destination (src/hosting/workflow.ts), and organizations'
 * rollouts (src/rollout/org-rollout.ts). `AdminLive` holds staff's open
 * pages' sockets (src/live.ts).
 */
import { log } from "@grasp-os/shared/log";
import { z } from "zod";

import { deliverAlerts } from "./alerts/alert.ts";
import { adminDatabase } from "./db/act.ts";
import { invocationLeaseMs, withLease } from "./db/lease.ts";
import { errorCode } from "./deploy/errors.ts";
import { reconcileProvisioning } from "./hosting/reconcile.ts";
import { importReleases, publishedAgain } from "./releases/import.ts";
import type { ImportResult } from "./releases/import.ts";
import { runRolloutPass } from "./rollout/scheduler.ts";

export { AdminLive } from "./live.ts";
export { AdminRuns } from "./run-object.ts";
export { Deployer } from "./deployer.ts";

/** Every this many minutes, the cron resumes provisioning. */
const TICK_MINUTES = 5;

/** What R2 says of an object written: its key, the one thing read of it. */
const writtenSchema = z.object({ object: z.object({ key: z.string() }) });

/** What an import that didn't run did. */
const nothingImported: ImportResult = {
  imported: [],
  failed: [],
  refused: [],
};

/**
 * The import, one run at a time (the `releases` lease, src/db/lease.ts):
 * nothing, at once, while another runs. A failure is logged by its code.
 */
const importNow = async (env: Env): Promise<ImportResult> => {
  const db = adminDatabase(env.DB);
  try {
    const result = await withLease(
      db,
      "releases",
      invocationLeaseMs,
      async () => await importReleases(env.RELEASES, db, env.STAGE)
    );
    return result ?? nothingImported;
  } catch (error) {
    log.error("releases.import_failed", { error: errorCode(error) });
    return nothingImported;
  }
};

export default {
  scheduled: async (controller, env) => {
    const at = new Date(controller.scheduledTime);
    // Every minute, the import, then the rollout pass, Edge's new release
    // among what it deploys; every fifth, provisioning's resumes. An
    // import that fails, or that another run holds, never keeps the rest
    // from running.
    const tick = at.getUTCMinutes() % TICK_MINUTES === 0;
    await importNow(env);
    await runRolloutPass(env);
    if (tick) {
      // After the import: a client waiting for a newer release takes it.
      await reconcileProvisioning(env, at);
    }
    // Last: what failed or recovered in this run, or in a deploy's run
    // since the last, is told now (src/alerts/alert.ts).
    await deliverAlerts(env);
  },
  // R2's event notifications of a manifest written under releases/
  // (wrangler.jsonc): each batch runs the import once, which reads the
  // bucket, and is acknowledged, as the import logs its own failures and
  // the cron tries again; nothing while the cron's import runs, which the
  // next minute's follows. Of the messages only the keys are read: a
  // release refused for good whose manifest was written again is tried
  // again (`publishedAgain`), which costs reads and never imports one
  // that doesn't verify.
  queue: async (batch, env) => {
    await publishedAgain(
      adminDatabase(env.DB),
      batch.messages.flatMap((message) => {
        const written = writtenSchema.safeParse(message.body);
        return written.success ? [written.data.object.key] : [];
      })
    );
    const { imported } = await importNow(env);
    if (imported.length > 0) {
      // Edge took the newest at once: its rollout starts now.
      await runRolloutPass(env);
    }
  },
} satisfies ExportedHandler<Env>;
