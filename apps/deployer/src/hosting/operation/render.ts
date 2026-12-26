/**
 * How a release's Workers are made for one client: its inventory's
 * bindings, its vars and its secrets.
 */
import { platformWorkerName, stageOfNamespace } from "@grasp-os/shared/names";
import type { Stage } from "@grasp-os/shared/names";
import type { ReleaseManifest, WorkerEntry } from "@grasp-os/shared/release";

import { teamsBotOf, teamsBotVars } from "../../clients/teams-bot.ts";
import type { ScriptTarget } from "../../cloudflare/workers.ts";
import {
  clientRuntimeProfile,
  derivedCoreConfig,
} from "../../deploy/core-config.ts";
import { configuredCoreVars } from "../../deploy/core-vars.ts";
import { sealedWorkerSecrets } from "../../deploy/sealed-secrets.ts";
import { workerSecrets } from "../../deploy/secrets.ts";
import type { DeploySecrets } from "../../deploy/secrets.ts";
import { deployOrder } from "../../deploy/versions.ts";
import { renderClientWorker } from "../inventory.ts";
import type { ClientResource, RenderOptions } from "../inventory.ts";
import type { Loaded, ProvisionContext } from "./run.ts";
import { appSchema, ProvisionOperationError } from "./state.ts";
import type { App } from "./state.ts";

/**
 * Binding kinds Cloudflare documents for Workers for Platforms user
 * Workers: D1, R2 and Durable Objects (configuration/bindings), and static assets
 * (configuration/static-assets), and what the GRA-430 run
 * on a real namespace (28 Oct) qualified: the Worker Loader, version
 * metadata and a service binding, which renders to the gateway (a user
 * Worker can't bind another, 10143; `renderOptionsOf`), with a named
 * entrypoint and props too (qualified on a real namespace, 3 Dec, with a
 * throwaway pair), and so does a `send_email` binding: to the gateway's
 * `Mail`. The vars and secrets the admin adds go in the upload's own
 * metadata.
 */
const wfpBindings: ReadonlySet<string> = new Set([
  "d1",
  "r2_bucket",
  "durable_object_namespace",
  "assets",
  "worker_loader",
  "version_metadata",
  "service",
  "send_email",
]);

/** The stage of the deployer's own namespace; an operation runs only with one (`stage_unset`). */
export const ownStageOf = (loaded: Loaded): Stage => {
  const stage = stageOfNamespace(loaded.ownNamespace);
  if (stage === undefined) {
    throw new ProvisionOperationError(
      "stage_unset",
      "The deployer's STAGE is neither staging nor production: it runs no operation"
    );
  }
  return stage;
};

/**
 * How `loaded`'s destination takes a Worker's bindings: in a Workers for
 * Platforms namespace, a service binding binds the gateway, with props
 * naming the client's own connect (GRA-1217), and a `send_email` binding
 * the gateway's `Mail`, with props naming the client.
 */
export const renderOptionsOf = (loaded: Loaded): RenderOptions => ({
  gateway: platformWorkerName("gateway", ownStageOf(loaded)),
  durableObjects: loaded.client.jurisdiction,
});

/** The release's Worker `app`. */
export const workerOf = (manifest: ReleaseManifest, app: App): WorkerEntry => {
  const worker = manifest.workers[app];
  if (worker === undefined) {
    throw new ProvisionOperationError(
      "unknown_worker",
      `The release has no ${app} Worker`
    );
  }
  return worker;
};

/** The release's Workers in the order they go live: connect, then core. */
export const appsOf = (manifest: ReleaseManifest): App[] =>
  deployOrder(manifest.workers).map((app) => {
    const parsed = appSchema.safeParse(app);
    if (!parsed.success) {
      throw new ProvisionOperationError(
        "unknown_worker",
        `The admin doesn't provision the Worker ${app}`
      );
    }
    return parsed.data;
  });

/** Where Worker `app`'s script is in the client's destination. */
export const targetOf = (
  loaded: Loaded,
  inventory: readonly ClientResource[],
  app: App
): ScriptTarget => {
  const worker = workerOf(loaded.manifest, app);
  return {
    accountId: loaded.accountId,
    scriptName: renderClientWorker(
      worker,
      loaded.placement,
      inventory,
      renderOptionsOf(loaded)
    ).scriptName,
    namespace: loaded.namespace,
  };
};

/**
 * Throws unless the destination can run `worker` as the release declares
 * it: in a Workers for Platforms namespace only documented bindings and
 * no cron triggers.
 */
export const assertRunnable = (loaded: Loaded, worker: WorkerEntry): void => {
  // The admin's own stage's namespace alone: a staging admin never places
  // a client among production's, nor production's among staging's, with
  // the deployer token they'd share (@grasp-os/shared/names).
  if (loaded.namespace !== loaded.ownNamespace) {
    throw new ProvisionOperationError(
      "destination_other_stage",
      `${loaded.destination.id}'s namespace ${loaded.namespace} isn't the deployer's own, ${loaded.ownNamespace}`
    );
  }
  const unqualified = worker.bindings.find(
    ({ type }) => !wfpBindings.has(type)
  );
  if (unqualified !== undefined) {
    throw new ProvisionOperationError(
      "wfp_binding_unqualified",
      `${worker.name}'s ${unqualified.name} is a ${unqualified.type} binding, which Workers for Platforms doesn't document for user Workers`
    );
  }
  if (worker.crons.length > 0) {
    throw new ProvisionOperationError(
      "wfp_schedule_unqualified",
      `${worker.name} has cron triggers, which Workers for Platforms doesn't document for user Workers`
    );
  }
};

/**
 * Core's vars: its derived sign-in and runtime profile, the platform's AI
 * settings, checked against the AI provider keys connect gets, and the
 * change core records.
 */
export const coreVarsOf = (
  context: ProvisionContext,
  loaded: Loaded
): Record<string, unknown> => {
  const derived = derivedCoreConfig({
    clientId: loaded.held.clientId,
    name: loaded.client.name,
    stage: ownStageOf(loaded),
    signIn: loaded.client.signIn,
    startingFlow: loaded.client.startingFlow,
    closedFrom: loaded.client.closedFrom,
    domain: context.router.domain,
    ...(context.router.oauthRelay === undefined
      ? {}
      : { oauthRelay: context.router.oauthRelay }),
  });
  return configuredCoreVars(loaded.held.clientId, derived, {
    by: loaded.operation.startedBy,
    // What started it: a release, or new settings or secrets on the
    // release it runs, as its core records it in its Activity.
    what: loaded.operation.what ?? "release",
    release: loaded.operation.releaseId,
    // When the operation started: the same however often it's resumed.
    at: loaded.operation.createdAt.toISOString(),
  });
};

/** Only an unrestricted client may use standard processing. */
const webSearchVars = (secrets: DeploySecrets, jurisdiction: "eu" | "none") => {
  if (
    secrets.shared.connect?.LINKUP_API_KEY === undefined ||
    (jurisdiction !== "none" && secrets.linkupEuZdrApproved !== true)
  ) {
    return {};
  }
  return {
    LINKUP_PROCESSING_POLICY:
      jurisdiction === "none" ? "standard" : "eu-zdr-approved",
    // $2 per organization per UTC day, metered by Connect.
    WEB_SEARCH_DAILY_MILLIDOLLARS: "2000",
  };
};

/**
 * The vars Worker `app` runs with: core's (`coreVarsOf`, read once and
 * passed as `core`), connect's runtime profile, which it runs client
 * connectors only under, the client's Teams bot on connect and core, as
 * a deploy gives them (src/clients/teams-bot.ts), and, on staging set up
 * for it, the providers whose platform features go to their usual host
 * (`ProvisionContext.usualHosts`). Every deploy uploads both Workers with
 * these, so a client's connect has them from its next release on.
 */
export const varsOf = (
  context: ProvisionContext,
  loaded: Loaded,
  app: App,
  core: Readonly<Record<string, unknown>>
): Record<string, unknown> => ({
  ...(app === "core"
    ? core
    : {
        RUNTIME_PROFILE: clientRuntimeProfile,
        ...webSearchVars(context.secrets, loaded.client.jurisdiction),
      }),
  // On both Workers alike: core routes a platform feature by it and
  // connect pins the request to the same host.
  ...(context.usualHosts === undefined
    ? {}
    : { PLATFORM_AI_USUAL_HOSTS: context.usualHosts }),
  ...teamsBotVars(app, teamsBotOf(loaded.client.teamsBot)),
});

/** The secrets Worker `app` runs with: the client's derived and sealed ones, and the shared ones it needs. */
export const secretsOf = async (
  context: ProvisionContext,
  loaded: Loaded,
  app: App
) =>
  await workerSecrets(
    app,
    workerOf(loaded.manifest, app),
    context.secrets,
    {
      id: loaded.held.clientId,
      generation: loaded.client.generation,
      rotationLiveAt: loaded.client.rotationLiveAt,
    },
    context.now?.() ?? new Date(),
    await sealedWorkerSecrets(
      context.db,
      context.secrets.clientKey,
      loaded.held.clientId,
      app
    )
  );
