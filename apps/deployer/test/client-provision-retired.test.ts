import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";

import { actors } from "../src/actors.ts";
import { getClientSetup } from "../src/clients/setup.ts";
import {
  auditEvents,
  channels,
  clientRuns,
  clients,
} from "../src/db/schema.ts";
import {
  runClientProvision,
  runOperationPhase,
} from "../src/hosting/operation.ts";
import {
  startClientProvision,
  startClientRelease,
} from "../src/hosting/operation/start.ts";
import { provisionIfReady } from "../src/hosting/placement.ts";
import { reconcileClient } from "../src/hosting/reconcile.ts";
import { getProvisioning } from "../src/provision/queries.ts";
import { getRelease } from "../src/releases/queries.ts";
import { previewChange } from "../src/rollout/change-preview.ts";
import { channelReleases } from "../src/rollout/targets.ts";
import { releaseRun } from "../src/runners.ts";
import { adminWorkflows } from "../src/workflow-runs.ts";
import {
  attempt,
  cloudflare,
  codeFrom,
  codeOf,
  context,
  failing,
  importRelease,
  isCoreUpload,
  liveClient,
  operationOf,
  resourceOf,
  runs,
  setUp,
  setUpClaimed,
  token,
} from "./client-provision-harness.ts";
import { mockCloudflareApi } from "./cloudflare-api-mock.ts";
import { releaseToEdge } from "./edge.ts";
import { db, onChannel, staff } from "./hosting.ts";
import { placedClientRecord } from "./placed.ts";
import { retireRelease, tamperRelease } from "./releases.ts";
import { ended } from "./runs.ts";
import { useStoreSecrets } from "./secrets-store.ts";

// Here: a release whose stored manifest is of a format this deployer no
// longer reads (`release_format_retired`), from a first setup to a live
// client, a channel and the pages that show it.

mockCloudflareApi(token, cloudflare);

/** The actions audited of client `clientId`, oldest first. */
const auditedOf = async (clientId: string): Promise<string[]> => {
  const rows = await db
    .select({ action: auditEvents.action })
    .from(auditEvents)
    .where(eq(auditEvents.clientId, clientId));
  return rows.map(({ action }) => action);
};

/** Client `clientId`'s channel and pin, as a page shows them to pin it from. */
const shownOf = async (clientId: string) => {
  const shown = await db
    .select({
      fromChannel: clients.channel,
      fromPinnedReleaseId: clients.pinnedReleaseId,
    })
    .from(clients)
    .where(eq(clients.id, clientId))
    .get();
  if (shown === undefined) {
    throw new Error(`No client ${clientId}`);
  }
  return shown;
};

/** The model files client `clientId`'s models bucket holds, by key. */
const modelKeysOf = async (
  clientId: string,
  account: { objects: Map<string, Map<string, Uint8Array>> }
): Promise<string[]> => {
  const bucket = await resourceOf(clientId, "r2:grasp-os-models");
  return [
    ...(account.objects.get(bucket.physicalName)?.keys() ?? []),
  ].toSorted();
};

/** Beta promoted to release `releaseId` from no release, as staff promote it. */
const promoteToEmptyBeta = async (releaseId: string) =>
  await actors.promoteRelease(env, staff, {
    kind: "promoteRelease",
    channel: "beta",
    releaseId,
    fromReleaseId: null,
  });

/** What client `clientId`'s operation records of how it stands, and whether it sent anything. */
const standing = async (clientId: string) => {
  const operation = await operationOf(clientId);
  return {
    releaseId: operation?.releaseId,
    status: operation?.status,
    step: operation?.step,
    error: operation?.error,
    sent:
      operation !== undefined &&
      (operation.sending !== null || operation.progress !== null),
  };
};

describe("a release of a retired format", () => {
  useStoreSecrets({ deployer: token });

  it("starts no first setup on it, recording nothing, and starts one on a current release", async () => {
    const older = await importRelease({ notes: "feat(core): an older format" });
    await retireRelease(older.releaseId);
    const current = await importRelease({ notes: "feat(core): current" });
    const { clientId, held } = await setUpClaimed();

    const refused = await codeOf(
      startClientProvision(db, env.RELEASES, staff, held, older.releaseId)
    );
    const after = await operationOf(clientId);
    const recorded = await db
      .select({ action: auditEvents.action })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.clientId, clientId),
          eq(auditEvents.action, "provision.start")
        )
      );
    const control = await codeOf(
      startClientProvision(db, env.RELEASES, staff, held, current.releaseId)
    );

    const now = await standing(clientId);

    expect({
      refused,
      after,
      recorded,
      control,
      on: now.releaseId,
    }).toStrictEqual({
      refused: "release_format_retired",
      after: undefined,
      recorded: [],
      control: "started",
      on: current.releaseId,
    });
  });

  it("lets a first setup it stopped before anything was sent move to a current release, and sets it up there", async () => {
    const older = await importRelease({ notes: "feat(core): an older format" });
    const current = await importRelease({ notes: "feat(core): current" });
    // Recorded on it before its format was retired, as a start before
    // the check did.
    const { clientId, held } = await setUp(older);
    await retireRelease(older.releaseId);
    const stopped = codeFrom(await failing(held));
    const before = await standing(clientId);
    const setup = await getClientSetup(env, clientId, new Date());

    const switched = await attempt(clientId);
    const started = await codeOf(
      startClientProvision(db, env.RELEASES, staff, switched, current.releaseId)
    );
    await runClientProvision(context, switched);

    expect({
      stopped,
      before,
      resources: setup?.resources,
      started,
      after: await standing(clientId),
      runs: await runs(clientId),
    }).toStrictEqual({
      stopped: "release_format_retired",
      before: {
        releaseId: older.releaseId,
        status: "failed",
        step: null,
        error: "release_format_retired",
        sent: false,
      },
      resources: null,
      started: "started",
      after: {
        releaseId: current.releaseId,
        status: "done",
        step: "route",
        error: null,
        sent: true,
      },
      runs: { core: current.releaseId, connect: current.releaseId },
    });
  });

  it("keeps a first setup that sent its Workers anything on it, refusing to move it, and changes nothing", async () => {
    const older = await importRelease({ notes: "feat(core): an older format" });
    const current = await importRelease({ notes: "feat(core): current" });
    const { clientId, held } = await setUp(older);
    // Connect goes out; core's upload is refused outright.
    cloudflare.failNext(isCoreUpload, "400-uncoded");
    await failing(held);
    await retireRelease(older.releaseId);
    const before = await standing(clientId);

    const refused = await codeOf(
      startClientProvision(
        db,
        env.RELEASES,
        staff,
        await attempt(clientId),
        current.releaseId
      )
    );

    expect({ before, refused, after: await standing(clientId) }).toMatchObject({
      before: { releaseId: older.releaseId, status: "failed", sent: true },
      refused: "release_format_retired",
      after: before,
    });
  });

  it("keeps a first setup on a release whose manifest changed since its import, though it sent nothing", async () => {
    const older = await importRelease({ notes: "feat(core): changed since" });
    const current = await importRelease({ notes: "feat(core): current" });
    const { clientId, held } = await setUp(older);
    await tamperRelease(older.releaseId);
    const stopped = codeFrom(await failing(held));
    const before = await standing(clientId);

    const refused = await codeOf(
      startClientProvision(
        db,
        env.RELEASES,
        staff,
        await attempt(clientId),
        current.releaseId
      )
    );

    expect({
      stopped,
      sent: before.sent,
      refused,
      after: await standing(clientId),
    }).toStrictEqual({
      stopped: "release_blob_mismatch",
      sent: false,
      refused: "release_blob_mismatch",
      after: before,
    });
  });

  it("refuses a live client that runs it a release, and its settings, as staff are answered, never failing the request", async () => {
    const older = await importRelease({ notes: "feat(core): an older format" });
    const current = await importRelease({ notes: "feat(core): current" });
    const { clientId } = await liveClient(older);
    await retireRelease(older.releaseId);

    const release = await codeOf(
      startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
        releaseId: current.releaseId,
      })
    );
    const settings = await actors.applySettings(env, staff, {
      kind: "applySettings",
      clientId,
    });

    expect({
      release,
      settings,
      runs: await runs(clientId),
    }).toStrictEqual({
      release: "release_format_retired",
      settings: { changed: null, refused: "release_format_retired" },
      runs: { core: older.releaseId, connect: older.releaseId },
    });
  });

  it("refuses a rollback onto the release before when that one is retired, and still takes a live client to a later one", async () => {
    const first = await importRelease({ notes: "feat(core): first" });
    const second = await importRelease({ notes: "feat(core): second" });
    const third = await importRelease({ notes: "feat(core): third" });
    const { clientId } = await liveClient(first);
    await startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
      releaseId: second.releaseId,
    });
    await runClientProvision(context, await attempt(clientId));
    await retireRelease(first.releaseId);

    const back = await codeOf(
      startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
        rollback: true,
      })
    );
    const later = await codeOf(
      startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
        releaseId: third.releaseId,
      })
    );
    await runClientProvision(context, await attempt(clientId));

    expect({ back, later, runs: await runs(clientId) }).toStrictEqual({
      back: "release_format_retired",
      later: "started",
      runs: { core: third.releaseId, connect: third.releaseId },
    });
  });

  it("refuses a channel's move off it as staff are answered, previews the move without its changes, and shows it without its manifest", async () => {
    const older = await importRelease({ notes: "feat(core): an older format" });
    const current = await importRelease({ notes: "feat(core): current" });
    const changed = await importRelease({ notes: "feat(core): changed since" });
    await onChannel(older.releaseId, "beta");
    // On Edge as its import puts it there: what Beta may take.
    await releaseToEdge(env, [current.releaseId]);
    await retireRelease(older.releaseId);
    await tamperRelease(changed.releaseId);

    const preview = await previewChange(db, env.RELEASES, {
      action: "channel.promote",
      channel: "beta",
      releaseId: current.releaseId,
    });
    const promoted = await actors.promoteRelease(env, staff, {
      kind: "promoteRelease",
      channel: "beta",
      releaseId: current.releaseId,
      fromReleaseId: older.releaseId,
    });
    const shown = await getRelease(db, env.RELEASES, older.releaseId);
    const tampered = await codeOf(
      getRelease(db, env.RELEASES, changed.releaseId)
    );

    expect({
      changes: preview.changes,
      promoted,
      shown: shown?.manifest,
      id: shown?.id,
      tampered,
    }).toStrictEqual({
      changes: {
        direction: "adds",
        since: older.releaseId,
        commits: current.commits,
        complete: false,
      },
      promoted: { done: false, refused: "release_format_retired" },
      shown: null,
      id: older.releaseId,
      tampered: "release_blob_mismatch",
    });
  });

  it("refuses it as an empty channel's first release, writing nothing, and promotes a current release there next", async () => {
    const older = await importRelease({ notes: "feat(core): an older format" });
    await releaseToEdge(env, [older.releaseId]);
    await retireRelease(older.releaseId);
    // Beta as a stage starts it: on no release yet.
    await db.delete(channels).where(eq(channels.id, "beta"));

    const refused = await promoteToEmptyBeta(older.releaseId);
    const after = await channelReleases(db);
    const current = await importRelease({ notes: "feat(core): current" });
    await releaseToEdge(env, [current.releaseId]);
    const next = await promoteToEmptyBeta(current.releaseId);
    const now = await channelReleases(db);

    expect({
      refused,
      after: after.beta,
      next,
      now: now.beta,
    }).toStrictEqual({
      refused: { done: false, refused: "release_format_retired" },
      after: null,
      next: { done: true, refused: null },
      now: current.releaseId,
    });
  });

  it("refuses pinning a client to it, changing nothing, and still pins it to a current release and unpins it", async () => {
    const older = await importRelease({ notes: "feat(core): an older format" });
    const changed = await importRelease({ notes: "feat(core): changed since" });
    const current = await importRelease({ notes: "feat(core): current" });
    const { clientId } = await liveClient(current);
    await retireRelease(older.releaseId);
    await tamperRelease(changed.releaseId);
    const pin = async (releaseId: string | null) =>
      await actors.pinClient(env, staff, {
        kind: "pinClient",
        clientId,
        releaseId,
        ...(await shownOf(clientId)),
      });

    const before = await shownOf(clientId);
    const retired = await pin(older.releaseId);
    const tampered = await pin(changed.releaseId);
    const after = await shownOf(clientId);
    const pinned = await pin(current.releaseId);
    const pinnedTo = await shownOf(clientId);
    const unpinned = await pin(null);
    const now = await shownOf(clientId);

    expect({
      retired,
      tampered,
      unchanged: after,
      pinned,
      pinnedTo: pinnedTo.fromPinnedReleaseId,
      unpinned,
      now: now.fromPinnedReleaseId,
    }).toStrictEqual({
      retired: { done: false, refused: "release_format_retired" },
      tampered: { done: false, refused: "release_blob_mismatch" },
      unchanged: before,
      pinned: { done: true, refused: null },
      pinnedTo: current.releaseId,
      unpinned: { done: true, refused: null },
      now: null,
    });
  });

  it("runs the release a live client runs whole again once the release before it is retired, keeping that one to roll back to and refusing it", async () => {
    const first = await importRelease({ notes: "feat(core): first" });
    const second = await importRelease({ notes: "feat(core): second" });
    const { clientId } = await liveClient(first);
    const move = await attempt(clientId);
    await startClientRelease(db, env.RELEASES, staff, move, {
      releaseId: second.releaseId,
    });
    await runClientProvision(context, move);
    await retireRelease(first.releaseId);

    const again = await attempt(clientId);
    const started = await codeOf(
      startClientRelease(db, env.RELEASES, staff, again, { again: true })
    );
    const ran = await codeOf(runClientProvision(context, again));
    const after = await operationOf(clientId);
    const back = await codeOf(
      startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
        rollback: true,
      })
    );

    expect({
      started,
      ran,
      status: after?.status,
      previous: after?.previousReleaseId,
      back,
      runs: await runs(clientId),
    }).toStrictEqual({
      started: "started",
      ran: "started",
      status: "done",
      previous: first.releaseId,
      back: "release_format_retired",
      runs: { core: second.releaseId, connect: second.releaseId },
    });
  });

  it("checks a release that stopped part way from the retired release before it, refusing to run it on", async () => {
    const first = await importRelease({ notes: "feat(core): first" });
    const second = await importRelease({ notes: "feat(core): second" });
    const { clientId } = await liveClient(first);
    const move = await attempt(clientId);
    await startClientRelease(db, env.RELEASES, staff, move, {
      releaseId: second.releaseId,
    });
    // Connect goes out on the release; core's upload is refused outright.
    cloudflare.failNext(isCoreUpload, "400-uncoded");
    await failing(move);
    await retireRelease(first.releaseId);
    const split = await runs(clientId);

    const resumed = await attempt(clientId);
    const started = await codeOf(
      startClientRelease(db, env.RELEASES, staff, resumed, {
        releaseId: second.releaseId,
      })
    );
    const ran = codeFrom(await failing(resumed));

    expect({ split, started, ran, runs: await runs(clientId) }).toStrictEqual({
      split: { connect: second.releaseId, core: first.releaseId },
      started: "started",
      ran: "release_format_retired",
      runs: split,
    });
  });

  it("keeps the model files of the release before while it may still run, retired since the release was checked, and drops them once the client runs its own whole", async () => {
    const first = await importRelease({
      notes: "feat(core): model one",
      modelFiles: { "one/encoder": `encoder one ${crypto.randomUUID()}` },
    });
    const second = await importRelease({
      notes: "feat(core): model two",
      modelFiles: { "two/encoder": `encoder two ${crypto.randomUUID()}` },
    });
    const { clientId, account } = await liveClient(first);
    const ofFirst = await modelKeysOf(clientId, account);
    const move = await attempt(clientId);
    await startClientRelease(db, env.RELEASES, staff, move, {
      releaseId: second.releaseId,
    });
    // Checked by a deployer that still read the release before, which a
    // deployer updated since no longer does: its run goes on from there.
    const checked = await runOperationPhase(context, move, "preflight");
    await retireRelease(first.releaseId);
    for (const phase of ["snapshot", "migrate"] as const) {
      // oxlint-disable-next-line no-await-in-loop -- each after the one before
      await runOperationPhase(context, move, phase);
    }
    const whileMoving = await modelKeysOf(clientId, account);
    for (const phase of ["install", "probe", "route", "record"] as const) {
      // oxlint-disable-next-line no-await-in-loop -- each after the one before
      await runOperationPhase(context, move, phase);
    }
    const again = await attempt(clientId);
    await startClientRelease(db, env.RELEASES, staff, again, { again: true });
    await runClientProvision(context, again);
    const after = await modelKeysOf(clientId, account);

    expect({
      checked,
      kept: ofFirst.every((key) => whileMoving.includes(key)),
      whileMoving: whileMoving.length,
      runs: await runs(clientId),
      after: after.some((key) => ofFirst.includes(key)),
    }).toStrictEqual({
      checked: undefined,
      kept: true,
      whileMoving: 2,
      runs: { core: second.releaseId, connect: second.releaseId },
      after: false,
    });
  });

  it("lets a new runner move a first setup an ended runner left running untouched on it to a current release, and sets it up there", async () => {
    const older = await importRelease({ notes: "feat(core): an older format" });
    const current = await importRelease({ notes: "feat(core): current" });
    // Recorded on it before its format was retired; its runner's attempt
    // never started, and gave its claim back.
    const { clientId, held } = await setUp(older);
    await releaseRun(db, held);
    await retireRelease(older.releaseId);
    const before = await standing(clientId);

    const next = await attempt(clientId);
    const started = await codeOf(
      startClientProvision(db, env.RELEASES, staff, next, current.releaseId)
    );
    await runClientProvision(context, next);

    expect({ before, started, after: await standing(clientId) }).toStrictEqual({
      before: {
        releaseId: older.releaseId,
        status: "running",
        step: null,
        error: null,
        sent: false,
      },
      started: "started",
      after: {
        releaseId: current.releaseId,
        status: "done",
        step: "route",
        error: null,
        sent: true,
      },
    });
  });

  it("starts no setup whose release it should run is retired, says why without claiming or recording anything, and starts it once its target changes", async () => {
    const older = await importRelease({ notes: "feat(core): an older format" });
    const current = await importRelease({ notes: "feat(core): current" });
    const { clientId } = await placedClientRecord(cloudflare, {
      channel: "beta",
    });
    await onChannel(older.releaseId, "beta");
    await retireRelease(older.releaseId);
    const before = await auditedOf(clientId);
    const now = Date.now();

    const placed = await actors.placeAndProvision(env, staff, {
      kind: "placeAndProvision",
      clientId,
    });
    const ready = await provisionIfReady(env, staff, clientId);
    const first = await reconcileClient(env, clientId, new Date(now));
    const second = await reconcileClient(
      env,
      clientId,
      new Date(now + 5 * 60_000)
    );
    const view = await getProvisioning(env, clientId);
    const between = await auditedOf(clientId);
    const claimed = await db
      .select({ runId: clientRuns.runId })
      .from(clientRuns)
      .where(eq(clientRuns.clientId, clientId));
    // Staff choose a current release for it.
    const pinned = await actors.pinClient(env, staff, {
      kind: "pinClient",
      clientId,
      releaseId: current.releaseId,
      ...(await shownOf(clientId)),
    });
    const resumed = await reconcileClient(
      env,
      clientId,
      new Date(now + 10 * 60_000)
    );
    const [claim] = await db
      .select({ runId: clientRuns.runId })
      .from(clientRuns)
      .where(eq(clientRuns.clientId, clientId));
    const run = await ended(
      adminWorkflows.provisionPlacedClient,
      claim?.runId ?? ""
    );

    expect({
      placed,
      ready,
      first,
      second,
      phase: view?.phase,
      notStarted: view?.notStarted,
      written: between.slice(before.length),
      claimed,
      pinned,
      resumed,
      run: run.status,
      after: await standing(clientId),
    }).toStrictEqual({
      placed: { runId: null, refused: "release_format_retired" },
      ready: { runId: null, notStarted: "release_format_retired" },
      first: "waiting",
      second: "waiting",
      phase: "placing",
      notStarted: "release_format_retired",
      written: [],
      claimed: [],
      pinned: { done: true, refused: null },
      resumed: "resumed",
      run: "complete",
      after: {
        releaseId: current.releaseId,
        status: "done",
        step: "route",
        error: null,
        sent: true,
      },
    });
  });
});
