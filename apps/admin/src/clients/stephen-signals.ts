/**
 * How a client's Stephen fares in the chat apps, read from its admin
 * snapshot as its Setup opens, and each signal's bar: plain, so the Setup
 * says which are over theirs.
 */
import type { AdminSnapshot } from "@grasp-os/shared/admin-snapshot";

/** How a client's Stephen fares, as its Setup shows it. */
export interface StephenSignals {
  /** How many hours the chat counts cover. */
  hours: number;
  answered: number;
  failed: number;
  refused: number;
  busy: number;
  /** Sends the platform didn't take, the uninstalled ones apart. */
  sendFailed: number;
  uninstalled: number;
  p50Ms: number | null;
  p90Ms: number | null;
  /** The company's own connections that need a new sign-in. */
  companyAgain: number;
  /** People's own connections that need a new sign-in. */
  personalAgain: number;
}

/** How many turns it takes before a failure rate means anything. */
const fewestTurns = 5;
/** How many answers it takes before their p90 means anything. */
const fewestAnswers = 10;

/** A signal held to a bar. */
export type SignalKind =
  | "stephen_refused"
  | "stephen_failing"
  | "stephen_slow"
  | "stephen_busy"
  | "stephen_sends_failing"
  | "stephen_uninstalled"
  | "stephen_connections_again";

/**
 * Each signal's bar: whether it's over. From the plan's release bars (p90
 * of 12 s with an app) and what a person at Grasp should look at the same
 * day.
 */
const bars: readonly {
  kind: SignalKind;
  over: (signals: StephenSignals) => boolean;
}[] = [
  {
    // A handful are the internet trying; more are Teams' own messages
    // refused, as a bot id or tenant that isn't the client's would.
    kind: "stephen_refused",
    over: ({ refused }) => refused > 20,
  },
  {
    kind: "stephen_failing",
    over: ({ answered, failed }) => {
      const turns = answered + failed;
      return turns >= fewestTurns && failed / turns > 0.1;
    },
  },
  {
    kind: "stephen_slow",
    over: ({ answered, p90Ms }) =>
      answered >= fewestAnswers && p90Ms !== null && p90Ms > 12_000,
  },
  {
    kind: "stephen_busy",
    over: ({ busy }) => busy > 10,
  },
  {
    kind: "stephen_sends_failing",
    over: ({ sendFailed }) => sendFailed > 0,
  },
  {
    // One person removing the app is theirs to do; several, the company's.
    kind: "stephen_uninstalled",
    over: ({ uninstalled }) => uninstalled >= 3,
  },
  {
    kind: "stephen_connections_again",
    over: ({ companyAgain, personalAgain }) =>
      companyAgain > 0 || personalAgain >= 5,
  },
];

/** Which of `signals` are over their bar. */
export const overBars = (signals: StephenSignals): Set<SignalKind> =>
  new Set(bars.flatMap(({ kind, over }) => (over(signals) ? [kind] : [])));

/**
 * How Stephen fares, as `snapshot` says; null from a core that doesn't count
 * Stephen yet, or couldn't read its counts.
 */
export const signalsOf = (snapshot: AdminSnapshot): StephenSignals | null => {
  const { stephen, integrations } = snapshot;
  if (stephen === null || stephen === undefined) {
    return null;
  }
  return {
    hours: stephen.hours,
    answered: stephen.answered,
    failed: stephen.failed,
    refused: stephen.refused,
    busy: stephen.busy,
    sendFailed: Math.max(0, stephen.sendFailed - stephen.uninstalled),
    uninstalled: stephen.uninstalled,
    p50Ms: stephen.p50Ms,
    p90Ms: stephen.p90Ms,
    companyAgain:
      integrations?.connected.filter(({ state }) => state === "again").length ??
      0,
    personalAgain:
      integrations?.personal.reduce((sum, { again }) => sum + again, 0) ?? 0,
  };
};
