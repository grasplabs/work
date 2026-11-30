/**
 * When an organization can expect its release: an honest range, never a
 * fixed time, from how long recent deploys took (their 25th to 75th
 * percentile), by running the rollout pass's own plan (`planPass`,
 * src/rollout/plan.ts) forward on what the pass reads: each pass admits
 * whom the plan admits (slow start, the fleet's slots shared only between
 * rollouts with someone in line, deploys outside a rollout, maintenance
 * windows), each run ends a deploy's length after it started, and the
 * plan runs again as each one ends. So the estimate can't drift from what
 * the pass does. "Unknown" when it can't be known: the rollout halted, too
 * few deploys measured yet, or a deploy running late, which the others
 * wait behind (only those the plan can't start while it holds its slot).
 * A deploy past its usual length is `late`, never "any
 * minute now". Pure: the status screens (src/rollout/progress.ts) give it
 * what they read, and the time.
 */
import "@tanstack/react-start/server-only";
import type { ChannelReleases } from "./desired.ts";
import { planPass } from "./plan.ts";
import type { Organization, Rollout } from "./plan.ts";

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
  | { kind: "unknown"; why: "halted" | "unmeasured" | "late" };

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

/** An organization as the estimate reads it: the pass's facts, and when its run out started. */
export interface FleetOrganization extends Organization {
  run: { startedAt: Date } | null;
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

/**
 * When each organization of `fleet` that the pass will take has its
 * release, a deploy taking `length`: the plan run forward, admitting whom
 * it admits, each run ending `length` after it started. One the plan
 * never takes within the horizon (failed, set aside, its window too far)
 * has none.
 */
const replay = (
  fleet: Fleet,
  length: number,
  late: ReadonlyMap<string, Date>
): Map<string, number> => {
  const organizations = fleet.organizations.map((organization) => ({
    ...organization,
  }));
  const byId = new Map(organizations.map((each) => [each.id, each]));
  const start = Math.max(
    fleet.now.getTime(),
    fleet.blockedUntil?.getTime() ?? 0
  );
  const runs = organizations.flatMap((organization) =>
    isOut(organization) && organization.deploy !== null
      ? [
          {
            id: organization.id,
            releaseId: organization.deploy.releaseId,
            rolloutId: organization.deploy.rolloutId,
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
  const arrived = new Map<string, number>();
  let at = start;
  for (let pass = 0; pass < 10_000 && at - start <= horizonMs; pass += 1) {
    const plan = planPass({
      rollouts: fleet.rollouts,
      organizations,
      releases: fleet.releases,
      inFlight: runs.length,
      budget: { remaining: null, blockedUntil: null },
      now: new Date(at),
    });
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
          ...admission,
          id: admission.clientId,
          endsAt: at + length,
        });
      }
    }
    // On to the next run that ends: its slot frees then, not at a round's end.
    const next = Math.min(...runs.map(({ endsAt }) => endsAt));
    if (!Number.isFinite(next)) {
      break;
    }
    at = next;
    const ending = runs.filter(({ endsAt }) => endsAt === next);
    for (const run of ending) {
      const organization = byId.get(run.id);
      if (organization !== undefined) {
        organization.running = run.releaseId;
        organization.secretsBehind = false;
        organization.deploy = {
          releaseId: run.releaseId,
          status: "done",
          error: null,
          rolloutId: run.rolloutId,
        };
        arrived.set(run.id, next);
      }
    }
    runs.splice(
      0,
      runs.length,
      ...runs.filter(({ endsAt }) => endsAt !== next)
    );
  }
  return arrived;
};

/**
 * When each organization of `fleet` can expect its release, as a range
 * from the plan run forward at the low and the high deploy length; a run
 * out past its high is `late`, holding its slot as long as it runs, and
 * one of its channel the plan can't start meanwhile waits behind it:
 * unknown. One the plan won't take has none.
 */
export const fleetArrivals = (
  fleet: Fleet,
  durations: Durations | null
): Map<string, Arrival> => {
  const arrivals = new Map<string, Arrival>();
  if (durations === null) {
    for (const organization of fleet.organizations) {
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
  for (const organization of fleet.organizations) {
    const since = late.get(organization.id);
    const from = low.get(organization.id);
    const to = high.get(organization.id);
    if (since !== undefined) {
      arrivals.set(organization.id, {
        kind: "late",
        since,
        usual: durations,
      });
    } else if (from !== undefined && to !== undefined) {
      arrivals.set(organization.id, {
        kind: "range",
        from: new Date(from),
        to: new Date(Math.max(from, to)),
      });
    } else if (lateChannels.has(organization.channel) && !isOut(organization)) {
      // Not started while the late run holds its slot: held behind it.
      arrivals.set(organization.id, { kind: "unknown", why: "late" });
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
