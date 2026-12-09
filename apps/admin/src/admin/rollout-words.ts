/**
 * The status screens' words for where a rollout and each organization
 * stand (apps/deployer/src/rollout/progress.ts): one plain line each, a time as the
 * admin writes it (UTC, with its day when it isn't today). No promise of
 * when anyone has a release: the one time said is how long a deploy
 * usually takes (apps/deployer/src/rollout/deploy-length.ts), and a deploy past that is
 * said to take longer than usual.
 */

import type {
  ClientProgress,
  DeployLength,
  DeployStep,
  RolloutProgress,
} from "@grasp-os/shared/deployer/rollout";

import { formatTime } from "./format.ts";
import { plural } from "./words.ts";

const minuteMs = 60_000;

/**
 * A moment as the admin writes it, against `now`: "16:00 UTC" today,
 * "1 Dec 2026, 16:00 UTC" on another day.
 */
export const whenWords = (at: Date, now: Date): string =>
  at.toISOString().slice(0, 10) === now.toISOString().slice(0, 10)
    ? `${at.toISOString().slice(11, 16)} UTC`
    : `${formatTime(at)} UTC`;

/** `low` to `high` minutes in words, rounded so it reads honestly: "8 minutes", "2 to 3 hours". */
const spanWords = (low: number, high: number): string => {
  if (high < 90) {
    const from = Math.max(1, Math.round(low));
    const to = Math.max(from, Math.round(high));
    return from === to
      ? `${from} ${plural(from, "minute", "minutes")}`
      : `${from} to ${to} minutes`;
  }
  const from = Math.max(1, Math.round(low / 60));
  const to = Math.max(from, Math.round(high / 60));
  return from === to
    ? `${from} ${plural(from, "hour", "hours")}`
    : `${from} to ${to} hours`;
};

/** How long a deploy usually takes: "3 to 5 minutes". */
const usualWords = ({ low, high }: DeployLength): string =>
  spanWords(low / minuteMs, high / minuteMs);

/** How long a deploy usually takes, as a sentence: "Each deploy usually takes about 3 to 5 minutes."; empty while too few were measured. */
export const usualSentence = (usual: DeployLength | null): string =>
  usual === null ? "" : `Each deploy usually takes about ${usualWords(usual)}.`;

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
  restore: "putting the previous release back",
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

/**
 * What staff read wherever a release waits for the admin to be updated:
 * an organization's row, its Setup.
 */
export const waitsForAdminWords = "Waits for the admin to be updated.";

/** A retry the pass makes by itself, after the rest of a line: empty for none. */
const retryWords = ({ retrying }: ClientProgress): string => {
  if (retrying === "platform_fault") {
    return " · trying again after a platform fault";
  }
  return retrying === "outside_rollout"
    ? " · trying again: its last deploy failed outside this rollout"
    : "";
};

/** Where one deploying organization stands: its step, since when, and whether it takes longer than usual. */
const deployingWords = (client: ClientProgress, now: Date): string => {
  const step = client.step === null ? "" : `: ${stepWords[client.step]}`;
  const since =
    client.since === null ? "" : `, since ${whenWords(client.since, now)}`;
  const late =
    client.late === null
      ? ""
      : ` · taking longer than usual (usually ${usualWords(client.late)})`;
  return `Deploying${step}${since}${late}`;
};

/** Where one organization stands, in one line. */
export const clientWords = (client: ClientProgress, now: Date): string => {
  if (client.retrying === "waits_for_admin") {
    return waitsForAdminWords;
  }
  switch (client.state) {
    case "waiting": {
      if (client.held) {
        return `Waiting for the rollout to resume${retryWords(client)}`;
      }
      const place =
        client.place === null ? "" : ` · ${placeWords(client.place)} in line`;
      return `Waiting${place}${retryWords(client)}`;
    }
    case "deploying": {
      return deployingWords(client, now);
    }
    case "window": {
      const opens =
        client.windowOpensAt === null
          ? ""
          : `: opens ${whenWords(client.windowOpensAt, now)}`;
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
 * Those a running rollout leaves out for now, in a sentence: "1 waits for
 * its window (opens 16:00 UTC), 1 failed and needs a retry." Empty for
 * none.
 */
const leftOutWords = (rollout: RolloutProgress, now: Date): string => {
  const { restoring, windows, failed, setAside, nextWindowAt } = rollout;
  const opens =
    nextWindowAt === null
      ? ""
      : ` (${windows === 1 ? "opens" : "the first opens"} ${whenWords(nextWindowAt, now)})`;
  const parts = [
    restoring === 0
      ? ""
      : `${restoring} ${plural(restoring, "is", "are")} putting the previous release back`,
    windows === 0
      ? ""
      : `${windows} ${plural(windows, "waits for its window", "wait for their windows")}${opens}`,
    failed === 0
      ? ""
      : `${failed} failed and ${plural(failed, "needs a retry", "need a retry")}`,
    setAside === 0
      ? ""
      : `${setAside} ${plural(setAside, "was", "were")} set aside after platform faults`,
  ].filter((part) => part !== "");
  if (parts.length === 0) {
    return "";
  }
  const sentence = parts.join(", ");
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`;
};

/** What a rollout's line says first, when it's more than going: done, or halted. Empty while it runs. */
const headlineOf = (rollout: RolloutProgress): string => {
  if (rollout.status === "done") {
    return `Done: all ${rollout.following} ${plural(rollout.following, "organization has", "organizations have")} ${rollout.releaseId}.`;
  }
  return rollout.status === "halted"
    ? "Halted: nothing new starts until someone resumes it."
    : "";
};

/**
 * Where a channel's rollout stands, line by line: done or halted when it
 * is; how many have it and how the rest stand; who started it, when; how
 * long a deploy usually takes; and who it leaves out for now (each empty
 * when there's nothing to say).
 */
export const rolloutWords = (
  rollout: RolloutProgress,
  now: Date
): {
  headline: string;
  counts: string;
  started: string;
  usual: string;
  leftOut: string;
} => {
  const started = `Started ${whenWords(rollout.startedAt, now)} ${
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
  const running = rollout.status === "running";
  return {
    headline: headlineOf(rollout),
    counts,
    started,
    usual: running ? usualSentence(rollout.usual) : "",
    leftOut: running ? leftOutWords(rollout, now) : "",
  };
};
