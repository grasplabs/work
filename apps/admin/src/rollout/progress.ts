/**
 * Each channel as the Platform pages show it, derived live from the desired
 * state and each client's last deploy (src/rollout/desired.ts): its
 * release, its rollout (running, halted or done, who started it, how its
 * organizations stand, and how long a deploy usually takes), each client's
 * state and place in line, and the moves it may make; and what a move of
 * a channel would leave out (`moveEstimate`). Where each client stands is
 * the pass's own classification (`standingOf`, src/rollout/plan.ts), so
 * a row never says what the pass won't do. No time is promised: the only
 * time said is how long deploys usually take (src/rollout/deploy-length.ts).
 * Its clients come in the rollout's order: deploying, then waiting by
 * their place in line, then the rest.
 */
import "@tanstack/react-start/server-only";
import { channelIds } from "@grasp-os/shared/deployer/channel-ids";
import type { Channel } from "@grasp-os/shared/deployer/channel-ids";
import { operationErrorWords } from "@grasp-os/shared/deployer/stop-words";
import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";

import { adminDatabase } from "../db/act.ts";
import type { AdminDatabase } from "../db/act.ts";
import { clientDeploys, clientRuns, clients, rollouts } from "../db/schema.ts";
import { listDeployableReleases } from "../releases/queries.ts";
import { channelsOfReleases, promotionHistory } from "./channels.ts";
import type { PromotionEvent } from "./channels.ts";
import { deployLengthOf, measuredDeploys } from "./deploy-length.ts";
import type { DeployLength } from "./deploy-length.ts";
import { promotableReleases, stateOf } from "./desired.ts";
import type { ChannelReleases, ClientState, Promotion } from "./desired.ts";
import { runSteps } from "./org-rollout.ts";
import type { RunStep } from "./org-rollout.ts";
import { isPlatformFault, queueOf, rolloutLimits, standingOf } from "./plan.ts";
import type { Organization, Rollout, Standing } from "./plan.ts";
import { clientRowOf, eachPage } from "./scheduler.ts";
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
   * Where it stands (`standingOf`); `pinned` for a client on a release of
   * its own, `window` for one that waits for its maintenance window to
   * open, `set_aside` for one its rollout passed over after platform
   * faults.
   */
  state: ClientState | "pinned" | "window" | "set_aside";
  /** Its place in its rollout's line, from 1, while it waits its turn; else null. */
  place: number | null;
  /** Whether it waits for its halted rollout to resume: nothing starts it until then. */
  held: boolean;
  /** The step its deploy is at (`runSteps`, src/rollout/org-rollout.ts), while it deploys; else null. */
  step: DeployStep | null;
  /** When its deploy started, while it deploys; else null. */
  since: Date | null;
  /**
   * How long a deploy usually takes, when its deploy has run past when one
   * is late (and isn't putting the release before back); else null.
   */
  late: DeployLength | null;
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
   * release failed: a platform fault (a 429), or that deploy wasn't this
   * rollout's. It waits, not failed. Null otherwise.
   */
  retrying: "platform_fault" | "outside_rollout" | null;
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
  /** How long a deploy usually takes; null with too few measured. */
  usual: DeployLength | null;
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
  /** When this was read: what its times are said against (today's or another day's). */
  readAt: Date;
}

/** What the rows are classified against: the channels' releases and rollouts, the runs' steps, how long deploys take, and the time. */
export interface StatusRead {
  releases: ChannelReleases;
  current: ReadonlyMap<Channel, Rollout>;
  steps: ReadonlyMap<string, DeployStep>;
  length: DeployLength | null;
  now: Date;
}

/** An organization as the rows read it: the pass's facts, and when its run out started. */
export interface StatusOrganization extends Organization {
  run: { startedAt: Date } | null;
}

/** Where a client stands, as the page says it, from where it stands for the pass. */
const shownOf = (
  client: StatusOrganization,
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
  client: StatusOrganization,
  releases: ChannelReleases,
  standing: Standing
): ClientProgress["retrying"] => {
  if (
    (standing !== "waiting" && standing !== "window" && standing !== "held") ||
    stateOf(client, releases) !== "failed"
  ) {
    return null;
  }
  return isPlatformFault(client.deploy?.error ?? null)
    ? "platform_fault"
    : "outside_rollout";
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
  const row =
    rows.find(({ status }) => status === "running" || status === "halted") ??
    rows[0];
  return row === undefined || row.status === "superseded"
    ? null
    : { ...row, status: row.status };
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

/** How long a deploy usually takes, from the recent done ones. */
const lengthOf = async (db: AdminDatabase): Promise<DeployLength | null> => {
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
  return deployLengthOf(
    recent.flatMap(({ startedAt, endedAt }) =>
      endedAt === null ? [] : [endedAt.getTime() - startedAt.getTime()]
    )
  );
};

/**
 * Why a client failed or was set aside, in plain words; null otherwise.
 * Set aside, it also says how often it failed and what staff do next.
 */
const reasonOf = (
  shown: ClientProgress["state"],
  error: string | null
): string | null => {
  if (error === null || (shown !== "failed" && shown !== "set_aside")) {
    return null;
  }
  const words = operationErrorWords(error);
  return shown === "set_aside"
    ? `its deploy failed ${rolloutLimits.platformFaultsToSetAside} times in a row. ${words} Press Retry on its Setup to try it again.`
    : words;
};

/** How long a deploy usually takes, when a deploy at `step` since `since` has run past when one is late; else null. */
const lateOf = (
  step: DeployStep | null,
  since: Date | null,
  { length, now }: StatusRead
): DeployLength | null =>
  // One putting the release before back says so: never late.
  step !== "restore" &&
  since !== null &&
  length?.lateAfter !== null &&
  length !== null &&
  now.getTime() - since.getTime() > length.lateAfter
    ? length
    : null;

/** Where one client stands and its place in line: all from `standingOf`. */
const rowOf = (
  client: StatusOrganization,
  read: StatusRead,
  { name, place }: { name: string; place: number | null }
): ClientProgress => {
  const { releases, now } = read;
  const standing = standingOf(client, releases, read.current, now);
  const shown = shownOf(client, standing);
  const deploying = shown === "deploying";
  const step = deploying ? (read.steps.get(client.id) ?? null) : null;
  const since = deploying ? (client.run?.startedAt ?? null) : null;
  const error = client.deploy?.error ?? null;
  return {
    id: client.id,
    name,
    state: shown,
    place,
    held:
      standing === "held" &&
      read.current.get(client.channel)?.status === "halted",
    step,
    since,
    late: lateOf(step, since, read),
    reason: reasonOf(shown, error),
    windowOpensAt:
      standing === "window" && client.window !== null
        ? (nextWindowOpening(client.window, now) ?? null)
        : null,
    running: client.running,
    pinnedReleaseId: client.pinnedReleaseId,
    error: shown === "failed" ? error : null,
    retrying: retryOf(client, releases, standing),
  };
};

/** Whether `row` is deploying and its run puts the release before back. */
const isRestoring = ({ state, step }: ClientProgress): boolean =>
  state === "deploying" && step === "restore";

/** A channel's rollout as its lines show it, counted from its rows: each organization once, as its row stands. */
const rolloutOf = (
  started: { startedAt: Date; startedBy: string },
  rollout: Rollout,
  rows: readonly ClientProgress[],
  usual: DeployLength | null
): RolloutProgress => {
  const following = rows.filter(
    ({ pinnedReleaseId }) => pinnedReleaseId === null
  );
  const count = (state: ClientProgress["state"]) =>
    following.filter((each) => each.state === state).length;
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
    usual,
  };
};

/** No place in line sorts after every place. */
const noPlace = Number.MAX_SAFE_INTEGER;

/**
 * `organizations` of `channel` as its status screen shows them, read
 * against `read`: their rows in the rollout's order, named by `names`, and
 * its current rollout counted from them, started as `started` says. Pure.
 */
export const channelView = (
  read: StatusRead,
  channel: Channel,
  organizations: readonly StatusOrganization[],
  {
    names,
    started,
  }: {
    names: ReadonlyMap<string, string>;
    started: { startedAt: Date; startedBy: string } | null;
  }
): { rows: ClientProgress[]; rollout: RolloutProgress | null } => {
  const rollout = read.current.get(channel) ?? null;
  const queue =
    rollout?.status === "running"
      ? queueOf(rollout, organizations, new Set(), read.now)
      : [];
  const places = new Map(queue.map(({ id }, index) => [id, index + 1]));
  const rows = organizations.map((client) =>
    rowOf(client, read, {
      name: names.get(client.id) ?? client.id,
      place: places.get(client.id) ?? null,
    })
  );
  rows.sort(
    (a, b) =>
      stateOrder[a.state] - stateOrder[b.state] ||
      (a.place ?? noPlace) - (b.place ?? noPlace) ||
      a.name.localeCompare(b.name)
  );
  return {
    rows,
    rollout:
      rollout === null || started === null
        ? null
        : rolloutOf(started, rollout, rows, read.length),
  };
};

type RolloutRow = NonNullable<Awaited<ReturnType<typeof currentRollout>>>;

/** Each channel's current rollout, by channel, as the pass keeps them. */
export const currentRollouts = async (
  db: AdminDatabase,
  releases: ChannelReleases
): Promise<Map<Channel, RolloutRow>> => {
  const current = new Map<Channel, RolloutRow>();
  for (const channel of channelIds) {
    // oxlint-disable-next-line no-await-in-loop -- three channels
    const row = await currentRollout(db, channel, releases[channel]);
    if (row !== null) {
      current.set(channel, row);
    }
  }
  return current;
};

/** How many changes of a channel's release the Platform page lists: the latest. */
export const historyShown = 20;

/** One channel's progress, its organizations and rollout read. */
const progressOf = (
  read: StatusRead,
  channel: Channel,
  organizations: readonly StatusOrganization[],
  {
    started,
    names,
    history,
    imported,
    notes,
  }: {
    started: RolloutRow | null;
    names: ReadonlyMap<string, string>;
    history: readonly Promotion[];
    imported: readonly string[];
    notes: ReadonlyMap<string, string>;
  }
): ChannelProgress => {
  const { releases } = read;
  const { rows, rollout } = channelView(read, channel, organizations, {
    names,
    started,
  });
  const following = rows.filter(
    ({ pinnedReleaseId }) => pinnedReleaseId === null
  );
  return {
    channel,
    releaseId: releases[channel],
    notes: notes.get(releases[channel] ?? "") ?? "",
    total: rows.length,
    following: following.length,
    upToDate: following.filter(({ state }) => state === "up_to_date").length,
    halted: rollout?.status === "halted",
    clients: rows,
    promotable: promotableReleases(
      channel,
      releases[channel],
      history,
      imported
    ).map((releaseId) => ({
      releaseId,
      back: history.some(
        (promotion) =>
          promotion.channel === channel && promotion.releaseId === releaseId
      ),
    })),
    rollout,
    readAt: read.now,
  };
};

/** Every channel's progress at `now`, Edge first, and the latest changes of a channel's release. */
export const channelsProgress = async (
  env: Env,
  now = new Date()
): Promise<{ channels: ChannelProgress[]; history: PromotionEvent[] }> => {
  const db = adminDatabase(env.DB);
  const releases = await channelReleases(db);
  const desired = await desiredShared(env);
  const byChannel = new Map<Channel, StatusOrganization[]>();
  for (const channel of channelIds) {
    const read: StatusOrganization[] = [];
    // oxlint-disable-next-line no-await-in-loop -- three channels
    await eachPage(db, channel, desired, (page) => {
      read.push(...page);
      return "next";
    });
    byChannel.set(channel, read);
  }
  const started = await currentRollouts(db, releases);
  const read: StatusRead = {
    releases,
    current: started,
    steps: await stepsOf(
      db,
      [...byChannel.values()]
        .flat()
        .flatMap(({ id, deploy }) =>
          deploy?.status === "deploying" ? [id] : []
        )
    ),
    length: await lengthOf(db),
    now,
  };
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
  return {
    channels: channelIds.map((channel) =>
      progressOf(read, channel, byChannel.get(channel) ?? [], {
        ...page,
        started: started.get(channel) ?? null,
      })
    ),
    history: await promotionHistory(db, { limit: historyShown }),
  };
};

/**
 * Where client `clientId` stands at `now`; null when it isn't an active
 * placed client. Its own row only: its facts, its channel's rollout, and
 * its run's step; no place in line, which would take its whole channel.
 */
export const clientProgressOf = async (
  env: Env,
  clientId: string,
  now: Date
): Promise<ClientProgress | null> => {
  const db = adminDatabase(env.DB);
  const client = await clientRowOf(db, clientId, await desiredShared(env));
  if (client === null) {
    return null;
  }
  const releases = await channelReleases(db);
  const rollout = await currentRollout(
    db,
    client.channel,
    releases[client.channel]
  );
  return rowOf(
    client,
    {
      releases,
      current: new Map(rollout === null ? [] : [[client.channel, rollout]]),
      steps: await stepsOf(
        db,
        client.deploy?.status === "deploying" ? [clientId] : []
      ),
      length: await lengthOf(db),
      now,
    },
    { name: clientId, place: null }
  );
};

/**
 * What a move of a channel would leave out, as its confirmation says it:
 * how many wait for their window, how many the new rollout passes over
 * (set aside, or failed and waiting for staff), and how long a deploy
 * usually takes.
 */
export interface MoveEstimate {
  windows: number;
  setAside: number;
  failed: number;
  usual: DeployLength | null;
}

/**
 * What moving `channel` to `releaseId` at `now` would leave out: its
 * following organizations classified as the pass will stand them once a
 * new rollout of it runs (`standingOf`).
 */
export const moveEstimate = async (
  env: Env,
  channel: Channel,
  releaseId: string,
  now = new Date()
): Promise<MoveEstimate> => {
  const db = adminDatabase(env.DB);
  const releases: ChannelReleases = {
    ...(await channelReleases(db)),
    [channel]: releaseId,
  };
  const current = new Map<Channel, Rollout>([
    [channel, { id: "move-estimate", channel, releaseId, status: "running" }],
  ]);
  const counted = { window: 0, set_aside: 0, failed: 0 };
  await eachPage(db, channel, await desiredShared(env), (page) => {
    for (const organization of page) {
      if (organization.pinnedReleaseId === null) {
        const standing = standingOf(organization, releases, current, now);
        if (
          standing === "window" ||
          standing === "set_aside" ||
          standing === "failed"
        ) {
          counted[standing] += 1;
        }
      }
    }
    return "next";
  });
  return {
    windows: counted.window,
    setAside: counted.set_aside,
    failed: counted.failed,
    usual: await lengthOf(db),
  };
};
