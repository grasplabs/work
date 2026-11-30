import { describe, expect, it } from "vite-plus/test";

import { durationsOf, fleetArrivals, lastOf } from "../src/rollout/arrival.ts";
import type {
  Arrival,
  Fleet,
  FleetOrganization,
} from "../src/rollout/arrival.ts";
import type { Rollout } from "../src/rollout/plan.ts";
import type { MaintenanceWindow } from "../src/rollout/windows.ts";

// When an organization can expect its release (src/rollout/arrival.ts):
// the rollout pass's own plan (`planPass`) run forward. How it can go wrong:
// - a fixed promise instead of a range from what deploys really took;
// - a range when nothing was measured yet, or slow start ignored;
// - a rollout with no one in line taking a share of the fleet's slots, a
//   freed slot refilled only at a round's end, or deploys outside a
//   rollout using no slot: times far off what the pass does;
// - a deploy past its usual length said to end "any minute now".

const minute = 60_000;
const now = new Date("2026-11-30T10:00:00Z");

/** Ten deploys of 2 to 6 minutes: 3 to 5 minutes, their 25th to 75th percentile. */
const measured = durationsOf(
  [2, 2, 3, 3, 3, 4, 4, 5, 6, 6].map((each) => each * minute)
);

const stableRollout: Rollout = {
  id: "r-stable",
  channel: "stable",
  releaseId: "26.11.40",
  status: "running",
};

/** An organization on `channel` running 26.11.39, nothing out, as the pass reads it. */
const organization = (
  id: string,
  overrides: Partial<FleetOrganization> = {}
): FleetOrganization => ({
  id,
  channel: "stable",
  pinnedReleaseId: null,
  running: "26.11.39",
  secretsBehind: false,
  deploy: null,
  group: "normal",
  size: 0,
  platformFaults: 0,
  window: null,
  outsideWindowReleaseId: null,
  run: null,
  restoring: false,
  ...overrides,
});

/** `count` organizations waiting for Stable's 26.11.40, ids under `prefix`. */
const waiting = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) =>
    organization(`${prefix}-${String(index).padStart(3, "0")}`)
  );

/** A fleet of `organizations` and `rollouts` at `now`. */
const fleetOf = (
  organizations: FleetOrganization[],
  rollouts: Rollout[] = [stableRollout]
): Fleet => ({
  rollouts,
  organizations,
  releases: { edge: "26.11.40", beta: "26.11.40", stable: "26.11.40" },
  blockedUntil: null,
  now,
});

/** `arrival` as minutes from now: [from, to], or what it is otherwise. */
const minutes = (arrival: Arrival | null | undefined) => {
  if (arrival === null || arrival === undefined) {
    return null;
  }
  if (arrival.kind === "range") {
    return [
      (arrival.from.getTime() - now.getTime()) / minute,
      (arrival.to.getTime() - now.getTime()) / minute,
    ];
  }
  return arrival.kind === "late" ? "late" : arrival.why;
};

describe("an expected arrival", () => {
  it("is the 25th to 75th percentile of recent deploys, and unknown with fewer than five", () => {
    expect({
      measured,
      few: durationsOf([minute, minute, minute, minute]),
    }).toStrictEqual({
      measured: { low: 3 * minute, high: 5 * minute },
      few: null,
    });
  });

  it("grows by slow start as the pass admits: one first, then two, then four", () => {
    const line = waiting("slow", 7);
    const arrivals = fleetArrivals(fleetOf(line), measured);

    expect(line.map(({ id }) => minutes(arrivals.get(id)))).toStrictEqual([
      [3, 5],
      [6, 10],
      [6, 10],
      [9, 15],
      [9, 15],
      [9, 15],
      [9, 15],
    ]);
  });

  it("shares the fleet's slots only with rollouts that have someone in line: 300 on Stable while Beta's one waits for its window take 22 rounds, not 60", () => {
    const stable = waiting("big", 300);
    // Beta's rollout runs, its only organization waiting for a window
    // that opens in two days: it has no one in line, and takes no slot.
    const betaWaits = organization("beta-windowed", {
      channel: "beta",
      window: {
        days: ["wed"],
        from: "09:00",
        to: "10:00",
        timeZone: "UTC",
      },
    });
    const betaRollout: Rollout = {
      id: "r-beta",
      channel: "beta",
      releaseId: "26.11.40",
      status: "running",
    };
    const arrivals = fleetArrivals(
      fleetOf([...stable, betaWaits], [stableRollout, betaRollout]),
      measured
    );
    const all = lastOf(
      stable.flatMap(({ id }) => {
        const arrival = arrivals.get(id);
        return arrival === undefined ? [] : [arrival];
      })
    );

    expect({
      // 1, 2, 4, 8, then 16 at a time: 22 deploys' lengths in all.
      all: minutes(all),
      // Beta's gets it once its window opens, on Wednesday at 09:00.
      beta: minutes(arrivals.get("beta-windowed")),
    }).toStrictEqual({ all: [66, 110], beta: [47 * 60 + 3, 47 * 60 + 5] });
  });

  it("counts deploys outside a rollout as using slots: with all 16 out, the next in line starts as they end", () => {
    const outside = Array.from({ length: 16 }, (_, index) =>
      organization(`pinned-${String(index)}`, {
        pinnedReleaseId: "26.11.38",
        deploy: {
          releaseId: "26.11.38",
          status: "deploying",
          error: null,
          rolloutId: null,
        },
        run: { startedAt: now },
      })
    );
    const next = organization("next");
    const arrivals = fleetArrivals(fleetOf([...outside, next]), measured);

    expect({
      outside: minutes(arrivals.get("pinned-0")),
      next: minutes(arrivals.get("next")),
    }).toStrictEqual({ outside: [3, 5], next: [6, 10] });
  });

  it("refills a slot when its run ends, not at a round's end: the next starts as the one out two minutes already finishes", () => {
    const out = organization("out", {
      deploy: {
        releaseId: "26.11.40",
        status: "deploying",
        error: null,
        rolloutId: "r-stable",
      },
      run: { startedAt: new Date(now.getTime() - 2 * minute) },
    });
    const next = organization("next");
    const arrivals = fleetArrivals(fleetOf([out, next]), measured);

    expect({
      out: minutes(arrivals.get("out")),
      // 1 to 3 minutes until `out` ends, then a deploy's 3 to 5.
      next: minutes(arrivals.get("next")),
    }).toStrictEqual({ out: [1, 3], next: [4, 8] });
  });

  it("says a deploy past its usual length is late, never any minute now, and the rest of its channel wait behind it; unknown until deploys were measured", () => {
    const hanging = organization("hanging", {
      deploy: {
        releaseId: "26.11.40",
        status: "deploying",
        error: null,
        rolloutId: "r-stable",
      },
      // Installing for 25 minutes against a usual 3 to 5.
      run: { startedAt: new Date(now.getTime() - 25 * minute) },
    });
    const behind = organization("behind");
    const late = fleetArrivals(fleetOf([hanging, behind]), measured);
    const unmeasured = fleetArrivals(fleetOf([behind]), null);

    expect({
      hanging: late.get("hanging"),
      behind: minutes(late.get("behind")),
      unmeasured: minutes(unmeasured.get("behind")),
    }).toStrictEqual({
      hanging: {
        kind: "late",
        since: new Date(now.getTime() - 25 * minute),
        usual: { low: 3 * minute, high: 5 * minute },
      },
      behind: "late",
      unmeasured: "unmeasured",
    });
  });

  it("gives those the plan still starts beside a late deploy their range: the late one holds only its own slot", () => {
    const deploying = (id: string, startedMinutesAgo: number) =>
      organization(id, {
        deploy: {
          releaseId: "26.11.40",
          status: "deploying",
          error: null,
          rolloutId: "r-stable",
        },
        run: {
          startedAt: new Date(now.getTime() - startedMinutesAgo * minute),
        },
      });
    // Three have it, so slow start lets four out: two are, one late.
    const done = ["a", "b", "c"].map((id) =>
      organization(id, { running: "26.11.40" })
    );
    const arrivals = fleetArrivals(
      fleetOf([
        ...done,
        deploying("hanging", 25),
        deploying("going", 1),
        organization("next"),
      ]),
      measured
    );

    expect({
      hanging: minutes(arrivals.get("hanging")),
      going: minutes(arrivals.get("going")),
      next: minutes(arrivals.get("next")),
    }).toStrictEqual({ hanging: "late", going: [2, 4], next: [3, 5] });
  });

  it("ends a deploy putting the release before back as the failure it records: slow start lets one start after it, not two, and a third failure halts", () => {
    const restoring = organization("a-restoring", {
      deploy: {
        releaseId: "26.11.40",
        status: "deploying",
        error: null,
        rolloutId: "r-stable",
      },
      run: { startedAt: new Date(now.getTime() - minute) },
      restoring: true,
    });
    const failed = (id: string) =>
      organization(id, {
        deploy: {
          releaseId: "26.11.40",
          status: "failed",
          error: "probe_unanswered",
          rolloutId: "r-stable",
        },
      });
    const line = waiting("b", 2);
    const arrivals = fleetArrivals(fleetOf([restoring, ...line]), measured);
    const halting = fleetArrivals(
      fleetOf([restoring, failed("f-1"), failed("f-2"), ...line]),
      measured
    );

    expect({
      // It won't have the release: no time for it.
      restoring: minutes(arrivals.get("a-restoring")),
      // It ends in 2 to 4 minutes, failed: none has it, so one starts.
      first: minutes(arrivals.get("b-000")),
      // Only once that one has it may two be out.
      second: minutes(arrivals.get("b-001")),
      // With two failed already, it is the third: the rollout halts.
      halting: line.map(({ id }) => minutes(halting.get(id))),
    }).toStrictEqual({
      restoring: null,
      first: [5, 9],
      second: [8, 14],
      halting: ["halting", "halting"],
    });
  });

  it("runs on to a window's next opening when the one in line misses it, so its time is when it really gets it", () => {
    // Open every day from 09:00 to 10:02: open at 10:00, closed again
    // before the first deploy ends.
    const window: MaintenanceWindow = {
      days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
      from: "09:00",
      to: "10:02",
      timeZone: "UTC",
    };
    const line = waiting("w", 2).map((each) => ({ ...each, window }));
    const arrivals = fleetArrivals(fleetOf(line), measured);

    expect(line.map(({ id }) => minutes(arrivals.get(id)))).toStrictEqual([
      [3, 5],
      // Tomorrow at 09:00 its window opens again: 3 to 5 minutes after.
      [23 * 60 + 3, 23 * 60 + 5],
    ]);
  });
});
