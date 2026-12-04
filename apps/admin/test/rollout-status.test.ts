import type { ChannelProgress } from "@grasp-os/shared/deployer/rollout";
import { env } from "cloudflare:workers";
import { and, eq, inArray, ne } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { getClientSetup } from "../../deployer/src/clients/setup.ts";
import {
  alerts,
  channels,
  clientDeploys,
  clientProvisions,
  clients,
  releaseImportFailures,
  releases,
  rollouts,
} from "../../deployer/src/db/schema.ts";
import { importFailures } from "../../deployer/src/releases/queries.ts";
import { setMaintenanceWindow } from "../../deployer/src/rollout/channels.ts";
import { channelsProgress } from "../../deployer/src/rollout/progress.ts";
import { mockAccess } from "../../deployer/test/access.ts";
import { promote, releaseToEdge } from "../../deployer/test/edge.ts";
import { db, staff } from "../../deployer/test/hosting.ts";
import {
  livePlacedClient,
  placedClientRecord,
  placedRelease,
} from "../../deployer/test/placed.ts";
import { useStoreSecrets } from "../../deployer/test/secrets-store.ts";
import { clientWords, rolloutWords } from "../src/admin/rollout-words.ts";
import { mockCloudflare } from "./cloudflare.ts";

// What the status screens say of a rollout and each organization
// (apps/deployer/src/rollout/progress.ts), as Platform reads it. How it can go wrong:
// - organizations listed by name, not in the order the rollout takes them,
//   or with no place in line;
// - a time promised, or how long a deploy takes said from too few;
// - an organization waiting for its window counted as waiting in line,
//   or left out of the line of those a rollout leaves out;
// - an organization the pass retries by itself shown failed and counted
//   twice;
// - a release that didn't import shown nowhere, or one shown while its
//   first try runs, after it recovered, or after a newer one imported.

/** The clock every read here is made at: noon, 30 November 2026, UTC. */
const now = new Date(Date.UTC(2026, 10, 30, 12, 0));

const token = "test-deployer-token-rollout-status-3e9a1c";
const cloudflare = mockCloudflare(token);
mockAccess();

/** Active placed organizations on Stable that run nothing yet, each with as many people as `sizes` says, as its core last counted them. */
const waiting = async (sizes: readonly number[]): Promise<string[]> => {
  const run = crypto.randomUUID().slice(0, 8);
  const counted = sizes.map((people, index) => ({
    id: `status-${run}-${String(index)}`,
    people,
  }));
  await Promise.all(
    counted.map(async ({ id, people }) => {
      await placedClientRecord(cloudflare, { id, channel: "stable" });
      await db
        .update(clients)
        .set({ status: "active", people })
        .where(eq(clients.id, id));
    })
  );
  return counted.map(({ id }) => id);
};

/** Recent deploys of `release` taking `minutes` each, done, as how long a deploy takes is measured on. */
const measured = async (
  release: string,
  minutes: readonly number[]
): Promise<void> => {
  const ids = await waiting(minutes.map(() => 0));
  const ended = now.getTime() - 3_600_000;
  await db.insert(clientDeploys).values(
    ids.map((clientId, index) => ({
      clientId,
      releaseId: release,
      runId: `run-${clientId}`,
      status: "done" as const,
      startedAt: new Date(ended - (minutes[index] ?? 0) * 60_000),
      endedAt: new Date(ended),
    }))
  );
  // Out of the way: they only lend their deploys' lengths.
  await db
    .update(clients)
    .set({ status: "offboarded" })
    .where(inArray(clients.id, ids));
};

/** Stable as Platform reads it at `now`. */
const stable = async (): Promise<ChannelProgress | undefined> => {
  const { channels: read } = await channelsProgress(env, now);
  return read.find(({ channel }) => channel === "stable");
};

/** Stable's live rollout's id. */
const stableRollout = async (): Promise<string> => {
  const row = await db
    .select({ id: rollouts.id })
    .from(rollouts)
    .where(and(eq(rollouts.channel, "stable"), eq(rollouts.status, "running")))
    .get();
  return row?.id ?? "";
};

/** Client `clientId`'s last deploy: of `release` for `rolloutId`, failed with `error`. */
const failedWith = async (
  clientId: string,
  release: string,
  rolloutId: string,
  error: string
): Promise<void> => {
  await db.insert(clientDeploys).values({
    clientId,
    releaseId: release,
    runId: `failed-${clientId}`,
    status: "failed",
    error,
    startedAt: new Date(now.getTime() - 20 * 60_000),
    endedAt: new Date(now.getTime() - 15 * 60_000),
    rolloutId,
  });
};

/** A window open every day for an hour from four hours after `now`, in UTC: closed at `now`. */
const laterToday = {
  days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const,
  from: "16:00",
  to: "17:00",
  timeZone: "UTC",
};

describe("the rollout status screens", () => {
  useStoreSecrets({ deployer: token });
  beforeEach(async () => {
    await db
      .update(clients)
      .set({ status: "offboarded" })
      .where(ne(clients.status, "offboarded"));
    await db.delete(clientDeploys);
    await db.delete(rollouts);
    await db.delete(channels);
    await db.delete(releaseImportFailures);
    await db.delete(alerts);
  });

  it("lists a running rollout's organizations in the order it takes them, each with its place, and how long a deploy usually takes", async () => {
    const release = await placedRelease("feat(core): on its way");
    await releaseToEdge(env, [release]);
    await promote(env, staff, { channel: "beta", releaseId: release });
    await measured(release, [2, 2, 3, 3, 3, 4, 4, 5, 6, 6]);
    const [large, small, middle] = await waiting([50, 1, 10]);
    await promote(env, staff, { channel: "stable", releaseId: release });

    const read = await stable();

    expect({
      order: read?.clients.map(({ id, state, place }) => [id, state, place]),
      rollout: read?.rollout && {
        status: read.rollout.status,
        waiting: read.rollout.waiting,
        usual: read.rollout.usual,
        words: rolloutWords(read.rollout, now).usual,
      },
    }).toStrictEqual({
      order: [
        [small, "waiting", 1],
        [middle, "waiting", 2],
        [large, "waiting", 3],
      ],
      rollout: {
        status: "running",
        waiting: 3,
        // The 25th, 75th and 90th percentile of the ten measured.
        usual: { low: 3 * 60_000, high: 5 * 60_000, lateAfter: 6 * 60_000 },
        words: "Each deploy usually takes about 3 to 5 minutes.",
      },
    });
  });

  it("says nothing of how long a deploy takes until five were measured, and a halted rollout's organizations wait for it to resume", async () => {
    const release = await placedRelease("feat(core): unmeasured");
    await releaseToEdge(env, [release]);
    await promote(env, staff, { channel: "beta", releaseId: release });
    await waiting([1, 2]);
    await promote(env, staff, { channel: "stable", releaseId: release });
    const unmeasured = await stable();
    await measured(release, [3, 3, 3, 3, 3]);
    await db
      .update(rollouts)
      .set({ status: "halted" })
      .where(
        and(eq(rollouts.channel, "stable"), eq(rollouts.status, "running"))
      );
    const halted = await stable();

    expect({
      unmeasured: unmeasured?.rollout && {
        usual: unmeasured.rollout.usual,
        words: rolloutWords(unmeasured.rollout, now).usual,
      },
      halted: halted?.clients.map((client) => clientWords(client, now)),
      headline: halted?.rollout && rolloutWords(halted.rollout, now).headline,
    }).toStrictEqual({
      unmeasured: { usual: null, words: "" },
      halted: [
        "Waiting for the rollout to resume",
        "Waiting for the rollout to resume",
      ],
      headline: "Halted: nothing new starts until someone resumes it.",
    });
  });

  it("counts an organization waiting for its window apart from the line, with when it opens", async () => {
    const release = await placedRelease("feat(core): windowed");
    await releaseToEdge(env, [release]);
    await promote(env, staff, { channel: "beta", releaseId: release });
    await measured(release, [3, 3, 3, 3, 3]);
    const [windowed, other] = await waiting([1, 2]);
    await setMaintenanceWindow(env, staff, {
      clientId: windowed ?? "",
      window: { ...laterToday, days: [...laterToday.days] },
    });
    await promote(env, staff, { channel: "stable", releaseId: release });

    const read = await stable();
    const row = (id: string | undefined) =>
      read?.clients.find((client) => client.id === id);
    const windowedRow = row(windowed);

    expect({
      windowed: {
        state: windowedRow?.state,
        place: windowedRow?.place,
        opensAt: windowedRow?.windowOpensAt?.toISOString(),
      },
      other: row(other)?.place,
      rollout: read?.rollout && {
        waiting: read.rollout.waiting,
        windows: read.rollout.windows,
      },
    }).toStrictEqual({
      windowed: {
        state: "window",
        place: null,
        opensAt: "2026-11-30T16:00:00.000Z",
      },
      other: 1,
      rollout: { waiting: 1, windows: 1 },
    });
  });

  it("says who a running rollout leaves out for now: one waiting for its window, one failed; and no time beyond how long a deploy usually takes", async () => {
    const release = await placedRelease("feat(core): with some left out");
    await releaseToEdge(env, [release]);
    await promote(env, staff, { channel: "beta", releaseId: release });
    await measured(release, [2, 2, 3, 3, 3, 4, 4, 5, 6, 6]);
    const [windowed = "", failed = "", ...line] = await waiting([
      1, 2, 3, 4, 5, 6,
    ]);
    await setMaintenanceWindow(env, staff, {
      clientId: windowed,
      window: { ...laterToday, days: [...laterToday.days] },
    });
    await promote(env, staff, { channel: "stable", releaseId: release });
    await failedWith(
      failed,
      release,
      await stableRollout(),
      "probe_unanswered"
    );

    const read = await stable();
    const rollout = read?.rollout;

    expect({
      line: line.length,
      counts: rollout && {
        waiting: rollout.waiting,
        windows: rollout.windows,
        failed: rollout.failed,
        nextWindowAt: rollout.nextWindowAt?.toISOString(),
      },
      // Its start is the real clock's, as `promote` records it: not checked.
      words: rollout && {
        headline: rolloutWords(rollout, now).headline,
        counts: rolloutWords(rollout, now).counts,
        usual: rolloutWords(rollout, now).usual,
        leftOut: rolloutWords(rollout, now).leftOut,
      },
    }).toStrictEqual({
      line: 4,
      counts: {
        waiting: 4,
        windows: 1,
        failed: 1,
        nextWindowAt: "2026-11-30T16:00:00.000Z",
      },
      words: {
        headline: "",
        counts:
          "0 of 6 have it · 4 waiting · 1 failed · 1 waiting for its window",
        usual: "Each deploy usually takes about 3 to 5 minutes.",
        leftOut:
          "1 waits for its window (opens 16:00 UTC), 1 failed and needs a retry.",
      },
    });
  });

  it("shows a retry after a platform fault whose window is closed as waiting for its window, counted with those, not in line", async () => {
    const release = await placedRelease("feat(core): a fault, then a window");
    await releaseToEdge(env, [release]);
    await promote(env, staff, { channel: "beta", releaseId: release });
    await measured(release, [3, 3, 3, 3, 3]);
    const [faulted = "", other = ""] = await waiting([1, 2]);
    await setMaintenanceWindow(env, staff, {
      clientId: faulted,
      window: { ...laterToday, days: [...laterToday.days] },
    });
    await promote(env, staff, { channel: "stable", releaseId: release });
    await failedWith(
      faulted,
      release,
      await stableRollout(),
      "cloudflare_429_971"
    );

    const read = await stable();
    const rollout = read?.rollout;
    const row = read?.clients.find(({ id }) => id === faulted);

    expect({
      faulted: row && {
        state: row.state,
        place: row.place,
        opensAt: row.windowOpensAt?.toISOString(),
        retrying: row.retrying,
        words: clientWords(row, now),
      },
      other: read?.clients.find(({ id }) => id === other)?.place,
      counts: rollout && {
        waiting: rollout.waiting,
        windows: rollout.windows,
      },
    }).toStrictEqual({
      faulted: {
        state: "window",
        place: null,
        opensAt: "2026-11-30T16:00:00.000Z",
        retrying: "platform_fault",
        words:
          "Waiting for its window: opens 16:00 UTC · trying again after a platform fault",
      },
      other: 1,
      counts: { waiting: 1, windows: 1 },
    });
  });

  it("shows an organization whose deploy a platform fault stopped, which the pass tries again by itself, as waiting in line, and counts every organization once", async () => {
    const release = await placedRelease("feat(core): a fault on the way");
    await releaseToEdge(env, [release]);
    await promote(env, staff, { channel: "beta", releaseId: release });
    await measured(release, [3, 3, 3, 3, 3]);
    const [faulted = "", other = ""] = await waiting([1, 2]);
    await promote(env, staff, { channel: "stable", releaseId: release });
    await failedWith(
      faulted,
      release,
      await stableRollout(),
      "cloudflare_429_971"
    );

    const read = await stable();
    const rollout = read?.rollout;
    const row = read?.clients.find(({ id }) => id === faulted);

    expect({
      faulted: row && {
        state: row.state,
        place: row.place,
        retrying: row.retrying,
      },
      other: read?.clients.find(({ id }) => id === other)?.place,
      // Each following organization counted once, whatever its state.
      sum:
        rollout &&
        rollout.done +
          rollout.deploying +
          rollout.waiting +
          rollout.windows +
          rollout.failed +
          rollout.setAside,
      following: rollout?.following,
    }).toStrictEqual({
      faulted: { state: "waiting", place: 1, retrying: "platform_fault" },
      other: 2,
      sum: 2,
      following: 2,
    });
  });

  it("lists a release that didn't import only while its alert says it fails, and not once a newer release imported", async () => {
    const failure = (releaseId: string) => ({
      releaseId,
      attempts: 2,
      failedAt: new Date(now.getTime() - 60_000),
      nextAttemptAt: new Date(now.getTime() + 120_000),
    });
    const failingAlert = (releaseId: string) => ({
      key: `import:${releaseId}`,
      failing: true,
      event: JSON.stringify({
        kind: "import_failed",
        code: "manifest_too_large",
        message: "too large",
      }),
      changedAt: now,
      pending: "[]",
      attempts: 0,
      told: "[]",
    });
    // One whose first try runs (no alert yet), and one that fails.
    await db
      .insert(releaseImportFailures)
      .values([failure("99.12.900"), failure("99.12.901")]);
    await db.insert(alerts).values(failingAlert("99.12.901"));
    const listed = await importFailures(db);
    // A newer release imports: the failure is moot.
    await db.insert(releases).values({
      id: "99.12.950",
      commitSha: "0".repeat(40),
      notes: "",
      manifestSha256: "0".repeat(64),
      builtAt: now,
      importedAt: now,
    });
    const afterNewer = await importFailures(db);
    await db.delete(releases).where(eq(releases.id, "99.12.950"));

    expect({
      listed: listed.map(({ releaseId, why }) => ({ releaseId, why })),
      afterNewer: afterNewer.map(({ releaseId }) => releaseId),
    }).toStrictEqual({
      listed: [
        {
          releaseId: "99.12.901",
          why: "Its manifest is larger than the 1.9 MB a manifest may be.",
        },
      ],
      afterNewer: [],
    });
  });

  it("says during a redeploy of the release it runs (new shared secrets) that it runs that release, and during a change of release the one before", async () => {
    const before = await placedRelease("feat(core): the one before");
    const runs = await placedRelease("feat(core): what it runs");
    const { clientId: redeployed } = await livePlacedClient(cloudflare, runs, {
      channel: "stable",
    });
    const { clientId: moving } = await livePlacedClient(cloudflare, runs, {
      channel: "stable",
    });
    // Each has a deploy out: one of the same release, one of a new one.
    for (const [clientId, what] of [
      [redeployed, "secrets"],
      [moving, "release"],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- two clients
      await db
        .update(clientProvisions)
        .set({ what, previousReleaseId: before })
        .where(eq(clientProvisions.clientId, clientId));
      // oxlint-disable-next-line no-await-in-loop -- two clients
      await db
        .insert(clientDeploys)
        .values({
          clientId,
          releaseId: runs,
          runId: `out-${clientId}`,
          status: "deploying",
          startedAt: now,
        })
        .onConflictDoUpdate({
          target: clientDeploys.clientId,
          set: { status: "deploying", startedAt: now },
        });
    }

    const [redeploy, change] = await Promise.all([
      getClientSetup(env, redeployed, now),
      getClientSetup(env, moving, now),
    ]);

    expect({
      redeploy: redeploy?.movingFrom,
      change: change?.movingFrom,
    }).toStrictEqual({ redeploy: null, change: before });
  });
});
