import { errorFields, log } from "@grasp-os/shared/log";
import {
  ClockObject,
  clockPeriods,
  clockStarter as starter,
} from "@grasp-os/workerflow/clock";
import type { ClockReport, ClockTask } from "@grasp-os/workerflow/clock";

import { retryAccessRevocations } from "./access-revocations.ts";
import { cancelArchivedRuns } from "./app-status.ts";
import { sweepTestFixtures } from "./app-tests.ts";
import { drainWebhookDeliveries } from "./app-webhooks.ts";
import { auditLog } from "./audit-log.ts";
import { expireEvents, workBrain } from "./brain-next.ts";
import { removeLostRunSources } from "./brain-run-sources.ts";
import { producersOf, relayHandOvers } from "./brain-sources.ts";
import { runSync } from "./brain-sync.ts";
import { completeOwedRemovals } from "./brain-uploads.ts";
import { sweepChannelLinks } from "./channels/accounts.ts";
import { sweepChannelSignals } from "./channels/signals.ts";
import { sweepStephenRequests } from "./channels/stephen-requests.ts";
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
import { sweepBuilds } from "./pages.ts";
import { retryErasures } from "./person-erasure.ts";
import { recordPlatformUpdate } from "./platform-updates.ts";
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

/**
 * A cleanup of what is kept past its time: run once a day, a second past
 * midnight UTC, and a minute on again while `clear` says a run left more
 * than it may clear at once, until it has caught up. What it clears is
 * judged by its time wherever it is read, so whether it goes within a
 * quarter hour, as it did, or within a day changes nothing for anyone.
 */
const cleanup = (
  name: string,
  clear: (env: Env, at: Date) => Promise<boolean>
): ClockTask<Env> => ({
  name,
  period: "day",
  run: async (env, at) =>
    (await clear(env, at))
      ? new Date(at.getTime() + clockPeriods.minute)
      : undefined,
});

/**
 * Every task, in the order each alarm starts the ones due. Each runs
 * concurrently with the rest; its own failure is its own.
 */
export const clockTasks: readonly ClockTask<Env>[] = [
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
  // Deploys apply migrations first (CI's db:migrate, and the admin's
  // deploy), so `platform_versions` exists. A version running before it
  // does records nothing, and the first run after the migration records
  // the version then running: only a version that came and went in
  // between goes unrecorded.
  {
    name: "platform.updates",
    period: "minute",
    run: recordPlatformUpdate,
  },
  // Independent schedule triggers' due occurrences
  // (src/workflows/schedule-triggers.ts).
  {
    name: "workflows.schedule_triggers",
    period: "minute",
    run: startDueScheduleTriggers,
  },
  {
    name: "workflows.resource_starts",
    period: "minute",
    run: repairResourceStarts,
  },
  {
    name: "workflows.resource_terminations",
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
  { name: "workflows.wakes", period: "minute", run: repairWakes },
  {
    name: "workflows.connector_events",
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
  // The question embedder's model loaded once in each new isolate, so the
  // first question after a deploy doesn't wait for it; on-prem, the
  // model's files copied from the release directory first
  // (src/embedder.ts).
  { name: "embed.warm", period: "minute", run: warmQuestionEmbedder },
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
  // The audit log's retention alarm armed, if it isn't yet: retention
  // itself runs on that alarm (src/audit-log.ts), and a deployment that
  // appends nothing after a release still gets it.
  {
    name: "audit.retention",
    period: "quarterHour",
    run: async (env) => {
      await auditLog(env).armRetention();
    },
  },
  // What is kept past its time, cleared once a day (`cleanup`).
  cleanup("email.kept", deleteExpiredEmail),
  // Connector triggers' holds and tombstones of events long settled or no
  // longer coming (src/workflows/connector-triggers.ts).
  cleanup("workflows.connector_holds", sweepConnectorTriggerHolds),
  // Event sources' events kept past their day, and waits past their
  // deadline (src/workflows/event-waits.ts).
  cleanup("workflows.kept_events", sweepEventWaits),
  // What event sources kept of their deliveries: payloads past their day,
  // deliveries and counts past their seven
  // (src/workflows/source-deliveries.ts).
  cleanup("workflows.source_deliveries", sweepSourceDeliveries),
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
  // Its grace counts from real time, not the alarm's.
  cleanup("workflows.run_files", async (env) => await sweepRunFiles(env)),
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

/** The client's one clock for core. */
export class Clock extends ClockObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, objectEnv(env, ctx));
  }

  protected readonly clockTasks = clockTasks;
  protected report = report;
}

/** The client's one clock. */
export const clock = (
  env: Pick<Env, "CLOCK" | "DURABLE_OBJECT_JURISDICTION">
): DurableObjectStub<Clock> =>
  inJurisdiction(env, env.CLOCK).getByName("clock");

/** How core logs a clock it couldn't arm. */
const ensureFailed = (error: unknown): void => {
  log.error("clock.ensure_failed", errorFields(error));
};

/** An isolate's starter of the clock, which the first request it serves runs. */
export const clockStarter = () => starter<Env>(clock, ensureFailed);

/** This isolate's starter. */
export const ensureClockOnce = clockStarter();
