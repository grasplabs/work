/**
 * A client's own Grasp as the admin runs it, read for the admin's Setup
 * section (the admin's src/admin/setup.tsx): its provisioning, its account and what
 * the deployer last made live there, every deploy, the releases it can
 * get and its last deploy, how its people sign in, its
 * secrets, and what staff did to it by hand. All of it is what the
 * admin itself recorded in D1, read with the client pages' own queries
 * where they have one; nothing here asks its account or its core.
 */
import type { ProvisioningView } from "@grasp-os/shared/deployer/hosting";
import type {
  ClientSetup,
  SetupSealedSecret,
  SetupWorker,
} from "@grasp-os/shared/deployer/organizations";
import { eq } from "drizzle-orm";

import { adminDatabase } from "../db/act.ts";
import type { AdminDatabase } from "../db/act.ts";
import {
  clientDeploys,
  clientProvisions,
  clients,
  clientSealedSecrets,
  clientWorkers,
} from "../db/schema.ts";
import { deployableManifest, needsNewerAdmin } from "../deploy/release.ts";
import type { ManifestStore } from "../deploy/release.ts";
import { bucketNames, databaseNames } from "../deploy/resources.ts";
import { getProvisioning } from "../provision/queries.ts";
import { listReleases } from "../releases/queries.ts";
import { clientProgressOf } from "../rollout/progress.ts";
import { secretsBehindOf } from "../rollout/shared-secrets.ts";
import { targetReleaseOf } from "../rollout/targets.ts";
import {
  isWindowOpen,
  nextWindowOpening,
  windowClosing,
  windowOf,
} from "../rollout/windows.ts";
import { clientHistory, clientSettings } from "./queries.ts";
import { daysUntil } from "./teams-bot.ts";

/** How many releases the section lists: the newest. */
export const setupReleaseLimit = 10;

/** The release client `clientId` ran before the deploy under way, when that deploy changes its release; null otherwise. */
const movingFromOf = async (
  db: AdminDatabase,
  clientId: string
): Promise<string | null> => {
  const row = await db
    .select({
      previous: clientProvisions.previousReleaseId,
      what: clientProvisions.what,
    })
    .from(clientProvisions)
    .where(eq(clientProvisions.clientId, clientId))
    .get();
  // Only a change of release has a release before it to serve meanwhile:
  // a redeploy of the same release (its settings, new shared secrets)
  // keeps the one before the last change, which it doesn't run.
  return row?.what === "release" ? (row.previous ?? null) : null;
};

/**
 * Where client `provisioning` stands in its rollout, and what it ran
 * before a deploy under way. `waits` is whether the release it should run
 * waits for the admin, as Setup read it (`targetOf`): read once, so
 * "Should run" and "Where it is" agree.
 */
const standingOf = async (
  env: Env,
  provisioning: ProvisioningView,
  {
    deploy,
    waits,
  }: { deploy: ClientSetup["deploy"]; waits: ReadonlyMap<string, boolean> },
  now: Date
): Promise<Pick<ClientSetup, "standing" | "movingFrom">> => {
  const { clientId, state } = provisioning;
  return {
    standing: state.live
      ? await clientProgressOf(env, clientId, now, waits)
      : null,
    movingFrom:
      deploy?.status === "deploying"
        ? await movingFromOf(adminDatabase(env.DB), clientId)
        : null,
  };
};

/** When a client takes deploys at `now`, from its stored window (`ClientSetup["maintenance"]`). */
const maintenanceOf = (
  stored:
    | {
        maintenanceWindow: string | null;
        outsideWindowReleaseId: string | null;
      }
    | undefined,
  now: Date,
  secretsBehind: boolean
): ClientSetup["maintenance"] => {
  const window = windowOf(stored?.maintenanceWindow ?? null);
  return {
    window,
    open: window === null || isWindowOpen(window, now),
    opensAt: window === null ? null : (nextWindowOpening(window, now) ?? null),
    closesAt: window === null ? null : (windowClosing(window, now) ?? null),
    outsideWindowReleaseId: stored?.outsideWindowReleaseId ?? null,
    secretsBehind,
  };
};

const workersOf = async (
  db: AdminDatabase,
  clientId: string
): Promise<SetupWorker[]> => {
  const rows = await db
    .select({
      worker: clientWorkers.worker,
      scriptName: clientWorkers.scriptName,
      releaseId: clientWorkers.releaseId,
      versionId: clientWorkers.versionId,
      deployedAt: clientWorkers.deployedAt,
    })
    .from(clientWorkers)
    .where(eq(clientWorkers.clientId, clientId));
  return rows.toSorted((a, b) => a.worker.localeCompare(b.worker));
};

/** Who set each of client `clientId`'s sealed secrets, and when: only these columns, never `sealed`. */
const sealedSecretsOf = async (
  db: AdminDatabase,
  clientId: string
): Promise<SetupSealedSecret[]> =>
  await db
    .select({
      name: clientSealedSecrets.name,
      setBy: clientSealedSecrets.setBy,
      setAt: clientSealedSecrets.setAt,
    })
    .from(clientSealedSecrets)
    .where(eq(clientSealedSecrets.clientId, clientId))
    .orderBy(clientSealedSecrets.name);

/**
 * What release `releaseId` keeps in an account, as its manifest names it;
 * null for none, or one of a retired format, whose operation says why it
 * stopped.
 */
const resourcesOf = async (
  db: AdminDatabase,
  store: ManifestStore,
  releaseId: string | null
): Promise<ClientSetup["resources"]> => {
  const manifest =
    releaseId === null ? null : await deployableManifest(db, store, releaseId);
  if (manifest === null) {
    return null;
  }
  return {
    databases: databaseNames(manifest),
    buckets: bucketNames(manifest),
  };
};

/** The release client `clientId` should run, and whether it waits for the admin to be updated. */
const targetOf = async (
  db: AdminDatabase,
  store: ManifestStore,
  clientId: string
): Promise<{ target: string | null; waits: boolean }> => {
  const targeted = await targetReleaseOf(db, clientId);
  const target = targeted?.releaseId ?? null;
  return { target, waits: await needsNewerAdmin(db, store, target) };
};

/** Client `clientId`'s last deploy by the rollout pass. */
const deployOf = async (
  db: AdminDatabase,
  clientId: string
): Promise<ClientSetup["deploy"]> =>
  (await db
    .select({
      releaseId: clientDeploys.releaseId,
      status: clientDeploys.status,
      error: clientDeploys.error,
      startedAt: clientDeploys.startedAt,
    })
    .from(clientDeploys)
    .where(eq(clientDeploys.clientId, clientId))
    .get()) ?? null;

/** Client `clientId`'s own Grasp, or null when the admin has neither its record nor a run. */
export const getClientSetup = async (
  env: Env,
  clientId: string,
  now: Date
): Promise<ClientSetup | null> => {
  const provisioning = await getProvisioning(env, clientId);
  if (provisioning === null) {
    return null;
  }
  const db = adminDatabase(env.DB);
  const [account] = await db
    .select({
      generation: clients.generation,
      rotatedAt: clients.rotatedAt,
      rotationLiveAt: clients.rotationLiveAt,
      configChangedAt: clients.configChangedAt,
      maintenanceWindow: clients.maintenanceWindow,
      outsideWindowReleaseId: clients.outsideWindowReleaseId,
    })
    .from(clients)
    .where(eq(clients.id, clientId));
  const [
    settings,
    sealedSecrets,
    workers,
    listed,
    deploy,
    history,
    { target, waits },
  ] = await Promise.all([
    clientSettings(db, clientId),
    sealedSecretsOf(db, clientId),
    workersOf(db, clientId),
    listReleases(db),
    // Taken back, its last deploy is from before it was offboarded: none
    // of what it does now.
    provisioning.state.setup === "returning"
      ? Promise.resolve(null)
      : deployOf(db, clientId),
    clientHistory(db, clientId),
    targetOf(db, env.RELEASES, clientId),
  ]);
  // Core's release is the one its people meet.
  const runs =
    workers.find(({ worker }) => worker === "core")?.releaseId ?? null;
  return {
    provisioning,
    account:
      account === undefined
        ? null
        : {
            generation: account.generation,
            rotatedAt: account.rotatedAt,
            rotationLiveAt: account.rotationLiveAt,
            configChangedAt: account.configChangedAt,
          },
    signIn: settings?.signIn ?? null,
    teamsBot: settings?.teamsBot ?? null,
    teamsBotSecretDays:
      settings?.teamsBot === null || settings?.teamsBot === undefined
        ? null
        : daysUntil(settings.teamsBot.secretExpiresOn, new Date()),
    configPending: settings?.configPending ?? false,
    sealedSecrets,
    workers,
    resources: await resourcesOf(db, env.RELEASES, runs),
    releases: listed.releases
      .slice(0, setupReleaseLimit)
      .map(({ id, notes, builtAt }) => ({ id, notes, builtAt })),
    pinChoices: listed.releases.map(({ id, notes }) => ({ id, notes })),
    newestReleaseId: listed.releases[0]?.id ?? null,
    moreReleases:
      listed.releases.length > setupReleaseLimit || listed.older !== null,
    target,
    targetWaitsForAdmin: waits,
    ...(await standingOf(
      env,
      provisioning,
      { deploy, waits: new Map(target === null ? [] : [[target, waits]]) },
      now
    )),
    readAt: now,
    maintenance: maintenanceOf(
      account,
      now,
      await secretsBehindOf(env, db, clientId)
    ),
    deploy,
    history,
  };
};
