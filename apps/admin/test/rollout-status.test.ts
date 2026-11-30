import { env } from "cloudflare:workers";
import { and, eq, inArray, ne } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { clientWords, rolloutWords } from "../src/admin/rollout-words.ts";
import { getClientSetup } from "../src/clients/setup.ts";
import {
  alerts,
  channels,
  clientDeploys,
  clientProvisions,
  clients,
  clientWatch,
  releaseImportFailures,
  releases,
  rollouts,
} from "../src/db/schema.ts";
import { importFailures } from "../src/releases/queries.ts";
import { setMaintenanceWindow } from "../src/rollout/channels.ts";
import { channelsProgress } from "../src/rollout/progress.ts";
import type { ChannelProgress } from "../src/rollout/progress.ts";
import { mockAccess } from "./access.ts";
import { mockCloudflareApi } from "./cloudflare-api-mock.ts";
import { promote, releaseToEdge } from "./edge.ts";
import { db, staff } from "./hosting.ts";
import {
  livePlacedClient,
  placedClientRecord,
  placedRelease,
} from "./placed.ts";
import { useStoreSecrets } from "./secrets-store.ts";

// What the status screens say of a rollout and each organization
// (src/rollout/progress.ts, src/rollout/arrival.ts), as Platform reads it.
// How it can go wrong:
// - organizations listed by name, not in the order the rollout takes them,
//   or with no place in line;
// - a fixed promise instead of a range from measured deploys, or a range
//   while the rollout is halted or nothing was measured;
// - an organization waiting for its window counted as waiting in line;
// - "all done" said of a rollout some of whose organizations wait for a
//   window, a retry or staff;
// - an organization the pass retries by itself shown failed and counted
//   twice;
// - a release that didn't import shown nowhere, or one shown while its
//   first try runs, after it recovered, or after a newer one imported.

/** The clock every read here is made at: noon, 30 November 2026, UTC. */
const now = new Date(Date.UTC(2026, 10, 30, 12, 0));

const token = "test-deployer-token-rollout-status-3e9a1c";
const cloudflare = mockCloudflareApi(token);
mockAccess();

/** `count` active placed organizations on Stable that run nothing yet, smallest first by `sizes`. */
const waiting = async (sizes: readonly number[]): Promise<string[]> => {
  const run = crypto.randomUUID().slice(0, 8);
  const ids = sizes.map((_, index) => `status-${run}-${String(index)}`);
  await Promise.all(
    ids.map(
      async (id) =>
        await placedClientRecord(cloudflare, { id, channel: "stable" })
    )
  );
  await db
    .update(clients)
    .set({ status: "active" })
    .where(inArray(clients.id, ids));
  await db.insert(clientWatch).values(
    ids.map((clientId, index) => ({
      clientId,
      readAt: now,
      signals: JSON.stringify({ people: sizes[index] }),
    }))
  );
  return ids;
};

/** Recent deploys of `release` taking `minutes` each, done, as the arrivals are measured on. */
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

  it("lists a running rollout's organizations in the order it takes them, each with its place and an expected range, and when it'll all be done", async () => {
    const release = await placedRelease("feat(core): on its way");
    await releaseToEdge(env, [release]);
    await promote(env, staff, { channel: "beta", releaseId: release });
    await measured(release, [2, 2, 3, 3, 3, 4, 4, 5, 6, 6]);
    const [large, small, middle] = await waiting([50, 1, 10]);
    await promote(env, staff, { channel: "stable", releaseId: release });

    const read = await stable();

    expect({
      order: read?.clients.map(({ id, state, place }) => [id, state, place]),
      ranges: read?.clients.map(({ arrival }) => arrival?.kind),
      rollout: read?.rollout && {
        status: read.rollout.status,
        waiting: read.rollout.waiting,
        allDone: read.rollout.allDone?.kind,
      },
    }).toStrictEqual({
      order: [
        [small, "waiting", 1],
        [middle, "waiting", 2],
        [large, "waiting", 3],
      ],
      ranges: ["range", "range", "range"],
      rollout: { status: "running", waiting: 3, allDone: "range" },
    });
  });

  it("says arrivals are unknown while nothing was measured, and while the rollout is halted", async () => {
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
      unmeasured: unmeasured?.clients.map(({ arrival }) => arrival),
      halted: halted?.clients.map(({ arrival }) => arrival),
      allDone: halted?.rollout?.allDone,
    }).toStrictEqual({
      unmeasured: [
        { kind: "unknown", why: "unmeasured" },
        { kind: "unknown", why: "unmeasured" },
      ],
      halted: [
        { kind: "unknown", why: "halted" },
        { kind: "unknown", why: "halted" },
      ],
      allDone: { kind: "unknown", why: "halted" },
    });
  });

  it("counts an organization waiting for its window apart from the line, expected once the window opens", async () => {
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
        // When its window opens says when; no time is promised for it.
        arrival: windowedRow?.arrival,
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
        arrival: null,
      },
      other: 1,
      rollout: { waiting: 1, windows: 1 },
    });
  });

  it("says when those in line have it, and who is left out of that time: one waiting for its window, one failed; never all done", async () => {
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
        inLine: rollout.inLine,
        windows: rollout.windows,
        failed: rollout.failed,
        nextWindowAt: rollout.nextWindowAt?.toISOString(),
      },
      words: rollout && {
        headline: rolloutWords(rollout, now).headline,
        leftOut: rolloutWords(rollout, now).leftOut,
      },
    }).toStrictEqual({
      line: 4,
      counts: {
        inLine: 4,
        windows: 1,
        failed: 1,
        nextWindowAt: "2026-11-30T16:00:00.000Z",
      },
      words: {
        headline: "The 4 in line have it in about 9 to 15 minutes.",
        leftOut:
          "1 waits for its window (opens 16:00 UTC), 1 failed and needs a retry.",
      },
    });
  });

  it("never says all done before the last in line has it: one whose window closes before its turn is timed from its next opening", async () => {
    const release = await placedRelease("feat(core): a window that closes");
    await releaseToEdge(env, [release]);
    await promote(env, staff, { channel: "beta", releaseId: release });
    await measured(release, [3, 3, 3, 3, 3]);
    const ids = await waiting([1, 2]);
    // Open every day from 11:00 to 12:02: open at noon, closed before the
    // first deploy ends, so the second waits for tomorrow's.
    for (const clientId of ids) {
      // oxlint-disable-next-line no-await-in-loop -- one client at a time
      await setMaintenanceWindow(env, staff, {
        clientId,
        window: {
          ...laterToday,
          days: [...laterToday.days],
          from: "11:00",
          to: "12:02",
        },
      });
    }
    await promote(env, staff, { channel: "stable", releaseId: release });

    const read = await stable();
    const rollout = read?.rollout;

    expect({
      inLine: rollout?.inLine,
      allDone: rollout?.allDone,
      headline: rollout && rolloutWords(rollout, now).headline,
    }).toStrictEqual({
      inLine: 2,
      allDone: {
        kind: "range",
        from: new Date("2026-12-01T11:03:00.000Z"),
        to: new Date("2026-12-01T11:03:00.000Z"),
      },
      headline: "All done in about 23 hours.",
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
        inLine: rollout.inLine,
      },
    }).toStrictEqual({
      faulted: {
        state: "window",
        place: null,
        opensAt: "2026-11-30T16:00:00.000Z",
        retrying: "platform_fault",
        words:
          "Waiting for its window: opens 30 Nov 2026, 16:00 UTC · trying again after a platform fault",
      },
      other: 1,
      counts: { waiting: 1, windows: 1, inLine: 1 },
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
      manifest: "{}",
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
