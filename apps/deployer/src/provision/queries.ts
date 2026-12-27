/** Reading clients and their provisioning, as the client pages show them. */
import { configuredClientDomain } from "@grasp-os/shared/deployer/client-domain";
import type {
  NotStarted,
  ProvisioningView,
} from "@grasp-os/shared/deployer/hosting";
import { eq } from "drizzle-orm";

import { adminDatabase } from "../db/act.ts";
import type { AdminDatabase } from "../db/act.ts";
import { clients } from "../db/schema.ts";
import { needsAttentionOf } from "../hosting/attention.ts";
import { targetRefusalOf } from "../hosting/operation/start.ts";
import { operationStateOf, provisionOf } from "../hosting/operation/state.ts";
import { clientHostingOf } from "../hosting/organization.ts";
import { stageDestinationOf } from "../hosting/placement.ts";
import { targetReleaseOf } from "../rollout/targets.ts";
import { currentRun, isReplaceable } from "../runners.ts";

/**
 * Why client `clientId`'s provisioning hasn't started: it runs on its own
 * premises, the deployer's STAGE names no stage to place it in, its
 * channel has no release yet, or the release it should run can't start
 * it (`targetRefusalOf`); null when nothing keeps it.
 */
export const notStartedOf = async (
  env: Pick<Env, "STAGE" | "RELEASES">,
  db: AdminDatabase,
  clientId: string
): Promise<NotStarted | null> => {
  const { hosting } = await clientHostingOf(db, clientId);
  if (hosting !== "grasp_cloud") {
    return "on_prem";
  }
  if (stageDestinationOf(env) === null) {
    return "no_destination";
  }
  const target = await targetReleaseOf(db, clientId);
  const releaseId = target?.releaseId ?? null;
  return releaseId === null
    ? "no_release"
    : await targetRefusalOf(db, env.RELEASES, releaseId);
};

/** Client `clientId`'s provisioning, or null when the admin has no record of it. */
export const getProvisioning = async (
  env: Env,
  clientId: string
): Promise<ProvisioningView | null> => {
  const db = adminDatabase(env.DB);
  const [client] = await db
    .select({
      name: clients.name,
      channel: clients.channel,
      status: clients.status,
      createdBy: clients.createdBy,
      createdAt: clients.createdAt,
      pinnedReleaseId: clients.pinnedReleaseId,
    })
    .from(clients)
    .where(eq(clients.id, clientId));
  if (client === undefined) {
    return null;
  }
  const domain = configuredClientDomain(env);
  const operation = await provisionOf(db, clientId);
  const state = operationStateOf(client.status, operation);
  const view = {
    clientId,
    hostname: domain === null ? null : `${clientId}.${domain}`,
    client,
    state,
  };
  if (state.setup === null) {
    return {
      ...view,
      stopped: null,
      notStarted: null,
      needsAttention: null,
      phase: "active",
    };
  }
  if (state.last === null) {
    return {
      ...view,
      stopped: null,
      notStarted: await notStartedOf(env, db, clientId),
      needsAttention: null,
      phase: "placing",
    };
  }
  if (state.last.state === "failed") {
    return {
      ...view,
      stopped: {
        step: state.last.step ?? "validated",
        error: operation?.error ?? "unknown",
      },
      notStarted: null,
      needsAttention: await needsAttentionOf(db, clientId),
      phase: "failed",
    };
  }
  const run = await currentRun(env, clientId);
  const gone = run === null || isReplaceable(run.status);
  // Going (`state.last`), its run tells whether it goes: one taken back
  // whose run never started is resumed as one gone.
  if (!gone) {
    return {
      ...view,
      stopped: null,
      notStarted: null,
      needsAttention: null,
      phase: "provisioning",
    };
  }
  return {
    ...view,
    // Its attempt ended without the operation saying why: how it ended.
    stopped: {
      step: state.last.step ?? "validated",
      error: `run_${run?.status ?? "gone"}`,
    },
    notStarted: null,
    needsAttention: await needsAttentionOf(db, clientId),
    phase: "failed",
  };
};
