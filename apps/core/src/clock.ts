import { errorFields, log } from "@grasp-os/shared/log";
import { ClockObject } from "@grasp-os/workerflow/clock";
import type {
  ClockReport,
  ClockTask,
  ClockTaskState,
} from "@grasp-os/workerflow/clock";

import { retryAccessRevocations } from "./access-revocations.ts";
import { cancelArchivedRuns } from "./app-status.ts";
import { sweepTestFixtures } from "./app-tests.ts";
import { drainWebhookDeliveries } from "./app-webhooks.ts";
import { expireEvents, workBrain } from "./brain-next.ts";
import { removeLostRunSources } from "./brain-run-sources.ts";
import { producersOf, relayHandOvers } from "./brain-sources.ts";
import { runSync } from "./brain-sync.ts";
import { completeOwedRemovals } from "./brain-uploads.ts";
import { sweepBuilds } from "./builds.ts";
import { sweepChannelLinks } from "./channels/accounts.ts";
import { sweepChannelSignals } from "./channels/signals.ts";
import { sweepStephenRequests } from "./channels/stephen-requests.ts";
import { cleanup } from "./cleanup.ts";
import { drainAuditOutboxesNoticing } from "./connector-source-notices.ts";
import { refreshDailySignals } from "./daily-signals.ts";
import { readDirectories } from "./directory-people.ts";
import { readReaderGroups } from "./directory-reader-groups.ts";
import { pausedUserIds } from "./directory-suspensions.ts";
import { eraseOwedDrafts } from "./draft-erasures.ts";
import { inJurisdiction, objectEnv } from "./durable-objects.ts";
import { warmQuestionEmbedder } from "./embedder.ts";
import { sweepHeldStartInputs } from "./held-starts.ts";
import { retryDisconnects } from "./members.ts";
import { sweepModelUsage } from "./model-usage.ts";
import { settleOnboardingBrain } from "./onboarding/new-brain.ts";
import { rescanPackages } from "./packages/rescan.ts";
import { sweepPageFrames } from "./page-frame.ts";
import { retryErasures } from "./person-erasure.ts";
import { recordPlatformUpdateOnce } from "./platform-updates.ts";
import { sweepReleases } from "./release-retention.ts";
import { completeOwedErasures } from "./shared-reads.ts";
import { reconcileSkills } from "./skill-shares.ts";
import {
  readerGroupQueriesPerTick,
  readerGroupRequestsPerTick,
} from "./source-readers.ts";
import { sweepSpokenLines } from "./speech-cache.ts";
import { sweepCandidateRuns } from "./workflows/candidate-runs.ts";
import { pumpConnectorEvents } from "./workflows/connector-events.ts";
import { sweepConnectorTriggerHolds } from "./workflows/connector-triggers.ts";
import { sweepEventWaits } from "./workflows/event-waits.ts";
import { deleteExpiredEmail } from "./workflows/kept-email.ts";
import {
  repairResourceStarts,
  repairResourceTerminations,
} from "./workflows/resource-runs.ts";
import { sweepRunDetails } from "./workflows/retention.ts";
import { sweepRunFiles } from "./workflows/run-files.ts";
import { startDueScheduleTriggers } from "./workflows/schedule-triggers.ts";
import { sweepSourceDeliveries } from "./workflows/source-deliveries.ts";
import { repairWakes } from "./workflows/wakes.ts";

// The client's clock for core (spec 43.5, @grasp-os/workerflow/clock):
// core's maintenance, repair and schedule-admission tasks, each run at
// least once per slot of its period with its own durable state, on the
// clock's alarm. Core has no cron: a Workers for Platforms user Worker
// can't.

type CoreClockTask = ClockTask<Env> & { ownAlarm?: boolean };

/**
 * Every task, in the order each alarm starts the ones due. Each runs
 * concurrently with the rest unless it needs its own D1 allowance.
 */
export const clockTasks: readonly CoreClockTask[] = [
  // Connect's events also tell people of the mailboxes and drives it
  // stopped hearing, and of the sources whose records it began leaving
  // out (src/connector-source-notices.ts).
  { name: "audit.drain", period: "minute", run: drainAuditOutboxesNoticing },
  // The new Brain's work queue: what is due, a few at a time
  // (src/brain-next.ts, @grasp-os/brain-next's work.ts), its hand-overs
  // read from core's producers (src/brain-sources.ts).
  {
    name: "brain.work",
    period: "minute",
    run: async (env, at) => {
      await workBrain(env, at, producersOf(env));
    },
  },
  // Events past their time, deleted from the new Brain (GRA-1763,
  // src/brain-next.ts `expireEvents`).
  {
    name: "brain.events",
    period: "minute",
    run: async (env) => {
      await expireEvents(env);
    },
  },
  // What core noted to hand over to the new Brain, put on its work queue
  // (src/brain-hand-overs.ts, src/brain-sources.ts).
  { name: "brain.hand_overs", period: "minute", run: relayHandOvers },
  // What the onboarding still owes the new Brain: interviews and team
  // claims that no longer stand, each erased until it is, then each
  // interview to add, added until it is (src/onboarding/new-brain.ts).
  // A team claim is added by the hand-over.
  {
    name: "onboarding.brain_erasures",
    period: "minute",
    run: async (env) => {
      await settleOnboardingBrain(env);
    },
  },
  // Run results of people who lost their workflow, taken out of use in the
  // new Brain (src/brain-run-sources.ts).
  {
    name: "brain.run_sources",
    period: "minute",
    run: async (env) => {
      await removeLostRunSources(env);
    },
  },
  { name: "members.disconnects", period: "minute", run: retryDisconnects },
  { name: "members.erasures", period: "minute", run: retryErasures },
  // Shared uploads their uploaders removed, whose removal from the Brain,
  // or its record, is still owed (src/brain-uploads.ts).
  {
    name: "brain.upload_removals",
    period: "minute",
    run: completeOwedRemovals,
  },
  // Erasures of what the Brain kept from a shared connection, each a step
  // on until it ends (src/shared-reads.ts, GRA-1831).
  {
    name: "brain.shared_read_erasures",
    period: "minute",
    run: async (env) => {
      await completeOwedErasures(env);
    },
  },
  // Native sync (src/brain-sync.ts, GRA-1758): what disconnects owe the
  // shared store erased, then pages of each connected system's changes
  // made into Brain sources, out of a stated share of the run's calls.
  {
    name: "brain.sync",
    period: "minute",
    run: async (env) => {
      await runSync(env);
    },
  },
  // Decisions on the company's skills whose outcome the Brain hasn't given
  // yet (src/skill-shares.ts `reconcileSkills`).
  { name: "skills.reconcile", period: "minute", run: reconcileSkills },
  {
    name: "access.revocations",
    period: "minute",
    run: retryAccessRevocations,
  },
  // Independent schedule triggers' due occurrences
  // (src/workflows/schedule-triggers.ts).
  {
    name: "workflows.schedule_triggers",
    ownAlarm: true,
    period: "minute",
    run: startDueScheduleTriggers,
  },
  {
    name: "workflows.resource_starts",
    ownAlarm: true,
    period: "minute",
    run: repairResourceStarts,
  },
  {
    name: "workflows.resource_terminations",
    ownAlarm: true,
    period: "minute",
    run: repairResourceTerminations,
  },
  {
    // The runs archived Apps started, stopped in bounded passes
    // (app-status.ts).
    name: "apps.archived_runs",
    period: "minute",
    run: async (env) => {
      await cancelArchivedRuns(env);
    },
  },
  {
    name: "workflows.wakes",
    ownAlarm: true,
    period: "minute",
    run: repairWakes,
  },
  {
    name: "workflows.connector_events",
    ownAlarm: true,
    period: "minute",
    run: pumpConnectorEvents,
  },
  // Apps' events sent to company webhooks, through connect
  // (src/app-webhooks.ts).
  {
    name: "apps.webhooks",
    period: "minute",
    run: async (env) => {
      await drainWebhookDeliveries(env);
    },
  },
  // The groups each person's own suite account is in, read again once its
  // token was minted since, which copied reader lists' groups count them
  // in (connect's src/reader-groups.ts, source-readers.ts).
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
  {
    name: "signals.daily",
    period: "quarterHour",
    run: refreshDailySignals,
  },
  // Test runs still starting, or going, past their time, settled or
  // ended, then those long ended removed (src/workflows/candidate-runs.ts).
  {
    name: "workflows.candidate_runs",
    period: "quarterHour",
    run: sweepCandidateRuns,
  },
  // The drafts of removed Apps and deleted workflows whose erasure as
  // they went failed, erased in their objects (src/draft-erasures.ts).
  {
    name: "drafts.erasures",
    period: "quarterHour",
    run: eraseOwedDrafts,
  },
  // Approved packages scanned again for malware and advisories reported
  // since, a few a run (src/packages/rescan.ts).
  { name: "packages.rescan", period: "quarterHour", run: rescanPackages },
  // The organization's directory, read once a day and kept by the
  // provider's IDs of its people, tied to the members who signed in
  // (src/directory-people.ts, GRA-2056).
  { name: "directory.people", period: "quarterHour", run: readDirectories },
  // The members of the Entra groups reader lists name, through the same
  // directory, each read again every half day (src/directory-reader-groups.ts,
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
  // What is kept past its time, cleared once a day (src/cleanup.ts).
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
  cleanup("workflows.run_details", sweepRunDetails),
  // What a lapsed held start was asked to run with (held-starts.ts).
  cleanup("workflows.held_start_inputs", sweepHeldStartInputs),
  cleanup("pages.frames", sweepPageFrames),
  cleanup("pages.builds", sweepBuilds),
  cleanup("speech.spoken_lines", sweepSpokenLines),
  cleanup("apps.releases", sweepReleases),
  // Model usage past its retention (src/model-usage.ts).
  cleanup("models.usage", sweepModelUsage),
  cleanup("apps.test_fixtures", sweepTestFixtures),
];

/** How core logs a task that failed: its name and the error, nothing it worked on. */
export const report: ClockReport = (event, task, error) => {
  log.error(event, { task, ...errorFields(error) });
};

/** The question embedder warmed (`warmQuestionEmbedder`), a failure logged. */
const warmed = async (env: Env): Promise<void> => {
  try {
    await warmQuestionEmbedder(env);
  } catch (error) {
    log.error("embed.warm_failed", errorFields(error));
  }
};

/** Each workflow queue runs on its own alarm, never on a maintenance RPC. */
export const workflowClocks = (env: Env, parent: DurableObjectId) =>
  clockTasks
    .filter((task) => task.ownAlarm === true)
    .map(({ name }) => ({
      name,
      stub: inJurisdiction(env, env.CLOCK).getByName(
        `${parent.toString()}:${name}`
      ),
    }));

/** The maintenance clock and its independently armed workflow clocks. */
export class Clock extends ClockObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, objectEnv(env, ctx));
  }

  protected readonly clockTasks = clockTasks;
  protected report = report;

  // An alarm may wake a fresh instance without the name used to get its stub.
  #queue = this.ctx.storage.kv.get<string>("workflowQueue");

  protected override readonly localTasks = () =>
    this.clockTasks.filter((task) =>
      this.#queue === undefined
        ? task.ownAlarm !== true
        : task.name === this.#queue && task.ownAlarm === true
    );

  /** Adopt the previous clock's due time and lease before the first alarm. */
  async ensureQueue(name: string, previous?: ClockTaskState): Promise<void> {
    if (
      !this.clockTasks.some(
        (task) => task.name === name && task.ownAlarm === true
      ) ||
      (this.#queue !== undefined && this.#queue !== name)
    ) {
      throw new Error("Unknown workflow clock");
    }
    if (this.#queue === undefined) {
      this.ctx.storage.transactionSync(() => {
        this.ctx.storage.kv.put("workflowQueue", name);
        if (previous !== undefined) {
          this.seedTask(previous);
        }
      });
      this.#queue = name;
    }
    await super.ensure();
  }

  async #ensureQueues(): Promise<void> {
    const previous = await super.tasks();
    await Promise.all(
      workflowClocks(this.env, this.ctx.id).map(async ({ name, stub }) => {
        await stub.ensureQueue(
          name,
          previous.find((task) => task.name === name)
        );
      })
    );
  }

  async #repairQueues(): Promise<void> {
    try {
      await this.#ensureQueues();
    } catch (error) {
      log.error("clock.ensure_failed", errorFields(error));
    }
  }

  override async ensure(): Promise<void> {
    await super.ensure();
    if (this.#queue === undefined) {
      await this.#ensureQueues();
    }
  }

  // A diagnostic read can reach a queue before its first ensureQueue.
  // Read only that object's rows, even if its role isn't stored yet.
  override async tasks(localOnly = false): Promise<ClockTaskState[]> {
    const local = await super.tasks();
    if (localOnly || this.#queue !== undefined) {
      return local;
    }
    const queues = await Promise.all(
      workflowClocks(this.env, this.ctx.id).map(
        async ({ stub }) => await stub.tasks(true)
      )
    );
    const names = new Set(this.localTasks().map((task) => task.name));
    return [...local.filter((task) => names.has(task.name)), ...queues.flat()];
  }

  /** Whether this start of the clock warmed the question embedder. */
  #warmed = false;

  /**
   * Before the tasks: the version this isolate runs recorded, if nothing
   * in it has (src/platform-updates.ts), as on a deployment nobody uses
   * the clock's alarm may be the first thing an isolate does; and, once
   * each time the clock starts (a deploy restarts it), the question
   * embedder warmed, its model's files copied first on-prem, so neither
   * the first question nor the Brain's work it runs waits for them
   * (src/embedder.ts). A warm-up that fails is logged; the clock's next
   * start tries again.
   */
  override async alarm(): Promise<void> {
    if (this.#queue !== undefined) {
      if (this.localTasks().length > 0) {
        await super.alarm();
      }
      return;
    }
    // A quiet deployment may upgrade via its already armed alarm alone.
    this.ctx.waitUntil(this.#repairQueues());
    recordPlatformUpdateOnce(this.env, this.ctx);
    if (!this.#warmed) {
      this.#warmed = true;
      this.ctx.waitUntil(warmed(this.env));
    }
    await super.alarm();
  }
}
