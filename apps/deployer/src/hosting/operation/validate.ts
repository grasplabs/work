/**
 * Reading what each phase works on, and the operation's first step:
 * refusing what can't run before anything changes.
 */
import { eq } from "drizzle-orm";

import type { AdminDatabase } from "../../db/act.ts";
import { clients } from "../../db/schema.ts";
import type { ManifestStore } from "../../deploy/release.ts";
import { checkBindingNames } from "../../deploy/upload.ts";
import type { HeldClient } from "../../runners.ts";
import {
  allocateClientResources,
  destinationOf,
  InventoryError,
  placementOf,
} from "../inventory.ts";
import {
  appsOf,
  assertRunnable,
  coreVarsOf,
  secretsOf,
  varsOf,
  workerOf,
} from "./render.ts";
import { assertHolds, recordStep } from "./run.ts";
import type { Loaded, ProvisionContext } from "./run.ts";
import { targetManifest } from "./start.ts";
import { hasBeenLive, ProvisionOperationError } from "./state.ts";
import type { Operation } from "./state.ts";

/**
 * Loads client `held.clientId`'s `operation` to run. Refused unless the
 * client is recorded, placed in a Cloudflare destination and its release
 * imported.
 */
export const load = async (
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
export const checkWorkers = async (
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
export const validate = async (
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
