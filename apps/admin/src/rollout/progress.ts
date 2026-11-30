/**
 * Each channel as the Platform pages show it, derived live from the desired
 * state and each client's last deploy (src/rollout/desired.ts): its
 * release, its rollout (running, halted or done, who started it, how far
 * it is, and when those in line will likely have it), how many of its
 * clients run it, each client's state, place in line and expected
 * arrival (src/rollout/arrival.ts, the pass's own plan run forward), and
 * the moves it may make; and how long a move of a channel would take
 * (`moveEstimate`). Its clients come in the rollout's order: deploying,
 * then waiting by their place in line, then the rest.
 */
import "@tanstack/react-start/server-only";
import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";

import { adminDatabase } from "../db/act.ts";
import type { AdminDatabase } from "../db/act.ts";
import {
  apiBudget,
  clientDeploys,
  clientRuns,
  clients,
  rollouts,
} from "../db/schema.ts";
import { operationErrorWords } from "../hosting/words.ts";
import { listDeployableReleases } from "../releases/queries.ts";
import { deployerToken } from "./api-budget.ts";
import {
  durationsOf,
  fleetArrivals,
  lastOf,
  measuredDeploys,
} from "./arrival.ts";
import type {
  Arrival,
  Durations,
  Fleet,
  FleetOrganization,
} from "./arrival.ts";
import { channelIds } from "./channel-ids.ts";
import type { Channel } from "./channel-ids.ts";
import { channelsOfReleases, promotionHistory } from "./channels.ts";
import type { PromotionEvent } from "./channels.ts";
import { promotableReleases, stateOf } from "./desired.ts";
import type { ChannelReleases, ClientState, Promotion } from "./desired.ts";
import { runSteps } from "./org-rollout.ts";
import type { RunStep } from "./org-rollout.ts";
import { currentOf, isPlatformFault, queueOf, standingOf } from "./plan.ts";
import type { Rollout, Standing } from "./plan.ts";
import { eachPage } from "./scheduler.ts";
import type { ClientRow } from "./scheduler.ts";
import { desiredShared } from "./shared-secrets.ts";
import { channelReleases } from "./targets.ts";
import { nextWindowOpening } from "./windows.ts";

/** A deploy's step, as the status screens name it: its run's (src/rollout/org-rollout.ts). */
export type DeployStep = RunStep;

/** One client of a channel, as its progress shows it. */
export interface ClientProgress {
  id: string;
  name: string;
  /**
   * Where it stands; `pinned` for a client on a release of its own,
   * `window` for one that waits for its maintenance window to open,
   * `set_aside` for one its rollout passed over after platform faults.
   */
  state: ClientState | "pinned" | "window" | "set_aside";
  /** Its place in its rollout's line, from 1, while it waits its turn; else null. */
  place: number | null;
  /** When it can expect its release, while it waits or deploys; else null. */
  arrival: Arrival | null;
  /** The step its deploy is at (`runSteps`, src/rollout/org-rollout.ts), while it deploys; else null. */
  step: DeployStep | null;
  /** When its deploy started, while it deploys; else null. */
  since: Date | null;
  /** Why it failed or was set aside, in plain words; else null. */
  reason: string | null;
  /** When its maintenance window next opens, while it waits for it; else null. */
  windowOpensAt: Date | null;
  /** The release its Workers run; null when they don't run one. */
  running: string | null;
  /** The release it's pinned to; null when it follows the channel. */
  pinnedReleaseId: string | null;
  /** Why its last deploy failed, as a code; null unless it did. */
  error: string | null;
  /**
   * Why the pass tries it again by itself though its last deploy of its
   * release failed: a platform fault (a 429), or it failed for an earlier
   * rollout. It waits, not failed. Null otherwise.
   */
  retrying: "platform_fault" | "earlier_rollout" | null;
}

/** A channel's current rollout, as the status screens show it. */
export interface RolloutProgress {
  status: Rollout["status"];
  releaseId: string;
  startedAt: Date;
  /** Who started it: a staff member, or `system` for Edge. */
  startedBy: string;
  done: number;
  following: number;
  /** Of those deploying, how many put the release before back: they won't have it. */
  restoring: number;
  deploying: number;
  waiting: number;
  /** Organizations that failed on it, waiting for staff to retry them. */
  failed: number;
  /** Organizations waiting for their maintenance window. */
  windows: number;
  /** When the first of their windows opens; null for none. */
  nextWindowAt: Date | null;
  /** Organizations set aside after platform faults, waiting for staff. */
  setAside: number;
  /** Organizations the estimate covers: deploying (not putting the release before back), or in line. */
  inLine: number;
  /** When those in line will likely all have it, every one of them; null when none is. */
  allDone: Arrival | null;
  /** A deploy of it running past its usual length, which the rest wait behind; null for none. */
  late: { name: string; since: Date } | null;
}

/** A channel, as its progress shows it. */
export interface ChannelProgress {
  channel: Channel;
  /** Its release; null before one was promoted to it. */
  releaseId: string | null;
  /** That release's note, as CI wrote it: what it holds. Empty without one. */
  notes: string;
  /** Its active clients, pinned ones included. */
  total: number;
  /** Of those, the ones that run the channel's release, pinned ones not counted. */
  upToDate: number;
  /** Of those, the ones that follow it (not pinned). */
  following: number;
  /** Whether its rollout halted: nothing new starts until staff resume it. */
  halted: boolean;
  clients: ClientProgress[];
  /** The releases it may be set to, newest first; `back` for one it had before. */
  promotable: { releaseId: string; back: boolean }[];
  /** Its current rollout; null before its first. */
  rollout: RolloutProgress | null;
  /** When this was read: what its expected times count from. */
  readAt: Date;
}

/** Where a client stands, as the page says it, from where it stands for the pass. */
const shownOf = (
  client: FleetOrganization,
  standing: Standing
): ClientProgress["state"] => {
  if (standing === "held") {
    return "waiting";
  }
  return client.pinnedReleaseId !== null && standing === "up_to_date"
    ? "pinned"
    : standing;
};

/** Why the pass tries `client` again by itself, its last deploy of its release failed; null when it doesn't. */
const retryOf = (
  client: FleetOrganization,
  releases: ChannelReleases,
  standing: Standing
): ClientProgress["retrying"] => {
  if (
    (standing !== "waiting" && standing !== "window") ||
    stateOf(client, releases) !== "failed"
  ) {
    return null;
  }
  return isPlatformFault(client.deploy?.error ?? null)
    ? "platform_fault"
    : "earlier_rollout";
};

/** The order a channel's clients show in: the rollout's queue first. */
const stateOrder: Readonly<Record<ClientProgress["state"], number>> = {
  deploying: 0,
  waiting: 1,
  window: 2,
  failed: 3,
  set_aside: 4,
  no_release: 5,
  pinned: 6,
  up_to_date: 7,
};

/** A channel's current rollout row, as the pass keeps it: its live one of its release, else its latest done one. */
const currentRollout = async (
  db: AdminDatabase,
  channel: Channel,
  releaseId: string | null
) => {
  if (releaseId === null) {
    return null;
  }
  const rows = await db
    .select()
    .from(rollouts)
    .where(
      and(
        eq(rollouts.channel, channel),
        eq(rollouts.releaseId, releaseId),
        inArray(rollouts.status, ["running", "halted", "done"])
      )
    )
    .orderBy(desc(rollouts.startedAt));
  return (
    rows.find(({ status }) => status === "running" || status === "halted") ??
    rows[0] ??
    null
  );
};

/** The step each of `clientIds`' deploys is at, by its run's step ordinal. */
const stepsOf = async (
  db: AdminDatabase,
  clientIds: readonly string[]
): Promise<Map<string, DeployStep>> => {
  if (clientIds.length === 0) {
    return new Map();
  }
  const rows = await db
    .select({ clientId: clientRuns.clientId, step: clientRuns.step })
    .from(clientRuns)
    .where(inArray(clientRuns.clientId, [...clientIds]));
  return new Map(
    rows.flatMap(({ clientId, step }) => {
      const named = runSteps[step - 1];
      return named === undefined ? [] : [[clientId, named] as const];
    })
  );
};

/** How long a move of a channel would take: when every organization in line likely has it, and how many wait for their window. */
export interface MoveEstimate {
  /** Null when no organization would take it. */
  all: Arrival | null;
  windows: number;
  /** When it was estimated: what its times count from. */
  readAt: Date;
}

/** What the arrivals are measured on, read now: recent done deploys' lengths, and a 429's block. */
const measuredFacts = async (
  db: AdminDatabase,
  now: Date
): Promise<{ durations: Durations | null; blockedUntil: Date | null }> => {
  const recent = await db
    .select({
      startedAt: clientDeploys.startedAt,
      endedAt: clientDeploys.endedAt,
    })
    .from(clientDeploys)
    .where(
      and(eq(clientDeploys.status, "done"), isNotNull(clientDeploys.endedAt))
    )
    .orderBy(desc(clientDeploys.endedAt))
    .limit(measuredDeploys);
  const budget = await db
    .select({ blockedUntil: apiBudget.blockedUntil })
    .from(apiBudget)
    .where(eq(apiBudget.token, deployerToken))
    .get();
  const blocked = budget?.blockedUntil ?? null;
  return {
    durations: durationsOf(
      recent.flatMap(({ startedAt, endedAt }) =>
        endedAt === null ? [] : [endedAt.getTime() - startedAt.getTime()]
      )
    ),
    blockedUntil:
      blocked !== null && blocked.getTime() > now.getTime() ? blocked : null,
  };
};

/** The fleet as the status screens read it: what the pass reads, each channel's clients, the steps of the runs out, and the estimate. */
export interface FleetRead {
  fleet: Fleet;
  byChannel: ReadonlyMap<Channel, readonly FleetOrganization[]>;
  current: ReadonlyMap<Channel, Rollout>;
  durations: Durations | null;
  arrivals: ReadonlyMap<string, Arrival>;
  steps: ReadonlyMap<string, DeployStep>;
}

/** `fleet` as the status screens read it, deploys taking `durations`, its runs out at `steps`. Pure. */
export const fleetReadOf = (
  fleet: Fleet,
  durations: Durations | null,
  steps: ReadonlyMap<string, DeployStep>
): FleetRead => ({
  fleet,
  byChannel: new Map(
    channelIds.map((channel) => [
      channel,
      fleet.organizations.filter(
        (organization) => organization.channel === channel
      ),
    ])
  ),
  current: currentOf(fleet.rollouts),
  durations,
  arrivals: fleetArrivals(fleet, durations),
  steps,
});

/** The whole fleet as one pass reads it at `now`, and each channel's current rollout row. */
const fleetOf = async (env: Env, db: AdminDatabase, now: Date) => {
  const releases = await channelReleases(db);
  const desired = await desiredShared(env);
  const read: ClientRow[] = [];
  const current: Rollout[] = [];
  const rows = new Map<Channel, Awaited<ReturnType<typeof currentRollout>>>();
  for (const channel of channelIds) {
    // oxlint-disable-next-line no-await-in-loop -- three channels
    await eachPage(db, channel, desired, (page) => {
      read.push(...page);
      return "next";
    });
    // oxlint-disable-next-line no-await-in-loop -- three channels
    const row = await currentRollout(db, channel, releases[channel]);
    rows.set(channel, row);
    if (row !== null && row.status !== "superseded") {
      current.push({
        id: row.id,
        channel,
        releaseId: row.releaseId,
        status: row.status,
      });
    }
  }
  const steps = await stepsOf(
    db,
    read.flatMap(({ id, deploy }) =>
      deploy?.status === "deploying" ? [id] : []
    )
  );
  const measured = await measuredFacts(db, now);
  const fleet: Fleet = {
    rollouts: current,
    organizations: read.map((row) => ({
      ...row,
      restoring: steps.get(row.id) === "restore",
    })),
    releases,
    blockedUntil: measured.blockedUntil,
    now,
  };
  return { ...fleetReadOf(fleet, measured.durations, steps), rows };
};

/** Why a client failed or was set aside, in plain words; null otherwise. */
const reasonOf = (
  shown: ClientProgress["state"],
  error: string | null
): string | null =>
  (shown === "failed" || shown === "set_aside") && error !== null
    ? operationErrorWords(error)
    : null;

/**
 * When `client` can expect its release, as its row says it: the
 * estimate's time while the pass starts it once a slot lets it, or while
 * its run is out (none while that run puts the release before back);
 * unknown while it waits on a halted rollout.
 */
const arrivalOfRow = (
  read: FleetRead,
  client: FleetOrganization,
  standing: Standing,
  halted: boolean
): Arrival | null => {
  if (standing === "held") {
    return halted ? { kind: "unknown", why: "halted" } : null;
  }
  return standing === "waiting" ||
    (standing === "deploying" && !client.restoring)
    ? (read.arrivals.get(client.id) ?? null)
    : null;
};

/** Where one client of a channel stands, its place in line and when it can expect its release: all from `standingOf`. */
const rowOf = (
  client: FleetOrganization,
  {
    read,
    name,
    places,
    halted,
  }: {
    read: FleetRead;
    name: string;
    places: ReadonlyMap<string, number>;
    halted: boolean;
  }
): ClientProgress => {
  const { releases, now } = read.fleet;
  const standing = standingOf(client, releases, read.current, now);
  const shown = shownOf(client, standing);
  const place = places.get(client.id) ?? null;
  const deploying = shown === "deploying";
  const error = client.deploy?.error ?? null;
  return {
    id: client.id,
    name,
    state: shown,
    windowOpensAt:
      standing === "window" && client.window !== null
        ? (nextWindowOpening(client.window, now) ?? null)
        : null,
    place: place === null ? null : place + 1,
    arrival: arrivalOfRow(read, client, standing, halted),
    step: deploying ? (read.steps.get(client.id) ?? null) : null,
    since: deploying ? (client.run?.startedAt ?? null) : null,
    reason: reasonOf(shown, error),
    running: client.running,
    pinnedReleaseId: client.pinnedReleaseId,
    error: shown === "failed" ? error : null,
    retrying: retryOf(client, releases, standing),
  };
};

/** Each of `queue`'s organizations by its place in it, from 0. */
const placesOf = (queue: readonly { id: string }[]): Map<string, number> =>
  new Map(queue.map(({ id }, index) => [id, index]));

/** Whether `row` is deploying and its run puts the release before back. */
const isRestoring = ({ state, step }: ClientProgress): boolean =>
  state === "deploying" && step === "restore";

/** A covered row without a time: past what's estimated. */
const unplanned: Arrival = { kind: "unknown", why: "horizon" };

/** A channel's rollout as its line shows it, counted from its rows: each organization once, as its row stands. */
const rolloutOf = (
  started: { startedAt: Date; startedBy: string },
  rollout: Rollout,
  rows: readonly ClientProgress[]
): RolloutProgress => {
  const following = rows.filter(
    ({ pinnedReleaseId }) => pinnedReleaseId === null
  );
  const count = (state: ClientProgress["state"]) =>
    following.filter((each) => each.state === state).length;
  const inLine = following.filter(
    (row) =>
      row.state === "waiting" ||
      (row.state === "deploying" && !isRestoring(row))
  );
  const late = inLine.find(({ arrival }) => arrival?.kind === "late");
  const windowsAt = following.flatMap(({ windowOpensAt }) =>
    windowOpensAt === null ? [] : [windowOpensAt.getTime()]
  );
  return {
    status: rollout.status,
    releaseId: rollout.releaseId,
    startedAt: started.startedAt,
    startedBy: started.startedBy,
    done: count("up_to_date"),
    following: following.length,
    restoring: following.filter((row) => isRestoring(row)).length,
    deploying: count("deploying"),
    waiting: count("waiting"),
    failed: count("failed"),
    windows: count("window"),
    nextWindowAt:
      windowsAt.length === 0 ? null : new Date(Math.min(...windowsAt)),
    setAside: count("set_aside"),
    inLine: inLine.length,
    // Every one in line, or no time: one without a time is never left out.
    allDone:
      rollout.status === "halted"
        ? { kind: "unknown", why: "halted" }
        : lastOf(inLine.map(({ arrival }) => arrival ?? unplanned)),
    late:
      late === undefined || late.arrival?.kind !== "late"
        ? null
        : { name: late.name, since: late.arrival.since },
  };
};

/**
 * `channel` of `read` as its status screen shows it: its clients' rows in
 * the rollout's order, named by `names`, and its current rollout counted
 * from them, started as `started` says. Pure.
 */
export const channelView = (
  read: FleetRead,
  channel: Channel,
  names: ReadonlyMap<string, string>,
  started: { startedAt: Date; startedBy: string } | null
): {
  rows: ClientProgress[];
  rollout: RolloutProgress | null;
  halted: boolean;
} => {
  const clientsOf = read.byChannel.get(channel) ?? [];
  const rollout = read.current.get(channel) ?? null;
  const queue =
    rollout?.status === "running"
      ? queueOf(rollout, clientsOf, new Set(), read.fleet.now)
      : [];
  const halted = rollout?.status === "halted";
  const places = placesOf(queue);
  const rows = clientsOf.map((client) =>
    rowOf(client, {
      read,
      name: names.get(client.id) ?? client.id,
      places,
      halted,
    })
  );
  rows.sort(
    (a, b) =>
      stateOrder[a.state] - stateOrder[b.state] ||
      (a.place ?? 0) - (b.place ?? 0) ||
      a.name.localeCompare(b.name)
  );
  return {
    rows,
    rollout:
      rollout === null || started === null
        ? null
        : rolloutOf(started, rollout, rows),
    halted,
  };
};

/** One channel's progress, from the fleet's read. */
const progressOf = (
  read: Awaited<ReturnType<typeof fleetOf>>,
  channel: Channel,
  {
    names,
    history,
    imported,
    notes,
  }: {
    names: ReadonlyMap<string, string>;
    history: readonly Promotion[];
    imported: readonly string[];
    notes: ReadonlyMap<string, string>;
  }
): ChannelProgress => {
  const { releases } = read.fleet;
  const row = read.rows.get(channel) ?? null;
  const { rows, rollout, halted } = channelView(read, channel, names, row);
  const following = rows.filter(
    ({ pinnedReleaseId }) => pinnedReleaseId === null
  );
  const had = (releaseId: string) =>
    history.some(
      (promotion) =>
        promotion.channel === channel && promotion.releaseId === releaseId
    );
  return {
    channel,
    releaseId: releases[channel],
    notes: notes.get(releases[channel] ?? "") ?? "",
    total: rows.length,
    following: following.length,
    upToDate: following.filter(({ state }) => state === "up_to_date").length,
    halted,
    clients: rows,
    promotable: promotableReleases(
      channel,
      releases[channel],
      history,
      imported
    ).map((releaseId) => ({ releaseId, back: had(releaseId) })),
    rollout,
    readAt: read.fleet.now,
  };
};

/** How many changes of a channel's release the Platform page lists: the latest. */
export const historyShown = 20;

/** Every channel's progress at `now`, Edge first, and the latest changes of a channel's release. */
export const channelsProgress = async (
  env: Env,
  now = new Date()
): Promise<{ channels: ChannelProgress[]; history: PromotionEvent[] }> => {
  const db = adminDatabase(env.DB);
  const read = await fleetOf(env, db, now);
  // A release whose bundle is gone can't be deployed, so isn't offered.
  const deployable = await listDeployableReleases(db);
  const imported = deployable.map(({ id }) => id);
  const named = await db
    .select({ id: clients.id, name: clients.name })
    .from(clients)
    .where(eq(clients.status, "active"));
  const page = {
    names: new Map(named.map(({ id, name }) => [id, name])),
    history: await channelsOfReleases(db, imported),
    imported,
    notes: new Map(deployable.map(({ id, notes }) => [id, notes])),
  };
  const channels = channelIds.map((channel) => progressOf(read, channel, page));
  return {
    channels,
    history: await promotionHistory(db, { limit: historyShown }),
  };
};

/**
 * Where client `clientId` stands on `channel` at `now`; null when it isn't
 * among its active clients. Only its own row: the fleet is read for when
 * it can expect its release, never the page's releases, names or history.
 */
export const clientProgressOf = async (
  env: Env,
  channel: Channel,
  clientId: string,
  now: Date
): Promise<ClientProgress | null> => {
  const read = await fleetOf(env, adminDatabase(env.DB), now);
  return (
    channelView(read, channel, new Map(), null).rows.find(
      ({ id }) => id === clientId
    ) ?? null
  );
};

/**
 * How long moving `channel` to `releaseId` at `now` would take, as the
 * confirmation dialog says it: the fleet's plan run forward with a new
 * rollout of it on that channel, beside the other channels' rollouts.
 */
export const moveEstimate = async (
  env: Env,
  channel: Channel,
  releaseId: string,
  now = new Date()
): Promise<MoveEstimate> => {
  const read = await fleetOf(env, adminDatabase(env.DB), now);
  const releases: ChannelReleases = {
    ...read.fleet.releases,
    [channel]: releaseId,
  };
  const moved: Fleet = {
    ...read.fleet,
    releases,
    rollouts: [
      ...read.fleet.rollouts.filter((rollout) => rollout.channel !== channel),
      { id: "move-estimate", channel, releaseId, status: "running" },
    ],
  };
  const arrivals = fleetArrivals(moved, read.durations);
  const current = currentOf(moved.rollouts);
  // Whom the time covers, and who waits for a window: as the pass will
  // stand them once moved (`standingOf`), every one of them timed.
  const standings = (read.byChannel.get(channel) ?? [])
    .filter(({ pinnedReleaseId }) => pinnedReleaseId === null)
    .map((organization) => ({
      id: organization.id,
      standing: standingOf(organization, releases, current, now),
    }));
  const inTurn = standings.filter(
    ({ standing }) => standing === "waiting" || standing === "deploying"
  );
  return {
    all:
      inTurn.length === 0
        ? null
        : lastOf(inTurn.map(({ id }) => arrivals.get(id) ?? unplanned)),
    windows: standings.filter(({ standing }) => standing === "window").length,
    readAt: now,
  };
};
