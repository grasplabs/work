/**
 * What a change to Stable does, as the confirmation dialog shows it
 * before anyone makes it (src/admin/change-dialog.tsx): to whom, what it
 * gives them compared with what they run now, and the facts that should
 * make staff stop, only those the admin has. Read when the dialog opens;
 * a move of a channel is then made only from the release it showed
 * (`promoteSchema.fromReleaseId`).
 */
import "@tanstack/react-start/server-only";
import type { Change } from "@grasp-os/shared/deployer/change";
import type { Channel } from "@grasp-os/shared/deployer/channel-ids";
import { commitsSince } from "@grasp-os/shared/release";
import { compareReleaseIds } from "@grasp-os/shared/release-id";
import { and, count, desc, eq, isNull } from "drizzle-orm";

import type { AdminDatabase } from "../db/act.ts";
import { auditEvents, clients, rollouts } from "../db/schema.ts";
import { importedManifest } from "../deploy/release.ts";
import type { ManifestStore } from "../deploy/release.ts";
import type { ReleaseChanges } from "../releases/queries.ts";
import { channelsOfReleases } from "./channels.ts";
import { RolloutError } from "./errors.ts";
import type { MoveEstimate } from "./progress.ts";
import { channelReleases, runningSql } from "./targets.ts";

/** How recently a release reached Beta for staff to be told before it goes to Stable. */
export const freshOnBetaMs = 24 * 60 * 60 * 1000;

/** A fact that should make staff stop before a change to Stable. */
export type Caution =
  /** It goes to an older release than the one it moves from. */
  | { kind: "goes_back" }
  /** The release never reached Beta: no organization there ran it first. */
  | { kind: "not_on_beta" }
  /** The release reached Beta only `since` then. */
  | { kind: "fresh_on_beta"; since: Date }
  /** Its rollout on Beta had `failed` organizations fail, `halted` or not. */
  | { kind: "beta_failures"; failed: number; halted: boolean };

/** A change, as the confirmation dialog shows it. */
export interface ChangePreview {
  change: Change;
  /** The channel moved, or the one the organization follows now. */
  channel: Channel;
  /** The organization's name, when it's about one. */
  organization: string | null;
  /** The release that organization is pinned to now; null for none, or no organization. */
  pinnedReleaseId: string | null;
  /**
   * What runs now: the channel's release, which a move is made only from,
   * or the release the organization runs, as best known (null when unknown).
   */
  fromReleaseId: string | null;
  /** How many organizations it gives another release. */
  reach: number;
  /** The release they get; null when it gives them none (a channel with none yet). */
  releaseId: string | null;
  /** What it changes for them (`changesOfMove`); null when it gives them no release. */
  changes: ReleaseChanges | null;
  cautions: Caution[];
  /**
   * For a move of a channel: whom it leaves out for now (waiting for
   * their window, set aside, failed) and how long a deploy usually takes
   * (src/rollout/progress.ts, `moveEstimate`); null otherwise.
   */
  estimate: MoveEstimate | null;
}

/**
 * What moving from release `from` to release `to` changes, by where each
 * one's commit is in the other's list: the changes `to` adds, when
 * `from`'s commit is among `to`'s; those of `from` it takes away, when
 * `to`'s commit is among `from`'s (a release older than the one it moves
 * from); and `unknown` when neither lists the other's (too far apart, or
 * built before releases listed changes).
 */
const changesOfMove = async (
  db: AdminDatabase,
  store: ManifestStore,
  { to, from }: { to: string; from: string | null }
): Promise<ReleaseChanges> => {
  const [target, current] = await Promise.all([
    importedManifest(db, store, to),
    from === null ? null : importedManifest(db, store, from),
  ]);
  const targetCommits = target?.commits ?? [];
  if (current === null) {
    return {
      direction: "adds",
      since: from,
      commits: targetCommits,
      complete: false,
    };
  }
  const adds = commitsSince({ commits: targetCommits }, current.commit);
  if (adds.complete) {
    return { direction: "adds", since: from, ...adds };
  }
  const takes = commitsSince(current, target?.commit ?? "");
  return takes.complete
    ? { direction: "removes", since: to, ...takes }
    : { direction: "unknown", since: from, commits: [], complete: false };
};

/** The facts about `releaseId` on Beta that should make staff stop, at `now`. */
const betaCautions = async (
  db: AdminDatabase,
  releaseId: string,
  now: Date
): Promise<Caution[]> => {
  const reached = await db
    .select({ at: auditEvents.at, detail: auditEvents.detail })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.action, "channel.promote"),
        eq(auditEvents.target, releaseId)
      )
    )
    .orderBy(desc(auditEvents.at));
  const onBeta = reached.find(({ detail }) =>
    (detail ?? "").includes('"channel":"beta"')
  );
  if (onBeta === undefined) {
    return [{ kind: "not_on_beta" }];
  }
  const rollout = await db
    .select({ failed: rollouts.failed, status: rollouts.status })
    .from(rollouts)
    .where(and(eq(rollouts.channel, "beta"), eq(rollouts.releaseId, releaseId)))
    .orderBy(desc(rollouts.startedAt))
    .get();
  return [
    ...(now.getTime() - onBeta.at.getTime() < freshOnBetaMs
      ? [{ kind: "fresh_on_beta" as const, since: onBeta.at }]
      : []),
    ...(rollout !== undefined &&
    (rollout.failed > 0 || rollout.status === "halted")
      ? [
          {
            kind: "beta_failures" as const,
            failed: rollout.failed,
            halted: rollout.status === "halted",
          },
        ]
      : []),
  ];
};

/** How many active, unpinned organizations follow `channel`. */
const followingOf = async (
  db: AdminDatabase,
  channel: Channel
): Promise<number> => {
  const [row] = await db
    .select({ following: count() })
    .from(clients)
    .where(
      and(
        eq(clients.status, "active"),
        eq(clients.channel, channel),
        isNull(clients.pinnedReleaseId)
      )
    );
  return row?.following ?? 0;
};

/**
 * The release organization `clientId` runs now, when its Workers agree on
 * one; null otherwise (`runningSql`, as a change made from it checks).
 */
const runningOf = async (
  db: AdminDatabase,
  clientId: string
): Promise<string | null> => {
  const row = await db
    .select({ running: runningSql })
    .from(clients)
    .where(eq(clients.id, clientId))
    .get();
  return row?.running ?? null;
};

/** Who `change` reaches and what it gives them, before the release's facts are read. */
const reachOf = async (
  db: AdminDatabase,
  change: Change
): Promise<
  Pick<
    ChangePreview,
    | "channel"
    | "organization"
    | "pinnedReleaseId"
    | "fromReleaseId"
    | "reach"
    | "releaseId"
  > & { toStable: boolean }
> => {
  const pointing = await channelReleases(db);
  if (change.action === "channel.promote") {
    const history = await channelsOfReleases(db, [change.releaseId]);
    return {
      channel: change.channel,
      organization: null,
      pinnedReleaseId: null,
      fromReleaseId: pointing[change.channel],
      reach: await followingOf(db, change.channel),
      releaseId: change.releaseId,
      // A release Stable never had; one it goes back to passed Beta once.
      toStable:
        change.channel === "stable" &&
        !history.some(
          ({ channel, releaseId }) =>
            channel === "stable" && releaseId === change.releaseId
        ),
    };
  }
  const client = await db
    .select({
      name: clients.name,
      channel: clients.channel,
      pinnedReleaseId: clients.pinnedReleaseId,
    })
    .from(clients)
    .where(eq(clients.id, change.clientId))
    .get();
  if (client === undefined) {
    throw new RolloutError("unknown_client", `No client ${change.clientId}`);
  }
  const base = {
    channel: client.channel,
    organization: client.name,
    pinnedReleaseId: client.pinnedReleaseId,
    fromReleaseId: await runningOf(db, change.clientId),
    reach: 1,
  };
  if (change.action === "client.pin") {
    return {
      ...base,
      releaseId: change.releaseId ?? pointing[client.channel],
      toStable: client.channel === "stable" && change.releaseId !== null,
    };
  }
  // A pinned organization stays on its pin on the new channel.
  return {
    ...base,
    releaseId: client.pinnedReleaseId ?? pointing[change.channel],
    toStable: change.channel === "stable" && client.pinnedReleaseId === null,
  };
};

/**
 * What `change` does, read at `now`: whom it reaches, what it gives them
 * compared with what they run now, and what should make staff stop: a
 * release older than what runs now, and, for a release going to Stable,
 * one that never reached Beta, reached it only lately, or failed there.
 * Refused for an organization the admin doesn't have (`unknown_client`).
 */
export const previewChange = async (
  db: AdminDatabase,
  store: ManifestStore,
  change: Change,
  now = new Date()
): Promise<ChangePreview> => {
  const { toStable, ...reached } = await reachOf(db, change);
  const { releaseId, fromReleaseId } = reached;
  const changes =
    releaseId === null
      ? null
      : await changesOfMove(db, store, { to: releaseId, from: fromReleaseId });
  return {
    change,
    ...reached,
    changes,
    estimate: null,
    cautions: [
      // By the release ids, never by the commit lists they describe.
      ...(releaseId !== null &&
      fromReleaseId !== null &&
      compareReleaseIds(releaseId, fromReleaseId) < 0
        ? [{ kind: "goes_back" as const }]
        : []),
      ...(toStable && releaseId !== null
        ? await betaCautions(db, releaseId, now)
        : []),
    ],
  };
};
