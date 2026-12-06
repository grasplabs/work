// The Brain's work held in core's tests: nothing embeds, extracts, hands
// over or erases the Brain's data by itself, on a clock's minute or a
// store's own alarm, but only when a test runs that work
// (brain-worked.ts `brainWorkedNow`). Shared by the tests and the objects
// of core's test Worker (core-worker.ts), which run in one isolate.

/** The clock's tasks that work the Brain's data, which core's tests hold. */
export const heldClockTasks: ReadonlySet<string> = new Set([
  "brain.work",
  "brain.events",
  "brain.hand_overs",
  "onboarding.brain_erasures",
  "brain.run_sources",
  "brain.upload_removals",
  "brain.shared_read_erasures",
]);

/** The name of every person's own store made in this isolate. */
export const ownStoresMade = new Set<string>();
