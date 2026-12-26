import type { ResearchMetrics } from "@grasp-os/shared/interview-lab";
import type { Metrics } from "@grasp-os/web/interview/recorder";

// A layout category only. A narrow desktop window can look like a phone.
const layout = (width: number): ResearchMetrics["device"] => {
  if (width < 600) {
    return "phone";
  }
  return width < 1024 ? "tablet" : "desktop";
};

const increment = (count: number): number => Math.min(100_000, count + 1);
const duration = (total: number, elapsed: number): number =>
  Math.min(86_400_000, total + elapsed);

// These are estimates. The local detector includes short pauses and the
// agent smooths mode changes. Overlap alone cannot tell us intent.
const measure = (
  width: number,
  clock: () => number,
  saved?: ResearchMetrics
) => {
  const totals: ResearchMetrics = {
    device: layout(width),
    participantMs: 0,
    interviewerMs: 0,
    silenceMs: 0,
    overlapMs: 0,
    responses: 0,
    responseMs: 0,
    interruptions: 0,
    connectionFailures: 0,
    microphoneFailures: 0,
    ...saved,
  };
  let since: number | null = null;
  let waiting: number | null = null;
  let participant = false;
  let interviewer = false;

  const bucket = () => {
    if (participant) {
      return interviewer ? "overlapMs" : "participantMs";
    }
    return interviewer ? "interviewerMs" : "silenceMs";
  };

  // Charge each interval once, even when saves arrive mid-stretch.
  const advance = (): number => {
    const now = Math.round(clock());
    if (since !== null) {
      const key = bucket();
      totals[key] = duration(totals[key], now - since);
      since = now;
    }
    return now;
  };

  return {
    listen(speaking: boolean) {
      since = advance();
      interviewer = speaking;
    },
    pause() {
      advance();
      since = null;
      waiting = null;
      participant = false;
      interviewer = false;
    },
    participant(speaking: boolean) {
      if (since === null || participant === speaking) {
        return;
      }
      const now = advance();
      participant = speaking;
      if (speaking && interviewer) {
        totals.interruptions = increment(totals.interruptions);
      }
      // A restart replaces the prior gap. Never match across an overlap.
      waiting = speaking || interviewer ? null : now;
    },
    interviewer(speaking: boolean) {
      if (since === null || interviewer === speaking) {
        return;
      }
      const now = advance();
      interviewer = speaking;
      if (speaking && waiting !== null) {
        totals.responses = increment(totals.responses);
        totals.responseMs = duration(totals.responseMs, now - waiting);
        waiting = null;
      }
    },
    failure(kind: "connectionFailures" | "microphoneFailures") {
      totals[kind] = increment(totals[kind]);
    },
    read() {
      advance();
      return { ...totals };
    },
  };
};

let current: ReturnType<typeof measure> | undefined;

// Keep the first device category and totals, never an in-flight interval.
// Time spent away from the interview does not count as silence.
export const restoreResearchMetrics = (saved: ResearchMetrics | undefined) => {
  current = saved && measure(window.innerWidth, () => performance.now(), saved);
};

export const beginResearchMetrics = (
  width: number,
  clock = () => performance.now()
) => {
  current ??= measure(width, clock);
  return current;
};

export const clearResearchMetrics = (): void => {
  current = undefined;
};

/** Cumulative across visits to this interview. Replace previous snapshots on save. */
export const readResearchMetrics = (): ResearchMetrics | undefined =>
  current?.read();

/** The measures as the interview takes them (`Metrics`). */
export const metrics: Metrics = {
  begin: (width) => {
    beginResearchMetrics(width);
  },
  listen: (speaking) => current?.listen(speaking),
  pause: () => current?.pause(),
  participant: (speaking) => current?.participant(speaking),
  interviewer: (speaking) => current?.interviewer(speaking),
  failure: (kind) => current?.failure(kind),
  clear: clearResearchMetrics,
};
