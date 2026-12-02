/**
 * What the fleet's rollout pass decides (src/rollout/scheduler.ts), as
 * pure functions over what it read: whether each channel's rollout halts
 * or is done, and who starts deploying next. Nothing here reads or writes
 * anything, so the pass, its tests and the pages decide alike.
 *
 * - **Order.** A rollout takes its organizations oldest first, by when
 *   each was added, then by id, the `late` ones last. Running rollouts
 *   take turns, one admission each, the one with fewest out first.
 * - **Windows.** An organization with a maintenance window starts a run
 *   only while it's open (`isAdmissible`, src/rollout/windows.ts), unless
 *   staff let its release deploy outside it. Until then it's passed over:
 *   the rest go on, it never fails or counts toward a halt, and its
 *   rollout is done only once it took the release in its window.
 * - **Slots.** At most `maxInFlight` runs are out across the fleet, every
 *   channel and every kind of deploy together, as they share one deployer
 *   token. A rollout has at most 1 + its done count out (slow start): its
 *   first organization deploys alone, and a release proves itself on a
 *   few before many deploy at once.
 * - **Budget.** One more starts only while Cloudflare's last count of the
 *   token's requests left is at least `budgetReserve` plus `callsPerRun`
 *   for each run out, the one it starts included, and covers
 *   `mostCallsPerRun` for each, so the fleet's runs never spend more than
 *   is left; none while a 429 blocks the token. A count it doesn't have
 *   (none yet, or its window reset since) is a fresh window's
 *   `windowRequests`.
 * - **Halt.** A running rollout halts once `failuresToHalt` organizations
 *   failed on it since it started or was last resumed (resuming clears
 *   its failures), counting only organizations that still follow its
 *   channel. A platform fault (`isPlatformFault`) never counts, and its
 *   organization is tried again, until `platformFaultsToSetAside` in a
 *   row set it aside, alerted, so it holds no one up; one that failed on
 *   the release for another rollout is tried again too. Below the threshold an organization that
 *   failed on it waits for staff (`retryClient`), and the rollout goes on.
 * - **Done.** Once every organization following its channel runs the
 *   release and none of its runs is out.
 * - After the rollouts, with the slots left: deploys that bring an
 *   organization back to its target outside any rollout (shared secrets,
 *   a pin, one joining a channel whose rollout is done). They never count
 *   toward a halt.
 */
import "@tanstack/react-start/server-only";
import { channelIds } from "./channel-ids.ts";
import type { Channel } from "./channel-ids.ts";
import { stateOf, targetOf } from "./desired.ts";
import type { ChannelReleases, ClientFacts } from "./desired.ts";
import { isWindowOpen } from "./windows.ts";
import type { MaintenanceWindow } from "./windows.ts";

/** The fleet's limits, in one place. */
export const rolloutLimits = {
  /**
   * Runs out at once across the fleet: fewer than a fresh window covers
   * (19 at `mostCallsPerRun` each), so a full window leaves the slots to
   * bind. Each organization's run writes the API's `Ratelimit` count to
   * `api_budget` as each step ends (src/rollout/api-budget.ts), and the
   * pass admits by it (`budgetRoom`), so the budget binds as runs spend
   * the window down.
   */
  maxInFlight: 16,
  /**
   * Platform faults in a row on one organization after which its rollout
   * sets it aside, alerted, until staff resume or retry it.
   */
  platformFaultsToSetAside: 3,
  /** Failures since a rollout started or was resumed that halt it. */
  failuresToHalt: 3,
  /**
   * The deployer token's requests in a window of Cloudflare's limit: 1,200
   * per 5 minutes per user
   * (https://developers.cloudflare.com/fundamentals/api/reference/limits/).
   */
  windowRequests: 1200,
  /** Requests of the token's window kept back for staff pages, drift reads and provisioning. */
  budgetReserve: 200,
  /**
   * The requests one organization's run is counted to make, the reserve
   * kept: 20 as measured on staging (792 calls over its first 40 runs, 28
   * and 29 November 2026, 2 retried installs among them, none restored),
   * and a quarter more for a retry or a read back that lags.
   */
  callsPerRun: 25,
  /**
   * The most requests one organization's run makes, each answered the
   * first time, counted from the code (src/hosting/operation.ts): 34 for
   * the run (`snapshot` 6, `migrate` 7, `install` 21), and 28 more for a
   * restore (`snapshot` 4, `migrate` 5, both Workers 5 each, the static
   * files 9). Every run out may make that many, into the reserve but
   * never past what's left, so the fleet never brings a 429 on itself;
   * more only by a retry, or a database, bucket or model file a release
   * adds (2, 2 and 1).
   */
  mostCallsPerRun: 62,
} as const;

/**
 * When a rollout reaches an organization (`clients.rollout_group`):
 * `late` ones last. `own`, stored before, reads as `normal`.
 */
export type RolloutGroup = "own" | "normal" | "late";

/** One active organization as the pass reads it. */
export interface Organization extends ClientFacts {
  group: RolloutGroup;
  /** When it was added: a rollout takes the oldest first. */
  createdAt: Date;
  /**
   * How many of its deploys of the same release, for the same rollout (or
   * none), ended in a platform fault in a row right before its last.
   */
  platformFaults: number;
  /** When it takes deploys; null for any time. */
  window: MaintenanceWindow | null;
  /** The one release staff let deploy outside its window; null for none. */
  outsideWindowReleaseId: string | null;
}

/**
 * A rollout's statuses while it's live: at most one a channel has one
 * (the partial unique index `rollouts_live_channel_idx`), and a move of
 * the channel supersedes it. Only `running` admits anyone.
 */
export const liveRolloutStatuses = ["running", "halted"] as const;

/** A channel's current rollout: its live one, else its latest done one of the channel's release. */
export interface Rollout {
  id: string;
  channel: Channel;
  releaseId: string;
  status: "running" | "halted" | "done";
}

/** The deployer token's budget, as the API's last answers left it. */
export interface Budget {
  /** Requests left in its window; null while unknown, or its window has reset since. */
  remaining: number | null;
  /** Until when a 429 blocks it; null while it doesn't. */
  blockedUntil: Date | null;
}

/** What the pass reads, every channel together. */
export interface PassFacts {
  rollouts: readonly Rollout[];
  organizations: readonly Organization[];
  releases: ChannelReleases;
  /** Runs out now across the fleet, whatever started them. */
  inFlight: number;
  budget: Budget;
  now: Date;
  /** Organizations not to start again in this pass: their start was refused. */
  skip?: ReadonlySet<string>;
}

/** One rollout's organizations, counted. */
export interface RolloutCounts {
  /** Organizations following its channel that run its release, none by a deploy of it that failed or of its own still out: probed healthy. */
  done: number;
  /** Organizations that failed on it since it started or was resumed, platform faults aside. */
  failed: number;
  /** Its runs out now. */
  inFlight: number;
  /** Organizations following its channel (active, not pinned). */
  following: number;
}

/** One organization to start a run for, and the rollout it's for (null for none). */
export interface Admission {
  clientId: string;
  releaseId: string;
  rolloutId: string | null;
}

/** What one pass does. */
export interface PassPlan {
  counts: ReadonlyMap<string, RolloutCounts>;
  /** Rollouts that halt now (`failed`). */
  halt: string[];
  done: string[];
  /** Whether a 429 blocks the token now: nothing starts. */
  blocked: boolean;
  /** In the order to start them. */
  admit: Admission[];
  /** Organizations set aside now (`isSetAside`), with the fault that did it. */
  setAside: { clientId: string; releaseId: string; code: string }[];
}

/** The platform's failure codes (`isPlatformFault`), besides Cloudflare's rate limit. */
export const platformFaultCodes = [
  "run_not_created",
  "runner_replaced",
] as const;

/** What a failure code by Cloudflare's rate limit starts with (src/deploy/errors.ts). */
export const rateLimitedPrefix = "cloudflare_429";

/**
 * Whether a deploy's failure code is the platform's, not the release's:
 * Cloudflare's rate limit, a run the engine couldn't create, or another
 * runner (a staff apply) taking the client over mid-deploy.
 */
export const isPlatformFault = (code: string | null): boolean =>
  code !== null &&
  (platformFaultCodes.some((fault) => fault === code) ||
    code.startsWith(rateLimitedPrefix));

/**
 * Whether `organization` may start a run to `releaseId` at `now`: at any
 * time without a maintenance window, else while it's open, or when staff
 * let that release deploy outside it. One that may not is passed over
 * until it may, never failed, and holds up no one.
 */
export const isAdmissible = (
  organization: Pick<Organization, "window" | "outsideWindowReleaseId">,
  releaseId: string | null,
  now: Date
): boolean =>
  organization.window === null ||
  (releaseId !== null && organization.outsideWindowReleaseId === releaseId) ||
  isWindowOpen(organization.window, now);

/** Whether `organization` follows `channel`: on it, and not pinned. */
const follows = (organization: Organization, channel: Channel): boolean =>
  organization.channel === channel && organization.pinnedReleaseId === null;

/**
 * Whether `organization` failed on `rollout` itself, and still follows
 * its channel: what counts toward its halt. One pinned or moved since
 * counts no more.
 */
const failedOn = (organization: Organization, rollout: Rollout): boolean =>
  follows(organization, rollout.channel) &&
  organization.deploy?.status === "failed" &&
  organization.deploy.rolloutId === rollout.id &&
  !isPlatformFault(organization.deploy.error);

/**
 * Whether `organization`'s last deploy is a platform fault that ended
 * `platformFaultsToSetAside` in a row: it isn't tried again until staff
 * resume its rollout or retry it, and holds no one up. Never a failure
 * of the release's.
 */
export const isSetAside = (organization: Organization): boolean =>
  organization.deploy?.status === "failed" &&
  isPlatformFault(organization.deploy.error) &&
  organization.platformFaults + 1 >= rolloutLimits.platformFaultsToSetAside;

/** `rollout`'s organizations, counted. */
export const countsOf = (
  rollout: Rollout,
  organizations: readonly Organization[]
): RolloutCounts => {
  let done = 0;
  let failed = 0;
  let inFlight = 0;
  let following = 0;
  for (const organization of organizations) {
    const { deploy } = organization;
    if (follows(organization, rollout.channel)) {
      following += 1;
      // On the release, and not because a deploy of it failed part way,
      // nor by this rollout's deploy still out (uploaded, its probe not
      // passed yet): slow start counts one done once it's probed healthy.
      const failedOnRelease =
        deploy?.status === "failed" && deploy.releaseId === rollout.releaseId;
      const probing =
        deploy?.rolloutId === rollout.id && deploy.status === "deploying";
      if (
        organization.running === rollout.releaseId &&
        !failedOnRelease &&
        !probing
      ) {
        done += 1;
      }
    }
    if (deploy?.rolloutId === rollout.id && deploy.status === "deploying") {
      inFlight += 1;
    } else if (failedOn(organization, rollout)) {
      failed += 1;
    }
  }
  return { done, failed, inFlight, following };
};

/** Whether a running rollout with `counts` halts. */
export const isHalting = (counts: RolloutCounts): boolean =>
  counts.failed >= rolloutLimits.failuresToHalt;

/** Whether a rollout with `counts` is done: every organization following its channel runs its release, and none of its runs is out. */
export const isRolloutDone = (counts: RolloutCounts): boolean =>
  counts.inFlight === 0 && counts.done === counts.following;

/** Oldest first, then by id. */
const byAge = (a: Organization, b: Organization): number => {
  if (a.createdAt.getTime() !== b.createdAt.getTime()) {
    return a.createdAt.getTime() - b.createdAt.getTime();
  }
  if (a.id === b.id) {
    return 0;
  }
  return a.id < b.id ? -1 : 1;
};

/** Late ones last; each part oldest first, then by id. */
const byOrder = (a: Organization, b: Organization): number =>
  Number(a.group === "late") - Number(b.group === "late") || byAge(a, b);

/**
 * Whether `organization` waits for a deploy, its window aside: one whose
 * last deploy failed for the platform's fault is tried again.
 */
const isDueOutside = (
  organization: Organization,
  releases: ChannelReleases,
  skip: ReadonlySet<string>
): boolean => {
  const state = stateOf(organization, releases);
  return (
    !skip.has(organization.id) &&
    (state === "waiting" ||
      (state === "failed" &&
        isPlatformFault(organization.deploy?.error ?? null) &&
        !isSetAside(organization)))
  );
};

/**
 * Whether `organization` waits for a deploy and may start one in this
 * pass, at `now`: due (`isDueOutside`), and its window lets it.
 */
const isWaiting = (
  organization: Organization,
  releases: ChannelReleases,
  skip: ReadonlySet<string>,
  now: Date
): boolean =>
  isDueOutside(organization, releases, skip) &&
  isAdmissible(organization, targetOf(organization, releases), now);

/**
 * Whether `rollout` takes `organization`, its window aside: it follows
 * its channel and runs another release, none of its runs out, and it
 * didn't fail on it itself (one that failed for another rollout is tried
 * again).
 */
const inQueue = (
  organization: Organization,
  rollout: Rollout,
  skip: ReadonlySet<string>
): boolean =>
  follows(organization, rollout.channel) &&
  organization.running !== rollout.releaseId &&
  organization.deploy?.status !== "deploying" &&
  !failedOn(organization, rollout) &&
  !isSetAside(organization) &&
  !skip.has(organization.id);

/**
 * `rollout`'s organizations to start at `now`, in order: those it takes
 * (`inQueue`) whose window lets them.
 */
export const queueOf = (
  rollout: Rollout,
  organizations: readonly Organization[],
  skip: ReadonlySet<string>,
  now: Date
): Organization[] =>
  organizations
    .filter(
      (organization) =>
        inQueue(organization, rollout, skip) &&
        isAdmissible(organization, rollout.releaseId, now)
    )
    .toSorted(byOrder);

/**
 * Whether `organization`, waiting, may deploy outside a rollout: pinned,
 * on its target already (only its shared secrets behind), or following
 * a channel whose rollout is done. One whose channel's rollout runs or is
 * halted waits for it, and so does one whose channel has no rollout yet.
 */
const isOutsideRollouts = (
  organization: Organization,
  releases: ChannelReleases,
  current: ReadonlyMap<Channel, Rollout>
): boolean =>
  organization.pinnedReleaseId !== null ||
  organization.running === targetOf(organization, releases) ||
  current.get(organization.channel)?.status === "done";

/** Each channel's current rollout, as `rollouts` lists them. */
export const currentOf = (
  rollouts: readonly Rollout[]
): Map<Channel, Rollout> =>
  new Map(rollouts.map((rollout) => [rollout.channel, rollout]));

/**
 * The release the pass starts a run of for `organization` once its window
 * and a slot let it: its running rollout's when that takes it, else its
 * target when it waits outside any rollout; null when no pass starts one.
 */
const dueRelease = (
  organization: Organization,
  releases: ChannelReleases,
  current: ReadonlyMap<Channel, Rollout>
): string | null => {
  const none = new Set<string>();
  const rollout = current.get(organization.channel);
  if (rollout?.status === "running" && inQueue(organization, rollout, none)) {
    return rollout.releaseId;
  }
  return isDueOutside(organization, releases, none) &&
    isOutsideRollouts(organization, releases, current)
    ? targetOf(organization, releases)
    : null;
};

/**
 * Where an organization stands for the pass at a moment: the one
 * classification the status rows and their counts read, built from the
 * pass's own predicates, so a row never says what the pass won't do.
 * - `deploying`: a run of it is out.
 * - `waiting`: the pass starts it once a slot lets it.
 * - `window`: the pass would, but its maintenance window is closed.
 * - `held`: it waits, but no pass starts it now: its channel's rollout is
 *   halted (or it has none yet). A platform fault's retry waits here too.
 * - `failed`: its deploy of its target failed for the release, and the
 *   pass leaves it to staff.
 * - `set_aside`: after platform faults, until staff resume or retry it.
 * - `up_to_date`, `no_release`: nothing to do.
 */
export type Standing =
  | "deploying"
  | "waiting"
  | "window"
  | "held"
  | "failed"
  | "set_aside"
  | "up_to_date"
  | "no_release";

/** Where `organization` stands for the pass at `now`, its channels' rollouts `current` (`Standing`). */
export const standingOf = (
  organization: Organization,
  releases: ChannelReleases,
  current: ReadonlyMap<Channel, Rollout>,
  now: Date
): Standing => {
  const state = stateOf(organization, releases);
  if (
    state === "deploying" ||
    state === "no_release" ||
    state === "up_to_date"
  ) {
    return state;
  }
  const due = dueRelease(organization, releases, current);
  if (due !== null) {
    return isAdmissible(organization, due, now) ? "waiting" : "window";
  }
  if (isSetAside(organization)) {
    return "set_aside";
  }
  // A platform fault is never the release's: it waits for the pass, held
  // with the rest of its halted rollout, not for staff.
  return state === "failed" &&
    !isPlatformFault(organization.deploy?.error ?? null)
    ? "failed"
    : "held";
};

/**
 * How many more runs the budget lets start beside `inFlight`, every run
 * out counted, the ones it starts included: as many as its requests left
 * cover beyond the reserve at `callsPerRun` each, and cover at all at
 * `mostCallsPerRun` each; a fresh window's while it's unknown, so calls
 * bound every start, never the slots alone.
 */
const budgetRoom = (budget: Budget, inFlight: number): number => {
  const { windowRequests, budgetReserve, callsPerRun, mostCallsPerRun } =
    rolloutLimits;
  const remaining = budget.remaining ?? windowRequests;
  const runs = Math.min(
    Math.floor((remaining - budgetReserve) / callsPerRun),
    Math.floor(remaining / mostCallsPerRun)
  );
  return Math.max(0, runs - inFlight);
};

/** What one pass does with `facts` (`PassPlan`). */
export const planPass = (facts: PassFacts): PassPlan => {
  const { organizations, releases, budget, now } = facts;
  const skip = facts.skip ?? new Set<string>();
  const current = currentOf(facts.rollouts);
  const counts = new Map<string, RolloutCounts>();
  const halt: string[] = [];
  const done: string[] = [];
  const running: Rollout[] = [];
  // Edge, Beta, then Stable: the order rollouts take turns in.
  for (const channel of channelIds) {
    const rollout = current.get(channel);
    if (rollout === undefined) {
      continue;
    }
    const counted = countsOf(rollout, organizations);
    counts.set(rollout.id, counted);
    if (rollout.status !== "running") {
      continue;
    }
    if (isHalting(counted)) {
      halt.push(rollout.id);
    } else if (isRolloutDone(counted)) {
      done.push(rollout.id);
    } else {
      running.push(rollout);
    }
  }
  const setAside = organizations.flatMap((organization) =>
    isSetAside(organization) && organization.deploy !== null
      ? [
          {
            clientId: organization.id,
            releaseId: organization.deploy.releaseId,
            code: organization.deploy.error ?? "",
          },
        ]
      : []
  );
  const blocked =
    budget.blockedUntil !== null &&
    budget.blockedUntil.getTime() > now.getTime();
  if (blocked) {
    return { counts, halt, done, blocked, admit: [], setAside };
  }
  let room = Math.min(
    rolloutLimits.maxInFlight - facts.inFlight,
    budgetRoom(budget, facts.inFlight)
  );
  const admit: Admission[] = [];
  // The rollout with fewest out first (then Edge, Beta, Stable), so one
  // slot freed at a time goes round them, not always to Edge.
  const turns = running
    .map((rollout) => {
      const { done: on = 0, inFlight = 0 } = counts.get(rollout.id) ?? {};
      return {
        rollout,
        out: inFlight,
        queue: queueOf(rollout, organizations, skip, now),
        room: 1 + on - inFlight,
      };
    })
    .toSorted((a, b) => a.out - b.out);
  // One each in turn, while any has room and someone waiting.
  let took = true;
  while (room > 0 && took) {
    took = false;
    for (const turn of turns) {
      const next = turn.room > 0 && room > 0 ? turn.queue.shift() : undefined;
      if (next !== undefined) {
        admit.push({
          clientId: next.id,
          releaseId: turn.rollout.releaseId,
          rolloutId: turn.rollout.id,
        });
        turn.room -= 1;
        room -= 1;
        took = true;
      }
    }
  }
  if (room > 0) {
    const outside = organizations
      .filter(
        (organization) =>
          isWaiting(organization, releases, skip, now) &&
          isOutsideRollouts(organization, releases, current)
      )
      .toSorted(byAge)
      .slice(0, room);
    for (const organization of outside) {
      const target = targetOf(organization, releases);
      if (target !== null) {
        admit.push({
          clientId: organization.id,
          releaseId: target,
          rolloutId: null,
        });
      }
    }
  }
  return { counts, halt, done, blocked, admit, setAside };
};
