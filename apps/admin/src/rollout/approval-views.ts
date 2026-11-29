/**
 * Each request for approval as the approve dialog shows it
 * (src/admin/approval.tsx): what it asks, who asked and when, what it
 * does to whom, and the facts that should make an approver stop, only
 * those the admin has. The dialog words them (src/rollout/approval-words.ts).
 */
import "@tanstack/react-start/server-only";
import { compareReleaseIds } from "@grasp-os/shared/release-id";
import { and, count, desc, eq, inArray, isNull, sql } from "drizzle-orm";

import type { Staff } from "../access.ts";
import type { AdminDatabase } from "../db/act.ts";
import {
  auditEvents,
  clients,
  clientWorkers,
  releases,
  rollouts,
} from "../db/schema.ts";
import type { AskedView } from "./approval-words.ts";
import { isSamePerson, subjectOf, waitingRequests } from "./approvals.ts";
import type { ApprovalRequest } from "./approvals.ts";
import { channelsOfReleases } from "./channels.ts";
import type { ChannelReleases } from "./desired.ts";
import { channelReleases } from "./targets.ts";

/** How recently a release reached Beta for its approver to be told. */
export const freshOnBetaMs = 24 * 60 * 60 * 1000;

/** A fact that should make an approver stop. */
export type Caution =
  /** It goes to an older release than the one it moves from. */
  | { kind: "goes_back" }
  /** The release reached Beta only `since` then. */
  | { kind: "fresh_on_beta"; since: Date }
  /** Its rollout on Beta had `failed` organizations fail, `halted` or not. */
  | { kind: "beta_failures"; failed: number; halted: boolean };

/** A request, as the approve dialog shows it. */
export interface ApprovalView {
  id: string;
  /** What it's of: the decision names it, to be told when another waits instead. */
  subject: string;
  asked: AskedView;
  /** The organization's name, when it's about one. */
  organization: string | null;
  requestedBy: string;
  requestedAt: Date;
  lapsesAt: Date;
  /** Whether the staff member reading it asked for it: they can't approve it. */
  yours: boolean;
  /** How many organizations it gives another release. */
  reach: number;
  /** The release they get; null when it unpins one onto a channel with none. */
  releaseId: string | null;
  /** That release's note, as CI wrote it. Empty without one. */
  notes: string;
  cautions: Caution[];
}

/** The release `request` gives its organizations, as the channels point now. */
const releaseOf = (
  { asked }: ApprovalRequest,
  pointing: ChannelReleases
): string | null => {
  if (asked.action === "channel.promote") {
    return asked.releaseId;
  }
  if (asked.action === "client.pin") {
    return asked.releaseId ?? pointing[asked.channel];
  }
  return pointing[asked.toChannel];
};

/** What release the organizations `request` acts on run now, as best known. */
const fromOf = async (
  db: AdminDatabase,
  request: ApprovalRequest
): Promise<string | null> => {
  if (request.asked.action === "channel.promote") {
    return request.asked.fromReleaseId;
  }
  const workers = await db
    .selectDistinct({ releaseId: clientWorkers.releaseId })
    .from(clientWorkers)
    .where(eq(clientWorkers.clientId, request.asked.clientId));
  const [only] = workers;
  return workers.length === 1 ? (only?.releaseId ?? null) : null;
};

/** The facts about `releaseId` on Beta that should make an approver stop, at `now`. */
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
  const rollout = await db
    .select({ failed: rollouts.failed, status: rollouts.status })
    .from(rollouts)
    .where(and(eq(rollouts.channel, "beta"), eq(rollouts.releaseId, releaseId)))
    .orderBy(desc(rollouts.startedAt))
    .get();
  return [
    ...(onBeta !== undefined &&
    now.getTime() - onBeta.at.getTime() < freshOnBetaMs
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

/** How many active, unpinned organizations follow each channel. */
const followingByChannel = async (
  db: AdminDatabase
): Promise<Map<string, number>> => {
  const rows = await db
    .select({ channel: clients.channel, following: count() })
    .from(clients)
    .where(and(eq(clients.status, "active"), isNull(clients.pinnedReleaseId)))
    .groupBy(clients.channel);
  return new Map(rows.map(({ channel, following }) => [channel, following]));
};

/** Every request that waits, as `reader` sees it in the approve dialog, at `now`. */
export const approvalViews = async (
  db: AdminDatabase,
  reader: Staff,
  now = new Date()
): Promise<ApprovalView[]> => {
  const waiting = await waitingRequests(db);
  if (waiting.length === 0) {
    return [];
  }
  const pointing = await channelReleases(db);
  const following = await followingByChannel(db);
  const clientIds = waiting.flatMap(({ asked }) =>
    asked.action === "channel.promote" ? [] : [asked.clientId]
  );
  const names = new Map(
    (clientIds.length === 0
      ? []
      : await db
          .select({ id: clients.id, name: clients.name })
          .from(clients)
          .where(inArray(clients.id, clientIds))
    ).map(({ id, name }) => [id, name])
  );
  const releaseIds = waiting.flatMap((request) => {
    const releaseId = releaseOf(request, pointing);
    return releaseId === null ? [] : [releaseId];
  });
  const notes = new Map(
    (releaseIds.length === 0
      ? []
      : await db
          .select({
            id: releases.id,
            notes: sql<string>`coalesce(json_extract(${releases.manifest}, '$.notes'), '')`,
          })
          .from(releases)
          .where(inArray(releases.id, releaseIds))
    ).map(({ id, notes: note }) => [id, note])
  );
  const history = await channelsOfReleases(db, releaseIds);
  return await Promise.all(
    waiting.map(async (request): Promise<ApprovalView> => {
      const { asked } = request;
      const releaseId = releaseOf(request, pointing);
      const from = await fromOf(db, request);
      const back =
        releaseId !== null &&
        from !== null &&
        compareReleaseIds(releaseId, from) < 0;
      const toStable =
        asked.action === "channel.promote" &&
        releaseId !== null &&
        !history.some(
          (promotion) =>
            promotion.channel === asked.channel &&
            promotion.releaseId === releaseId
        );
      return {
        id: request.id,
        subject: subjectOf(asked),
        asked,
        organization:
          asked.action === "channel.promote"
            ? null
            : (names.get(asked.clientId) ?? asked.clientId),
        requestedBy: request.requestedBy,
        requestedAt: request.requestedAt,
        lapsesAt: request.lapsesAt,
        yours: isSamePerson(request.requestedBy, reader.email),
        reach:
          asked.action === "channel.promote"
            ? (following.get(asked.channel) ?? 0)
            : 1,
        releaseId,
        notes: releaseId === null ? "" : (notes.get(releaseId) ?? ""),
        cautions: [
          ...(back ? [{ kind: "goes_back" as const }] : []),
          ...(toStable && releaseId !== null
            ? await betaCautions(db, releaseId, now)
            : []),
        ],
      };
    })
  );
};
