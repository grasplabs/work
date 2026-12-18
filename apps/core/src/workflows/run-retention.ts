import { runRetentionDays } from "./engine.ts";

// Shared by readers, including the Brain, independently of the sweep
// that erases the Brain's copy.
const retentionMs = runRetentionDays * 24 * 60 * 60 * 1000;

/** Runs ending at or before this instant have lost their details. */
export const retentionCutoff = (now = Date.now()): Date =>
  new Date(now - retentionMs);

/**
 * Whether a run's details are removed, as every reader of a run asks: its
 * row is marked, or it has ended and its retention is over. By the row
 * alone, so a run reads the same wherever it is read, whether the sweep
 * has reached it yet or not, and whatever the engine still has of it.
 */
export const detailsRemoved = (
  row: { endedAt: Date | null; detailsRemovedAt: Date | null },
  now = Date.now()
): boolean =>
  row.detailsRemovedAt !== null ||
  (row.endedAt !== null && row.endedAt.getTime() + retentionMs <= now);
