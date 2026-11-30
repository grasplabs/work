/**
 * Each channel as the Platform pages show it, derived live from the desired
 * state and each client's last deploy (src/rollout/desired.ts): its
 * release, whether its rollout halted, how many of its clients run it,
 * each client's state, and the moves it may make.
 */
import "@tanstack/react-start/server-only";
import { eq } from "drizzle-orm";

import { adminDatabase } from "../db/act.ts";
import type { AdminDatabase } from "../db/act.ts";
import { clients, rollouts } from "../db/schema.ts";
import { listDeployableReleases } from "../releases/queries.ts";
import { channelIds } from "./channel-ids.ts";
import type { Channel } from "./channel-ids.ts";
import { channelsOfReleases, promotionHistory } from "./channels.ts";
import type { PromotionEvent } from "./channels.ts";
import { promotableReleases, stateOf, targetOf } from "./desired.ts";
import type { ClientState, Promotion, SharedByWorker } from "./desired.ts";
import { isAdmissible } from "./plan.ts";
import { eachPage } from "./scheduler.ts";
import { desiredShared } from "./shared-secrets.ts";
import { channelReleases } from "./targets.ts";
import { nextWindowOpening } from "./windows.ts";

/** One client of a channel, as its progress shows it. */
export interface ClientProgress {
  id: string;
  name: string;
  /**
   * Where it stands; `pinned` for a client on a release of its own,
   * `window` for one that waits for its maintenance window to open.
   */
  state: ClientState | "pinned" | "window";
  /** When its maintenance window next opens, while it waits for it; else null. */
  windowOpensAt: Date | null;
  /** The release its Workers run; null when they don't run one. */
  running: string | null;
  /** The release it's pinned to; null when it follows the channel. */
  pinnedReleaseId: string | null;
  /** Why its last deploy failed, as a code; null unless it did. */
  error: string | null;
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
}

/** Where a client stands, as the page says it. */
const shownState = (
  state: ClientState,
  pinnedReleaseId: string | null,
  outsideWindow: boolean
): ClientProgress["state"] => {
  if (pinnedReleaseId !== null && state === "up_to_date") {
    return "pinned";
  }
  return outsideWindow ? "window" : state;
};

/** One channel's progress, its clients read a page at a time. */
const progressOf = async (
  db: AdminDatabase,
  channel: Channel,
  {
    releases,
    desired,
    names,
    history,
    imported,
    notes,
    halted,
    now,
  }: {
    releases: Awaited<ReturnType<typeof channelReleases>>;
    desired: SharedByWorker | null;
    names: ReadonlyMap<string, string>;
    history: readonly Promotion[];
    imported: readonly string[];
    notes: ReadonlyMap<string, string>;
    halted: ReadonlySet<Channel>;
    now: Date;
  }
): Promise<ChannelProgress> => {
  const rows: ClientProgress[] = [];
  await eachPage(db, channel, desired, (page) => {
    for (const row of page) {
      const state = stateOf(row, releases);
      const outside =
        state === "waiting" &&
        row.window !== null &&
        !isAdmissible(row, targetOf(row, releases), now);
      rows.push({
        id: row.id,
        name: names.get(row.id) ?? row.id,
        state: shownState(state, row.pinnedReleaseId, outside),
        windowOpensAt:
          outside && row.window !== null
            ? (nextWindowOpening(row.window, now) ?? null)
            : null,
        running: row.running,
        pinnedReleaseId: row.pinnedReleaseId,
        error: state === "failed" ? (row.deploy?.error ?? null) : null,
      });
    }
    return "next";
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
    halted: halted.has(channel),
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
  const releases = await channelReleases(db);
  const desired = await desiredShared(env);
  // A release whose bundle is gone can't be deployed, so isn't offered.
  const deployable = await listDeployableReleases(db);
  const imported = deployable.map(({ id }) => id);
  const haltedRows = await db
    .select({ channel: rollouts.channel })
    .from(rollouts)
    .where(eq(rollouts.status, "halted"));
  const named = await db
    .select({ id: clients.id, name: clients.name })
    .from(clients)
    .where(eq(clients.status, "active"));
  const context = {
    releases,
    desired,
    names: new Map(named.map(({ id, name }) => [id, name])),
    history: await channelsOfReleases(db, imported),
    notes: new Map(deployable.map(({ id, notes }) => [id, notes])),
    imported,
    halted: new Set(haltedRows.map(({ channel }) => channel)),
    now,
  };
  const channels = await Promise.all(
    channelIds.map(async (channel) => await progressOf(db, channel, context))
  );
  return {
    channels,
    history: await promotionHistory(db, { limit: historyShown }),
  };
};
