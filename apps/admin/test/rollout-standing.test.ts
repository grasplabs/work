import { describe, expect, it } from "vite-plus/test";

import { clientWords, rolloutWords } from "../src/admin/rollout-words.ts";
import { durationsOf } from "../src/rollout/arrival.ts";
import type { Fleet, FleetOrganization } from "../src/rollout/arrival.ts";
import { planPass } from "../src/rollout/plan.ts";
import type { Rollout } from "../src/rollout/plan.ts";
import { channelView, fleetReadOf } from "../src/rollout/progress.ts";
import type {
  DeployStep,
  FleetRead,
  RolloutProgress,
} from "../src/rollout/progress.ts";
import type { MaintenanceWindow } from "../src/rollout/windows.ts";

// Where an organization stands, said four ways: its row's words, the
// rollout's counts, the rollout's headline, and the pass's own plan run
// forward (the estimate). All four come from one classification
// (`standingOf`, src/rollout/plan.ts). How it can go wrong: a row saying
// "waiting" for one the pass can't start (its window closed), "failed"
// for one the pass retries by itself, an estimate counting a deploy that
// puts the release before back as a success, or "all done" said while
// one of those it covers has no time.

const minute = 60_000;
/** Monday 30 November 2026, 10:00 UTC. */
const now = new Date("2026-11-30T10:00:00Z");
const measured = durationsOf(
  [2, 2, 3, 3, 3, 4, 4, 5, 6, 6].map((each) => each * minute)
);
const everyDay: MaintenanceWindow["days"] = [
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
  "sun",
];
const windows = {
  none: null,
  open: { days: everyDay, from: "09:00", to: "11:00", timeZone: "UTC" },
  closed: { days: everyDay, from: "16:00", to: "17:00", timeZone: "UTC" },
} as const satisfies Record<string, MaintenanceWindow | null>;

const deploying = {
  deploy: {
    releaseId: "26.11.40",
    status: "deploying",
    error: null,
    rolloutId: "r-stable",
  },
  run: { startedAt: new Date(now.getTime() - minute) },
} as const satisfies Partial<FleetOrganization>;

/** Its last deploy, of Stable's 26.11.40, failed with `error` for `rolloutId`. */
const failed = (error: string, rolloutId = "r-stable") =>
  ({
    deploy: { releaseId: "26.11.40", status: "failed", error, rolloutId },
  }) as const satisfies Partial<FleetOrganization>;

/** Every state an organization can be in, on Stable at 26.11.40 unless said. */
const kinds = {
  waiting: {},
  deploying,
  restoring: { ...deploying, restoring: true },
  done: {
    running: "26.11.40",
    deploy: { ...deploying.deploy, status: "done" },
  },
  failedNeedingStaff: failed("probe_unanswered"),
  failedForAnEarlierRollout: failed("probe_unanswered", "r-earlier"),
  retryingAfterAPlatformFault: failed("cloudflare_429_971"),
  setAside: { ...failed("cloudflare_429_971"), platformFaults: 2 },
  pinned: { pinnedReleaseId: "26.11.39" },
  pinnedBehind: { pinnedReleaseId: "26.11.38" },
  secretsBehind: { running: "26.11.40", secretsBehind: true },
  outsideWindowLeave: { outsideWindowReleaseId: "26.11.40" },
  noRelease: { channel: "edge" },
} as const satisfies Record<string, Partial<FleetOrganization>>;

/** An organization running 26.11.39, nothing out. */
const organization = (
  id: string,
  overrides: Partial<FleetOrganization>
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

/** Sixteen deploys outside a rollout out on Beta: every slot of the fleet taken. */
const busy = Array.from({ length: 16 }, (_, index) =>
  organization(`busy-${String(index).padStart(2, "0")}`, {
    channel: "beta",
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

/** One class for every source to say: whom the time covers, whom it leaves out and why. */
type Class =
  | "in_line"
  | "window"
  | "deploying"
  | "restoring"
  | "done"
  | "pinned"
  | "staff"
  | "set_aside"
  | "held"
  | "nothing";

/** The class a row's words say. */
const fromWords = (words: string): Class => {
  const starts: readonly [string, Class][] = [
    ["Waiting for its window", "window"],
    ["Deploying: putting the release before back", "restoring"],
    ["Deploying", "deploying"],
    ["Up to date", "done"],
    ["Pinned to", "pinned"],
    ["Failed", "staff"],
    ["Set aside", "set_aside"],
    ["No release yet", "nothing"],
  ];
  const started = starts.find(([start]) => words.startsWith(start))?.[1];
  if (started !== undefined) {
    return started;
  }
  // No time: nothing starts it while its rollout is halted.
  return words === "Waiting" ? "held" : "in_line";
};

/** A cell of the grid: the subject's kind, its window, its rollout's status, and whether the fleet's slots are full. */
interface Cell {
  kind: keyof typeof kinds;
  window: keyof typeof windows;
  status: Rollout["status"];
  full: boolean;
}

/** Whether `key` names one of the kinds. */
const isKind = (key: string): key is keyof typeof kinds => key in kinds;
/** Whether `key` names one of the windows. */
const isWindow = (key: string): key is keyof typeof windows => key in windows;
const kindNames = Object.keys(kinds).filter((key) => isKind(key));
const windowNames = Object.keys(windows).filter((key) => isWindow(key));

const cells: Cell[] = kindNames.flatMap((kind) =>
  windowNames.flatMap((window) =>
    (["running", "halted"] as const).flatMap((status) =>
      [false, true].map((full) => ({ kind, window, status, full }))
    )
  )
);

/** The fleet of `cell`: its subject, and the busy ones when its slots are full. */
const fleetOf = (cell: Cell, full = cell.full): Fleet => ({
  rollouts: [
    {
      id: "r-stable",
      channel: "stable",
      releaseId: "26.11.40",
      status: cell.status,
    },
  ],
  organizations: [
    organization("subject", {
      ...kinds[cell.kind],
      window: windows[cell.window],
    }),
    ...(full ? busy : []),
  ],
  releases: { edge: null, beta: "26.11.40", stable: "26.11.40" },
  blockedUntil: null,
  now,
});

/** Whether the pass starts the subject of `fleet` now. */
const admitted = (fleet: Fleet): boolean =>
  planPass({
    rollouts: fleet.rollouts,
    organizations: fleet.organizations,
    releases: fleet.releases,
    inFlight: fleet.organizations.filter(
      ({ deploy }) => deploy?.status === "deploying"
    ).length,
    budget: { remaining: null, blockedUntil: null },
    now,
  }).admit.some(({ clientId }) => clientId === "subject");

/** One source's disagreement with the row: empty when they agree. */
const disagreement = (
  source: string,
  says: unknown,
  expected: unknown
): string[] =>
  says === expected
    ? []
    : [`${source} says ${String(says)}, the row ${String(expected)}`];

/** Where the rollout's counts disagree with a row of class `said`: it is in exactly its row's bucket. */
const countsDisagree = (rollout: RolloutProgress, said: Class): string[] => {
  const buckets: [Class | "waiting", number][] = [
    ["done", rollout.done],
    ["restoring", rollout.restoring],
    ["deploying", rollout.deploying - rollout.restoring],
    ["waiting", rollout.waiting],
    ["staff", rollout.failed],
    ["window", rollout.windows],
    ["set_aside", rollout.setAside],
  ];
  const counted = buckets.filter(([, count]) => count > 0).map(([b]) => b);
  const waits = said === "in_line" || said === "held";
  const covered = waits || said === "deploying";
  return [
    ...disagreement("the counts", counted.join(","), waits ? "waiting" : said),
    ...disagreement("the in-line count", rollout.inLine, covered ? 1 : 0),
  ];
};

/** What the left-out line names, by the class of whom it leaves out. */
const named: Partial<Record<Class, string>> = {
  window: "waits for its window",
  staff: "failed and needs a retry",
  set_aside: "set aside after platform faults",
  restoring: "putting the release before back",
};

/** Where a running rollout's headline disagrees with a row of class `said`: "All done" only for one its time covers, one left out named. */
const headlineDisagrees = (rollout: RolloutProgress, said: Class): string[] => {
  const { headline, leftOut } = rolloutWords(rollout, now);
  const expected = named[said];
  const names =
    expected === undefined ? leftOut === "" : leftOut.includes(expected);
  return [
    ...disagreement(
      "the headline's all done",
      headline.startsWith("All done in"),
      said === "in_line" || said === "deploying"
    ),
    ...disagreement(
      `the left-out line ("${leftOut}") naming whom it should`,
      names,
      true
    ),
  ];
};

/** Who the estimate takes: whom the pass starts with a slot free, times, or doesn't take. */
const taken: ReadonlySet<Class> = new Set<Class>([
  "in_line",
  "window",
  "deploying",
  "restoring",
]);

/**
 * Where the estimate disagrees with a row of class `said`: the pass's
 * plan, with a slot free, starts whom the row has in line, and it times
 * whom it covers, later when its window opens.
 */
const estimateDisagrees = (
  cell: Cell,
  read: FleetRead,
  said: Class
): string[] => {
  const fleet = fleetOf(cell);
  const timed = read.arrivals.get("subject")?.kind === "range";
  const out = fleet.organizations.some(
    ({ id, deploy }) => id === "subject" && deploy?.status === "deploying"
  );
  let simulated: Class | "not_taken" = timed ? "window" : "not_taken";
  if (out) {
    simulated = timed ? "deploying" : "restoring";
  } else if (admitted(fleetOf(cell, false))) {
    simulated = "in_line";
  }
  return [
    ...disagreement(
      "the estimate",
      simulated,
      taken.has(said) ? said : "not_taken"
    ),
    ...(said === "in_line"
      ? [
          ...disagreement("the estimate's time", timed, true),
          ...disagreement(
            "the pass with the slots full",
            admitted(fleet),
            !cell.full
          ),
        ]
      : []),
  ];
};

/** The subject of `cell` read as the status screens read it: its row, its channel's rollout and the fleet's read. */
const viewOf = (cell: Cell) => {
  const fleet = fleetOf(cell);
  const [subject] = fleet.organizations;
  const steps = new Map<string, DeployStep>(
    subject?.deploy?.status === "deploying"
      ? [["subject", subject.restoring ? "restore" : "probe"]]
      : []
  );
  const read = fleetReadOf(fleet, measured, steps);
  const view = channelView(read, subject?.channel ?? "stable", new Map(), {
    startedAt: new Date(now.getTime() - 10 * minute),
    startedBy: "system",
  });
  return {
    read,
    rollout: view.rollout,
    row: view.rows.find(({ id }) => id === "subject"),
  };
};

/** Where the four sources disagree on `cell`'s subject: its row's words, the counts, the headline and the estimate. */
const disagreementsOf = (cell: Cell): string[] => {
  const { read, rollout, row } = viewOf(cell);
  if (row === undefined) {
    return ["no row"];
  }
  const said = fromWords(clientWords(row, now));
  const counted = rollout !== null && row.pinnedReleaseId === null;
  return [
    ...(counted ? countsDisagree(rollout, said) : []),
    ...(counted && rollout.status === "running"
      ? headlineDisagrees(rollout, said)
      : []),
    ...estimateDisagrees(cell, read, said),
  ];
};

describe("where an organization stands", () => {
  it("is said alike by its row, the counts, the headline and the estimate, in every state, window, rollout status and slot count", () => {
    const disagreements = cells.flatMap((cell) =>
      disagreementsOf(cell).map(
        (problem) =>
          `${cell.kind}, window ${cell.window}, ${cell.status}${cell.full ? ", slots full" : ""}: ${problem}`
      )
    );

    expect({ cells: cells.length, disagreements }).toStrictEqual({
      cells: 156,
      disagreements: [],
    });
  });

  it("classifies each state as the pass will treat it, with its window closed and the rollout running", () => {
    const said = kindNames.map((kind) => {
      const read = fleetReadOf(
        fleetOf({ kind, window: "closed", status: "running", full: false }),
        measured,
        new Map([["subject", kind === "restoring" ? "restore" : "probe"]])
      );
      const channel = kind === "noRelease" ? "edge" : "stable";
      const [row] = channelView(read, channel, new Map(), null).rows;
      return [kind, row && fromWords(clientWords(row, now))] as const;
    });

    expect(Object.fromEntries(said)).toStrictEqual({
      waiting: "window",
      deploying: "deploying",
      restoring: "restoring",
      done: "done",
      failedNeedingStaff: "staff",
      // The pass tries it again for this rollout: it waits for its window.
      failedForAnEarlierRollout: "window",
      retryingAfterAPlatformFault: "window",
      setAside: "set_aside",
      pinned: "pinned",
      pinnedBehind: "window",
      secretsBehind: "window",
      // Staff let 26.11.40 deploy outside its window: in line now.
      outsideWindowLeave: "in_line",
      noRelease: "nothing",
    });
  });
});
