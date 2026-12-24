/**
 * How a client's Souls fare, read from its admin snapshot as its Setup
 * opens, and each signal's bar, as stephen-signals.ts has them for
 * Stephen. That a reply was used as it was written doesn't say it was
 * right, so no bar is on how often: only on it falling.
 */
import type { AdminSoulSignals } from "@grasp-os/shared/admin-snapshot";

type Drafts = AdminSoulSignals["lately"];

/** How many drafts it takes before a failure rate means anything. */
const fewestDrafts = 5;
/**
 * How many settled replies it takes before their share means anything: of
 * 20 a fall of 20 points comes about by chance in one week of thirty.
 */
const fewestReplies = 20;

/** A signal held to a bar. */
export type SoulSignalKind = "souls_failing" | "souls_worse";

/**
 * Of `drafts`, those somebody could have used, and we know whether they did:
 * not one that said nobody waits for an answer.
 */
export const repliesOf = ({ asWritten, changed, unused }: Drafts): number =>
  asWritten + changed + unused;

/** How many of `drafts` there are, whatever became of them. */
export const writtenOf = (drafts: Drafts): number =>
  repliesOf(drafts) + drafts.noAnswer + drafts.unknown;

/** The share of `drafts` used as they were written, in whole percents; null without any. */
export const asWrittenPercent = (drafts: Drafts): number | null => {
  const replies = repliesOf(drafts);
  return replies === 0 ? null : Math.round((drafts.asWritten * 100) / replies);
};

const bars: readonly {
  kind: SoulSignalKind;
  over: (signals: AdminSoulSignals) => boolean;
}[] = [
  {
    kind: "souls_failing",
    over: ({ lately, waiting, unwritten }) => {
      const drafts = writtenOf(lately) + waiting + unwritten;
      return drafts >= fewestDrafts && unwritten / drafts > 0.1;
    },
  },
  {
    kind: "souls_worse",
    over: ({ lately, before }) => {
      const [now, then] = [asWrittenPercent(lately), asWrittenPercent(before)];
      return (
        now !== null &&
        then !== null &&
        Math.min(repliesOf(lately), repliesOf(before)) >= fewestReplies &&
        then - now >= 20
      );
    },
  },
];

/** Which of `signals` are over their bar. */
export const soulsOverBars = (signals: AdminSoulSignals): Set<SoulSignalKind> =>
  new Set(bars.flatMap(({ kind, over }) => (over(signals) ? [kind] : [])));
