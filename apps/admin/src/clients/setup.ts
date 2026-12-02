/**
 * A client's own Grasp as the admin runs it, read for the admin's Setup
 * section (src/admin/setup.tsx): its provisioning, its account and what
 * the admin last made live there, every deploy, the releases it can
 * get and its last deploy, how its people sign in, its
 * secrets, and what staff did to it by hand. All of it is what the
 * admin itself recorded in D1, read with the client pages' own queries
 * where they have one; nothing here asks its account or its core.
 */
import "@tanstack/react-start/server-only";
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
import { signInApps } from "../deploy/context.ts";
import { staffWindowOf } from "../deploy/core-config.ts";
import type { StaffWindow } from "../deploy/core-config.ts";
import { importedManifest } from "../deploy/release.ts";
import type { ManifestStore } from "../deploy/release.ts";
import { bucketNames, databaseNames } from "../deploy/resources.ts";
import { getProvisioning } from "../provision/queries.ts";
import type { ProvisioningView } from "../provision/queries.ts";
import { listReleases } from "../releases/queries.ts";
import { clientProgressOf } from "../rollout/progress.ts";
import type { ClientProgress } from "../rollout/progress.ts";
import { secretsBehindOf } from "../rollout/shared-secrets.ts";
import { isConfigPending, targetReleaseOf } from "../rollout/targets.ts";
import {
  isWindowOpen,
  nextWindowOpening,
  windowClosing,
  windowOf,
} from "../rollout/windows.ts";
import type { MaintenanceWindow } from "../rollout/windows.ts";
import { clientHistory, clientSettings } from "./queries.ts";
import type { HistoryEntry } from "./queries.ts";
import type { ClientSignInRecord } from "./sign-in-schema.ts";
import { daysUntil } from "./teams-bot.ts";
import type { TeamsBot } from "./teams-bot.ts";
import type { WatchedSignals } from "./watch-signals.ts";
import { lastWatched } from "./watch.ts";

/** How many releases the section lists: the newest. */
export const setupReleaseLimit = 10;

/** A Worker the admin deployed to the client, and what it last made live there. */
export interface SetupWorker {
  worker: "core" | "connect";
  scriptName: string;
  releaseId: string | null;
  versionId: string | null;
  deployedAt: Date | null;
}

/** A secret staff sealed for the client, as the Setup shows it: never its value. */
export interface SetupSealedSecret {
  name: (typeof clientSealedSecrets.name.enumValues)[number];
  setBy: string;
  setAt: Date;
}

/** A client's own Grasp, as the Setup section shows it. */
export interface ClientSetup {
  provisioning: ProvisioningView;
  account: {
    generation: number;
    rotatedAt: Date | null;
    rotationLiveAt: Date | null;
    configChangedAt: Date | null;
  } | null;
  /** How its people sign in, as its record has it; null without one. */
  signIn: ClientSignInRecord | null;
  /** Its own Teams bot (src/clients/teams-bot.ts); null when it has none. */
  teamsBot: TeamsBot | null;
  /**
   * Days until its Teams bot's secret expires, read now: negative once it
   * has; null without a bot. Microsoft refuses every send once it has, and
   * Stephen goes silent in Teams.
   */
  teamsBotSecretDays: number | null;
  /** Whether a change to what a deploy sets on its core waits for its next deploy. */
  configPending: boolean;
  /** Grasp's staff window on it (`staffWindowSetupOf`). */
  staffWindow: StaffWindowSetup;
  /**
   * The secrets of its own staff sealed for it, such as its Teams bot's
   * (src/deploy/sealed-secrets.ts): who set each and when, never the
   * value, sealed or not, so nothing of it reaches the page.
   */
  sealedSecrets: SetupSealedSecret[];
  /**
   * What the admin's watch last read of how its Stephen fares
   * (src/clients/watch.ts), and when; null before it read any.
   */
  watched: { readAt: Date; signals: WatchedSignals } | null;
  workers: SetupWorker[];
  /**
   * What the release it runs keeps in its account: its databases and
   * buckets as that release's manifest names them. Null before anything
   * is live there.
   */
  resources: { databases: string[]; buckets: string[] } | null;
  /** The newest imported releases, newest first: the latest `setupReleaseLimit`. */
  releases: {
    id: string;
    notes: string;
    builtAt: Date;
  }[];
  /**
   * The imported releases it can be pinned to, newest first: those whose
   * bundle is kept, read with `releases` from the same list.
   */
  pinChoices: { id: string; notes: string }[];
  /** The newest release of all, whether or not it is listed. */
  newestReleaseId: string | null;
  /** Whether the admin has older releases than those. */
  moreReleases: boolean;
  /** The release it should run (src/rollout/desired.ts); null while its channel has none. */
  target: string | null;
  /**
   * Where it stands in its channel's rollout, its row as Platform shows
   * it (no place in line: that takes its whole channel); null for one not
   * live.
   */
  standing: ClientProgress | null;
  /**
   * The release it ran before the deploy under way, which it serves until
   * that one is checked; null when none is under way, or none is known.
   */
  movingFrom: string | null;
  /** When it was read: what its times are said against (today's or another day's). */
  readAt: Date;
  /**
   * When it takes deploys (src/rollout/windows.ts): its maintenance
   * window, null for any time; whether it's open now and when it next
   * opens; and the release staff let deploy outside it, if any.
   */
  maintenance: {
    window: MaintenanceWindow | null;
    open: boolean;
    opensAt: Date | null;
    /**
     * When the window open now, else the next, closes: its length after it
     * opened, so an hour off its set closing time on the night the clocks
     * change. Null without a window.
     */
    closesAt: Date | null;
    outsideWindowReleaseId: string | null;
    /**
     * Whether the shared secrets it was given are behind Secrets Store's:
     * a deploy of the release it runs would deliver new ones, which wait
     * for the window too unless let through.
     */
    secretsBehind: boolean;
  };
  /** Its last deploy by the rollout pass (src/rollout/scheduler.ts); null before any. */
  deploy: {
    releaseId: string;
    status: (typeof clientDeploys.status.enumValues)[number];
    error: string | null;
    startedAt: Date;
  } | null;
  /**
   * Everything the audit log keeps of it, the newest first: staff's
   * changes and its provisioning and deploys, the latest
   * `historyLimit` (src/clients/queries.ts).
   */
  history: HistoryEntry[];
}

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

/** Where client `provisioning` stands in its rollout, and what it ran before a deploy under way. */
const standingOf = async (
  env: Env,
  provisioning: ProvisioningView,
  deploy: ClientSetup["deploy"],
  now: Date
): Promise<Pick<ClientSetup, "standing" | "movingFrom">> => {
  const { clientId, client } = provisioning;
  return {
    standing:
      client.status === "active"
        ? await clientProgressOf(env, clientId, now)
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

/** What release `releaseId` keeps in an account, as its manifest names it. */
const resourcesOf = async (
  db: AdminDatabase,
  store: ManifestStore,
  releaseId: string | null
): Promise<ClientSetup["resources"]> => {
  const manifest =
    releaseId === null ? null : await importedManifest(db, store, releaseId);
  if (manifest === null) {
    return null;
  }
  return {
    databases: databaseNames(manifest),
    buckets: bucketNames(manifest),
  };
};

/** Grasp's staff window on a client, as its Setup shows it. */
export interface StaffWindowSetup {
  /** As staff last opened it; null while none is kept. Its core has it once applied. */
  window: StaffWindow | null;
  /** Whether it is open now: kept, and not yet past its end. */
  open: boolean;
  /**
   * Whether its core has it: open, and its core went live with its
   * settings as read after the window was opened. A later change of
   * another setting that still waits for a deploy doesn't take it back.
   */
  live: boolean;
  /**
   * Whether the admin knows Grasp's staff and Entra app, so the staff it
   * lists can also sign in to the company's site while it is open.
   */
  staffSignIn: boolean;
}

/** Client `clientId`'s staff window, read now. */
const staffWindowSetupOf = async (
  env: Env,
  db: AdminDatabase,
  clientId: string
): Promise<StaffWindowSetup> => {
  const [row] = await db
    .select({ staffWindow: clients.staffWindow })
    .from(clients)
    .where(eq(clients.id, clientId));
  const window = staffWindowOf(row?.staffWindow ?? null);
  const apps = signInApps(env);
  const open = window !== null && Date.parse(window.until) > Date.now();
  return {
    window,
    open,
    live:
      open && !(await isConfigPending(db, clientId, new Date(window.opened))),
    staffSignIn: apps.staff !== undefined && apps.entraClientId !== undefined,
  };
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
    watched,
    staffWindow,
  ] = await Promise.all([
    clientSettings(db, clientId),
    sealedSecretsOf(db, clientId),
    workersOf(db, clientId),
    listReleases(db),
    deployOf(db, clientId),
    clientHistory(db, clientId),
    lastWatched(env, clientId),
    staffWindowSetupOf(env, db, clientId),
  ]);
  const target = await targetReleaseOf(db, clientId);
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
    staffWindow,
    sealedSecrets,
    watched,
    workers,
    resources: await resourcesOf(db, env.RELEASES, runs),
    releases: listed.releases
      .slice(0, setupReleaseLimit)
      .map(({ id, notes, builtAt }) => ({ id, notes, builtAt })),
    pinChoices: listed.releases
      .filter(({ bundleDeletedAt }) => bundleDeletedAt === null)
      .map(({ id, notes }) => ({ id, notes })),
    newestReleaseId: listed.releases[0]?.id ?? null,
    moreReleases:
      listed.releases.length > setupReleaseLimit || listed.older !== null,
    target: target?.releaseId ?? null,
    ...(await standingOf(env, provisioning, deploy, now)),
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
