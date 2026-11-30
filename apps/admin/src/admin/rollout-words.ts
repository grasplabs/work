/**
 * The status screens' words for where a rollout and each organization
 * stand (src/rollout/progress.ts): one plain line each, a time as the
 * admin writes it (UTC), and an expected arrival as an honest range,
 * a deploy taking longer than usual, or "unknown" with why
 * (src/rollout/arrival.ts). A rollout's time says whom it covers: never
 * "all done" while some wait for a window, a retry or staff, or put the
 * release before back; and only once every one it covers has a time.
 */
import { formatTime } from "../releases/format.ts";
import type { Arrival, Durations } from "../rollout/arrival.ts";
import type {
  ClientProgress,
  DeployStep,
  RolloutProgress,
} from "../rollout/progress.ts";
import { plural } from "./words.ts";

const minuteMs = 60_000;

/** A time of day as the admin writes it: "10:31 UTC". */
const clockWords = (at: Date): string =>
  `${at.toISOString().slice(11, 16)} UTC`;

/** A moment with its day, as the rest of the admin writes it: "10 Jan 2039, 21:00 UTC". */
const momentWords = (at: Date): string => `${formatTime(at)} UTC`;

/** `low` to `high` minutes in words, rounded so it reads honestly: "about 8 minutes", "about 2 to 3 hours". */
const spanWords = (low: number, high: number): string => {
  if (high < 90) {
    const from = Math.max(1, Math.round(low));
    const to = Math.max(from, Math.round(high));
    return from === to
      ? `about ${from} ${plural(from, "minute", "minutes")}`
      : `about ${from} to ${to} minutes`;
  }
  const from = Math.max(1, Math.round(low / 60));
  const to = Math.max(from, Math.round(high / 60));
  return from === to
    ? `about ${from} ${plural(from, "hour", "hours")}`
    : `about ${from} to ${to} hours`;
};

/** How long a deploy usually takes: "3 to 5 minutes". */
const usualWords = ({ low, high }: Durations): string =>
  spanWords(low / minuteMs, high / minuteMs).replace("about ", "");

/** Why a time is unknown, in words that follow "Waiting · ". */
const unknownWords: Readonly<
  Record<Extract<Arrival, { kind: "unknown" }>["why"], string>
> = {
  halted: "unknown while the rollout is halted",
  late: "after the deploy running late",
  unmeasured: "unknown until a few deploys have been timed",
  halting: "unknown: the deploys failing now would halt the rollout",
  horizon: "more than a week away",
};

/** When something is expected, from `now`: "in about 5 to 10 minutes", a deploy taking longer than usual, or why it's unknown. */
export const arrivalWords = (arrival: Arrival, now: Date): string => {
  if (arrival.kind === "late") {
    return `taking longer than usual (usually ${usualWords(arrival.usual)})`;
  }
  if (arrival.kind === "unknown") {
    return unknownWords[arrival.why];
  }
  const low = (arrival.from.getTime() - now.getTime()) / minuteMs;
  const high = (arrival.to.getTime() - now.getTime()) / minuteMs;
  return high < 1 ? "any minute now" : `in ${spanWords(low, high)}`;
};

/** What each step of a deploy does, as people say it. */
export const stepWords: Readonly<Record<DeployStep, string>> = {
  start: "starting",
  preflight: "getting ready",
  snapshot: "saving a restore point",
  migrate: "updating its database",
  install: "installing it",
  probe: "checking it works",
  route: "switching it over",
  record: "finishing",
  restore: "putting the release before back",
};

/** `n` as a place: "1st", "2nd", "3rd", "4th", "11th", "22nd". */
const placeWords = (n: number): string => {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) {
    return `${n}th`;
  }
  const suffixes = ["th", "st", "nd", "rd"];
  return `${n}${suffixes[n % 10] ?? "th"}`;
};

/** A retry the pass makes by itself, after the rest of a line: empty for none. */
const retryWords = ({ retrying }: ClientProgress): string => {
  if (retrying === "platform_fault") {
    return " · trying again after a platform fault";
  }
  return retrying === "earlier_rollout"
    ? " · trying again: it failed for an earlier rollout"
    : "";
};

/** Where one organization waiting in line stands: its place, when, and a retry the pass makes by itself. */
const waitingWords = (client: ClientProgress, expected: string): string => {
  const place =
    client.place === null ? "" : ` · ${placeWords(client.place)} in line`;
  return `Waiting${place}${expected}${retryWords(client)}`;
};

/** Where one organization stands, in one line. */
export const clientWords = (client: ClientProgress, now: Date): string => {
  // A time when there is one; unknown says why once, on the rollout's line.
  const expected =
    client.arrival === null ||
    (client.arrival.kind === "unknown" && client.arrival.why !== "late")
      ? ""
      : ` · ${arrivalWords(client.arrival, now)}`;
  switch (client.state) {
    case "waiting": {
      return waitingWords(client, expected);
    }
    case "deploying": {
      const step = client.step === null ? "" : `: ${stepWords[client.step]}`;
      const since =
        client.since === null ? "" : `, since ${clockWords(client.since)}`;
      return `Deploying${step}${since}${expected}`;
    }
    case "window": {
      // When it opens says when it gets it: a deploy's minutes after.
      const opens =
        client.windowOpensAt === null
          ? ""
          : `: opens ${momentWords(client.windowOpensAt)}`;
      return `Waiting for its window${opens}${retryWords(client)}`;
    }
    case "failed": {
      // Plain words first and only: its code is on its own page.
      return `Failed: ${client.reason ?? "the deploy stopped"}`;
    }
    case "set_aside": {
      return `Set aside after platform faults: ${client.reason ?? "the platform refused it"}`;
    }
    case "pinned": {
      return `Pinned to ${client.pinnedReleaseId ?? "a release"}`;
    }
    case "no_release": {
      return "No release yet";
    }
    case "up_to_date": {
      return "Up to date";
    }
    default: {
      return "Up to date";
    }
  }
};

/**
 * Those a rollout's time doesn't cover, in a sentence: "1 waits for its
 * window (opens 02:00 UTC), 1 failed and needs a retry." Empty for none.
 */
const leftOutWords = (rollout: RolloutProgress): string => {
  const parts = [
    ...(rollout.restoring === 0
      ? []
      : [
          `${rollout.restoring} ${plural(rollout.restoring, "is", "are")} putting the release before back`,
        ]),
    ...(rollout.windows === 0
      ? []
      : [
          `${rollout.windows} ${plural(rollout.windows, "waits for its window", "wait for their windows")}${
            rollout.nextWindowAt === null
              ? ""
              : ` (${rollout.windows === 1 ? "opens" : "the first opens"} ${clockWords(rollout.nextWindowAt)})`
          }`,
        ]),
    ...(rollout.failed === 0
      ? []
      : [
          `${rollout.failed} failed and ${plural(rollout.failed, "needs a retry", "need a retry")}`,
        ]),
    ...(rollout.setAside === 0
      ? []
      : [
          `${rollout.setAside} ${plural(rollout.setAside, "was", "were")} set aside after platform faults`,
        ]),
  ];
  if (parts.length === 0) {
    return "";
  }
  const sentence = parts.join(", ");
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`;
};

/** When those in line have it, in a sentence, saying whom it covers when some are left out. */
const inLineWords = (
  rollout: RolloutProgress,
  allDone: Extract<Arrival, { kind: "range" }>,
  now: Date,
  leftOut: boolean
): string => {
  const when = arrivalWords(allDone, now);
  if (!leftOut) {
    return `All done ${when}.`;
  }
  return rollout.inLine === 1
    ? `The 1 in line has it ${when}.`
    : `The ${rollout.inLine} in line have it ${when}.`;
};

/** A running rollout's headline when its time is unknown, by why. */
const unknownHeadlines: Readonly<
  Record<
    Exclude<Extract<Arrival, { kind: "unknown" }>["why"], "halted">,
    string
  >
> = {
  unmeasured:
    "How long it takes is unknown until a few deploys have been timed.",
  late: "How long it takes is unknown while a deploy runs late.",
  halting:
    "How long it takes is unknown: the deploys failing now would halt it.",
  horizon: "Some in line won't have it within a week.",
};

/**
 * What a rollout's line says first: when those in line will have it, or
 * why that can't be said. A deploy running late is named, with no time;
 * the others wait for it only when nothing else is out and some are in
 * line behind it.
 */
const headlineOf = (rollout: RolloutProgress, now: Date): string => {
  if (rollout.status === "done") {
    return `Done: all ${rollout.following} ${plural(rollout.following, "organization has", "organizations have")} ${rollout.releaseId}.`;
  }
  if (rollout.status === "halted") {
    return "Halted: nothing new starts until someone resumes it.";
  }
  const leftOut = leftOutWords(rollout) !== "";
  if (rollout.late !== null) {
    const late = `A deploy is running late: ${rollout.late.name}'s, since ${clockWords(rollout.late.since)}, taking longer than usual.`;
    const held = rollout.deploying === 1 && rollout.waiting > 0;
    return held ? `${late} The others wait for it.` : late;
  }
  const { allDone } = rollout;
  if (allDone?.kind === "range") {
    return inLineWords(rollout, allDone, now, leftOut);
  }
  if (allDone?.kind === "unknown" && allDone.why !== "halted") {
    return unknownHeadlines[allDone.why];
  }
  return leftOut ? "" : "Rolling out.";
};

/**
 * Where a channel's rollout stands, line by line, what people look for
 * first: when those in line have it (or that a deploy runs late); who
 * that leaves out, on a line of its own (empty for none); how many have
 * it and how the rest stand; and who started it, when.
 */
export const rolloutWords = (
  rollout: RolloutProgress,
  now: Date
): { headline: string; leftOut: string; counts: string; started: string } => {
  const started = `Started ${clockWords(rollout.startedAt)} ${
    rollout.startedBy === "system" ? "by itself" : `by ${rollout.startedBy}`
  }.`;
  const counts = [
    `${rollout.done} of ${rollout.following} have it`,
    ...(rollout.deploying === 0 ? [] : [`${rollout.deploying} deploying`]),
    ...(rollout.waiting === 0 ? [] : [`${rollout.waiting} waiting`]),
    ...(rollout.failed === 0 ? [] : [`${rollout.failed} failed`]),
    ...(rollout.setAside === 0 ? [] : [`${rollout.setAside} set aside`]),
    ...(rollout.windows === 0
      ? []
      : [
          `${rollout.windows} waiting for ${plural(rollout.windows, "its window", "their windows")}`,
        ]),
  ].join(" · ");
  const leftOut = rollout.status === "running" ? leftOutWords(rollout) : "";
  return { headline: headlineOf(rollout, now), leftOut, counts, started };
};
