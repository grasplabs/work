/**
 * Uploading one Worker of a client, once, and recording what it runs.
 */
import { errorName, log } from "@grasp-os/shared/log";
import type { WorkerEntry } from "@grasp-os/shared/release";
import { and, eq, sql } from "drizzle-orm";

import { isRefusedOutright } from "../../cloudflare/api.ts";
import {
  isUploadReplay,
  removeTargetSecrets,
  secretNamesOf,
  targetMigrationState,
  targetSettings,
  uploadTargetAssets,
  uploadTargetScript,
} from "../../cloudflare/workers.ts";
import type {
  ScriptTarget,
  TargetSettings,
  TargetState,
  WorkerUpload,
} from "../../cloudflare/workers.ts";
import { actIfChanged } from "../../db/act.ts";
import type { AdminDatabase } from "../../db/act.ts";
import { clientProvisions, clientWorkers } from "../../db/schema.ts";
import { DeployError, errorCode, startupRefusal } from "../../deploy/errors.ts";
import { sharedSecretPrints } from "../../deploy/secrets.ts";
import {
  liveDigest,
  renderedWorkerUpload,
  uploadFingerprint,
  workerAssets,
} from "../../deploy/upload.ts";
import { pendingMigrations } from "../../deploy/versions.ts";
import { stillHolds } from "../../runners.ts";
import { renderClientWorker } from "../inventory.ts";
import type { ClientResource } from "../inventory.ts";
import {
  coreVarsOf,
  ownStageOf,
  renderOptionsOf,
  secretsOf,
  targetOf,
  varsOf,
  workerOf,
} from "./render.ts";
import {
  assertHolds,
  observed,
  progressNow,
  recordProgress,
  recordStep,
  withoutApps,
} from "./run.ts";
import type { Loaded, ProvisionContext } from "./run.ts";
import { othersSettled, sendHolding } from "./sends.ts";
import type { MarkedUpload } from "./sends.ts";
import { ProvisionOperationError } from "./state.ts";
import type { App, ChangeKind, Progress } from "./state.ts";

/** The version recorded live for `app` of the client `loaded` holds; null when none. */
const recordedVersionOf = async (
  db: AdminDatabase,
  loaded: Loaded,
  app: App
): Promise<string | null> => {
  const row = await db
    .select({ versionId: clientWorkers.versionId })
    .from(clientWorkers)
    .where(
      and(
        eq(clientWorkers.clientId, loaded.held.clientId),
        eq(clientWorkers.worker, app)
      )
    )
    .get();
  return row?.versionId ?? null;
};

/**
 * Notes on `progress` the version recorded live for `app` in a namespace
 * as this run reaches its upload step (`recordedBefore`), and records it:
 * the step clears the record whether or not it uploads, so a later run's
 * upload still finds what it supersedes.
 */
const noteRecordedBefore = async (
  db: AdminDatabase,
  loaded: Loaded,
  progress: Progress,
  app: App
): Promise<void> => {
  const versionId = await recordedVersionOf(db, loaded, app);
  if (versionId === null || progress.recordedBefore[app] === versionId) {
    return;
  }
  progress.recordedBefore = { ...progress.recordedBefore, [app]: versionId };
  await recordProgress(db, loaded, progress);
};

/**
 * Notes on `progress` the version recorded live for `app`, before this run
 * changes a script in a namespace (`superseded`), and records it: the one
 * recorded now, or, cleared by this run's upload step, the one recorded
 * before it (`recordedBefore`). Kept as noted when neither is: an earlier
 * run already changed it, and the record went with that change.
 */
const noteSuperseded = async (
  db: AdminDatabase,
  loaded: Loaded,
  progress: Progress,
  app: App
): Promise<void> => {
  const versionId =
    (await recordedVersionOf(db, loaded, app)) ??
    progress.recordedBefore[app] ??
    null;
  if (versionId === null || progress.superseded[app] === versionId) {
    return;
  }
  progress.superseded = { ...progress.superseded, [app]: versionId };
  await recordProgress(db, loaded, progress);
};

/**
 * How long a Worker's static files may take to upload, all of them,
 * before they're aborted (`assets_upload_timed_out`): each is read from R2
 * as it goes out, so thousands take minutes (a release's 3,856 new files
 * outlasted 150 s on staging, 29 November 2026). Inside `install`'s 10
 * minutes (src/rollout/org-rollout.ts), whose timeout ends an attempt in
 * the run's journal but cancels nothing it still has on its way.
 */
const defaultAssetsTimeoutMs = 8 * 60_000;

/**
 * The later of Durable Object migrations `recorded` and `seen`, in the
 * order `history` runs them. Migrations only move forward, and a read may
 * be stale, so an observation never lowers what's recorded: one this
 * history doesn't know is kept as the later.
 */
const laterMigration = (
  recorded: string | null | undefined,
  seen: string | null,
  history: WorkerEntry["durableObjectMigrations"]
): string | null => {
  if (recorded === undefined || recorded === null) {
    return seen;
  }
  if (seen === null) {
    return recorded;
  }
  const at = (tag: string) => history.findIndex((step) => step.tag === tag);
  if (at(recorded) === -1) {
    return recorded;
  }
  return at(seen) === -1 || at(seen) > at(recorded) ? seen : recorded;
};

/**
 * Records Worker `app` observed at Durable Object migration `tag` before
 * its upload, in `progress` (which it updates): only moving what's
 * recorded forward (`laterMigration`), as a read may be stale. The
 * observation after a confirmed upload is what sets it as it is.
 */
const recordMigrated = async (
  db: AdminDatabase,
  loaded: Loaded,
  progress: Progress,
  app: App,
  tag: string | undefined,
  history: WorkerEntry["durableObjectMigrations"]
): Promise<void> => {
  const later = laterMigration(progress.migrated[app], tag ?? null, history);
  if (progress.migrated[app] === later) {
    return;
  }
  progress.migrated = { ...progress.migrated, [app]: later };
  await recordProgress(db, loaded, progress);
};

/**
 * Sends Worker `app`'s upload (`send`) with its migrations counted as run
 * from just before, and the upload on record as live (`uploads`, `live`,
 * `startupTimes`) cleared: an upload whose answer is lost may have run
 * them and replaced it, so what's recorded moves forward to the release's
 * last migration (`laterMigration`) and is trusted lower again only once
 * observed. An upload Cloudflare never took puts back what was recorded
 * before, as nothing of it ran: one that never went out whole (`send`
 * calls `sent` once it has: its files are read as it goes, and one that
 * can't be read stops it), or one the API refused outright
 * (`isRefusedOutright`). So it never blocks a rollback it couldn't have
 * made unsafe, and the upload on record goes on counting as live: a
 * Worker with none on record has an upload whose outcome no one saw
 * (`uploadsSeen`).
 */
const uploadCountedAsRun = async (
  db: AdminDatabase,
  loaded: Loaded,
  progress: Progress,
  {
    app,
    history,
  }: { app: App; history: WorkerEntry["durableObjectMigrations"] },
  send: (sent: () => void) => Promise<void>
): Promise<void> => {
  const { [app]: recorded, ...others } = progress.migrated;
  const live = {
    uploads: progress.uploads[app],
    live: progress.live[app],
    startupTimes: progress.startupTimes[app],
  };
  progress.migrated = {
    ...others,
    [app]: laterMigration(recorded, history.at(-1)?.tag ?? null, history),
  };
  progress.uploads = withoutApps(progress.uploads, [app]);
  progress.live = withoutApps(progress.live, [app]);
  progress.startupTimes = withoutApps(progress.startupTimes, [app]);
  await recordProgress(db, loaded, progress);
  let wentOut = false;
  try {
    await send(() => {
      wentOut = true;
    });
  } catch (error) {
    // Only Cloudflare's own refusal (`isRefusedOutright`): a 4xx with no
    // answer it wrote, or a timeout or rate limit a proxy may send after
    // passing the upload on, keeps the worst case.
    if (!wentOut || isRefusedOutright(error)) {
      progress.migrated =
        recorded === undefined ? others : { ...others, [app]: recorded };
      const putBack = <T>(
        map: Record<string, T>,
        value: T | undefined
      ): Record<string, T> =>
        value === undefined ? map : { ...map, [app]: value };
      progress.uploads = putBack(progress.uploads, live.uploads);
      progress.live = putBack(progress.live, live.live);
      progress.startupTimes = putBack(progress.startupTimes, live.startupTimes);
      await recordProgress(db, loaded, progress);
    }
    throw error;
  }
};

/**
 * Records each secret of `removed` as removed from `target`'s script,
 * read back gone after the upload that no longer gives it, by name only,
 * while `held` holds the client (`provision.secret_revoked`).
 */
const recordRevoked = async (
  db: AdminDatabase,
  { operation, held }: Loaded,
  target: ScriptTarget,
  removed: readonly string[]
): Promise<void> => {
  for (const name of removed) {
    // oxlint-disable-next-line no-await-in-loop -- a few at most
    const recorded = await actIfChanged(
      db,
      "system",
      db
        .update(clientProvisions)
        .set({ updatedAt: new Date() })
        .where(and(eq(clientProvisions.id, operation.id), stillHolds(held))),
      {
        action: "provision.secret_revoked",
        clientId: held.clientId,
        target: operation.releaseId,
        detail: {
          operation: operation.id,
          run: held.runId,
          script: target.scriptName,
          name,
        },
      }
    );
    if (!recorded) {
      // oxlint-disable-next-line no-await-in-loop -- stops at the first
      await assertHolds(db, held);
    }
  }
};

/**
 * Whether `present`, the names of a script's secrets, are exactly
 * `given`: every one given there, and nothing else. By name both ways,
 * never by count alone.
 */
const holdsExactly = (
  given: ReadonlySet<string>,
  present: ReadonlySet<string>
): boolean =>
  given.size === present.size && [...given].every((name) => present.has(name));

/**
 * Whether Worker `app`'s script, read as `state` (`digest`, `liveDigest`),
 * runs the upload `fingerprint` names already, for a change of kind
 * `what` that leaves such a Worker be: a release (a rollback too) and its
 * retries alone. A run of settings or secrets on the release it runs
 * (Apply settings now, a secrets rollout) uploads every Worker whole: it
 * is how staff repair a client, and what reads back of a script doesn't
 * show everything it runs (a secret's value set by hand). Otherwise: that
 * upload recorded live in `progress`, the script reading back as it did
 * after it, at the release's last Durable Object migration (`lastTag`),
 * and holding exactly the secrets `given` by name (`present`).
 */
const runsAlready = (
  progress: Progress,
  app: App,
  {
    what,
    fingerprint,
    state,
    digest,
    lastTag,
    secrets,
  }: {
    what: ChangeKind | null;
    fingerprint: string;
    state: TargetState;
    digest: string | undefined;
    lastTag: string | undefined;
    secrets: { given: ReadonlySet<string>; present: ReadonlySet<string> };
  }
): boolean =>
  (what ?? "release") === "release" &&
  progress.uploads[app] === fingerprint &&
  digest !== undefined &&
  progress.live[app] === digest &&
  state.exists &&
  state.migrationTag === lastTag &&
  holdsExactly(secrets.given, secrets.present);

/**
 * Records `revoked`, the secrets an observed upload of Worker `app`
 * dropped (`recordRevoked`), and clears them from `progress`'s
 * `revoking`, which the caller records.
 */
const recordDropped = async (
  db: AdminDatabase,
  loaded: Loaded,
  progress: Progress,
  {
    app,
    target,
    revoked,
    held = [],
  }: {
    app: App;
    target: ScriptTarget;
    revoked: readonly string[];
    /** Those still read back on the script: kept for the next run. */
    held?: readonly string[];
  }
): Promise<void> => {
  await recordRevoked(db, loaded, target, revoked);
  const { [app]: _recorded, ...revoking } = progress.revoking;
  progress.revoking =
    held.length === 0 ? revoking : { ...revoking, [app]: [...held] };
};

/**
 * Whether `state`, read after an upload to a script read as `before`, has
 * that upload live: the script at its release's last Durable Object
 * migration (`lastTag`), and modified since `before` was read.
 */
const isUploadLive = (
  state: TargetState,
  before: TargetState,
  lastTag: string | undefined
): boolean =>
  state.exists &&
  state.migrationTag === lastTag &&
  state.modifiedOn !== undefined &&
  state.modifiedOn !== before.modifiedOn;

/**
 * Removes from `target`'s script, just uploaded, every secret `given`
 * doesn't name, as an upload leaves each one the version before held on
 * the script: all in one call, one version more, and only when there is
 * one (`removeTargetSecrets`), marked as the upload was (`sendHolding`,
 * `mark`), and noted in `progress` first (`revoking`), so a run that dies
 * after it still has them recorded. Cloudflare refusing it, or not
 * answering, leaves them for the next run, never failing the deploy. The
 * strays it found, whether it removed them, and the script's
 * settings as read back after,
 * until no such secret is left or the read gives up (`observed`): a
 * secret still read there stays on record as held, for the next run to
 * remove.
 */
const removeStrays = async (
  context: ProvisionContext,
  loaded: Loaded,
  progress: Progress,
  {
    app,
    target,
    given,
    mark,
  }: {
    app: App;
    target: ScriptTarget;
    given: ReadonlySet<string>;
    mark: { upload: MarkedUpload; same: boolean };
  }
): Promise<{
  strays: readonly string[];
  removed: boolean;
  settings: TargetSettings;
}> => {
  const { api, db } = context;
  const read = async () => await targetSettings(api, target);
  const straysOf = (settings: TargetSettings): string[] =>
    [...secretNamesOf(settings)].filter((name) => !given.has(name));
  const settings = await read();
  const strays = straysOf(settings);
  if (strays.length === 0) {
    return { strays, removed: false, settings };
  }
  progress.revoking = {
    ...progress.revoking,
    [app]: [...new Set([...(progress.revoking[app] ?? []), ...strays])],
  };
  await recordProgress(db, loaded, progress);
  try {
    await sendHolding(
      context,
      loaded,
      async (signal) => {
        await removeTargetSecrets(api, target, strays, signal);
      },
      { ...mark, removal: true }
    );
  } catch (error) {
    // Only losing the client stops the attempt.
    if (error instanceof ProvisionOperationError) {
      throw error;
    }
    // A cleanup never fails a deploy whose upload is live: refused, not
    // answered or past its time, the strays stay noted, and on record with
    // the step (`unremovedNames`), for the next run to remove; one that may
    // still land stays marked (`sendHolding`).
    log.warn("deploy.secrets_unremoved", {
      script: target.scriptName,
      code: errorCode(error),
      error: errorName(error),
      names: strays.join(","),
    });
    return { strays, removed: false, settings };
  }
  return {
    strays,
    removed: true,
    settings: await observed(
      context,
      read,
      (now) => straysOf(now).length === 0
    ),
  };
};

/**
 * What an upload was observed at: its script's last migration (null for
 * none), the script as read back after it (`liveDigest`), unless the
 * read lagged behind it, the secrets it dropped, each read back gone, and
 * those it meant to drop that still read back held;
 * and its startup time as Cloudflare measured it, null when its answer
 * didn't say (`uploadTargetScript`).
 */
interface UploadObserved {
  migrationTag: string | null;
  live?: string;
  dropped: readonly string[];
  kept: readonly string[];
  startupTimeMs: number | null;
}

/**
 * Sends Worker `app`'s `upload` to `target`, its script read as `before`,
 * and observes it: its static files first, then, with the secrets it
 * drops (`revoked`) noted in `progress` (`revoking`) and what's on record
 * as live cleared, the script itself, marked (`sendHolding`) and counted
 * as run (`uploadCountedAsRun`); then read back at its release's last
 * Durable Object migration, every secret it doesn't give removed
 * (`removeStrays`, `UploadObserved`). A retry of the upload that
 * Cloudflare refuses as a replay of the attempt before it, whose answer
 * was lost, is that attempt's upload once the script reads as it live
 * (`isUploadLive`): nothing else sends to it meanwhile (`sendHolding`).
 */
const sendUpload = async (
  context: ProvisionContext,
  loaded: Loaded,
  progress: Progress,
  {
    app,
    worker,
    target,
    upload,
    before,
    given,
    revoked,
    fingerprint,
    sameUpload,
  }: {
    app: App;
    worker: WorkerEntry;
    target: ScriptTarget;
    upload: WorkerUpload;
    before: TargetState;
    /** The secrets it gives, by name: the script holds these alone after it. */
    given: ReadonlySet<string>;
    revoked: readonly string[];
    /** The upload's fingerprint, marked with it (`sendHolding`). */
    fingerprint: string;
    /** Whether another attempt's same upload on its way needn't be waited for. */
    sameUpload: boolean;
  }
): Promise<UploadObserved> => {
  const { api, db, store } = context;
  const lastTag = worker.durableObjectMigrations.at(-1)?.tag;
  const observedLive = async (): Promise<TargetState> =>
    await observed(
      context,
      async () => await targetMigrationState(api, target),
      (state) => isUploadLive(state, before, lastTag)
    );
  // Its static files first: they're named by their content and change
  // nothing a script runs until its upload names them, so they need no
  // mark (`sendHolding`) nor its limit, which thousands of them outlast.
  // They have a deadline of their own, which aborts every request still
  // out, and each request checks this attempt still holds the client.
  const assets = workerAssets(store, worker);
  const assetsDeadline = AbortSignal.timeout(
    context.assetsTimeoutMs ?? defaultAssetsTimeoutMs
  );
  let assetsJwt: string | undefined;
  try {
    assetsJwt =
      assets === undefined
        ? undefined
        : await uploadTargetAssets(api, target, assets, {
            signal: assetsDeadline,
            beforeSend: async () => {
              await assertHolds(db, loaded.held);
            },
          });
  } catch (error) {
    if (assetsDeadline.aborted) {
      // Retried (src/workflow-steps.ts): the next try's session asks only
      // for the files Cloudflare doesn't hold yet.
      throw new DeployError(
        "assets_upload_timed_out",
        `${target.scriptName}'s static files didn't finish uploading in time`,
        { cause: error }
      );
    }
    throw error;
  }
  await noteSuperseded(db, loaded, progress, app);
  if (revoked.length > 0) {
    progress.revoking = { ...progress.revoking, [app]: [...revoked] };
  }
  let startupTimeMs: number | null = null;
  const mark = {
    upload: { script: target.scriptName, fingerprint },
    same: sameUpload,
  };
  try {
    await uploadCountedAsRun(
      db,
      loaded,
      progress,
      { app, history: worker.durableObjectMigrations },
      async (sent) => {
        await sendHolding(
          context,
          loaded,
          async (signal) => {
            startupTimeMs = await uploadTargetScript(
              api,
              target,
              { ...upload, ...(assetsJwt === undefined ? {} : { assetsJwt }) },
              {
                signal,
                sent,
                landed: async () =>
                  isUploadLive(await observedLive(), before, lastTag),
              }
            );
          },
          mark
        );
      }
    );
  } catch (error) {
    // Over a startup limit: retried (src/workflow-steps.ts).
    throw startupRefusal(error) ?? error;
  }
  // Cloudflare's own figure for the release's startup, upload by upload.
  log.info("deploy.startup_time", {
    script: target.scriptName,
    releaseId: loaded.manifest.releaseId,
    ...(startupTimeMs === null ? {} : { startupTimeMs }),
  });
  const after = await observedLive();
  if (!after.exists || after.migrationTag !== lastTag) {
    throw new ProvisionOperationError(
      "upload_unobserved",
      `${target.scriptName} isn't at migration ${lastTag ?? "none"} after its upload`
    );
  }
  const { strays, removed, settings } = await removeStrays(
    context,
    loaded,
    progress,
    {
      app,
      target,
      given,
      mark,
    }
  );
  // Read again once a removal changed it: a read that lags behind the
  // removal records a digest the next run won't match, which uploads the
  // Worker once more.
  const now = removed ? await targetMigrationState(api, target) : after;
  const held = secretNamesOf(settings);
  const dropping = [...new Set([...revoked, ...strays])];
  // Read as modified before it, the read lagging: none recorded, and the
  // next run uploads it again rather than trust a read it can't place.
  return {
    startupTimeMs,
    migrationTag: after.migrationTag ?? null,
    dropped: dropping.filter((name) => !held.has(name)),
    kept: dropping.filter((name) => held.has(name)),
    ...(isUploadLive(now, before, lastTag)
      ? { live: await liveDigest(now, settings) }
      : {}),
  };
};

/**
 * Sends Worker `app`'s upload (`sendUpload`), and again without its
 * Durable Object migrations when Cloudflare refuses them as run already
 * (`isUploadReplay`: an upload this run didn't see land, its read of the
 * script stale), once the script reads at the release's last migration:
 * so the client runs this upload, not whichever upload ran them.
 */
const sendOrResend = async (
  context: ProvisionContext,
  loaded: Loaded,
  progress: Progress,
  sending: Parameters<typeof sendUpload>[3]
): Promise<UploadObserved> => {
  const { upload, worker, target } = sending;
  try {
    return await sendUpload(context, loaded, progress, sending);
  } catch (error) {
    const { migrations, ...metadata } = upload.metadata;
    if (migrations === undefined || !isUploadReplay(error)) {
      throw error;
    }
    const lastTag = worker.durableObjectMigrations.at(-1)?.tag;
    const now = await observed(
      context,
      async () => await targetMigrationState(context.api, target),
      (state) => state.exists && state.migrationTag === lastTag
    );
    if (!now.exists || now.migrationTag !== lastTag) {
      throw error;
    }
    return await sendUpload(context, loaded, progress, {
      ...sending,
      upload: { ...upload, metadata },
      before: now,
    });
  }
};

/**
 * Records core live with the client as this run read it: what's pending
 * is what changed after it started reading (`readAt`), sign-in included,
 * and the later steps hold the client to what went live (`delivered`).
 */
const recordDelivered = async (
  db: AdminDatabase,
  loaded: Loaded
): Promise<void> => {
  const now = await progressNow(db, loaded.operation.id);
  await recordProgress(db, loaded, {
    ...now,
    configuredAt: loaded.readAt.toISOString(),
    delivered: {
      change: loaded.operation.change,
      generation: loaded.client.generation,
      closedFrom: loaded.client.closedFrom?.toISOString() ?? null,
    },
  });
};

/**
 * Records Worker `app` as what the client runs, as a deploy records it:
 * only while the runner holds the client, in the same statement. With the
 * startup time of the upload it runs (`startupTimes`); none on record (an
 * upload from before the deployer kept them) leaves the one recorded be.
 */
const recordWorkerLive = async (
  db: AdminDatabase,
  loaded: Loaded,
  app: App,
  scriptName: string,
  startupTimeMs: number | null | undefined
): Promise<void> => {
  const { manifest, held } = loaded;
  const recorded = await actIfChanged(
    db,
    "system",
    db
      .insert(clientWorkers)
      .select(
        sql`SELECT ${held.clientId}, ${app}, ${scriptName}, ${manifest.releaseId}, NULL, ${Date.now()}, ${startupTimeMs ?? null} WHERE ${stillHolds(held)}`
      )
      .onConflictDoUpdate({
        target: [clientWorkers.clientId, clientWorkers.worker],
        set: {
          scriptName,
          releaseId: manifest.releaseId,
          versionId: null,
          deployedAt: new Date(),
          ...(startupTimeMs === undefined ? {} : { startupTimeMs }),
        },
      }),
    {
      action: "provision.worker_live",
      clientId: held.clientId,
      target: manifest.releaseId,
      detail: { operation: loaded.operation.id, worker: app },
    }
  );
  if (!recorded) {
    await assertHolds(db, held);
  }
};

/**
 * Steps 5 and 6 for Worker `app`: rendered onto the client's inventory and
 * uploaded as its script with its secrets, unless the script runs an
 * upload with the same fingerprint already (`uploadFingerprint`): one
 * recorded live (`uploads`), the script, its bindings and settings reading
 * back as they did after it (`live`: no change made beside it that reads
 * back, a binding or setting changed or the script put by hand, or the
 * script deleted and made again), at the release's last Durable Object
 * migration and holding exactly those secrets by name. Only on a release
 * or a rollback, and their retries (`runsAlready`): a Worker whose upload
 * is the same is left be, and its Durable Objects run on.
 * Then observed at the release's last Durable Object migration, and
 * recorded as what the client runs. A secret the script held that the
 * upload no longer gives (a previous generation's key past its window, a
 * sealed or shared secret no longer given, one set by hand) is removed
 * after it (`removeStrays`), and recorded by name once read back gone
 * (`recordRevoked`). Only the secrets' keyed fingerprint is recorded.
 */
export const upload = async (
  context: ProvisionContext,
  loaded: Loaded,
  inventory: readonly ClientResource[],
  app: App
): Promise<void> => {
  const { api, db, store } = context;
  const { manifest, placement } = loaded;
  const worker = workerOf(manifest, app);
  const rendered = renderClientWorker(
    worker,
    placement,
    inventory,
    renderOptionsOf(loaded)
  );
  const target = targetOf(loaded, inventory, app);
  const vars = varsOf(
    context,
    loaded,
    app,
    app === "core" ? coreVarsOf(context, loaded) : {}
  );
  const secrets = await secretsOf(context, loaded, app);
  const given = new Set(secrets.map(({ name }) => name));
  const prepared = renderedWorkerUpload(
    store,
    manifest,
    app,
    worker,
    rendered.bindings,
    vars,
    secrets,
    ownStageOf(loaded)
  );
  const fingerprint = await uploadFingerprint(context.secrets.clientKey, {
    target,
    worker,
    upload: prepared,
    secrets,
  });
  const lastTag = worker.durableObjectMigrations.at(-1)?.tag;
  // Another attempt's upload of this Worker may still be on its way
  // (`othersSettled`), or a run's of the change before. One of this change
  // with this very fingerprint, once the script is at the release's last
  // Durable Object migration, is the call this one makes: landing late, it
  // changes nothing, so it isn't waited for. Every other is, and the
  // script, and so the migrations this one sends, read again once it
  // landed. An attempt doesn't send what an earlier one did when what it
  // reads has changed since (settings, sign-in, secrets, the generation,
  // the rotation's window): its fingerprint differs then.
  let before = await targetMigrationState(api, target);
  const sameUpload = before.exists && before.migrationTag === lastTag;
  await othersSettled(
    context,
    loaded,
    sameUpload ? { script: target.scriptName, fingerprint } : undefined
  );
  if (!sameUpload) {
    before = await targetMigrationState(api, target);
  }
  const progress = await progressNow(db, loaded.operation.id);
  const settings = before.exists
    ? await targetSettings(api, target)
    : undefined;
  const present =
    settings === undefined ? new Set<string>() : secretNamesOf(settings);
  const done = runsAlready(progress, app, {
    what: loaded.operation.what,
    fingerprint,
    state: before,
    digest:
      settings === undefined ? undefined : await liveDigest(before, settings),
    lastTag,
    secrets: { given, present },
  });
  // What an earlier run's upload dropped but didn't record (`revoking`)
  // and the script no longer holds: gone already, whether given again
  // since or not, so recorded before this upload can give it back.
  const gone = (progress.revoking[app] ?? []).filter(
    (name) => !present.has(name)
  );
  if (gone.length > 0) {
    await recordDropped(db, loaded, progress, { app, target, revoked: gone });
    await recordProgress(db, loaded, progress);
  }
  // What it holds that it's no longer given: what this upload drops.
  const revoked = [...present].filter((name) => !given.has(name));
  if (before.exists) {
    // What it was observed at, whatever this upload does next.
    await recordMigrated(
      db,
      loaded,
      progress,
      app,
      before.migrationTag,
      worker.durableObjectMigrations
    );
  }
  await noteRecordedBefore(db, loaded, progress, app);
  // The startup time of the upload the script runs: this run's, or the
  // one on record with the upload it leaves be.
  let startupTimeMs = progress.startupTimes[app];
  let dropped: readonly string[] = [];
  let kept: readonly string[] = [];
  if (!done) {
    const migrations = pendingMigrations(
      worker.durableObjectMigrations,
      before.migrationTag
    );
    const landed = await sendOrResend(context, loaded, progress, {
      app,
      worker,
      target,
      upload: {
        ...prepared,
        metadata: {
          ...prepared.metadata,
          ...(migrations === undefined ? {} : { migrations }),
        },
      },
      before,
      given,
      revoked,
      fingerprint,
      sameUpload,
    });
    ({ startupTimeMs, dropped, kept } = landed);
    await recordDropped(db, loaded, progress, {
      app,
      target,
      revoked: dropped,
      held: kept,
    });
    await recordProgress(db, loaded, {
      ...progress,
      uploads: { ...progress.uploads, [app]: fingerprint },
      startupTimes: { ...progress.startupTimes, [app]: startupTimeMs },
      live:
        landed.live === undefined
          ? progress.live
          : { ...progress.live, [app]: landed.live },
      migrated: { ...progress.migrated, [app]: landed.migrationTag },
      shared: {
        ...progress.shared,
        [app]: await sharedSecretPrints(context.secrets, app),
      },
    });
  }
  if (app === "core") {
    await recordDelivered(db, loaded);
  }
  await recordWorkerLive(db, loaded, app, target.scriptName, startupTimeMs);
  // The names removed, never a value: what an operator set by hand and
  // lost here can be read back from the step. And those it couldn't
  // remove, which a stray that outlasts run after run shows by.
  const removed = [...gone, ...dropped];
  await recordStep(db, loaded, app, {
    uploaded: done ? 0 : 1,
    revoked: removed.length,
    revokedNames: removed.join(","),
    ...(kept.length === 0 ? {} : { unremovedNames: kept.join(",") }),
  });
};
