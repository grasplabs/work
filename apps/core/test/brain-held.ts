// The Brain's work held in core's tests: nothing embeds, extracts, hands
// over, syncs or erases the Brain's data by itself, on a clock's minute or
// a store's own alarm, but only when a test runs that work
// (brain-worked.ts). Shared by the tests and the objects of core's test
// Worker (core-worker.ts, held-objects.ts), which run in one isolate.

/** The clock's tasks that work the Brain's data, which `brainWorkedNow` runs. */
export const brainWorkTasks: ReadonlySet<string> = new Set([
  "brain.work",
  "brain.events",
  "brain.hand_overs",
  "onboarding.brain_erasures",
  "brain.run_sources",
  "brain.upload_removals",
  "brain.shared_read_erasures",
  "brain.capture_forgets",
  "brain.record_forgets",
]);

/**
 * Every clock task core's tests hold: the Brain's work, native sync (which
 * adds, narrows and erases the Brain's sources and which a test that means to
 * sync runs itself via `runSync`), and Home brief auto-refresh (which reads
 * synced personal Brain data and calls the model gateway, run directly via
 * `drainDueHomeBriefs` in tests that exercise it).
 */
export const heldClockTasks: ReadonlySet<string> = new Set([
  ...brainWorkTasks,
  "brain.sync",
  "home.auto_refresh",
]);

/**
 * Every clock task core's tests let run on the clock's own time: none of
 * them works the Brain's data (brain-held.test.ts holds every task to one
 * list or the other).
 */
export const runningClockTasks: ReadonlySet<string> = new Set([
  "audit.drain",
  "members.disconnects",
  "teammates.erasures",
  "members.erasures",
  "skills.reconcile",
  "access.revocations",
  "workflows.schedule_triggers",
  "workflows.resource_starts",
  "workflows.resource_terminations",
  "apps.archived_runs",
  "workflows.wakes",
  "workflows.connector_events",
  "apps.webhooks",
  "brain.reader_groups",
  "connect.clock",
  "workflows.candidate_runs",
  "drafts.erasures",
  "packages.rescan",
  "directory.people",
  "directory.reader_groups",
  "workflows.kept_events",
  "workflows.source_deliveries",
  "workflows.run_files",
  "email.kept",
  "workflows.connector_holds",
  "channels.links",
  "channels.signals",
  "channels.requests",
  "teammates.old_drafts",
  "workflows.run_details",
  "workflows.held_start_inputs",
  "pages.frames",
  "pages.builds",
  "speech.spoken_lines",
  "apps.releases",
  "models.usage",
  "apps.test_fixtures",
]);

/**
 * The name of the clock of core's test Worker that runs every task, the
 * Brain's work included, for the clock's own tests (clock.test.ts), which
 * drive its alarm themselves: core's own is `clock` (src/clock/clock.ts), which
 * holds the Brain's work (held-objects.ts).
 */
export const everyTaskClock = "every-task";

/** The name of every person's own store made since this test file started. */
export const ownStoresMade = new Set<string>();

/**
 * How many runs of its alarm a test has going now, by store name: a
 * store's alarm works only while its count is above none
 * (brain-worked.ts `ownAlarmRun`), so two runs at once are safe.
 */
export const alarmsRunByTests = new Map<string, number>();

/**
 * Active depth of teardown/reset wakes that only delete alarms or bring
 * evicted objects into memory for `reset()`, so an evicted `BrainStore`
 * skips its constructor (migrations, R2 checks, re-arming) while woken
 * solely for that (`held-objects.ts`).
 */
let skippingBrainStart = 0;

/** Whether an evicted `BrainStore` should skip starting its store on wake. */
export const isSkippingBrainStart = (): boolean => skippingBrainStart > 0;

/** Runs `work` while evicted `BrainStore` wakes skip starting their store. */
export const withoutBrainStart = async <T>(
  work: () => Promise<T>
): Promise<T> => {
  skippingBrainStart += 1;
  try {
    return await work();
  } finally {
    skippingBrainStart -= 1;
  }
};
