/**
 * When an organization can expect its release: an honest range, never a
 * fixed time, from how long recent deploys took (their 25th to 75th
 * percentile), by running the rollout pass's own plan (`planPass`,
 * src/rollout/plan.ts) forward on what the pass reads: each pass admits
 * whom the plan admits (slow start, the fleet's slots shared only between
 * rollouts with someone in line, deploys outside a rollout, maintenance
 * windows), each run ends a deploy's length after it started (one putting
 * the release before back ends failed, counting toward a halt as it
 * will), and the plan runs again as each one ends or a window opens, for
 * up to a week. So the estimate can't drift from what the pass does, and
 * whom it covers is the pass's own classification (`standingOf`).
 * "Unknown" when it can't be known: the rollout halted or halting on the
 * failures under way, too few deploys measured yet, a deploy running
 * late, which the others wait behind (only those the plan can't start
 * while it holds its slot), or more than a week away. A deploy past its
 * usual length is `late`, never "any minute now". Pure: the status
 * screens (src/rollout/progress.ts) give it what they read, and the time.
 */
import "@tanstack/react-start/server-only";
import type { Channel } from "./channel-ids.ts";
import type { ChannelReleases } from "./desired.ts";
import { currentOf, planPass, standingOf } from "./plan.ts";
import type { Organization, Rollout } from "./plan.ts";
import { nextWindowOpening } from "./windows.ts";

/**
 * How many recent deploys the range is measured on: each organization's
 * latest, the one deploy the admin keeps of it (`client_deploys`), done
 * ones only (a failed or rolled-back deploy isn't a deploy's length),
 * whether a rollout's or one outside a rollout (a pin, new shared secrets):
 * each takes a slot and the same steps.
 */
export const measuredDeploys = 30;

/** Fewer done deploys than this, and how long one takes is unknown. */
export const minimumMeasured = 5;

/** How far ahead the estimate looks: past it, a window or a wait is unknown. */
const horizonMs = 7 * 24 * 60 * 60 * 1000;

/** How long a deploy takes, as the recent ones did: a likely low and high. */
export interface Durations {
  low: number;
  high: number;
}

/** When something is expected: a range, a deploy past its usual length, or unknown and why. */
export type Arrival =
  | { kind: "range"; from: Date; to: Date }
  | { kind: "late"; since: Date; usual: Durations }
  | {
      kind: "unknown";
      /**
       * `halted`: its rollout is; `unmeasured`: too few deploys timed;
       * `late`: behind a deploy running late; `halting`: the failures
       * under way (deploys putting the release before back) halt its
       * rollout before its turn; `horizon`: not within a week.
       */
      why: "halted" | "unmeasured" | "late" | "halting" | "horizon";
    };

/** The value at `share` (0 to 1) of `sorted`, ascending: the nearest rank. */
const percentile = (sorted: readonly number[], share: number): number =>
  sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? 0;

/** How long a deploy takes, from the recent ones' lengths in milliseconds; null with too few. */
export const durationsOf = (lengths: readonly number[]): Durations | null => {
  if (lengths.length < minimumMeasured) {
    return null;
  }
  const sorted = lengths.toSorted((a, b) => a - b);
  return { low: percentile(sorted, 0.25), high: percentile(sorted, 0.75) };
};

/** An organization as the estimate reads it: the pass's facts, when its run out started, and whether that run puts the release before back. */
export interface FleetOrganization extends Organization {
  run: { startedAt: Date } | null;
  /** Whether its run out is at its `restore` step: it ends failed, on the release before. */
  restoring: boolean;
}

/** What the estimate runs the plan on: every channel together, as one pass reads them. */
export interface Fleet {
  rollouts: readonly Rollout[];
  organizations: readonly FleetOrganization[];
  releases: ChannelReleases;
  /** Until when a 429 blocks the deployer token; null while it doesn't. */
  blockedUntil: Date | null;
  now: Date;
}

/** Whether `organization` has a run out. */
const isOut = (organization: FleetOrganization): boolean =>
  organization.deploy?.status === "deploying";

/** The organizations of `fleet` whose run out has gone past `durations`' high at `now`. */
export const lateOf = (fleet: Fleet, durations: Durations): Map<string, Date> =>
  new Map(
    fleet.organizations.flatMap((organization) => {
      const startedAt = organization.run?.startedAt;
      return isOut(organization) &&
        startedAt !== undefined &&
        fleet.now.getTime() > startedAt.getTime() + durations.high
        ? [[organization.id, startedAt] as const]
        : [];
    })
  );

/** A run out in the estimate, and when it ends. */
interface Run {
  id: string;
  releaseId: string;
  rolloutId: string | null;
  /** Whether it puts the release before back: it ends failed. */
  restoring: boolean;
  endsAt: number;
}

/**
 * What a run putting the release before back ends with in the estimate: a
 * failure of the release's, as its probe failing is. Any code but a
 * platform fault counts alike: toward a halt, and never tried again.
 */
const restoredError = "restored";

/** The runs out in `organizations` at `start`, each ending a deploy's `length` after it started; a late one never. */
const runsOut = (
  organizations: readonly FleetOrganization[],
  start: number,
  length: number,
  late: ReadonlyMap<string, Date>
): Run[] =>
  organizations.flatMap((organization) =>
    isOut(organization) && organization.deploy !== null
      ? [
          {
            id: organization.id,
            releaseId: organization.deploy.releaseId,
            rolloutId: organization.deploy.rolloutId,
            restoring: organization.restoring,
            // A late run's end can't be told: it holds its slot throughout.
            endsAt: late.has(organization.id)
              ? Number.POSITIVE_INFINITY
              : Math.max(
                  start,
                  (organization.run?.startedAt.getTime() ?? start) + length
                ),
          },
        ]
      : []
  );

/** When the first window of those in `organizations` that wait only for it opens after `at`; infinity for none. */
const nextOpening = (
  organizations: readonly FleetOrganization[],
  releases: ChannelReleases,
  rollouts: readonly Rollout[],
  at: number
): number => {
  const current = currentOf(rollouts);
  let next = Number.POSITIVE_INFINITY;
  for (const organization of organizations) {
    if (
      organization.window !== null &&
      standingOf(organization, releases, current, new Date(at)) === "window"
    ) {
      const opens = nextWindowOpening(organization.window, new Date(at));
      next = Math.min(next, opens?.getTime() ?? Number.POSITIVE_INFINITY);
    }
  }
  return next;
};

/** `run` ended at `at` on `organization`: on its release, or failed back on the one before when it restores. */
const endRun = (organization: FleetOrganization, run: Run): void => {
  if (run.restoring) {
    organization.deploy = {
      releaseId: run.releaseId,
      status: "failed",
      error: restoredError,
      rolloutId: run.rolloutId,
    };
    return;
  }
  organization.running = run.releaseId;
  organization.secretsBehind = false;
  organization.deploy = {
    releaseId: run.releaseId,
    status: "done",
    error: null,
    rolloutId: run.rolloutId,
  };
};

/** What the plan run forward found: when each has its release, and the channels whose rollout halts on the way. */
interface Replay {
  arrived: Map<string, number>;
  halts: Set<Channel>;
}

/** The pass's plan of `rollouts` at `at`, its halts and dones kept on them, and its admissions out as runs. */
const passAt = (
  fleet: Fleet,
  state: {
    organizations: FleetOrganization[];
    byId: ReadonlyMap<string, FleetOrganization>;
    rollouts: Rollout[];
    runs: Run[];
    halts: Set<Channel>;
  },
  at: number,
  length: number
): void => {
  const { organizations, byId, rollouts, runs, halts } = state;
  const plan = planPass({
    rollouts,
    organizations,
    releases: fleet.releases,
    inFlight: runs.length,
    budget: { remaining: null, blockedUntil: null },
    now: new Date(at),
  });
  for (const rollout of rollouts) {
    if (plan.halt.includes(rollout.id)) {
      rollout.status = "halted";
      halts.add(rollout.channel);
    } else if (plan.done.includes(rollout.id)) {
      rollout.status = "done";
    }
  }
  for (const admission of plan.admit) {
    const organization = byId.get(admission.clientId);
    if (organization !== undefined) {
      organization.deploy = {
        releaseId: admission.releaseId,
        status: "deploying",
        error: null,
        rolloutId: admission.rolloutId,
      };
      runs.push({
        id: admission.clientId,
        releaseId: admission.releaseId,
        rolloutId: admission.rolloutId,
        restoring: false,
        endsAt: at + length,
      });
    }
  }
};

/**
 * When each organization of `fleet` that the pass will take has its
 * release, a deploy taking `length`: the plan run forward, admitting whom
 * it admits, each run ending `length` after it started (one putting the
 * release before back ending failed, as it will), a rollout halting or
 * done as the plan says, and the clock going on to the next run's end or
 * window's opening, whichever comes first. One the plan never takes
 * within the horizon (failed, set aside, its rollout halting) has none.
 */
const replay = (
  fleet: Fleet,
  length: number,
  late: ReadonlyMap<string, Date>
): Replay => {
  const organizations = fleet.organizations.map((organization) => ({
    ...organization,
  }));
  const byId = new Map(organizations.map((each) => [each.id, each]));
  const rollouts = fleet.rollouts.map((rollout) => ({ ...rollout }));
  const start = Math.max(
    fleet.now.getTime(),
    fleet.blockedUntil?.getTime() ?? 0
  );
  const runs = runsOut(organizations, start, length, late);
  const arrived = new Map<string, number>();
  const halts = new Set<Channel>();
  const state = { organizations, byId, rollouts, runs, halts };
  let at = start;
  for (let pass = 0; pass < 10_000; pass += 1) {
    passAt(fleet, state, at, length);
    // On to the next run that ends, or window that opens: a slot frees
    // then, not at a round's end, and one waiting for its window starts.
    const next = Math.min(
      ...runs.map(({ endsAt }) => endsAt),
      nextOpening(organizations, fleet.releases, rollouts, at)
    );
    if (!Number.isFinite(next) || next - start > horizonMs) {
      break;
    }
    at = next;
    for (const run of runs.filter(({ endsAt }) => endsAt === next)) {
      const organization = byId.get(run.id);
      if (organization !== undefined) {
        endRun(organization, run);
        if (!run.restoring) {
          arrived.set(run.id, next);
        }
      }
    }
    runs.splice(
      0,
      runs.length,
      ...runs.filter(({ endsAt }) => endsAt !== next)
    );
  }
  return { arrived, halts };
};

/**
 * Whether the estimate gives `organization` a time at `fleet`'s moment:
 * the pass starts it once a slot (`waiting`) or its window (`window`)
 * lets it, or its run is out and won't put the release before back.
 */
const isCovered = (
  organization: FleetOrganization,
  fleet: Fleet,
  current: ReadonlyMap<Channel, Rollout>
): boolean => {
  const standing = standingOf(organization, fleet.releases, current, fleet.now);
  return (
    standing === "waiting" ||
    standing === "window" ||
    (standing === "deploying" && !organization.restoring)
  );
};

/** Why `organization`, covered, has no time: behind a late run, its rollout halting on the way, or past the horizon. */
const unknownWhy = (
  organization: FleetOrganization,
  lateChannels: ReadonlySet<Channel>,
  halts: ReadonlySet<Channel>
): Extract<Arrival, { kind: "unknown" }>["why"] => {
  if (lateChannels.has(organization.channel) && !isOut(organization)) {
    return "late";
  }
  return halts.has(organization.channel) ? "halting" : "horizon";
};

/**
 * When each organization of `fleet` the estimate covers (`isCovered`) can
 * expect its release, as a range from the plan run forward at the low and
 * the high deploy length; a run out past its high is `late`, holding its
 * slot as long as it runs. One without a time says why: behind a late
 * run, its rollout halting on the way, or past the horizon. One it
 * doesn't cover has none.
 */
export const fleetArrivals = (
  fleet: Fleet,
  durations: Durations | null
): Map<string, Arrival> => {
  const current = currentOf(fleet.rollouts);
  const covered = fleet.organizations.filter((organization) =>
    isCovered(organization, fleet, current)
  );
  const arrivals = new Map<string, Arrival>();
  if (durations === null) {
    for (const organization of covered) {
      arrivals.set(organization.id, { kind: "unknown", why: "unmeasured" });
    }
    return arrivals;
  }
  const late = lateOf(fleet, durations);
  const lateChannels = new Set(
    fleet.organizations
      .filter(({ id }) => late.has(id))
      .map(({ channel }) => channel)
  );
  const low = replay(fleet, durations.low, late);
  const high = replay(fleet, durations.high, late);
  const halts = new Set([...low.halts, ...high.halts]);
  for (const organization of covered) {
    const since = late.get(organization.id);
    const from = low.arrived.get(organization.id);
    const to = high.arrived.get(organization.id);
    if (since !== undefined) {
      arrivals.set(organization.id, { kind: "late", since, usual: durations });
    } else if (from !== undefined && to !== undefined) {
      arrivals.set(organization.id, {
        kind: "range",
        from: new Date(from),
        to: new Date(Math.max(from, to)),
      });
    } else {
      arrivals.set(organization.id, {
        kind: "unknown",
        why: unknownWhy(organization, lateChannels, halts),
      });
    }
  }
  return arrivals;
};

/** The latest of `arrivals`: when the last of them has it; null for none, unknown or late if any is. */
export const lastOf = (arrivals: readonly Arrival[]): Arrival | null => {
  if (arrivals.length === 0) {
    return null;
  }
  const late = arrivals.find(({ kind }) => kind === "late");
  if (late !== undefined) {
    return late;
  }
  const unknown = arrivals.find(({ kind }) => kind === "unknown");
  if (unknown !== undefined) {
    return unknown;
  }
  const ranges = arrivals.flatMap((arrival) =>
    arrival.kind === "range" ? [arrival] : []
  );
  return {
    kind: "range",
    from: new Date(Math.max(...ranges.map(({ from }) => from.getTime()))),
    to: new Date(Math.max(...ranges.map(({ to }) => to.getTime()))),
  };
};
