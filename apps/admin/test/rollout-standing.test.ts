import { describe, expect, it } from "vite-plus/test";

import { clientWords, rolloutWords } from "../src/admin/rollout-words.ts";
import { deployLengthOf } from "../src/rollout/deploy-length.ts";
import { currentOf, planPass } from "../src/rollout/plan.ts";
import type { Rollout } from "../src/rollout/plan.ts";
import { channelView } from "../src/rollout/progress.ts";
import type {
  DeployStep,
  RolloutProgress,
  StatusOrganization,
  StatusRead,
} from "../src/rollout/progress.ts";
import type { MaintenanceWindow } from "../src/rollout/windows.ts";

// Where an organization stands, said three ways: its row's words, the
// rollout's counts and the line of who it leaves out, and what the pass
// really does (`planPass`). All come from one classification
// (`standingOf`, src/rollout/plan.ts). How it can go wrong: a row saying
// "waiting" for one the pass can't start (its window closed, its rollout
// halted), "failed" for one the pass retries by itself, or one counted
// in another bucket than its row says.

const minute = 60_000;
/** Monday 30 November 2026, 10:00 UTC. */
const now = new Date("2026-11-30T10:00:00Z");
/** Ten done deploys of 2 to 6 minutes: usually 3 to 5, late past 6. */
const length = deployLengthOf(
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
} as const satisfies Partial<StatusOrganization>;

/** Its last deploy, of Stable's 26.11.40, failed with `error` for `rolloutId`. */
const failed = (error: string, rolloutId: string | null = "r-stable") =>
  ({
    deploy: { releaseId: "26.11.40", status: "failed", error, rolloutId },
  }) as const satisfies Partial<StatusOrganization>;

/** Every state an organization can be in, on Stable at 26.11.40 unless said. */
const kinds = {
  waiting: {},
  deploying,
  restoring: deploying,
  done: {
    running: "26.11.40",
    deploy: { ...deploying.deploy, status: "done" },
  },
  failedNeedingStaff: failed("probe_unanswered"),
  failedForAnEarlierRollout: failed("probe_unanswered", "r-earlier"),
  failedOutsideARollout: failed("probe_unanswered", null),
  retryingAfterAPlatformFault: failed("cloudflare_429_971"),
  setAside: { ...failed("cloudflare_429_971"), platformFaults: 2 },
  pinned: { pinnedReleaseId: "26.11.39" },
  pinnedBehind: { pinnedReleaseId: "26.11.38" },
  secretsBehind: { running: "26.11.40", secretsBehind: true },
  outsideWindowLeave: { outsideWindowReleaseId: "26.11.40" },
  noRelease: { channel: "edge" },
} as const satisfies Record<string, Partial<StatusOrganization>>;

/** An organization running 26.11.39, nothing out. */
/** A day `day` days into 2026: when an organization was added. */
const addedOn = (day: number): Date => new Date(Date.UTC(2026, 0, 1 + day));

const organization = (
  id: string,
  overrides: Partial<StatusOrganization>
): StatusOrganization => ({
  id,
  channel: "stable",
  pinnedReleaseId: null,
  running: "26.11.39",
  secretsBehind: false,
  deploy: null,
  group: "normal",
  createdAt: addedOn(0),
  platformFaults: 0,
  window: null,
  outsideWindowReleaseId: null,
  run: null,
  ...overrides,
});

/** `count` deploys outside a rollout out on Beta, each taking a slot of the fleet. */
const busy = (count: number) =>
  Array.from({ length: count }, (_, index) =>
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

/**
 * The fleet's slots: `free`; `full`, all 16 out; or `shared`, the last
 * one free while Beta's rollout, with none out, has one in line too: it
 * goes first, as the rollout with fewest out.
 */
type Slots = "free" | "full" | "shared";

/** A cell of the grid: the subject's kind, its window, its rollout's status, and the fleet's slots. */
interface Cell {
  kind: keyof typeof kinds;
  window: keyof typeof windows;
  status: Rollout["status"];
  slots: Slots;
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
      (["free", "full", "shared"] as const).map((slots) => ({
        kind,
        window,
        status,
        slots,
      }))
    )
  )
);

const releases = { edge: null, beta: "26.11.40", stable: "26.11.40" };

/** The rollouts and organizations of `cell` with its slots `slots`. */
const fleetOf = (cell: Cell, slots: Slots = cell.slots) => {
  const shared = slots === "shared";
  const rollouts: Rollout[] = [
    {
      id: "r-stable",
      channel: "stable",
      releaseId: "26.11.40",
      status: cell.status,
    },
    ...(shared
      ? [
          {
            id: "r-beta",
            channel: "beta",
            releaseId: "26.11.40",
            status: "running",
          } as const,
        ]
      : []),
  ];
  const subject = organization("subject", {
    ...kinds[cell.kind],
    window: windows[cell.window],
  });
  // Shared: one slot free, the subject's own run out counted.
  const out = subject.deploy?.status === "deploying" ? 1 : 0;
  const organizations = [
    subject,
    ...(slots === "free" ? [] : busy(shared ? 15 - out : 16)),
    ...(shared ? [organization("beta-waiting", { channel: "beta" })] : []),
  ];
  return { rollouts, organizations };
};

/** Whom the pass starts now in `fleet`. */
const admittedOf = (fleet: ReturnType<typeof fleetOf>): string[] =>
  planPass({
    rollouts: fleet.rollouts,
    organizations: fleet.organizations,
    releases,
    inFlight: fleet.organizations.filter(
      ({ deploy }) => deploy?.status === "deploying"
    ).length,
    budget: { remaining: null, blockedUntil: null },
    now,
  }).admit.map(({ clientId }) => clientId);

/** One class for every source to say. */
type Class =
  | "in_line"
  | "held"
  | "window"
  | "deploying"
  | "restoring"
  | "done"
  | "pinned"
  | "staff"
  | "set_aside"
  | "nothing";

/** The class a row's words say. */
const fromWords = (words: string): Class => {
  const starts: readonly [string, Class][] = [
    ["Waiting for the rollout to resume", "held"],
    ["Waiting for its window", "window"],
    ["Waiting", "in_line"],
    ["Deploying: putting the release before back", "restoring"],
    ["Deploying", "deploying"],
    ["Up to date", "done"],
    ["Pinned to", "pinned"],
    ["Failed", "staff"],
    ["Set aside", "set_aside"],
  ];
  return starts.find(([start]) => words.startsWith(start))?.[1] ?? "nothing";
};

/** The subject of `cell` as its status screen shows it: its row and its channel's rollout. */
const viewOf = (cell: Cell) => {
  const { rollouts, organizations } = fleetOf(cell);
  const [subject] = organizations;
  const channel = subject?.channel ?? "stable";
  const steps = new Map<string, DeployStep>(
    subject?.deploy?.status === "deploying"
      ? [["subject", cell.kind === "restoring" ? "restore" : "probe"]]
      : []
  );
  const read: StatusRead = {
    releases,
    current: currentOf(rollouts),
    steps,
    length,
    now,
  };
  const view = channelView(
    read,
    channel,
    organizations.filter((each) => each.channel === channel),
    {
      names: new Map(),
      started: {
        startedAt: new Date(now.getTime() - 10 * minute),
        startedBy: "system",
      },
    }
  );
  return {
    rollout: view.rollout,
    row: view.rows.find(({ id }) => id === "subject"),
  };
};

/** One source's disagreement with the row: empty when they agree. */
const disagreement = (
  source: string,
  says: unknown,
  expected: unknown
): string[] =>
  says === expected
    ? []
    : [`${source} says ${String(says)}, the row ${String(expected)}`];

/** Where the counts disagree with a row of class `said`: it is in exactly its row's bucket. */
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
  return disagreement(
    "the counts",
    counted.join(","),
    waits ? "waiting" : said
  );
};

/** What the left-out line names, by the class of whom it leaves out. */
const named: Partial<Record<Class, string>> = {
  window: "waits for its window",
  staff: "failed and needs a retry",
  set_aside: "set aside after platform faults",
  restoring: "putting the release before back",
};

/** Where a rollout's lines disagree with a row of class `said`: halted says so, a running one names whom it leaves out, and none promises a time. */
const linesDisagree = (rollout: RolloutProgress, said: Class): string[] => {
  const words = rolloutWords(rollout, now);
  const expected = named[said];
  const names =
    rollout.status !== "running" || expected === undefined
      ? words.leftOut === ""
      : words.leftOut.includes(expected);
  return [
    ...disagreement(
      `the left-out line ("${words.leftOut}") naming whom it should`,
      names,
      true
    ),
    ...disagreement(
      "the halted headline",
      words.headline.startsWith("Halted"),
      rollout.status === "halted"
    ),
  ];
};

/**
 * Where the pass disagrees with a row of class `said`: with a slot free,
 * it starts exactly those the row has in line; with the slots full it
 * starts none, and with the last one shared, Beta's goes first.
 */
const passDisagrees = (cell: Cell, said: Class): string[] => {
  const withASlot = admittedOf(fleetOf(cell, "free")).includes("subject");
  const started = admittedOf(fleetOf(cell));
  return [
    ...disagreement("the pass with a slot free", withASlot, said === "in_line"),
    ...disagreement(
      `the pass with the slots ${cell.slots}`,
      started.includes("subject"),
      said === "in_line" && cell.slots === "free"
    ),
    ...(cell.slots === "shared"
      ? disagreement("Beta's turn", started.includes("beta-waiting"), true)
      : []),
  ];
};

/** Where the sources disagree on `cell`'s subject: its row's words, the counts and lines, and the pass. */
const disagreementsOf = (cell: Cell): string[] => {
  const { rollout, row } = viewOf(cell);
  if (row === undefined) {
    return ["no row"];
  }
  const said = fromWords(clientWords(row, now));
  const counted = rollout !== null && row.pinnedReleaseId === null;
  return [
    ...(counted ? countsDisagree(rollout, said) : []),
    ...(counted ? linesDisagree(rollout, said) : []),
    ...passDisagrees(cell, said),
  ];
};

describe("where an organization stands", () => {
  it("is said alike by its row, the counts, the rollout's lines and the pass, in every state, window, rollout status and share of the slots", () => {
    const disagreements = cells.flatMap((cell) =>
      disagreementsOf(cell).map(
        (problem) =>
          `${cell.kind}, window ${cell.window}, ${cell.status}, slots ${cell.slots}: ${problem}`
      )
    );

    expect({ cells: cells.length, disagreements }).toStrictEqual({
      cells: 252,
      disagreements: [],
    });
  });

  it("words each state as the pass will treat it, with its window closed, the rollout running and then halted", () => {
    const wordsOf = (status: Rollout["status"]) =>
      Object.fromEntries(
        kindNames.map((kind) => {
          const { row } = viewOf({
            kind,
            window: "closed",
            status,
            slots: "free",
          });
          return [kind, row && clientWords(row, now)];
        })
      );

    expect({
      running: wordsOf("running"),
      halted: wordsOf("halted"),
    }).toStrictEqual({
      running: {
        waiting: "Waiting for its window: opens 16:00 UTC",
        deploying: "Deploying: checking it works, since 09:59 UTC",
        restoring:
          "Deploying: putting the release before back, since 09:59 UTC",
        done: "Up to date",
        failedNeedingStaff:
          "Failed: The new release didn't answer the signed health check after it went live. A release older than that check never answers it.",
        // The pass tries these again for this rollout.
        failedForAnEarlierRollout:
          "Waiting for its window: opens 16:00 UTC · trying again: its last deploy failed outside this rollout",
        failedOutsideARollout:
          "Waiting for its window: opens 16:00 UTC · trying again: its last deploy failed outside this rollout",
        retryingAfterAPlatformFault:
          "Waiting for its window: opens 16:00 UTC · trying again after a platform fault",
        setAside:
          "Set aside after platform faults: its deploy failed 3 times in a row. Cloudflare refused a request the deploy needed: too many requests at once. Press Retry on its Setup to try it again.",
        pinned: "Pinned to 26.11.39",
        pinnedBehind: "Waiting for its window: opens 16:00 UTC",
        secretsBehind: "Waiting for its window: opens 16:00 UTC",
        // Staff let 26.11.40 deploy outside its window: in line now.
        outsideWindowLeave: "Waiting · 1st in line",
        noRelease: "No release yet",
      },
      halted: {
        waiting: "Waiting for the rollout to resume",
        deploying: "Deploying: checking it works, since 09:59 UTC",
        restoring:
          "Deploying: putting the release before back, since 09:59 UTC",
        done: "Up to date",
        failedNeedingStaff:
          "Failed: The new release didn't answer the signed health check after it went live. A release older than that check never answers it.",
        failedForAnEarlierRollout:
          "Failed: The new release didn't answer the signed health check after it went live. A release older than that check never answers it.",
        failedOutsideARollout:
          "Failed: The new release didn't answer the signed health check after it went live. A release older than that check never answers it.",
        // Never the release's: it waits for the resume with the rest, not
        // for staff, and Resume's count of failed ones leaves it out.
        retryingAfterAPlatformFault:
          "Waiting for the rollout to resume · trying again after a platform fault",
        setAside:
          "Set aside after platform faults: its deploy failed 3 times in a row. Cloudflare refused a request the deploy needed: too many requests at once. Press Retry on its Setup to try it again.",
        pinned: "Pinned to 26.11.39",
        // Outside any rollout: a halt holds neither up.
        pinnedBehind: "Waiting for its window: opens 16:00 UTC",
        secretsBehind: "Waiting for its window: opens 16:00 UTC",
        outsideWindowLeave: "Waiting for the rollout to resume",
        noRelease: "No release yet",
      },
    });
  });
});

describe("a deploy taking longer than usual", () => {
  /** The words of a run of Stable at `step` started `minutesAgo`, deploys measured `measured` times. */
  const wordsOf = (step: DeployStep, minutesAgo: number, measured: number) => {
    const read: StatusRead = {
      releases,
      current: currentOf([
        {
          id: "r-stable",
          channel: "stable",
          releaseId: "26.11.40",
          status: "running",
        },
      ]),
      steps: new Map([["subject", step]]),
      length: deployLengthOf(
        Array.from(
          { length: measured },
          (_, index) => (2 + (index % 5)) * minute
        )
      ),
      now,
    };
    const { rows } = channelView(
      read,
      "stable",
      [
        organization("subject", {
          ...deploying,
          run: { startedAt: new Date(now.getTime() - minutesAgo * minute) },
        }),
      ],
      { names: new Map(), started: null }
    );
    return rows[0] === undefined ? "" : clientWords(rows[0], now);
  };

  it("is said past the 90th percentile of ten or more measured deploys, never with fewer, and never of one putting the release before back", () => {
    expect({
      // 2 to 6 minutes: usually 3 to 5, late past 6.
      withinTheNinetieth: wordsOf("install", 5, 10),
      pastIt: wordsOf("install", 25, 10),
      fewMeasured: wordsOf("install", 25, 9),
      restoring: wordsOf("restore", 25, 10),
    }).toStrictEqual({
      withinTheNinetieth: "Deploying: installing it, since 09:55 UTC",
      pastIt:
        "Deploying: installing it, since 09:35 UTC · taking longer than usual (usually 3 to 5 minutes)",
      fewMeasured: "Deploying: installing it, since 09:35 UTC",
      restoring: "Deploying: putting the release before back, since 09:35 UTC",
    });
  });
});

describe("the order a channel's organizations show in", () => {
  it("puts those waiting with a place in line first, in its order, and one waiting with none after them", () => {
    const read: StatusRead = {
      releases,
      current: currentOf([
        {
          id: "r-stable",
          channel: "stable",
          releaseId: "26.11.40",
          status: "running",
        },
      ]),
      steps: new Map(),
      length,
      now,
    };
    const { rows } = channelView(
      read,
      "stable",
      [
        // Pinned behind: it waits outside the rollout, with no place.
        organization("aaa-pinned", { pinnedReleaseId: "26.11.38" }),
        organization("mmm-second", { createdAt: addedOn(20) }),
        organization("zzz-first", { createdAt: addedOn(1) }),
      ],
      { names: new Map(), started: null }
    );

    expect(rows.map(({ id, place }) => [id, place])).toStrictEqual([
      ["zzz-first", 1],
      ["mmm-second", 2],
      ["aaa-pinned", null],
    ]);
  });
});
