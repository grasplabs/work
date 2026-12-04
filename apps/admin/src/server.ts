/**
 * The admin's Worker entry: TanStack Start's handler, behind the Access
 * check (src/access.ts). Every request the Worker sees, pages and server
 * functions alike, passes the check first; server code reads the verified
 * staff member from the request context. The built client files (JS, CSS)
 * are served before the Worker, behind Access at the edge only: they hold
 * nothing but the open-source app's code.
 *
 * The admin can have a hostname of its own (src/admin-host.ts). Its pages
 * are served from the root.
 *
 * Newly published releases are imported (src/releases/import.ts), each
 * taken to Edge as it's saved (src/rollout/channels.ts), as soon as R2
 * says a manifest was written, through the admin's queue, and by the cron
 * every hour besides, one import at a time; the cron's other minutes go on
 * only with releases tried before and due again. Every minute after the
 * import, the rollout pass deploys each client whose Workers run
 * something other than its target, as its channel's rollout orders it
 * (src/rollout/scheduler.ts). Every fifth minute the cron also resumes
 * provisioning that isn't getting anywhere (src/hosting/reconcile.ts).
 * Each minute's run ends by telling staff of what failed or recovered
 * (src/alerts/alert.ts).
 * `AdminRuns` holds the admin's runs on Workerflow (src/workflow-runs.ts):
 * applying a client's settings now
 * (src/clients/apply.ts), attempts at provisioning a client placed in a
 * hosting destination (src/hosting/workflow.ts), and organizations'
 * rollouts (src/rollout/org-rollout.ts).
 *
 * `/mcp` is the admin's MCP server for Grasp's staff (src/admin/mcp.ts),
 * behind the same Access check, as `/live` is, where staff's open pages
 * hear what changed (src/live.ts), held by `AdminLive`.
 */
import "@tanstack/react-start/server-only";
import { log } from "@grasp-os/shared/log";
import handler from "@tanstack/react-start/server-entry";
import { env as workerEnv } from "cloudflare:workers";

import type { Staff } from "./access-token.ts";
import { withAccess } from "./access.ts";
import { adminHostRedirect } from "./admin-host.ts";
import { adminMcp, adminMcpPath } from "./admin/mcp.ts";
import { deliverAlerts } from "./alerts/alert.ts";
import { adminDatabase } from "./db/act.ts";
import { invocationLeaseMs, withLease } from "./db/lease.ts";
import { errorCode } from "./deploy/errors.ts";
import { reconcileProvisioning } from "./hosting/reconcile.ts";
import { liveSocket, livePath } from "./live.ts";
import { importReleases } from "./releases/import.ts";
import type { ImportResult } from "./releases/import.ts";
import { runRolloutPass } from "./rollout/scheduler.ts";

export { AdminRuns } from "./run-object.ts";
export { AdminLive } from "./live.ts";

declare module "@tanstack/react-start" {
  interface Register {
    server: { requestContext: { staff: Staff; accessToken: string } };
  }
}

const withStaff = withAccess(async (request, staff, accessToken) => {
  const { pathname } = new URL(request.url);
  if (pathname === adminMcpPath) {
    return await adminMcp(request, staff, accessToken, workerEnv);
  }
  if (pathname === livePath) {
    return await liveSocket(request);
  }
  return await handler.fetch(request, { context: { staff, accessToken } });
});

/** Every this many minutes, the admin's cron resumes provisioning. */
const TICK_MINUTES = 5;

/**
 * The minute of each hour at which the cron's import lists the bucket,
 * for a release whose word the queue didn't bring (src/releases/import.ts).
 */
const LISTING_MINUTE = 0;

/**
 * Seconds before the queue brings R2's word again when the import didn't
 * run on it: the next minute's.
 */
const QUEUE_RETRY_SECONDS = 60;

/**
 * The import, one run at a time (the `releases` lease, src/db/lease.ts),
 * listing the bucket or not (`importReleases`): undefined, at once, while
 * another runs, or when it failed, which is logged by its code.
 */
const importNow = async (
  env: Env,
  listing: boolean
): Promise<ImportResult | undefined> => {
  const db = adminDatabase(env.DB);
  try {
    return await withLease(
      db,
      "releases",
      invocationLeaseMs,
      async () => await importReleases(env.RELEASES, db, { listing })
    );
  } catch (error) {
    log.error("releases.import_failed", { error: errorCode(error) });
    return undefined;
  }
};

export default {
  // Past the Access check, a page may move to the admin's own hostname
  // (src/admin-host.ts), so nothing about it shows to anyone else.
  fetch: async (request: Request, env: Env) =>
    await withStaff(request, env, () => adminHostRedirect(request, env)),
  scheduled: async (controller, env) => {
    const at = new Date(controller.scheduledTime);
    // Every minute, the import, listing the bucket once an hour, then the
    // rollout pass, Edge's new release among what it deploys; every fifth,
    // provisioning's resumes. An import that fails, or that another run
    // holds, never keeps the rest from running.
    const tick = at.getUTCMinutes() % TICK_MINUTES === 0;
    await importNow(env, at.getUTCMinutes() === LISTING_MINUTE);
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
  // (apps/admin/wrangler.jsonc): each batch, whatever it holds, runs the
  // import once, listing the bucket, never reading the message, and is
  // acknowledged once it ran, as the import records its own failures and
  // the cron tries them again. While another import runs, or when this one
  // failed, the queue brings the batch again a minute later, as the cron's
  // next minute doesn't list.
  queue: async (batch, env) => {
    const result = await importNow(env, true);
    if (result === undefined) {
      batch.retryAll({ delaySeconds: QUEUE_RETRY_SECONDS });
      return;
    }
    const { imported } = result;
    if (imported.length > 0) {
      // Edge took the newest at once: its rollout starts now.
      await runRolloutPass(env);
    }
  },
} satisfies ExportedHandler<Env>;
