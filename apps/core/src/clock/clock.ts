import { errorFields, log } from "@grasp-os/shared/log";
import {
  ClockObject,
  clockPeriods,
  nextSlotAfter,
} from "@grasp-os/workerflow/clock";
import type {
  ClockRegistration,
  ClockTask,
  ClockTaskState,
} from "@grasp-os/workerflow/clock";
import { sql } from "drizzle-orm";

import { eraseOwedDrafts } from "../apps/drafts/erasures.ts";
import { sweepPageFrames } from "../apps/pages/frame/staging.ts";
import { cancelArchivedRuns } from "../apps/status.ts";
import { sweepBuilds } from "../apps/versions/builds.ts";
import { sweepReleases } from "../apps/versions/release-retention.ts";
import { sweepTestFixtures } from "../apps/versions/test-fixtures.ts";
import { webhooksTask } from "../apps/webhook-queue.ts";
import { sendDueWebhooks } from "../apps/webhooks.ts";
import type { WebhookPaceStore } from "../apps/webhooks.ts";
import { sweepForgottenBrainStatements } from "../brain/forget.ts";
import { expireEvents, workBrain } from "../brain/index.ts";
import { removeLostRunSources } from "../brain/run-sources.ts";
import { producersOf, relayHandOvers } from "../brain/source-producers.ts";
import {
  readerGroupQueriesPerTick,
  readerGroupRequestsPerTick,
} from "../brain/source-readers.ts";
import { runSync } from "../brain/sync/index.ts";
import { completeOwedRemovals } from "../brain/uploads.ts";
import { recordPlatformUpdateOnce } from "../builtins/platform-updates.ts";
import { sweepChannelLinks } from "../channels/accounts.ts";
import { sweepChannelSignals } from "../channels/signals.ts";
import { sweepStephenRequests } from "../channels/stephen-requests.ts";
import { sweepHeldStartInputs } from "../chat/held/starts.ts";
import { completeOwedForgets } from "../connections/captures/forgetting.ts";
import { completeOwedErasures } from "../connections/captures/shared-reads.ts";
import { workflowResources } from "../db/core/schema.ts";
import { conditionHolds } from "../db/d1.ts";
import { readDirectories } from "../directory/people.ts";
import { readReaderGroups } from "../directory/reader-groups.ts";
import { pausedUserIds } from "../directory/suspensions.ts";
import { drainDueHomeBriefs } from "../home/auto-refresh.ts";
import { warmQuestionEmbedder } from "../models/embedder.ts";
import { sweepModelUsage } from "../models/usage.ts";
import { sweepSpokenLines } from "../models/voice/speech-cache.ts";
import { settleOnboardingBrain } from "../onboarding/brain-bridge.ts";
import { retryErasures } from "../organization/erasure/person-erasure.ts";
import { retryDisconnects } from "../organization/members.ts";
import { rescanPackages } from "../packages/rescan.ts";
import { retryAccessRevocations } from "../permissions/access-revocations.ts";
import { objectEnv } from "../platform/durable-objects.ts";
import { reconcileSkills } from "../skills/shares.ts";
import { sweepCandidateRuns } from "../workflows/candidate-runs.ts";
import { sweepConnectorTriggerHolds } from "../workflows/connector-triggers.ts";
import { sweepEventWaits } from "../workflows/event-waits.ts";
import { deleteExpiredEmail } from "../workflows/kept-email.ts";
import { sweepRunDetails } from "../workflows/retention.ts";
import { sweepRunFiles } from "../workflows/run-files.ts";
import { sweepSourceDeliveries } from "../workflows/source-deliveries.ts";
import { drainAuditOutboxes } from "./audit-drains.ts";
import { cleanup } from "./cleanup.ts";
import { report } from "./start.ts";
import { workflowClocks, workflowTasks } from "./workflow-clock.ts";

/**
 * A task that takes what is owed one by one and answers how many failed
 * (each logged, and tried again at its next run): any that did fail its
 * run, so the clock's record says what never succeeds.
 */
const eachOwed =
  (complete: (env: Env, at: Date) => Promise<number>) =>
  async (env: Env, at: Date): Promise<void> => {
    const failed = await complete(env, at);
    if (failed > 0) {
      throw new Error(`${failed} of what it owed failed`);
    }
  };

/** Maintenance tasks share one alarm. Each workflow queue has its own D1 allowance. */
export const maintenanceTasks = (
  webhookPace: WebhookPaceStore
): readonly ClockTask<Env>[] => [
  // Connect's events also tell people of the mailboxes and drives it
  // stopped hearing, and of the sources whose records it began leaving
  // out (src/workflows/connector-source-notices.ts).
  { name: "audit.drain", period: "minute", run: drainAuditOutboxes },
  // The Brain's work queue: what is due, a few at a time
  // (src/brain/index.ts, @grasp-os/brain's work.ts), its hand-overs
  // read from core's producers (src/brain/source-producers.ts).
  {
    name: "brain.work",
    period: "minute",
    run: async (env, at) => {
      await workBrain(env, at, producersOf(env));
    },
  },
  // Expire old events first, then replay one page of retired teams.
  { name: "brain.events", period: "minute", run: expireEvents },
  // What core noted to hand over to the Brain, put on its work queue
  // (src/brain/handovers.ts, src/brain/source-producers.ts).
  { name: "brain.hand_overs", period: "minute", run: relayHandOvers },
  // What the onboarding still owes the Brain: interviews and team
  // claims that no longer stand, each erased until it is, then each
  // interview to add, added until it is (src/onboarding/brain-bridge.ts).
  // A team claim is added by the hand-over.
  {
    name: "onboarding.brain_erasures",
    period: "minute",
    run: async (env) => {
      await settleOnboardingBrain(env);
    },
  },
  // Run results of people who lost their workflow, taken out of use in the
  // Brain (src/brain/run-sources.ts).
  {
    name: "brain.run_sources",
    period: "minute",
    run: async (env) => {
      await removeLostRunSources(env);
    },
  },
  {
    name: "members.disconnects",
    period: "minute",
    run: eachOwed(retryDisconnects),
  },
  {
    name: "teammates.erasures",
    period: "minute",
    run: eachOwed(async (env, at) => {
      const { cleanupTeammates } = await import("../teammates/cleanup.ts");
      return await cleanupTeammates(env, at);
    }),
  },
  { name: "members.erasures", period: "minute", run: eachOwed(retryErasures) },
  // Shared uploads their uploaders removed, whose removal from the Brain,
  // or its record, is still owed (src/brain/uploads.ts).
  {
    name: "brain.upload_removals",
    period: "minute",
    run: eachOwed(completeOwedRemovals),
  },
  // Erasures of what the Brain kept from a shared connection, each a step
  // on until it ends (src/connections/captures/shared-reads.ts, GRA-1831).
  {
    name: "brain.shared_read_erasures",
    period: "minute",
    run: eachOwed(async (env) => await completeOwedErasures(env)),
  },
  // Erasures of single captures their people forgot that failed or were
  // cut off, finished in both of the Brain's stores
  // (src/connections/captures/forgetting.ts).
  {
    name: "brain.capture_forgets",
    period: "minute",
    run: eachOwed(completeOwedForgets),
  },
  // Brain sync (src/brain/sync/, GRA-1758): what disconnects owe the
  // shared store erased, then pages of each connected system's changes
  // made into Brain sources, out of a stated share of the run's calls.
  {
    name: "brain.sync",
    period: "minute",
    run: eachOwed(async (env) => await runSync(env)),
  },
  // Debounced background Home brief refreshes queued by `brain.sync`
  // (src/home/auto-refresh.ts): runs on its own clock lease so model calls
  // never hold back sync, and mail arriving during a person's 5-minute cooldown
  // stays queued until the window elapses.
  {
    name: "home.auto_refresh",
    period: "minute",
    run: async (env) => {
      await drainDueHomeBriefs(env);
    },
  },
  // Decisions on the company's skills whose outcome the Brain hasn't given
  // yet (src/skills/shares.ts `reconcileSkills`).
  { name: "skills.reconcile", period: "minute", run: reconcileSkills },
  {
    name: "access.revocations",
    period: "minute",
    run: eachOwed(retryAccessRevocations),
  },
  {
    // The runs archived Apps started, stopped in bounded passes
    // (apps/status.ts).
    name: "apps.archived_runs",
    period: "minute",
    run: async (env) => {
      await cancelArchivedRuns(env);
    },
  },
  // Apps' events sent to company webhooks, through connect
  // (src/apps/webhooks.ts): asked for as each is queued (webhook-queue.ts),
  // every minute for what is tried again or whose asking failed.
  {
    name: webhooksTask,
    period: "minute",
    run: async (env) => await sendDueWebhooks(env, webhookPace),
  },
  // The groups each person's own suite account is in, read again once its
  // token was minted since, which copied reader lists' groups count them
  // in (connect's src/sync/reader-groups.ts, core's brain/source-readers.ts).
  {
    name: "brain.reader_groups",
    period: "minute",
    run: async (env) => {
      await env.CONNECT.readReaderGroups({
        requests: readerGroupRequestsPerTick,
        queries: readerGroupQueriesPerTick,
        // Whose own connections connect reads nothing of now (GRA-2143).
        paused: await pausedUserIds(env),
      });
    },
  },
  // Connect's own clock armed, if nothing has (connect's src/clock.ts).
  {
    name: "connect.clock",
    period: "minute",
    run: async (env) => {
      await env.CONNECT.ensureClock();
    },
  },
  // Retry record additions and erasures, and finish interrupted source
  // removals once a quarter hour. The scan
  // covers the capped records table, looking up each live statement's
  // source by indexed id. After a full batch, continue next minute.
  {
    name: "brain.record_forgets",
    period: "quarterHour",
    run: async (env, at) =>
      (await sweepForgottenBrainStatements(env))
        ? new Date(nextSlotAfter("minute", at.getTime()))
        : undefined,
  },
  // Test runs still starting, or going, past their time, settled or
  // ended, then those long ended removed (src/workflows/candidate-runs.ts).
  {
    name: "workflows.candidate_runs",
    period: "quarterHour",
    run: sweepCandidateRuns,
  },
  // The drafts of removed Apps and deleted workflows whose erasure as
  // they went failed, erased in their objects (src/apps/drafts/erasures.ts).
  {
    name: "drafts.erasures",
    period: "quarterHour",
    run: eachOwed(eraseOwedDrafts),
  },
  // Approved packages scanned again for malware and advisories reported
  // since, a few a run (src/packages/rescan.ts).
  { name: "packages.rescan", period: "quarterHour", run: rescanPackages },
  // The organization's directory, read once a day and kept by the
  // provider's IDs of its people, tied to the members who signed in
  // (src/directory/people.ts, GRA-2056).
  { name: "directory.people", period: "quarterHour", run: readDirectories },
  // The members of the Entra groups reader lists name, through the same
  // directory, each read again every half day (src/directory/reader-groups.ts,
  // GRA-2146).
  {
    name: "directory.reader_groups",
    period: "quarterHour",
    run: readReaderGroups,
  },
  // Event sources' events kept past their day, and waits past their
  // deadline (src/workflows/event-waits.ts): every quarter hour, as a
  // source's expired events count against what it may keep until they
  // go, and they are promised gone within a day.
  {
    name: "workflows.kept_events",
    period: "quarterHour",
    run: sweepEventWaits,
  },
  // What event sources kept of their deliveries: payloads past their day,
  // deliveries and counts past their seven
  // (src/workflows/source-deliveries.ts): every quarter hour, as a
  // payload is promised gone within a day.
  {
    name: "workflows.source_deliveries",
    period: "quarterHour",
    run: sweepSourceDeliveries,
  },
  // Every quarter hour, as a start's copy never admitted counts against
  // the run files' limit until it goes; its grace counts from real time,
  // not the alarm's.
  {
    name: "workflows.run_files",
    period: "quarterHour",
    run: async (env) => {
      await sweepRunFiles(env);
    },
  },
  // What is kept past its time, cleared once a day (src/clock/cleanup.ts).
  cleanup("email.kept", deleteExpiredEmail),
  // Connector triggers' holds and tombstones of events long settled or no
  // longer coming (src/workflows/connector-triggers.ts).
  cleanup("workflows.connector_holds", sweepConnectorTriggerHolds),
  cleanup("channels.links", sweepChannelLinks),
  // Stephen's counts past their week (src/channels/signals.ts): all of
  // them each run.
  { name: "channels.signals", period: "day", run: sweepChannelSignals },
  // Stephen's requests past their thirteen months, and the questions,
  // topics and proposals nothing points at (src/channels/stephen-requests.ts):
  // all of them each run.
  { name: "channels.requests", period: "day", run: sweepStephenRequests },
  // Teammates' drafts a year after they were finished
  // (src/teammates/old-drafts.ts).
  cleanup("teammates.old_drafts", async (env, at) => {
    const { clearOldDrafts } = await import("../teammates/old-drafts.ts");
    return await clearOldDrafts(env, at);
  }),
  cleanup("workflows.run_details", sweepRunDetails),
  // What a lapsed held start was asked to run with (chat/held/starts.ts).
  cleanup("workflows.held_start_inputs", sweepHeldStartInputs),
  cleanup("pages.frames", sweepPageFrames),
  cleanup("pages.builds", sweepBuilds),
  cleanup("speech.spoken_lines", sweepSpokenLines),
  cleanup("apps.releases", sweepReleases),
  // Model usage past its retention (src/models/usage.ts).
  cleanup("models.usage", sweepModelUsage),
  cleanup("apps.test_fixtures", sweepTestFixtures),
];

/** The question embedder warmed (`warmQuestionEmbedder`), a failure logged. */
const warmed = async (env: Env): Promise<void> => {
  try {
    await warmQuestionEmbedder(env);
  } catch (error) {
    log.error("embed.warm_failed", errorFields(error));
  }
};

// Every queue arms its own next alarm. Before the first workflow exists,
// repair all five together every five minutes and on a change of queues.
// Keep that check across evictions, which can happen between minute alarms.
const queueCheckMinutes = 5;
const queueNames = workflowTasks.map(({ name }) => name).join(",");

/** The maintenance clock and its independently armed workflow clocks. */
export class Clock extends ClockObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, objectEnv(env, ctx));
  }

  protected readonly clockTasks = maintenanceTasks(this.ctx.storage.kv);
  protected report = report;

  async #ensureQueues(): Promise<ClockRegistration[]> {
    return await Promise.all(
      workflowClocks(this.env, this.ctx.id).map(
        async ({ name, stub }) => await stub.ensureQueue(name)
      )
    );
  }

  /** The last minute `#repairQueues` checked or repaired, so sub-minute alarms don't repeat it. */
  #repairedMinute: number | null = null;

  async #repairQueues(): Promise<void> {
    try {
      const minute = Math.floor(Date.now() / clockPeriods.minute);
      if (this.#repairedMinute === minute) {
        return;
      }
      const { kv } = this.ctx.storage;
      const last = kv.get<"active" | { minute: number; names: string }>(
        "queueCheck"
      );
      const recent =
        last !== "active" &&
        last?.names === queueNames &&
        last.minute <= minute &&
        minute - last.minute < queueCheckMinutes;
      if (recent) {
        // Even deleted workflows keep their row. A positive result is
        // permanent. On a failed read keep repairing and check again later.
        const active = await conditionHolds(
          this.env,
          sql`EXISTS (SELECT 1 FROM ${workflowResources})`
        ).catch(() => null);
        if (active === false) {
          this.#repairedMinute = minute;
          return;
        }
        if (active === true) {
          kv.put("queueCheck", "active");
        }
      }
      const queues = await this.#ensureQueues();
      if (queues.every(({ armed }) => armed)) {
        this.#repairedMinute = minute;
        if (last !== "active" && !recent) {
          kv.put("queueCheck", { minute, names: queueNames });
        }
      }
    } catch (error) {
      log.error("clock.ensure_failed", errorFields(error));
    }
  }

  override async ensure(): Promise<void> {
    await super.ensure();
    await this.#ensureQueues();
  }

  override async ensureRegistered(): Promise<ClockRegistration> {
    await super.ensure();
    const queues = await this.#ensureQueues();
    return {
      armed:
        (await this.ctx.storage.getAlarm()) !== null &&
        queues.every((queue) => queue.armed),
      tasks: [
        ...this.clockTasks.map(({ name }) => name),
        ...queues.flatMap((queue) => queue.tasks),
      ],
    };
  }

  override async tasks(): Promise<ClockTaskState[]> {
    const queues = await Promise.all(
      workflowClocks(this.env, this.ctx.id).map(
        async ({ stub }) => await stub.tasks()
      )
    );
    return [...(await super.tasks()), ...queues.flat()];
  }

  /** Whether this start of the on-prem clock prepared the model files. */
  #warmed = false;

  /**
   * The alarm can be the first event after a deploy. Record the version
   * and, on-prem, prepare the model files once per clock start. Hosted
   * questions keep their own embedder warm only while in use.
   */
  override async alarm(): Promise<void> {
    // A quiet deployment may upgrade via its already armed alarm alone.
    this.ctx.waitUntil(this.#repairQueues());
    recordPlatformUpdateOnce(this.env, this.ctx);
    if (this.env.RUNTIME_PROFILE !== "cloudflare" && !this.#warmed) {
      this.#warmed = true;
      this.ctx.waitUntil(warmed(this.env));
    }
    await super.alarm();
  }
}
