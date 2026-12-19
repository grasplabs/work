import { env } from "cloudflare:workers";
import { and, asc, eq, sql } from "drizzle-orm";
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import { clientGrid } from "../../deployer/src/clients/grid.ts";
import {
  alerts,
  auditEvents,
  clientProvisions,
  clients,
} from "../../deployer/src/db/schema.ts";
import { failureKind } from "../../deployer/src/failure-kind.ts";
import {
  autoResumeAction,
  episodeOf,
  markNeedsAttention,
  needsAttentionAction,
} from "../../deployer/src/hosting/attention.ts";
import {
  reconcileClient,
  reconcileProvisioning,
} from "../../deployer/src/hosting/reconcile.ts";
import deployerWorker from "../../deployer/src/index.ts";
import { createClient } from "../../deployer/src/provision/control.ts";
import { getProvisioning } from "../../deployer/src/provision/queries.ts";
import {
  adminWorkflow,
  adminWorkflows,
} from "../../deployer/src/workflow-runs.ts";
import { mockAccess } from "../../deployer/test/access.ts";
import { db, onChannel, release, staff } from "../../deployer/test/hosting.ts";
import { recordImported } from "../../deployer/test/releases.ts";
import {
  ended,
  holdSecretReadsOf,
  startsOf,
} from "../../deployer/test/runs.ts";
import type { HeldReads } from "../../deployer/test/runs.ts";
import { useStoreSecrets } from "../../deployer/test/secrets-store.ts";
import { retryProvisioningFn } from "../src/admin/deployer-acts.ts";
import { mockCloudflare } from "./cloudflare.ts";
import { callServerFn } from "./pages.ts";
import { setupPage } from "./setup-page.ts";

// Provisioning that heals itself (apps/deployer/src/hosting/reconcile.ts): the admin's
// cron resumes a client that isn't getting anywhere, and tells staff only
// when it can't. How it can fail, each tried below:
// - A stuck client left for a person: an attempt gone, a step that failed
//   for something passing, a release fixed by a newer one.
// - Resuming on every tick, or never backing off.
// - Staff told on every tick, or never; or for something passing it got
//   through by itself.
// - Resuming what a person must look at first, such as a hosting check
//   that didn't hold.
// - Two runs at once starting two attempts, or telling staff twice.
// - Staff's own retry not counting: its automatic retries never start
//   again.

const token = "test-deployer-token-reconcile-4c7d20";
mockCloudflare(token);
// After the fake API: Access's keys are served, the rest goes to the fake.
mockAccess();

const hour = 60 * 60 * 1000;

/** Far enough ahead that any backoff, and its half hour, have passed. */
const later = (): Date => new Date(Date.now() + 5 * hour);

/** A minute ahead: well inside its half hour. */
const soon = (): Date => new Date(Date.now() + 60_000);

/** A release imported to provision with, built now: newer than any before it. */
const importedRelease = async (): Promise<string> => {
  const manifest = await release();
  const now = new Date();
  await recordImported(manifest, now);
  return manifest.releaseId;
};

/** A client added by staff, as the new-organization form does, with nothing started. */
const added = async (
  hosting: "grasp_cloud" | "on_prem" = "grasp_cloud"
): Promise<string> =>
  await createClient(env, staff, {
    hosting,
    jurisdiction: "eu",
    onboarding: "full",
    clientId: `acme-${crypto.randomUUID().slice(0, 8)}`,
    name: "Acme",
    signIn: {
      domains: ["acme.test"],
      admins: ["ada@acme.test"],
      entraTenantId: "8f3c9a52-1d4e-4b6f-9a2c-3e5d7f9b1c2a",
    },
  });

/** Ends run `runId` by hand unless it ended already, as one the engine lost or staff stopped. */
const terminated = async (runId: string): Promise<void> => {
  const run = await adminWorkflow(
    env,
    adminWorkflows.provisionPlacedClient
  ).get(runId);
  // One that ended already can't be terminated, and needn't be.
  await run.terminate().catch(() => {});
  await ended(adminWorkflows.provisionPlacedClient, runId);
};

/** Client `clientId`'s operation, set as having stopped with `error` once its last attempt ended. */
const stopped = async (
  clientId: string,
  runId: string,
  error: string,
  status: "failed" | "running" = "failed"
): Promise<void> => {
  await terminated(runId);
  await db
    .update(clientProvisions)
    .set({ status, error: status === "failed" ? error : null })
    .where(eq(clientProvisions.clientId, clientId));
};

/** The audited actions of client `clientId` named `action`, oldest first, with who did them. */
const audited = async (clientId: string, action: string) =>
  await db
    .select({ actor: auditEvents.actor, detail: auditEvents.detail })
    .from(auditEvents)
    .where(
      and(eq(auditEvents.clientId, clientId), eq(auditEvents.action, action))
    )
    .orderBy(asc(auditEvents.at));

/** An audit event's detail. */
const detailOf = (detail: string | null) =>
  z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .parse(JSON.parse(detail ?? "{}"));

/** The details of the audited actions of client `clientId` named `action`, oldest first. */
const detailsOf = async (clientId: string, action: string) => {
  const rows = await audited(clientId, action);
  return rows.map(({ detail }) => detailOf(detail));
};

/** Where client `clientId` stands for staff: its Setup's need, the Platform grid's, and its Setup page. */
const standingOf = async (clientId: string) => {
  const view = await getProvisioning(env, clientId);
  const grid = await clientGrid(env);
  const html = (await setupPage(clientId, "status", staff.email)) ?? "";
  return {
    setup: view?.needsAttention?.reason ?? null,
    grid: grid.find(({ id }) => id === clientId)?.setup ?? null,
    shown: html.includes("Needs attention") && html.includes("Retry now"),
  };
};

/** Starts client `clientId`'s provisioning as staff would, returning the attempt. */
const startedByStaff = async (clientId: string): Promise<string> => {
  const result = await callServerFn(
    retryProvisioningFn,
    { clientId },
    { email: staff.email }
  );
  if (result.runId === null) {
    throw new Error(`Starting ${clientId} was refused: ${result.refused}`);
  }
  return result.runId;
};

/** What's kept to tell of `id`'s setup. */
const toldOf = async (id: string) =>
  await db
    .select({
      failing: alerts.failing,
      event: alerts.event,
      changedAt: alerts.changedAt,
      pending: alerts.pending,
    })
    .from(alerts)
    .where(eq(alerts.key, `setup:${id}`))
    .get();

/** The event a kept alert tells. */
const eventOf = (row: { event: string } | undefined) =>
  z
    .looseObject({ kind: z.string(), reason: z.string(), since: z.number() })
    .parse(JSON.parse(row?.event ?? "{}"));

describe("provisioning that heals itself", () => {
  useStoreSecrets({ deployer: token });
  beforeAll(async () => {
    // A new client follows Stable: provisioned on its release.
    await onChannel(await importedRelease());
  });
  beforeEach(() => {
    // Attempts log why they stopped; alerts with no channel are logged.
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("starts a client nothing keeps from starting, and leaves one not added yet alone", async () => {
    const clientId = await added();
    using runs = startsOf(adminWorkflows.provisionPlacedClient);

    const first = await reconcileClient(env, clientId);
    const unknown = await reconcileClient(env, "nobody-here");
    const resumes = await detailsOf(clientId, autoResumeAction);

    expect({
      first,
      unknown,
      starts: runs.started.length,
      resumes: resumes.length,
    }).toStrictEqual({
      first: "resumed",
      unknown: "progressing",
      starts: 1,
      resumes: 1,
    });
    await terminated(runs.started[0] ?? "");
  });

  it("resumes an operation whose attempt is gone, and one stopped for something passing, backing off between", async () => {
    const gone = await added();
    const passing = await added();
    await stopped(gone, await startedByStaff(gone), "", "running");
    await stopped(passing, await startedByStaff(passing), "probe_unanswered");
    using runs = startsOf(adminWorkflows.provisionPlacedClient);

    const now = new Date();
    const resumed = await reconcileProvisioning(env, now);
    // Its own run: the look at every client resumes them in no set order.
    await stopped(
      passing,
      runs.started.find((run) => run.startsWith(`${passing}-`)) ?? "",
      "cloudflare_503"
    );
    const tooSoon = await reconcileClient(
      env,
      passing,
      new Date(Date.now() + 60_000)
    );
    const due = await reconcileClient(
      env,
      passing,
      new Date(Date.now() + 6 * 60_000)
    );

    const goneResumes = await detailsOf(gone, autoResumeAction);
    const passingResumes = await detailsOf(passing, autoResumeAction);
    expect({
      gone: resumed[gone],
      passing: resumed[passing],
      tooSoon,
      due,
      // These two's: the look at every client resumes earlier tests'
      // clients too, as far as their own runs got before they ended.
      starts: runs.started.filter((run) =>
        [gone, passing].some((id) => run.startsWith(`${id}-`))
      ).length,
      after: passingResumes,
      // Its attempt ended before it was done: errored or terminated.
      goneAfter: goneResumes.map(({ after }) =>
        String(after).startsWith("run_")
      ),
    }).toStrictEqual({
      gone: "resumed",
      passing: "resumed",
      // 5 minutes after its first automatic resume.
      tooSoon: "backing_off",
      due: "resumed",
      starts: 3,
      after: [
        { attempt: 1, after: "probe_unanswered" },
        { attempt: 2, after: "cloudflare_503" },
      ],
      goneAfter: [true],
    });
    for (const runId of runs.started) {
      // oxlint-disable-next-line no-await-in-loop -- a few runs
      await terminated(runId);
    }
  });

  it("asks a person to look once it isn't set up half an hour after staff last acted, keeps resuming, and a staff retry clears it", async () => {
    const clientId = await added();
    let runId = await startedByStaff(clientId);
    using runs = startsOf(adminWorkflows.provisionPlacedClient);
    const outcomes: string[] = [];
    // A minute in, then hours on.
    const ticks = [soon(), later(), later(), later(), later()];
    for (const at of ticks) {
      // oxlint-disable-next-line no-await-in-loop -- one tick after another
      await stopped(clientId, runId, "probe_clock_unarmed");
      // oxlint-disable-next-line no-await-in-loop -- one tick after another
      outcomes.push(await reconcileClient(env, clientId, at));
      runId = runs.started.at(-1) ?? runId;
    }
    await stopped(clientId, runId, "probe_clock_unarmed");
    const needing = await standingOf(clientId);
    const recorded = await detailsOf(clientId, needsAttentionAction);
    runId = await startedByStaff(clientId);
    await stopped(clientId, runId, "probe_clock_unarmed");
    const afterRetry = await standingOf(clientId);
    const resumedAfterRetry = await reconcileClient(env, clientId, later());
    const resumes = await detailsOf(clientId, autoResumeAction);

    expect({
      outcomes,
      recorded,
      needing,
      afterRetry,
      resumedAfterRetry,
      resumesSinceRetry: resumes.at(-1)?.attempt,
    }).toStrictEqual({
      outcomes: ["resumed", "resumed", "resumed", "resumed", "resumed"],
      // Once, past its half hour, after its first automatic resume.
      recorded: [{ attempts: 1, code: "probe_clock_unarmed" }],
      needing: {
        setup: "stuck",
        grid: { state: "needs_attention", reason: "stuck" },
        shown: true,
      },
      // Staff's retry starts a new episode: stopped again, Grasp retries.
      afterRetry: { setup: null, grid: { state: "stopped" }, shown: false },
      resumedAfterRetry: "resumed",
      resumesSinceRetry: 1,
    });
    await terminated(runs.started.at(-1) ?? "");
  });

  it.each([
    { recorded: "running", error: null },
    // An earlier try failed for something passing, and the run retries it.
    { recorded: "failed", error: "probe_unanswered" },
  ] as const)(
    "ends an attempt that made no progress for half an hour, its operation $recorded, and resumes the client",
    async ({ recorded, error }) => {
      const clientId = await added();
      // Each attempt hangs where it reads its client key: stuck where
      // nothing of it moves, as one whose isolate died there.
      const held: HeldReads[] = [];
      using runs = startsOf(
        adminWorkflows.provisionPlacedClient,
        async (stub) => {
          held.push(await holdSecretReadsOf(stub, "CLIENT_KEY"));
        }
      );
      const runId = await startedByStaff(clientId);
      await held[0]?.reached(1);
      await db
        .update(clientProvisions)
        .set({ status: recorded, error })
        .where(eq(clientProvisions.clientId, clientId));

      try {
        const moving = await reconcileClient(env, clientId);
        const stale = await reconcileClient(
          env,
          clientId,
          new Date(Date.now() + 31 * 60_000)
        );
        const first = await adminWorkflow(
          env,
          adminWorkflows.provisionPlacedClient
        )
          .get(runId)
          .then(async (run) => await run.status());
        const resumes = await detailsOf(clientId, autoResumeAction);
        const view = await getProvisioning(env, clientId);

        expect({
          // Its run still goes: another run has it.
          moving:
            recorded === "running"
              ? moving === "progressing"
              : moving === "refused",
          stale,
          first: first.status,
          starts: runs.started.length,
          after: resumes.map(({ after }) => after),
          // Its resume runs, as its own: shown working.
          phase: view?.phase,
        }).toStrictEqual({
          moving: true,
          stale: "resumed",
          first: "terminated",
          starts: 2,
          after: ["run_stale"],
          phase: "provisioning",
        });
      } finally {
        for (const reads of held) {
          reads.release();
        }
      }
      await terminated(runs.started.at(-1) ?? "");
    }
  );

  it("ends a retry that hangs before its first step, its operation an earlier run's, and resumes the client", async () => {
    const clientId = await added();
    // An earlier run stopped, recorded on the operation.
    await stopped(clientId, await startedByStaff(clientId), "probe_unanswered");
    // Staff's retry hangs where it reads its client key, before it records
    // anything of its own.
    const held: HeldReads[] = [];
    using runs = startsOf(
      adminWorkflows.provisionPlacedClient,
      async (stub) => {
        held.push(await holdSecretReadsOf(stub, "CLIENT_KEY"));
      }
    );
    const retry = await startedByStaff(clientId);
    await held[0]?.reached(1);

    try {
      const stale = await reconcileClient(
        env,
        clientId,
        new Date(Date.now() + 31 * 60_000)
      );
      const retried = await adminWorkflow(
        env,
        adminWorkflows.provisionPlacedClient
      )
        .get(retry)
        .then(async (run) => await run.status());
      const resumes = await detailsOf(clientId, autoResumeAction);

      expect({
        stale,
        ended: retried.status,
        starts: runs.started.length,
        after: resumes.map(({ after }) => after),
      }).toStrictEqual({
        stale: "resumed",
        ended: "terminated",
        starts: 2,
        after: ["run_stale"],
      });
    } finally {
      for (const reads of held) {
        reads.release();
      }
    }
    await terminated(runs.started.at(-1) ?? "");
  });

  it("waits on a channel with no release yet, starts by itself once one is promoted, and counts its time from then, not from when it was added", async () => {
    // Added hours ago, on a channel nothing was promoted to yet.
    const clientId = await added();
    await db
      .update(clients)
      .set({ channel: "beta" })
      .where(eq(clients.id, clientId));
    await db
      .update(auditEvents)
      .set({ at: new Date(Date.now() - 2 * hour) })
      .where(
        and(
          eq(auditEvents.clientId, clientId),
          eq(auditEvents.action, "client.create")
        )
      );
    using runs = startsOf(adminWorkflows.provisionPlacedClient);

    const waiting = await reconcileClient(env, clientId, later());
    const view = await getProvisioning(env, clientId);
    await onChannel(await importedRelease(), "beta");
    const started = await reconcileClient(env, clientId, later());
    // Minutes since it started: nobody is asked to look at it yet.
    await stopped(clientId, runs.started.at(-1) ?? "", "probe_unanswered");
    const afterStart = await reconcileClient(
      env,
      clientId,
      new Date(Date.now() + 6 * 60_000)
    );

    expect({
      waiting,
      notStarted: view?.notStarted,
      started,
      afterStart,
      starts: runs.started.length,
      asked: await detailsOf(clientId, needsAttentionAction),
    }).toStrictEqual({
      waiting: "waiting",
      notStarted: "no_release",
      started: "resumed",
      afterStart: "resumed",
      starts: 2,
      asked: [],
    });
    await terminated(runs.started.at(-1) ?? "");
  });

  it("tells Discord once an episode that setting an organization up needs a person, again in a new episode, and once one hasn't started for half an hour", async () => {
    const clientId = await added();
    await stopped(
      clientId,
      await startedByStaff(clientId),
      "resource_outside_jurisdiction"
    );
    using runs = startsOf(adminWorkflows.provisionPlacedClient);

    await reconcileClient(env, clientId, later());
    const first = await toldOf(clientId);
    await reconcileClient(env, clientId, later());
    const again = await toldOf(clientId);
    // Staff retry: a new episode, stopped the same way.
    await stopped(
      clientId,
      await startedByStaff(clientId),
      "resource_outside_jurisdiction"
    );
    await reconcileClient(env, clientId, later());
    const newEpisode = await toldOf(clientId);
    // One that can't start: told past its half hour, not before.
    const waiting = await added();
    await db
      .update(clients)
      .set({ channel: "edge" })
      .where(eq(clients.id, waiting));
    await reconcileClient(env, waiting, soon());
    const notYet = await toldOf(waiting);
    await reconcileClient(env, waiting, later());
    const notStarted = await toldOf(waiting);

    expect({
      first: { failing: first?.failing, ...eventOf(first), since: 0 },
      // The same row, never told again.
      again:
        again?.event === first?.event &&
        again?.changedAt.getTime() === first?.changedAt.getTime() &&
        again?.pending === first?.pending,
      newEpisode: eventOf(newEpisode).since > eventOf(first).since,
      notYet,
      notStarted: {
        kind: eventOf(notStarted).kind,
        reason: eventOf(notStarted).reason,
        code: eventOf(notStarted).code,
      },
      starts: runs.started.length,
    }).toStrictEqual({
      first: {
        failing: true,
        kind: "setup_needs_person",
        clientId,
        reason: "needs_person",
        code: "resource_outside_jurisdiction",
        since: 0,
      },
      again: true,
      newEpisode: true,
      notYet: undefined,
      notStarted: {
        kind: "setup_needs_person",
        reason: "not_started",
        code: "no_release",
      },
      // Staff's retry alone: nothing a person must fix is resumed.
      starts: 1,
    });
  });

  it("records a person needed and tells it in one write: one refused leaves neither, and the next look makes both, once", async () => {
    const clientId = await added();
    await stopped(
      clientId,
      await startedByStaff(clientId),
      "resource_outside_jurisdiction"
    );
    // The first tell is refused, as the database refuses a write.
    let refused = 0;
    const refusing = new Proxy(env.DB, {
      get: (target, name): unknown => {
        if (name === "prepare") {
          return (query: string) => {
            if (refused === 0 && /insert into "alerts"/iu.test(query)) {
              refused += 1;
              throw new Error("the write was refused");
            }
            return target.prepare(query);
          };
        }
        const value: unknown = Reflect.get(target, name, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    const failed = await reconcileClient(
      { ...env, DB: refusing },
      clientId,
      later()
    )
      .then(() => null)
      .catch((error: unknown) =>
        error instanceof Error ? error.message : "other"
      );
    const lost = {
      told: await toldOf(clientId),
      asked: await detailsOf(clientId, needsAttentionAction),
    };
    await reconcileClient(env, clientId, later());
    const told = await toldOf(clientId);
    await reconcileClient(env, clientId, later());
    const again = await toldOf(clientId);

    expect({
      refused,
      failed,
      lost,
      told: told?.failing,
      once:
        again?.changedAt.getTime() === told?.changedAt.getTime() &&
        again?.pending === told?.pending,
      asked: await detailsOf(clientId, needsAttentionAction),
    }).toStrictEqual({
      refused: 1,
      failed: "the write was refused",
      lost: { told: undefined, asked: [] },
      told: true,
      once: true,
      asked: [{ attempts: 0, code: "resource_outside_jurisdiction" }],
    });
  });

  it("records a person needed, and tells it, only while what it says holds: never for an episode staff started afresh since, nor a client set up since", async () => {
    const restarted = await added();
    const stale = await episodeOf(db, restarted);
    // Staff started it again since that episode was read.
    await stopped(
      restarted,
      await startedByStaff(restarted),
      "probe_unanswered"
    );
    const setUp = await added();
    const read = await episodeOf(db, setUp);
    await db
      .update(clients)
      .set({ status: "active" })
      .where(eq(clients.id, setUp));
    const need = { reason: "stuck" as const, code: "probe_unanswered" };

    expect({
      restarted: await markNeedsAttention(db, restarted, stale, need),
      setUp: await markNeedsAttention(db, setUp, read, need),
      told: [await toldOf(restarted), await toldOf(setUp)],
      asked: [
        await detailsOf(restarted, needsAttentionAction),
        await detailsOf(setUp, needsAttentionAction),
      ],
    }).toStrictEqual({
      restarted: false,
      setUp: false,
      told: [undefined, undefined],
      asked: [[], []],
    });
  });

  it("never starts an organization on its own premises, or asks anyone to look at it", async () => {
    const clientId = await added("on_prem");
    using runs = startsOf(adminWorkflows.provisionPlacedClient);

    const outcomes = [
      await reconcileClient(env, clientId, later()),
      await reconcileClient(env, clientId, later()),
    ];
    const recorded = await detailsOf(clientId, needsAttentionAction);

    expect({ outcomes, starts: runs.started.length, recorded }).toStrictEqual({
      outcomes: ["waiting", "waiting"],
      starts: 0,
      recorded: [],
    });
  });

  it("resumes nothing a person must look at first, and asks once, however often it looks or how many look at once", async () => {
    const clientId = await added();
    await stopped(
      clientId,
      await startedByStaff(clientId),
      "resource_outside_jurisdiction"
    );
    using runs = startsOf(adminWorkflows.provisionPlacedClient);

    const outcomes = await Promise.all([
      reconcileClient(env, clientId, later()),
      reconcileClient(env, clientId, later()),
    ]);
    const again = await reconcileClient(env, clientId, later());
    const recorded = await detailsOf(clientId, needsAttentionAction);

    expect({
      outcomes,
      again,
      starts: runs.started.length,
      recorded,
      standing: await standingOf(clientId),
    }).toStrictEqual({
      outcomes: ["needs_staff", "needs_staff"],
      again: "needs_staff",
      starts: 0,
      recorded: [{ attempts: 0, code: "resource_outside_jurisdiction" }],
      standing: {
        setup: "needs_person",
        grid: { state: "needs_attention", reason: "needs_person" },
        shown: true,
      },
    });
  });

  it("waits on a release that can't go there until another is promoted to its channel, then resumes onto it", async () => {
    const clientId = await added();
    const runId = await startedByStaff(clientId);
    const [operation] = await db
      .select({ releaseId: clientProvisions.releaseId })
      .from(clientProvisions)
      .where(eq(clientProvisions.clientId, clientId));
    await stopped(clientId, runId, "unknown_worker");
    using runs = startsOf(adminWorkflows.provisionPlacedClient);

    const waiting = await reconcileClient(env, clientId, later());
    const newer = await importedRelease();
    // Imported alone, it changes nothing; promoted to Stable, it's the target.
    const stillWaiting = await reconcileClient(env, clientId, later());
    await onChannel(newer);
    const resumed = await reconcileClient(env, clientId, later());
    const [after] = await db
      .select({ releaseId: clientProvisions.releaseId })
      .from(clientProvisions)
      .where(eq(clientProvisions.clientId, clientId));

    expect({
      waiting,
      stillWaiting,
      resumed,
      from: operation?.releaseId === newer,
      to: after?.releaseId,
      starts: runs.started.length,
    }).toStrictEqual({
      waiting: "needs_staff",
      stillWaiting: "needs_staff",
      resumed: "resumed",
      from: false,
      to: newer,
      starts: 1,
    });
    await terminated(runs.started.at(-1) ?? "");
  });

  it("resumes onto an older release once its channel is set back to one, when no migration stands in the way", async () => {
    const older = await importedRelease();
    const newer = await importedRelease();
    await onChannel(newer);
    const clientId = await added();
    await stopped(clientId, await startedByStaff(clientId), "probe_unanswered");
    // Staff set the channel back while the client's setup was stopped.
    await onChannel(older);
    using runs = startsOf(adminWorkflows.provisionPlacedClient);

    const resumed = await reconcileClient(env, clientId, later());
    const [after] = await db
      .select({ releaseId: clientProvisions.releaseId })
      .from(clientProvisions)
      .where(eq(clientProvisions.clientId, clientId));

    expect({
      resumed,
      to: after?.releaseId,
      starts: runs.started.length,
    }).toStrictEqual({ resumed: "resumed", to: older, starts: 1 });
    await terminated(runs.started.at(-1) ?? "");
  });

  it("asks a person to look when resuming is refused for something lasting, and only waits on another run", async () => {
    const clientId = await added();
    await stopped(clientId, await startedByStaff(clientId), "probe_unanswered");
    // Its scripts ran a Durable Object migration no newer release has, so
    // the newer release resuming would take it to is refused, and stays so.
    await db
      .update(clientProvisions)
      .set({ progress: JSON.stringify({ migrated: { core: "v99" } }) })
      .where(eq(clientProvisions.clientId, clientId));
    await onChannel(await importedRelease());
    using runs = startsOf(adminWorkflows.provisionPlacedClient);

    const lasting = await reconcileClient(env, clientId, later());
    const recorded = await detailsOf(clientId, needsAttentionAction);

    expect({ lasting, starts: runs.started.length, recorded }).toStrictEqual({
      lasting: "needs_staff",
      starts: 0,
      recorded: [{ attempts: 0, code: "release_behind_migration" }],
    });
  });

  it("records no attention in an episode staff have since started afresh", async () => {
    const clientId = await added();
    await stopped(clientId, await startedByStaff(clientId), "probe_unanswered");
    // Its episode began an hour ago.
    await db
      .update(auditEvents)
      .set({ at: sql`${auditEvents.at} - ${hour}` })
      .where(eq(auditEvents.clientId, clientId));
    const stale = await episodeOf(db, clientId);
    // Staff act on it again before the reconciler records anything.
    await stopped(clientId, await startedByStaff(clientId), "probe_unanswered");

    const recorded = await markNeedsAttention(db, clientId, stale, {
      reason: "stuck",
      code: "probe_unanswered",
    });

    expect({
      recorded,
      events: await detailsOf(clientId, needsAttentionAction),
    }).toStrictEqual({ recorded: false, events: [] });
  });

  it("reconciles on the cron even when importing releases fails", async () => {
    const clientId = await added();
    using runs = startsOf(adminWorkflows.provisionPlacedClient);
    // The import's listing fails, its first read. A start reads its
    // release's manifest before it records anything, so that still answers.
    const failing = new Proxy(env.RELEASES, {
      get: (target, name): unknown => {
        if (name === "list") {
          return async () => await Promise.reject(new Error("R2 is down"));
        }
        const value: unknown = Reflect.get(target, name, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    // The cron's tick, every fifth minute: the next one from now.
    const tick = 5 * 60 * 1000;
    await deployerWorker.scheduled(
      {
        cron: "* * * * *",
        scheduledTime: Math.ceil(Date.now() / tick) * tick,
        noRetry: () => {},
      },
      { ...env, RELEASES: failing }
    );
    const resumes = await detailsOf(clientId, autoResumeAction);

    // Every client still being provisioned is looked at: this one resumed.
    expect(resumes).toHaveLength(1);
    for (const runId of runs.started) {
      // oxlint-disable-next-line no-await-in-loop -- a few runs
      await terminated(runId);
    }
  });

  it("starts one attempt when two runs look at once", async () => {
    const clientId = await added();
    await stopped(
      clientId,
      await startedByStaff(clientId),
      "upload_unobserved"
    );
    using runs = startsOf(adminWorkflows.provisionPlacedClient);

    const outcomes = await Promise.all([
      reconcileClient(env, clientId, later()),
      reconcileClient(env, clientId, later()),
    ]);

    const resumes = await detailsOf(clientId, autoResumeAction);
    expect({
      outcomes: outcomes.toSorted(),
      starts: runs.started.length,
      resumes: resumes.length,
    }).toStrictEqual({
      outcomes: ["refused", "resumed"],
      starts: 1,
      resumes: 1,
    });
    await terminated(runs.started.at(-1) ?? "");
  });
});

describe("what a failure needs", () => {
  it("is the platform's for what's never the release's doing, passes for what a retry gets past, is the release's for what a release fixes, and a person's for the rest", () => {
    expect(
      [
        "cloudflare_429",
        "d1_overloaded",
        "run_not_created",
        "probe_unanswered",
        "run_gone",
        "unexpected",
        "attempt_lost: core",
        "cloudflare_503_10013",
        "cloudflare_408",
        "cloudflare_0",
        "cloudflare_200_7000",
        "d1_migration_failed",
        "unknown_worker",
        "resource_outside_jurisdiction",
        "foreign_resource",
        "sign_in_incomplete",
        "cloudflare_403_10000",
        "store_secret_missing: DEPLOYER_API_TOKEN",
        "client_domain_unset",
      ].map(failureKind)
    ).toStrictEqual([
      "platform",
      "platform",
      "platform",
      "transient",
      "transient",
      "transient",
      "transient",
      "transient",
      "transient",
      "transient",
      "transient",
      "release",
      "release",
      "person",
      "person",
      "person",
      "person",
      "person",
      "person",
    ]);
  });
});
