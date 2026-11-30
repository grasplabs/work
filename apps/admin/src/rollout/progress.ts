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
import type { Arrival, Durations, Fleet } from "./arrival.ts";
import { channelIds } from "./channel-ids.ts";
import type { Channel } from "./channel-ids.ts";
import { channelsOfReleases, promotionHistory } from "./channels.ts";
import type { PromotionEvent } from "./channels.ts";
import { promotableReleases, stateOf, targetOf } from "./desired.ts";
import type { ChannelReleases, ClientState, Promotion } from "./desired.ts";
import { runSteps } from "./org-rollout.ts";
import type { RunStep } from "./org-rollout.ts";
import { isAdmissible, isPlatformFault, isSetAside, queueOf } from "./plan.ts";
import type { Rollout } from "./plan.ts";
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
   * Whether its last deploy failed for the platform's fault (a 429), which
   * the pass tries again by itself: it waits, not failed.
   */
  retrying: boolean;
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
  /** Organizations the estimate covers: deploying, or in line. */
  inLine: number;
  /** When those in line will likely all have it; null when none is. */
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

/**
 * Whether `row`'s last deploy failed for the platform's fault, which the
 * pass tries again by itself, as it does (`isWaiting`, src/rollout/plan.ts):
 * it waits, not failed.
 */
const retriesByItself = (state: ClientState, row: ClientRow): boolean =>
  state === "failed" &&
  isPlatformFault(row.deploy?.error ?? null) &&
  !isSetAside(row);

/** Where a client stands, as the page says it. */
const shownState = (
  state: ClientState,
  row: ClientRow,
  outsideWindow: boolean
): ClientProgress["state"] => {
  if (row.pinnedReleaseId !== null && state === "up_to_date") {
    return "pinned";
  }
  if (isSetAside(row)) {
    return "set_aside";
  }
  if (retriesByItself(state, row)) {
    return "waiting";
  }
  return outsideWindow ? "window" : state;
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

/** The whole fleet as one pass reads it at `now`: every channel's clients and rollout, and what the arrivals are measured on. */
const fleetOf = async (env: Env, db: AdminDatabase, now: Date) => {
  const releases = await channelReleases(db);
  const desired = await desiredShared(env);
  const byChannel = new Map<Channel, ClientRow[]>();
  const current = new Map<Channel, Rollout>();
  const rows = new Map<Channel, Awaited<ReturnType<typeof currentRollout>>>();
  for (const channel of channelIds) {
    const read: ClientRow[] = [];
    // oxlint-disable-next-line no-await-in-loop -- three channels
    await eachPage(db, channel, desired, (page) => {
      read.push(...page);
      return "next";
    });
    byChannel.set(channel, read);
    // oxlint-disable-next-line no-await-in-loop -- three channels
    const row = await currentRollout(db, channel, releases[channel]);
    rows.set(channel, row);
    if (row !== null && row.status !== "superseded") {
      current.set(channel, {
        id: row.id,
        channel,
        releaseId: row.releaseId,
        status: row.status,
      });
    }
  }
  const measured = await measuredFacts(db, now);
  const fleet: Fleet = {
    rollouts: [...current.values()],
    organizations: [...byChannel.values()].flat(),
    releases,
    blockedUntil: measured.blockedUntil,
    now,
  };
  return {
    releases,
    byChannel,
    current,
    rows,
    fleet,
    durations: measured.durations,
    arrivals: fleetArrivals(fleet, measured.durations),
    now,
  };
};

type FleetRead = Awaited<ReturnType<typeof fleetOf>>;

/** When `client`'s maintenance window opens, while it waits for it at `read.now`; else null. */
const windowWaitOf = (
  client: ClientRow,
  state: ClientState,
  { releases, now }: FleetRead
): Date | null =>
  state === "waiting" &&
  client.window !== null &&
  !isAdmissible(client, targetOf(client, releases), now)
    ? (nextWindowOpening(client.window, now) ?? null)
    : null;

/** Why a client failed or was set aside, in plain words; null otherwise. */
const reasonOf = (
  shown: ClientProgress["state"],
  error: string | null
): string | null =>
  (shown === "failed" || shown === "set_aside") && error !== null
    ? operationErrorWords(error)
    : null;

/**
 * When the client of `id` can expect its release, as its row says it:
 * while it waits in line or deploys, unknown while its rollout is halted,
 * none while its deploy puts the release before back.
 */
const arrivalOfRow = (
  read: FleetRead,
  id: string,
  {
    shown,
    step,
    halted,
  }: {
    shown: ClientProgress["state"];
    step: DeployStep | null;
    halted: boolean;
  }
): Arrival | null => {
  if (shown !== "waiting" && shown !== "deploying") {
    return null;
  }
  if (halted) {
    return { kind: "unknown", why: "halted" };
  }
  return step === "restore" ? null : (read.arrivals.get(id) ?? null);
};

/** Where one client of a channel stands, its place in line and when it can expect its release. */
const rowOf = (
  client: ClientRow,
  {
    read,
    name,
    places,
    halted,
    steps,
  }: {
    read: FleetRead;
    name: string;
    places: ReadonlyMap<string, number>;
    halted: boolean;
    steps: ReadonlyMap<string, DeployStep>;
  }
): ClientProgress => {
  const state = stateOf(client, read.releases);
  const opensAt = windowWaitOf(client, state, read);
  const shown = shownState(state, client, opensAt !== null);
  const place = places.get(client.id) ?? null;
  const deploying = shown === "deploying";
  const step = deploying ? (steps.get(client.id) ?? null) : null;
  const error = client.deploy?.error ?? null;
  return {
    id: client.id,
    name,
    state: shown,
    windowOpensAt: opensAt,
    place: place === null ? null : place + 1,
    arrival: arrivalOfRow(read, client.id, { shown, step, halted }),
    step,
    since: deploying ? (client.run?.startedAt ?? null) : null,
    reason: reasonOf(shown, error),
    running: client.running,
    pinnedReleaseId: client.pinnedReleaseId,
    error: shown === "failed" ? error : null,
    retrying: retriesByItself(state, client),
  };
};

/** Each of `queue`'s organizations by its place in it, from 0. */
const placesOf = (queue: readonly { id: string }[]): Map<string, number> =>
  new Map(queue.map(({ id }, index) => [id, index]));

/** `channel`'s rollout, its clients' rows read with `names`, in the rollout's order. */
const channelRows = async (
  db: AdminDatabase,
  read: FleetRead,
  channel: Channel,
  names: ReadonlyMap<string, string>
) => {
  const clientsOf = read.byChannel.get(channel) ?? [];
  const rollout = read.current.get(channel) ?? null;
  const queue =
    rollout?.status === "running"
      ? queueOf(rollout, clientsOf, new Set(), read.now)
      : [];
  const halted = rollout?.status === "halted";
  const steps = await stepsOf(
    db,
    clientsOf.flatMap(({ id, deploy }) =>
      deploy?.status === "deploying" ? [id] : []
    )
  );
  const places = placesOf(queue);
  const rows = clientsOf.map((client) =>
    rowOf(client, {
      read,
      name: names.get(client.id) ?? client.id,
      places,
      halted,
      steps,
    })
  );
  rows.sort(
    (a, b) =>
      stateOrder[a.state] - stateOrder[b.state] ||
      (a.place ?? 0) - (b.place ?? 0) ||
      a.name.localeCompare(b.name)
  );
  return { rows, rollout, halted };
};

/** A channel's rollout as its line shows it, from its rows. */
const rolloutOf = (
  row: NonNullable<Awaited<ReturnType<typeof currentRollout>>>,
  rollout: Rollout,
  rows: readonly ClientProgress[]
): RolloutProgress => {
  const following = rows.filter(
    ({ pinnedReleaseId }) => pinnedReleaseId === null
  );
  const count = (state: ClientProgress["state"]) =>
    following.filter((each) => each.state === state).length;
  const inLine = following.filter(
    ({ state }) => state === "deploying" || state === "waiting"
  );
  const late = inLine.find(({ arrival }) => arrival?.kind === "late");
  const windowsAt = following.flatMap(({ windowOpensAt }) =>
    windowOpensAt === null ? [] : [windowOpensAt.getTime()]
  );
  return {
    status: rollout.status,
    releaseId: row.releaseId,
    startedAt: row.startedAt,
    startedBy: row.startedBy,
    done: count("up_to_date"),
    following: following.length,
    deploying: count("deploying"),
    waiting: count("waiting"),
    failed: count("failed"),
    windows: count("window"),
    nextWindowAt:
      windowsAt.length === 0 ? null : new Date(Math.min(...windowsAt)),
    setAside: count("set_aside"),
    inLine: inLine.length,
    allDone:
      rollout.status === "halted"
        ? { kind: "unknown", why: "halted" }
        : lastOf(
            inLine.flatMap(({ arrival }) => (arrival === null ? [] : [arrival]))
          ),
    late:
      late === undefined || late.arrival?.kind !== "late"
        ? null
        : { name: late.name, since: late.arrival.since },
  };
};

/** One channel's progress, from the fleet's read. */
const progressOf = async (
  db: AdminDatabase,
  read: FleetRead,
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
): Promise<ChannelProgress> => {
  const { releases } = read;
  const { rows, rollout, halted } = await channelRows(db, read, channel, names);
  const row = read.rows.get(channel) ?? null;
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
    rollout:
      row === null || rollout === null ? null : rolloutOf(row, rollout, rows),
    readAt: read.now,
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
  const channels = await Promise.all(
    channelIds.map(async (channel) => await progressOf(db, read, channel, page))
  );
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
  const db = adminDatabase(env.DB);
  const read = await fleetOf(env, db, now);
  const client = (read.byChannel.get(channel) ?? []).find(
    ({ id }) => id === clientId
  );
  if (client === undefined) {
    return null;
  }
  const rollout = read.current.get(channel) ?? null;
  const queue =
    rollout?.status === "running"
      ? queueOf(rollout, read.byChannel.get(channel) ?? [], new Set(), now)
      : [];
  return rowOf(client, {
    read,
    name: clientId,
    places: placesOf(queue),
    halted: rollout?.status === "halted",
    steps: await stepsOf(
      db,
      client.deploy?.status === "deploying" ? [clientId] : []
    ),
  });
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
  const db = adminDatabase(env.DB);
  const read = await fleetOf(env, db, now);
  const releases: ChannelReleases = { ...read.releases, [channel]: releaseId };
  const moved: Fleet = {
    ...read.fleet,
    releases,
    rollouts: [
      ...read.fleet.rollouts.filter((rollout) => rollout.channel !== channel),
      { id: "move-estimate", channel, releaseId, status: "running" },
    ],
  };
  const arrivals = fleetArrivals(moved, read.durations);
  const following = (read.byChannel.get(channel) ?? []).filter(
    ({ pinnedReleaseId, running }) =>
      pinnedReleaseId === null && running !== releaseId
  );
  const inTurn = following.filter((organization) =>
    isAdmissible(organization, releaseId, now)
  );
  return {
    all: lastOf(
      inTurn.flatMap(({ id }) => {
        const arrival = arrivals.get(id);
        return arrival === undefined ? [] : [arrival];
      })
    ),
    windows: following.length - inTurn.length,
    readAt: now,
  };
};
