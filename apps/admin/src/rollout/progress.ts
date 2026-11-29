/**
 * Each channel as the Platform pages show it, derived live from the desired
 * state and each client's last deploy (src/rollout/desired.ts): its
 * release, whether its rollout halted, how many of its clients run it,
 * each client's state, the moves it may make, and a move of it that waits
 * for approval.
 */
import "@tanstack/react-start/server-only";
import { eq } from "drizzle-orm";

import type { Staff } from "../access.ts";
import { adminDatabase } from "../db/act.ts";
import type { AdminDatabase } from "../db/act.ts";
import { clients, rollouts } from "../db/schema.ts";
import { listDeployableReleases } from "../releases/queries.ts";
import { channelIds } from "./channel-ids.ts";
import type { Channel } from "./channel-ids.ts";
import {
  channelsOfReleases,
  pendingMoves,
  promotionHistory,
} from "./channels.ts";
import type { PendingMove, PromotionEvent } from "./channels.ts";
import { promotableReleases, stateOf } from "./desired.ts";
import type { ClientState, Promotion, SharedByWorker } from "./desired.ts";
import { eachPage } from "./scheduler.ts";
import { desiredShared } from "./shared-secrets.ts";
import { channelReleases } from "./targets.ts";

/** One client of a channel, as its progress shows it. */
export interface ClientProgress {
  id: string;
  name: string;
  /** Where it stands; `pinned` for a client on a release of its own. */
  state: ClientState | "pinned";
  /** The release its Workers run; null when they don't run one. */
  running: string | null;
  /** The release it's pinned to; null when it follows the channel. */
  pinnedReleaseId: string | null;
  /** Why its last deploy failed, as a code; null unless it did. */
  error: string | null;
}

/** A move of a channel that waits for approval, as the staff member reading it sees it. */
export interface MoveRequest extends PendingMove {
  /** That release's note, as CI wrote it. Empty without one. */
  notes: string;
  /** Whether it sets the channel back to a release it had. */
  back: boolean;
  /** Whether the staff member reading it asked for it: they can't approve it. */
  yours: boolean;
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
  /** Its move that waits for a second staff member's approval; null for none. */
  request: MoveRequest | null;
}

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
    pending,
    reader,
  }: {
    releases: Awaited<ReturnType<typeof channelReleases>>;
    desired: SharedByWorker | null;
    names: ReadonlyMap<string, string>;
    history: readonly Promotion[];
    imported: readonly string[];
    notes: ReadonlyMap<string, string>;
    halted: ReadonlySet<Channel>;
    pending: ReadonlyMap<Channel, PendingMove>;
    reader: Staff;
  }
): Promise<ChannelProgress> => {
  const rows: ClientProgress[] = [];
  await eachPage(db, channel, desired, (page) => {
    for (const row of page) {
      const state = stateOf(row, releases);
      rows.push({
        id: row.id,
        name: names.get(row.id) ?? row.id,
        state:
          row.pinnedReleaseId !== null && state === "up_to_date"
            ? "pinned"
            : state,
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
  const had = (releaseId: string) =>
    history.some(
      (promotion) =>
        promotion.channel === channel && promotion.releaseId === releaseId
    );
  const waiting = pending.get(channel);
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
    ).map((releaseId) => ({ releaseId, back: had(releaseId) })),
    request:
      waiting === undefined
        ? null
        : {
            ...waiting,
            notes: notes.get(waiting.releaseId) ?? "",
            back: had(waiting.releaseId),
            yours:
              waiting.requestedBy.toLowerCase() === reader.email.toLowerCase(),
          },
  };
};

/** How many changes of a channel's release the Platform page lists: the latest. */
export const historyShown = 20;

/**
 * Every channel's progress, Edge first, as `reader` sees it, and the
 * latest changes of a channel's release.
 */
export const channelsProgress = async (
  env: Env,
  reader: Staff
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
    pending: await pendingMoves(db),
    reader,
  };
  const channels = await Promise.all(
    channelIds.map(async (channel) => await progressOf(db, channel, context))
  );
  return {
    channels,
    history: await promotionHistory(db, { limit: historyShown }),
  };
};
