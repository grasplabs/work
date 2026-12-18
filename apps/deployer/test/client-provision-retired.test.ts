import {
  manifestKey,
  releaseManifestSchema,
  sha256OfBytes,
} from "@grasp-os/shared/release";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";

import { actors } from "../src/actors.ts";
import { getClientSetup } from "../src/clients/setup.ts";
import { auditEvents, releases } from "../src/db/schema.ts";
import {
  runClientProvision,
  startClientProvision,
  startClientRelease,
} from "../src/hosting/operation.ts";
import { getRelease } from "../src/releases/queries.ts";
import { previewChange } from "../src/rollout/change-preview.ts";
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
  runs,
  setUp,
  setUpClaimed,
  token,
} from "./client-provision-harness.ts";
import { mockCloudflareApi } from "./cloudflare-api-mock.ts";
import { releaseToEdge } from "./edge.ts";
import { db, onChannel, staff } from "./hosting.ts";
import { useStoreSecrets } from "./secrets-store.ts";

// Here: a release whose stored manifest is of a format this deployer no
// longer reads (`release_format_retired`), from a first setup to a live
// client, a channel and the pages that show it.

mockCloudflareApi(token, cloudflare);

/**
 * Rewrites release `releaseId`'s stored manifest as an import from before
 * its manifest named its config shape kept it, its record's hash its own:
 * what it was imported as, in a format this deployer no longer reads.
 */
const retire = async (releaseId: string): Promise<void> => {
  const stored = await env.RELEASES.get(manifestKey(releaseId));
  const { coreConfigShape: _shape, ...manifest } = releaseManifestSchema.parse(
    JSON.parse((await stored?.text()) ?? "{}")
  );
  const text = JSON.stringify(manifest);
  await env.RELEASES.put(manifestKey(releaseId), text);
  await db
    .update(releases)
    .set({
      manifestSha256: await sha256OfBytes(new TextEncoder().encode(text)),
    })
    .where(eq(releases.id, releaseId));
};

/** Changes release `releaseId`'s stored manifest since its import: its hash no longer holds. */
const tamper = async (releaseId: string): Promise<void> => {
  const stored = await env.RELEASES.get(manifestKey(releaseId));
  const manifest = releaseManifestSchema.parse(
    JSON.parse((await stored?.text()) ?? "{}")
  );
  await env.RELEASES.put(
    manifestKey(releaseId),
    JSON.stringify({ ...manifest, notes: "feat(core): rewritten" })
  );
};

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
    await retire(older.releaseId);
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
    await retire(older.releaseId);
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
    await retire(older.releaseId);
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
    await tamper(older.releaseId);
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
    await retire(older.releaseId);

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
    await retire(first.releaseId);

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
    await retire(older.releaseId);
    await tamper(changed.releaseId);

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
});
