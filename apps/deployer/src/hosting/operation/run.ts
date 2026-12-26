/**
 * What every phase of an operation works with, and how it records what it
 * did: only while its runner still holds the client.
 */
import type { Stage } from "@grasp-os/shared/names";
import type { ReleaseManifest } from "@grasp-os/shared/release";
import { and, eq } from "drizzle-orm";

import type { CloudflareApi } from "../../cloudflare/api.ts";
import { actIfChanged } from "../../db/act.ts";
import type { AdminDatabase } from "../../db/act.ts";
import { clientProvisions } from "../../db/schema.ts";
import type { ClientDispatcher } from "../../deploy/core-address.ts";
import type { RouterHosts, SmokeOptions } from "../../deploy/router.ts";
import type { DeploySecrets } from "../../deploy/secrets.ts";
import type { ReleaseStore } from "../../releases/import.ts";
import { holdsClient, stillHolds } from "../../runners.ts";
import type { HeldClient } from "../../runners.ts";
import type { destinationOf, ClientPlacement } from "../inventory.ts";
import { progressSchema, ProvisionOperationError } from "./state.ts";
import type { Operation, Progress, ProvisionStep } from "./state.ts";

/** What an operation works with: a deploy's context, without its runner. */
export interface ProvisionContext {
  api: CloudflareApi;
  db: AdminDatabase;
  store: ReleaseStore;
  secrets: DeploySecrets;
  usualHosts?: string;
  now?: () => Date;
  router: {
    hosts: RouterHosts;
    domain: string;
    smoke?: SmokeOptions;
    /**
     * The clients' dispatch namespace, as the router binds it: how a core
     * placed on Workers for Platforms is reached (GRA-283).
     */
    dispatcher?: ClientDispatcher;
    /**
     * The namespace `dispatcher` binds: its stage's
     * (@grasp-os/shared/names, `clientsNamespace`). A core in any other
     * isn't reachable through it. Without it, or with one that is neither
     * stage's, no operation runs (`stage_unset`).
     */
    namespace?: string;
    /** Relay mode for its core's sign-in (src/deploy/context.ts, `oauthRelayOf`). */
    oauthRelay?: Stage;
  };
  /** Reading back what a step wrote (`observed`); tests pass a wait of 0. */
  observe?: { retryDelayMs?: number };
  /** How long a call that changes a client's Workers may wait (`sendHolding`). */
  sendTimeoutMs?: number;
  /** How long a Worker's static files may take to upload (`defaultAssetsTimeoutMs`). */
  assetsTimeoutMs?: number;
}

/**
 * Tries of reading back what a step just wrote. Cloudflare's API can
 * answer from before a write for a moment after it (read-after-write lag),
 * so a script just uploaded can read as missing.
 */
const observeAttempts = 6;
/** The first wait between tries, doubling after: about 31 s in all. */
export const defaultObserveDelayMs = 1000;

/**
 * What `read` answers once `holds` accepts it, tried again with a
 * doubling wait while it doesn't, up to `observeAttempts` tries; then the
 * last answer, for the caller to refuse.
 */
export const observed = async <T>(
  context: ProvisionContext,
  read: () => Promise<T>,
  holds: (value: T) => boolean
): Promise<T> => {
  const delayMs = context.observe?.retryDelayMs ?? defaultObserveDelayMs;
  let value = await read();
  for (
    let attempt = 1;
    attempt < observeAttempts && !holds(value);
    attempt += 1
  ) {
    // oxlint-disable-next-line no-await-in-loop -- waits between tries
    await scheduler.wait(delayMs * 2 ** (attempt - 1));
    // oxlint-disable-next-line no-await-in-loop -- tries in turn
    value = await read();
  }
  return value;
};

/** Throws `runner_replaced` unless `held` still holds its client. */
export const assertHolds = async (
  db: AdminDatabase,
  held: HeldClient
): Promise<void> => {
  if (!(await holdsClient(db, held))) {
    throw new ProvisionOperationError(
      "runner_replaced",
      `${held.runId} no longer holds ${held.clientId}`
    );
  }
};

/** What a run of the operation works on, loaded once. */
export interface Loaded {
  operation: Operation;
  held: HeldClient;
  manifest: ReleaseManifest;
  placement: ClientPlacement;
  destination: Awaited<ReturnType<typeof destinationOf>>;
  accountId: string;
  /** Its Workers for Platforms dispatch namespace. */
  namespace: string;
  client: {
    /** The name staff gave it. */
    name: string;
    generation: number;
    rotationLiveAt: Date | null;
    signIn: string | null;
    /** The onboarding its company starts with, by name; null for all of it. */
    startingFlow: string | null;
    /** When it was added, where it starts closed; null where it starts open. */
    closedFrom: Date | null;
    /**
     * Its address was never published: where it starts closed, core has
     * to say it does before it is (`probe`).
     */
    unpublished: boolean;
    teamsBot: string | null;
    /** Where its data is kept: what its Durable Objects are made in. */
    jurisdiction: "eu" | "none";
  };
  /**
   * When `client` and the settings were about to be read: what core runs
   * once this run's upload of it is observed, as `configuredAt` records it.
   */
  readAt: Date;
  /**
   * The clients' namespace of the admin's own stage (`router.namespace`):
   * the only one it places a client in on Workers for Platforms.
   */
  ownNamespace: string;
}

/** The operation's progress, read afresh. */
export const progressNow = async (
  db: AdminDatabase,
  id: string
): Promise<Progress> => {
  const row = await db
    .select({ progress: clientProvisions.progress })
    .from(clientProvisions)
    .where(eq(clientProvisions.id, id))
    .get();
  return progressSchema.parse(JSON.parse(row?.progress ?? "{}"));
};

/**
 * Records `step` finished, with `progress` when given and what it did,
 * audited, while `held` holds the client; `runner_replaced` otherwise.
 */
export const recordStep = async (
  db: AdminDatabase,
  loaded: Loaded,
  step: ProvisionStep,
  detail: Record<string, number | string> = {},
  progress?: Progress
): Promise<void> => {
  const { operation, held } = loaded;
  const recorded = await actIfChanged(
    db,
    "system",
    db
      .update(clientProvisions)
      .set({
        step,
        status: "running",
        error: null,
        errorDetail: null,
        runId: held.runId,
        updatedAt: new Date(),
        ...(progress === undefined
          ? {}
          : { progress: JSON.stringify(progress) }),
      })
      .where(and(eq(clientProvisions.id, operation.id), stillHolds(held))),
    {
      action: `provision.${step}`,
      clientId: held.clientId,
      target: operation.releaseId,
      detail: { operation: operation.id, run: held.runId, ...detail },
    }
  );
  if (!recorded) {
    await assertHolds(db, held);
    throw new Error(`Operation ${operation.id} is gone`);
  }
};

/**
 * Records progress `progress` alone, while `held` holds the client:
 * what an upload or a delivery observed, before its step finishes.
 */
export const recordProgress = async (
  db: AdminDatabase,
  { operation, held }: Loaded,
  progress: Progress
): Promise<void> => {
  const recorded = await actIfChanged(
    db,
    "system",
    db
      .update(clientProvisions)
      .set({ progress: JSON.stringify(progress), updatedAt: new Date() })
      .where(and(eq(clientProvisions.id, operation.id), stillHolds(held))),
    {
      action: "provision.progress",
      clientId: held.clientId,
      target: operation.releaseId,
      detail: { operation: operation.id, run: held.runId },
    }
  );
  if (!recorded) {
    await assertHolds(db, held);
  }
};

/** `notes` without the apps `dropped` names. */
export const withoutApps = <T>(
  notes: Readonly<Record<string, T>>,
  dropped: readonly string[]
): Record<string, T> =>
  Object.fromEntries(
    Object.entries(notes).filter(([app]) => !dropped.includes(app))
  );
