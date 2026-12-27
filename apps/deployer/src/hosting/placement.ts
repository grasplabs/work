/**
 * Where a client runs, and starting its provisioning there (spec 37.3,
 * 40.1): placing the client and starting (or resuming) its one operation.
 *
 * There is one hosting destination per stage, fixed in code: Grasp's
 * account and the stage's clients' Workers for Platforms namespace
 * (@grasp-os/shared/names). Every Grasp Cloud organization goes there. An
 * on-prem organization is placed nowhere: its install sets itself up
 * (GRA-1291).
 */
import type {
  ClientHostingView,
  NotStarted,
  OrganizationHosting,
  PlacementErrorCode,
  HostingRunStatus,
} from "@grasp-os/shared/deployer/hosting";
import {
  clientsNamespace,
  platformAccountId,
  stageNamed,
} from "@grasp-os/shared/names";
import type { Stage } from "@grasp-os/shared/names";
import { eq } from "drizzle-orm";

import { actIfChanged, adminDatabase } from "../db/act.ts";
import type { Actor, AdminDatabase } from "../db/act.ts";
import { clients, hostingDestinations } from "../db/schema.ts";
import { isManifestRefusal } from "../deploy/release.ts";
import { ProvisionError } from "../provision/errors.ts";
import { targetReleaseOf } from "../rollout/targets.ts";
import { currentRun, hasEnded } from "../runners.ts";
import { InventoryError, placeClient, placementOf } from "./inventory.ts";
import { targetManifest, targetRefusalOf } from "./operation/start.ts";
import {
  ProvisionOperationError,
  operationStateOf,
  provisionOf,
} from "./operation/state.ts";
import { clientHostingOf } from "./organization.ts";
import { provisionPlacedClient } from "./workflow.ts";

/** The id of `stage`'s own shared destination, as its admin records it. */
export const stageDestinationId = (stage: Stage): string =>
  `workers-for-platforms-${stage}`;

/** This deployer's stage's destination; null when its STAGE names no stage. */
export const stageDestinationOf = (env: Pick<Env, "STAGE">): string | null => {
  const stage = stageNamed(env.STAGE);
  return stage === undefined ? null : stageDestinationId(stage);
};

/**
 * Records the deployer's own stage's shared destination when it has none:
 * Grasp's account and the stage's clients' namespace (@grasp-os/shared/names),
 * the place every client of the stage goes. Nothing else ever records it,
 * so without this a new admin has nowhere to put anyone.
 *
 * Here, ahead of every read of the destinations that placing a client
 * depends on (the hosting view and placing itself), rather than at a
 * deploy or a start: a Worker has no start to hook, a deploy can't write
 * the deployer's database through its audit log, and this path is the one
 * no placement can skip. It runs once: the destination, once recorded,
 * is left as it is.
 *
 * A deployer whose STAGE names no stage
 * records nothing, and the namespace is the stage's own, so a staging
 * admin never records production's.
 */
export const ensureStageDestination = async (
  env: Env,
  db: AdminDatabase
): Promise<void> => {
  const stage = stageNamed(env.STAGE);
  if (stage === undefined) {
    return;
  }
  const namespace = clientsNamespace(stage);
  const id = stageDestinationId(stage);
  const now = new Date();
  // Insert only, never over the one with its id: two reads at once create
  // it once, audited once.
  await actIfChanged(
    db,
    "system",
    db
      .insert(hostingDestinations)
      .values({
        id,
        accountId: platformAccountId,
        namespace,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing(),
    {
      action: "destination.create",
      target: id,
      detail: { namespace },
    }
  );
};

/**
 * Its attempt's status as the page shows it (`ClientHostingView["run"]`):
 * a provisioning attempt's own, `gone` for an operation running with no
 * runner, else null.
 */
const attemptOf = (
  current: Awaited<ReturnType<typeof currentRun>>,
  operation: string | undefined
): HostingRunStatus | null => {
  if (current === null) {
    return operation === "running" ? "gone" : null;
  }
  return current.kind === "provision_placed" ? current.status : null;
};

/**
 * What keeps client `clientId`'s provisioning from starting, given what it
 * would start with: the release it should run too, when it can't start
 * it (`targetRefusalOf`).
 */
export const notStartedOf = async (
  env: Pick<Env, "DB" | "RELEASES">,
  hosting: OrganizationHosting,
  destinationId: string | null,
  suggestedReleaseId: string | null
): Promise<NotStarted | null> => {
  if (hosting.hosting !== "grasp_cloud") {
    return "on_prem";
  }
  if (destinationId === null) {
    return "no_destination";
  }
  return suggestedReleaseId === null
    ? "no_release"
    : await targetRefusalOf(
        adminDatabase(env.DB),
        env.RELEASES,
        suggestedReleaseId
      );
};

/** Client `clientId`'s hosting, or null when there's no such client. */
export const getClientHosting = async (
  env: Env,
  clientId: string
): Promise<ClientHostingView | null> => {
  const db = adminDatabase(env.DB);
  const client = await db
    .select({
      id: clients.id,
      status: clients.status,
      offboardedAt: clients.offboardedAt,
    })
    .from(clients)
    .where(eq(clients.id, clientId))
    .get();
  if (client === undefined) {
    return null;
  }
  const placement = await placementOf(db, clientId);
  const hosting = await clientHostingOf(db, clientId);
  const operation = await provisionOf(db, clientId);
  const state = operationStateOf(client.status, operation);
  const current = await currentRun(env, clientId);
  const attempt = attemptOf(current, state.last?.state);
  const destinationId = placement?.destinationId ?? stageDestinationOf(env);
  const target = await targetReleaseOf(db, clientId);
  const suggestedReleaseId =
    state.setup !== null && hosting.hosting === "grasp_cloud"
      ? (target?.releaseId ?? null)
      : null;
  return {
    clientId,
    hosting,
    placement:
      placement === undefined
        ? null
        : {
            destinationId: placement.destinationId,
            placedBy: placement.placedBy,
            placedAt: placement.placedAt,
          },
    destinationId,
    state,
    offboardedAt: client.offboardedAt,
    operation:
      operation === undefined
        ? null
        : {
            releaseId: operation.releaseId,
            previousReleaseId: operation.previousReleaseId,
            error: operation.error,
            startedBy: operation.startedBy,
            updatedAt: operation.updatedAt,
          },
    suggestedReleaseId,
    notStarted:
      state.setup !== null && state.last === null
        ? await notStartedOf(env, hosting, destinationId, suggestedReleaseId)
        : null,
    run: attempt,
    going: attempt !== null && !hasEnded(attempt),
  };
};

export class PlacementError extends Error {
  readonly code: PlacementErrorCode;

  constructor(code: PlacementErrorCode, message: string) {
    super(message);
    this.name = "PlacementError";
    this.code = code;
  }
}

/**
 * Places client `input.clientId`, as `staff`, unless it's placed already,
 * and starts provisioning it on the release it should run, its pin or
 * its channel's (src/rollout/desired.ts), or resumes the operation it has
 * on that release (`provisionPlacedClient`). Refused while its channel has
 * no release (`no_release`). An unplaced client goes in
 * its stage's destination; a placed one stays where it is. Everything is
 * checked before the client is placed, since a placement is for good:
 * that it runs in Grasp's cloud, is still being provisioned and isn't
 * being worked on, and that an operation may go to the release
 * (`targetManifest`), before the client is claimed or anything recorded:
 * a release that can't start it changes nothing. Returns the attempt's
 * id.
 */
export const placeAndProvision = async (
  env: Env,
  staff: Actor,
  input: { clientId: string }
): Promise<string> => {
  const db = adminDatabase(env.DB);
  const { clientId } = input;
  const client = await db
    .select({ status: clients.status })
    .from(clients)
    .where(eq(clients.id, clientId))
    .get();
  if (client === undefined) {
    throw new ProvisionOperationError(
      "client_unknown",
      `No client ${clientId}`
    );
  }
  if (client.status !== "provisioning") {
    throw new ProvisionError(
      "not_provisioning",
      `Client ${clientId} is ${client.status}`
    );
  }
  // Grasp's cloud provisions only what it hosts: an on-prem install sets
  // itself up and connects (GRA-1291).
  const { hosting } = await clientHostingOf(db, clientId);
  if (hosting !== "grasp_cloud") {
    throw new PlacementError(
      "hosted_on_prem",
      `Client ${clientId} runs on its own premises`
    );
  }
  const run = await currentRun(env, clientId);
  if (run !== null && !hasEnded(run.status)) {
    throw new ProvisionError(
      "already_running",
      `Client ${clientId} is being worked on already`
    );
  }
  // An ended run of placed provisioning is this path's own, for a retry to
  // take over; any other kind's is left for its own path to resume.
  if (run !== null && run.kind !== "provision_placed") {
    throw new PlacementError(
      "other_run_held",
      `Client ${clientId}'s last run, ${run.runId}, is a ${run.kind} run`
    );
  }
  const target = await targetReleaseOf(db, clientId);
  const releaseId = target?.releaseId ?? null;
  if (releaseId === null) {
    throw new PlacementError(
      "no_release",
      `Promote a release to ${target?.channel ?? "its channel"} first`
    );
  }
  await targetManifest(db, env.RELEASES, releaseId);
  if ((await placementOf(db, clientId)) === undefined) {
    const destinationId = stageDestinationOf(env);
    if (destinationId === null) {
      throw new PlacementError(
        "no_destination",
        "The deployer's STAGE names no stage, so it has no destination"
      );
    }
    await ensureStageDestination(env, db);
    await placeClient(db, staff, { clientId, destinationId });
  }
  return await provisionPlacedClient(env, staff, clientId, releaseId);
};

/** What each placement refusal says of why provisioning didn't start. */
const notStartedCodes: Readonly<Record<PlacementErrorCode, string>> = {
  no_destination: "no_destination",
  no_release: "no_release",
  other_run_held: "other_run_held",
  hosted_on_prem: "on_prem",
};

/**
 * Starts provisioning client `clientId`, as `staff`, when nothing keeps
 * it: in its stage's destination, on the release it should run
 * (`placeAndProvision`). What adding a client does at once, so a client
 * with somewhere to go and a release to go with is never left waiting
 * for a click. Answers the attempt's id, or why it didn't start: no
 * destination or release (`NotStarted`), or the refusal's code, a
 * release's manifest refused (`release_format_retired`,
 * `release_blob_mismatch`) among them.
 */
export const provisionIfReady = async (
  env: Env,
  staff: Actor,
  clientId: string
): Promise<
  { runId: string; notStarted: null } | { runId: null; notStarted: string }
> => {
  try {
    const runId = await placeAndProvision(env, staff, { clientId });
    return { runId, notStarted: null };
  } catch (error) {
    if (error instanceof PlacementError) {
      return { runId: null, notStarted: notStartedCodes[error.code] };
    }
    if (
      error instanceof InventoryError ||
      error instanceof ProvisionOperationError ||
      error instanceof ProvisionError ||
      isManifestRefusal(error)
    ) {
      return { runId: null, notStarted: error.code };
    }
    throw error;
  }
};
