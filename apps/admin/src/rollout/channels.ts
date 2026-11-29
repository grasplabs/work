/**
 * Release channels: Edge, Beta and Stable. Each points at one release, and
 * every client follows one (Stable unless staff move it), unless it's
 * pinned to a release of its own. These actions only change that desired
 * state, each audited; the rollout pass deploys it
 * (src/rollout/scheduler.ts).
 *
 * Each move of a channel starts its rollout of the release (`rollouts`)
 * in the batch that moves it, and supersedes the one it had: the move's
 * actor is the rollout's approver (`started_by`), one approval per
 * channel and release.
 * - A new release goes to Edge by itself, in the batch the admin imports
 *   it in, on every stage alike (`toEdge`).
 * - Staff promote a release from Edge to Beta, and from Beta to Stable
 *   (`promoteRelease`), not while its rollout on the channel before is
 *   halted; rolling a channel back is setting it to a release it had
 *   before (src/rollout/desired.ts).
 * - A move of Stable, a promotion or a rollback, takes two people
 *   (`approvedChannels`): promoting asks (a `pending` rollout, alerted),
 *   and Stable moves only once another staff member approves it
 *   (`approvePromotion`, its `approved_by`), every check run again then.
 *   Anyone may decline it, its asker too, which withdraws it
 *   (`declinePromotion`); one nobody acts on lapses after
 *   `requestLapseMs` (`tendRequests`, from the rollout pass, which also tells its alert again). One waits
 *   a channel at a time. With one staff member, Stable doesn't move.
 * - Resume sets a halted rollout going again, its failed organizations
 *   tried again (`resumeRollout`); Retry tries one client's failed deploy
 *   again, pinned or not, from its Setup (`retryClient`).
 * - Pin, unpin and move change one client's fields (`pinClient`,
 *   `setClientChannel`).
 *
 * A channel's history is its `channel.promote` events in the audit log.
 */
import "@tanstack/react-start/server-only";
import { canMove } from "@grasp-os/shared/release-apply";
import { releaseIdSchema } from "@grasp-os/shared/release-id";
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { SQL, SQLWrapper } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { z } from "zod";

import type { Staff } from "../access.ts";
import { alert } from "../alerts/alert.ts";
import { actIfChanged, adminDatabase, auditIfChanged } from "../db/act.ts";
import type { Actor, AdminDatabase } from "../db/act.ts";
import {
  auditEvents,
  channels,
  clientDeploys,
  clients,
  releases,
  rollouts,
} from "../db/schema.ts";
import { importedManifest } from "../deploy/release.ts";
import { approvedChannels, channelIds } from "./channel-ids.ts";
import type { Channel } from "./channel-ids.ts";
import { previousChannel, promotionRefusal } from "./desired.ts";
import type { Promotion } from "./desired.ts";
import { RolloutError } from "./errors.ts";
import { liveRolloutStatuses } from "./plan.ts";
import { channelReleases } from "./targets.ts";

/** The audit action every change of a channel's release is recorded as. */
const promoteAction = "channel.promote";

const promotionDetailSchema = z.object({ channel: z.enum(channelIds) });

/** A change of a channel's release, as the audit log has it. */
export interface PromotionEvent extends Promotion {
  /** The release it pointed at before; null for its first. */
  from: string | null;
  /** Whether it went back to a release the channel had before. */
  back: boolean;
  /**
   * Who: a staff member's email, or `system` for Edge's new releases.
   * For Stable, who approved it.
   */
  actor: string;
  /** Who asked for it, for a move of Stable; null for the others. */
  requestedBy: string | null;
  at: Date;
}

const eventDetailSchema = promotionDetailSchema.extend({
  from: z.string().nullable().default(null),
  back: z.boolean().default(false),
  requestedBy: z.string().nullable().default(null),
});

/**
 * Whether an event names one of `releaseIds`, as SQL: the ids bound as one
 * JSON parameter, so any number of them fit D1's 100 parameters.
 */
const targetIn = (releaseIds: readonly string[]): SQL =>
  sql`${auditEvents.target} IN (SELECT value FROM json_each(${JSON.stringify(releaseIds)}))`;

/**
 * The changes of a channel's release, newest first, as the audit log
 * recorded it: only those naming `releaseIds` when given, and at most
 * `limit` when given.
 */
export const promotionHistory = async (
  db: AdminDatabase,
  { releaseIds, limit }: { releaseIds?: readonly string[]; limit?: number } = {}
): Promise<PromotionEvent[]> => {
  const query = db
    .select({
      target: auditEvents.target,
      detail: auditEvents.detail,
      actor: auditEvents.actor,
      at: auditEvents.at,
    })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.action, promoteAction),
        releaseIds === undefined ? undefined : targetIn(releaseIds)
      )
    )
    // Changes in one millisecond in the order they were written.
    .orderBy(desc(auditEvents.at), desc(sql`rowid`));
  const rows = await (limit === undefined ? query : query.limit(limit));
  return rows.flatMap(({ target, detail, actor, at }) => {
    const parsed = eventDetailSchema.safeParse(JSON.parse(detail ?? "null"));
    return target === null || !parsed.success
      ? []
      : [{ releaseId: target, ...parsed.data, actor, at }];
  });
};

/**
 * Each channel each of `releaseIds` has been on, once per pair: what its
 * badges and the promotion choices need (`promotionRefusal`), without
 * reading every change ever recorded.
 */
export const channelsOfReleases = async (
  db: AdminDatabase,
  releaseIds: readonly string[]
): Promise<Promotion[]> => {
  const rows = await db
    .selectDistinct({
      releaseId: auditEvents.target,
      channel: sql<unknown>`json_extract(${auditEvents.detail}, '$.channel')`,
    })
    .from(auditEvents)
    .where(and(eq(auditEvents.action, promoteAction), targetIn(releaseIds)));
  return rows.flatMap(({ releaseId, channel }) => {
    const parsed = promotionDetailSchema.shape.channel.safeParse(channel);
    return releaseId === null || !parsed.success
      ? []
      : [{ releaseId, channel: parsed.data }];
  });
};

/**
 * Release `releaseId` refused unless the admin imported it and has its
 * bundle to deploy. The admin keeps every release's bundle for good; only
 * some never promoted past Edge lost theirs before it did, 14 days on,
 * and are marked so (`bundleDeletedAt`), which nothing writes any more.
 */
const assertDeployable = async (
  db: AdminDatabase,
  releaseId: string
): Promise<void> => {
  const release = await db
    .select({ bundleDeletedAt: releases.bundleDeletedAt })
    .from(releases)
    .where(eq(releases.id, releaseId))
    .get();
  if (release === undefined) {
    throw new RolloutError(
      "release_not_imported",
      `Release ${releaseId} isn't imported`
    );
  }
  if (release.bundleDeletedAt !== null) {
    throw new RolloutError(
      "bundle_deleted",
      `Release ${releaseId}'s bundle was deleted`
    );
  }
};

/**
 * Whether release `releaseId`'s rollout on the channel before `channel`
 * is halted, as SQL: what keeps a promotion from going on past it. Only
 * while it is: once that channel moves on, its rollout is superseded, and
 * staff decide.
 */
const previousHalted = (channel: Channel, releaseId: string): SQL => {
  const previous = previousChannel[channel];
  return previous === null
    ? sql`0`
    : sql`EXISTS (SELECT 1 FROM ${rollouts} WHERE ${rollouts.channel} = ${previous} AND ${rollouts.releaseId} = ${releaseId} AND ${rollouts.status} = 'halted')`;
};

/** How long a move of Stable waits for approval before it lapses: a day. */
export const requestLapseMs = 24 * 60 * 60 * 1000;

/** A move of Stable a staff member asked for, as its pending row has it. */
interface MoveRequest {
  rolloutId: string;
  requestedBy: string;
}

/**
 * `channel`'s new rollout of `releaseId` by `actor`, as statements to run
 * before the move they belong to, each only `when` it holds as read then:
 * the channel's live rollout superseded, and the new one started, or,
 * with `request`, that pending rollout started, approved by `actor`.
 */
const startRollout = (
  db: AdminDatabase,
  actor: Actor,
  { channel, releaseId, rolloutId }: Promotion & { rolloutId: string },
  when: SQL,
  now: Date,
  request: MoveRequest | null = null
): [BatchItem<"sqlite">, BatchItem<"sqlite">] => {
  const by = typeof actor === "string" ? actor : actor.email;
  return [
    db
      .update(rollouts)
      .set({ status: "superseded", endedAt: now })
      .where(
        and(
          eq(rollouts.channel, channel),
          inArray(rollouts.status, liveRolloutStatuses),
          when
        )
      ),
    request === null
      ? db
          .insert(rollouts)
          .select(
            sql`SELECT ${rolloutId}, ${channel}, ${releaseId}, 'running', ${by}, ${now.getTime()}, NULL, NULL, NULL, 0, 0, NULL, NULL WHERE ${when}`
          )
      : db
          .update(rollouts)
          .set({ status: "running", approvedBy: by, approvedAt: now })
          .where(and(eq(rollouts.id, request.rolloutId), when)),
  ];
};

/**
 * Points `channel` at `releaseId`, as `actor`, audited with what it
 * pointed at before, and starts its rollout of it, in one batch: only
 * from `from`, as read, so two changes at once land one, and, unless it
 * goes `back`, not while the release's rollout on the channel before is
 * halted. With `request`, `actor` approves that pending rollout: it
 * becomes the one that runs, only while it's still pending for
 * `releaseId` and hasn't lapsed, so two approvals at once land one, and
 * one that meets another request than its approver saw lands none.
 * Returns whether it changed.
 */
const pointChannel = async (
  db: AdminDatabase,
  actor: Actor,
  {
    channel,
    releaseId,
    from,
    back,
  }: Promotion & { from: string | null; back: boolean },
  request: MoveRequest | null = null
): Promise<boolean> => {
  const now = new Date();
  const rolloutId = request?.rolloutId ?? crypto.randomUUID();
  const pointing =
    from === null
      ? sql`NOT EXISTS (SELECT 1 FROM ${channels} WHERE ${channels.id} = ${channel})`
      : sql`EXISTS (SELECT 1 FROM ${channels} WHERE ${channels.id} = ${channel} AND ${channels.releaseId} = ${from})`;
  const going = sql`${pointing} AND NOT ${back ? sql`0` : previousHalted(channel, releaseId)}`;
  // An approval holds only for the request it names, its release, while
  // it waits and hasn't lapsed: checked in the batch that moves the channel.
  const when =
    request === null
      ? going
      : sql`${going} AND EXISTS (SELECT 1 FROM ${rollouts} WHERE ${rollouts.id} = ${rolloutId} AND ${rollouts.releaseId} = ${releaseId} AND ${rollouts.status} = 'pending' AND ${rollouts.startedAt} > ${now.getTime() - requestLapseMs})`;
  const [supersede, start] = startRollout(
    db,
    actor,
    { channel, releaseId, rolloutId },
    when,
    now,
    request
  );
  // An approval moves the channel only if its rollout started right
  // before it (`changes()`): the pending row is no longer pending then.
  const moving = request === null ? when : sql`changes() > 0`;
  const move =
    from === null
      ? db
          .insert(channels)
          .select(
            sql`SELECT ${channel}, ${releaseId}, ${now.getTime()}, NULL WHERE ${moving}`
          )
          .onConflictDoNothing()
      : db
          .update(channels)
          .set({ releaseId, updatedAt: now, stoppedBy: null })
          .where(and(eq(channels.id, channel), moving));
  const results = await db.batch([
    supersede,
    start,
    move,
    auditIfChanged(db, actor, {
      action: promoteAction,
      target: releaseId,
      detail: {
        channel,
        ...(from === null ? {} : { from }),
        back,
        rollout: rolloutId,
        ...(request === null ? {} : { requestedBy: request.requestedBy }),
      },
    }),
  ]);
  return results[3].length > 0;
};

/**
 * A promotion of `releaseId` to `channel` refused while the release's
 * rollout on the channel before is halted (`previous_channel_halted`).
 */
const assertPreviousGoing = async (
  db: AdminDatabase,
  channel: Channel,
  releaseId: string
): Promise<void> => {
  const previous = previousChannel[channel];
  const halted =
    previous === null
      ? undefined
      : await db
          .select({ id: rollouts.id })
          .from(rollouts)
          .where(
            and(
              eq(rollouts.channel, previous),
              eq(rollouts.releaseId, releaseId),
              eq(rollouts.status, "halted")
            )
          )
          .get();
  if (halted !== undefined) {
    throw new RolloutError(
      "previous_channel_halted",
      `${releaseId}'s rollout before ${channel} is halted`
    );
  }
};

/** Promoting a release to a channel, or setting it back, as staff choose it. */
export const promoteSchema = z.object({
  channel: z.enum(channelIds),
  releaseId: releaseIdSchema,
});
export type PromoteInput = z.infer<typeof promoteSchema>;

/**
 * Whether `channel` may be set to `releaseId` now, and how: refused for
 * any move but a promotion from the channel before it or a rollback to a
 * release it had (`promotion_not_allowed`), for the release it has
 * already (`promotion_not_allowed`), for one that can't read the chats
 * the channel's release stores (`channel_behind_chat_storage`,
 * `canMove`: its clients' deploys would each refuse it), for a release
 * the admin doesn't have or no longer has the bundle of, and for a
 * promotion while the release's rollout on the channel before is halted
 * (`previous_channel_halted`). Answers the release it moves from and
 * whether it goes back.
 */
const checkMove = async (
  db: AdminDatabase,
  channel: Channel,
  releaseId: string
): Promise<{ from: string | null; back: boolean }> => {
  await assertDeployable(db, releaseId);
  const pointing = await channelReleases(db);
  const current = pointing[channel];
  const history = await promotionHistory(db, { releaseIds: [releaseId] });
  const refusal = promotionRefusal(channel, releaseId, current, history);
  if (refusal !== null) {
    throw new RolloutError(
      "promotion_not_allowed",
      `${releaseId} can't go to ${channel}: ${refusal}`
    );
  }
  if (current !== null) {
    const [from, to] = await Promise.all([
      importedManifest(db, current),
      importedManifest(db, releaseId),
    ]);
    // No client's scripts are observed here: each client's deploy holds
    // the release to the Durable Object migrations its own scripts ran.
    if (
      from !== null &&
      to !== null &&
      canMove(from, to, { migrated: {} }) !== null
    ) {
      throw new RolloutError(
        "channel_behind_chat_storage",
        `${releaseId} can't read the chats ${current} stores`
      );
    }
  }
  const back = history.some((event) => event.channel === channel);
  if (!back) {
    await assertPreviousGoing(db, channel, releaseId);
  }
  return { from: current, back };
};

/**
 * A request `rolloutId` refused once it no longer waits: declined,
 * withdrawn or lapsed and taken away (`no_request`), or older than a
 * request lasts while the pass hasn't taken it away yet
 * (`request_lapsed`).
 */
const assertStillWaiting = async (
  db: AdminDatabase,
  rolloutId: string
): Promise<void> => {
  const row = await db
    .select({ startedAt: rollouts.startedAt })
    .from(rollouts)
    .where(and(eq(rollouts.id, rolloutId), eq(rollouts.status, "pending")))
    .get();
  if (row === undefined) {
    throw new RolloutError(
      "no_request",
      `Request ${rolloutId} no longer waits`
    );
  }
  if (row.startedAt.getTime() + requestLapseMs <= Date.now()) {
    throw new RolloutError("request_lapsed", `Request ${rolloutId} lapsed`);
  }
};

/**
 * Moves `channel` as `checkMove` found it may, as `actor`, approving
 * `request` when given; refused when the channel changed as it was set
 * (`channel_changed`), or the release's rollout before halted since, and
 * for an approval, when its request was declined, withdrawn or lapsed
 * meanwhile (`no_request`, `request_lapsed`).
 */
const moveChannel = async (
  db: AdminDatabase,
  actor: Actor,
  { channel, releaseId }: Promotion,
  { from, back }: { from: string | null; back: boolean },
  request: MoveRequest | null = null
): Promise<void> => {
  const changed = await pointChannel(
    db,
    actor,
    { channel, releaseId, from, back },
    request
  );
  if (!changed) {
    if (request !== null) {
      await assertStillWaiting(db, request.rolloutId);
    }
    // Its rollout before halted since it was checked, or the channel moved.
    if (!back) {
      await assertPreviousGoing(db, channel, releaseId);
    }
    throw new RolloutError(
      "channel_changed",
      `${channel} changed as it was promoted`
    );
  }
};

/** Alerts that request `rolloutId` waits for approval: once, however often it's told (`alert`). */
const alertWaiting = async (
  db: AdminDatabase,
  move: Promotion & {
    rolloutId: string;
    requestedBy: string;
    requestedAt: Date;
    back: boolean;
  }
): Promise<void> => {
  await alert(
    db,
    {
      kind: "approval_waiting",
      rolloutId: move.rolloutId,
      channel: move.channel,
      releaseId: move.releaseId,
      requestedBy: move.requestedBy,
      back: move.back,
      lapsesAt: move.requestedAt.getTime() + requestLapseMs,
    },
    move.requestedAt
  );
};

/**
 * Asks for `channel` to move to `releaseId`, as `staff`, audited
 * (`rollout.request`) and alerted (`alertWaiting`): its rollout, pending,
 * in one batch.
 * Refused while another move of it waits (`approval_pending`): the
 * insert checks that in its own statement, so two asks at once land one.
 */
const requestMove = async (
  db: AdminDatabase,
  staff: Staff,
  { channel, releaseId }: Promotion,
  { from, back }: { from: string | null; back: boolean }
): Promise<void> => {
  const now = new Date();
  const rolloutId = crypto.randomUUID();
  const [, recorded] = await db.batch([
    db
      .insert(rollouts)
      .select(
        sql`SELECT ${rolloutId}, ${channel}, ${releaseId}, 'pending', ${staff.email}, ${now.getTime()}, NULL, NULL, NULL, 0, 0, NULL, NULL WHERE NOT EXISTS (SELECT 1 FROM ${rollouts} WHERE ${rollouts.channel} = ${channel} AND ${rollouts.status} = 'pending')`
      ),
    auditIfChanged(db, staff, {
      action: "rollout.request",
      target: rolloutId,
      detail: {
        channel,
        release: releaseId,
        ...(from === null ? {} : { from }),
        back,
      },
    }),
  ]);
  if (recorded.length === 0) {
    throw new RolloutError(
      "approval_pending",
      `A move of ${channel} waits for approval already`
    );
  }
  // Told again by each rollout pass (`tendRequests`), which `alert`
  // records once: a Worker that stops right here never loses it.
  await alertWaiting(db, {
    rolloutId,
    channel,
    releaseId,
    requestedBy: staff.email,
    requestedAt: now,
    back,
  });
};

/**
 * Sets `input.channel` to release `input.releaseId`, as `staff`: a
 * promotion from the channel before it (Edge to Beta, Beta to Stable),
 * or a rollback to a release the channel had before, refused as
 * `checkMove` says, and when the channel changed as it was set
 * (`channel_changed`). Starts the channel's rollout of the release; for
 * Stable, asks for it, which another staff member approves
 * (`approvePromotion`).
 */
export const promoteRelease = async (
  env: Env,
  staff: Staff,
  input: PromoteInput
): Promise<void> => {
  const db = adminDatabase(env.DB);
  const promotion = promoteSchema.parse(input);
  const how = await checkMove(db, promotion.channel, promotion.releaseId);
  await (approvedChannels.has(promotion.channel)
    ? requestMove(db, staff, promotion, how)
    : moveChannel(db, staff, promotion, how));
};

/** A move of a channel that waits for approval, as the Platform page shows it. */
export interface PendingMove {
  rolloutId: string;
  releaseId: string;
  /** Who asked for it. */
  requestedBy: string;
  requestedAt: Date;
  /** When it lapses unless someone approves it. */
  lapsesAt: Date;
}

/** Each channel's move that waits for approval, by channel. */
export const pendingMoves = async (
  db: AdminDatabase
): Promise<Map<Channel, PendingMove>> => {
  const rows = await db
    .select({
      rolloutId: rollouts.id,
      channel: rollouts.channel,
      releaseId: rollouts.releaseId,
      requestedBy: rollouts.startedBy,
      requestedAt: rollouts.startedAt,
    })
    .from(rollouts)
    .where(eq(rollouts.status, "pending"));
  return new Map(
    rows.map(({ channel, ...row }) => [
      channel,
      {
        ...row,
        lapsesAt: new Date(row.requestedAt.getTime() + requestLapseMs),
      },
    ])
  );
};

/**
 * Approving or declining a channel's move that waits: the very request
 * the staff member looked at, by its rollout and its release, so one that
 * changed since (withdrawn, and asked again for another release) is
 * refused, never decided unseen.
 */
export const decideSchema = z.object({
  channel: z.enum(channelIds),
  rolloutId: z.string().min(1),
  releaseId: releaseIdSchema,
});

/**
 * An address's mailbox: lower case, and its local part without a `+tag`,
 * which most mail hosts deliver to the same mailbox.
 */
const mailboxOf = (email: string): string => {
  const lower = email.toLowerCase();
  const at = lower.lastIndexOf("@");
  const local = at === -1 ? lower : lower.slice(0, at);
  const plus = local.indexOf("+");
  return `${plus === -1 ? local : local.slice(0, plus)}${at === -1 ? "" : lower.slice(at)}`;
};

/**
 * Whether addresses `a` and `b`, as Access verified them, are one
 * person's: the same mailbox by `mailboxOf`. Access's `sub` is one per address
 * and account, so it tells no more than the address does; one person
 * with two mailboxes Access admits stays two (the PR's access policy note).
 */
export const isSamePerson = (a: string, b: string): boolean =>
  mailboxOf(a) === mailboxOf(b);

/**
 * The request `input` names, as it waits now: refused when none waits
 * (`no_request`), or another waits than the staff member looked at
 * (`request_changed`).
 */
const waitingAsSeen = async (
  db: AdminDatabase,
  { channel, rolloutId, releaseId }: z.infer<typeof decideSchema>
): Promise<PendingMove> => {
  const pending = await pendingMoves(db);
  const waiting = pending.get(channel);
  if (waiting === undefined) {
    throw new RolloutError("no_request", `No move of ${channel} waits`);
  }
  if (waiting.rolloutId !== rolloutId || waiting.releaseId !== releaseId) {
    throw new RolloutError(
      "request_changed",
      `The move of ${channel} waiting now isn't ${rolloutId} to ${releaseId}`
    );
  }
  return waiting;
};

/**
 * Approves `input.channel`'s move that waits, the one `input` names, as
 * `staff`: the channel moves and its rollout starts, audited
 * (`channel.promote` by `staff`, with who asked), once every check
 * `promoteRelease` ran passes again now. Refused when none waits
 * (`no_request`), when another waits than the one named
 * (`request_changed`), to whoever asked for it (`own_request`: with one
 * staff member, Stable doesn't move), once it lapsed
 * (`request_lapsed`), and as `checkMove` refuses; the move keeps waiting
 * then, but for a lapsed one.
 */
export const approvePromotion = async (
  env: Env,
  staff: Staff,
  input: z.infer<typeof decideSchema>
): Promise<void> => {
  const db = adminDatabase(env.DB);
  const decision = decideSchema.parse(input);
  const { channel } = decision;
  const waiting = await waitingAsSeen(db, decision);
  if (isSamePerson(staff.email, waiting.requestedBy)) {
    throw new RolloutError(
      "own_request",
      `${staff.email} asked for this move of ${channel}`
    );
  }
  if (waiting.lapsesAt.getTime() <= Date.now()) {
    throw new RolloutError(
      "request_lapsed",
      `The move of ${channel} to ${waiting.releaseId} lapsed`
    );
  }
  const promotion = { channel, releaseId: waiting.releaseId };
  const how = await checkMove(db, channel, waiting.releaseId);
  await moveChannel(db, staff, promotion, how, waiting);
};

/**
 * Takes away the pending rollout `rolloutId`, as `actor`, audited
 * (`action`, with who asked), in one batch: whether it was still
 * pending.
 */
const dropRequest = async (
  db: AdminDatabase,
  actor: Actor,
  action: "rollout.decline" | "rollout.lapse",
  { rolloutId, channel, releaseId, requestedBy }: PendingMove & Promotion
): Promise<boolean> => {
  const still = and(
    eq(rollouts.id, rolloutId),
    eq(rollouts.releaseId, releaseId),
    eq(rollouts.status, "pending")
  );
  const [recorded] = await db.batch([
    // Before the delete, which it would otherwise see gone.
    db
      .insert(auditEvents)
      .select(
        sql`SELECT ${crypto.randomUUID()}, ${Date.now()}, ${typeof actor === "string" ? actor : actor.email}, ${action}, NULL, ${rolloutId}, json_object('channel', ${channel}, 'release', ${releaseId}, 'requestedBy', ${requestedBy}) WHERE EXISTS (SELECT 1 FROM ${rollouts} WHERE ${still})`
      )
      .returning({ id: auditEvents.id }),
    db.delete(rollouts).where(still),
  ]);
  return recorded.length > 0;
};

/**
 * Declines `input.channel`'s move that waits, the one `input` names, as
 * `staff`, audited (`rollout.decline`, with who asked): the channel stays
 * where it is. Whoever asked may too, which withdraws it. Refused when
 * none waits (`no_request`), or another than the one named
 * (`request_changed`).
 */
export const declinePromotion = async (
  env: Env,
  staff: Staff,
  input: z.infer<typeof decideSchema>
): Promise<void> => {
  const db = adminDatabase(env.DB);
  const decision = decideSchema.parse(input);
  const { channel } = decision;
  const waiting = await waitingAsSeen(db, decision);
  if (
    !(await dropRequest(db, staff, "rollout.decline", { ...waiting, channel }))
  ) {
    throw new RolloutError("no_request", `No move of ${channel} waits`);
  }
};

/**
 * Each move that waits, at `now`: one that waited `requestLapseMs` and
 * nobody approved lapses, as the admin itself, audited (`rollout.lapse`,
 * with who asked), its channel staying where it is; one still waiting is
 * alerted again, which `alert` records once, so an alert its request's
 * Worker stopped before recording is never lost. From the rollout pass,
 * each minute.
 */
export const tendRequests = async (
  db: AdminDatabase,
  now: Date
): Promise<void> => {
  const waiting = await db
    .select({
      rolloutId: rollouts.id,
      channel: rollouts.channel,
      releaseId: rollouts.releaseId,
      requestedBy: rollouts.startedBy,
      requestedAt: rollouts.startedAt,
    })
    .from(rollouts)
    .where(eq(rollouts.status, "pending"));
  const history = await channelsOfReleases(
    db,
    waiting.map(({ releaseId }) => releaseId)
  );
  for (const row of waiting) {
    const lapsesAt = new Date(row.requestedAt.getTime() + requestLapseMs);
    // oxlint-disable-next-line no-await-in-loop -- one a channel at most
    await (lapsesAt.getTime() <= now.getTime()
      ? dropRequest(db, "system", "rollout.lapse", { ...row, lapsesAt })
      : alertWaiting(db, {
          ...row,
          back: history.some(
            ({ channel, releaseId }) =>
              channel === row.channel && releaseId === row.releaseId
          ),
        }));
  }
};

/**
 * Release id `id`'s place in `compareReleaseIds`' order, as SQL text that
 * sorts so: every local build (`dev-`, by its text) before every
 * published `YY.MM.N`, those by year, month and N, N padded to its nine
 * digits (@grasp-os/shared/release-id).
 */
const releaseOrderSql = (id: SQLWrapper | string): SQL =>
  sql`CASE WHEN ${id} LIKE 'dev-%' THEN '0' || ${id} ELSE '1' || substr(${id}, 1, 6) || printf('%09d', CAST(substr(${id}, 7) AS INTEGER)) END`;

/**
 * Takes Edge to release `releaseId`, as the admin itself, audited, and
 * starts Edge's rollout of it (by `system`): only when it's newer than
 * Edge's release, or Edge has none. As statements, for the batch that
 * saves the release (src/releases/import.ts), so a saved release never
 * misses Edge. A release imported late stays where it is, and so does an
 * Edge staff set back, until a newer release comes.
 */
export const toEdge = (
  db: AdminDatabase,
  releaseId: string
): [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]] => {
  const now = new Date();
  const rolloutId = crypto.randomUUID();
  const edge = sql`${channels.id} = 'edge'`;
  const older = sql`NOT EXISTS (SELECT 1 FROM ${channels} WHERE ${edge} AND ${releaseOrderSql(channels.releaseId)} >= ${releaseOrderSql(releaseId)})`;
  // The event and the rollout first, while Edge still has the release it had.
  const event = db
    .insert(auditEvents)
    .select(
      sql`SELECT ${crypto.randomUUID()}, ${now.getTime()}, 'system', ${promoteAction}, NULL, ${releaseId}, json_object('channel', 'edge', 'from', (SELECT ${channels.releaseId} FROM ${channels} WHERE ${edge}), 'back', json('false'), 'rollout', ${rolloutId}) WHERE ${older}`
    );
  const move = db
    .insert(channels)
    .values({ id: "edge", releaseId, updatedAt: now })
    .onConflictDoUpdate({
      target: channels.id,
      set: { releaseId, updatedAt: now, stoppedBy: null },
      setWhere: sql`${releaseOrderSql(channels.releaseId)} < ${releaseOrderSql(releaseId)}`,
    });
  return [
    event,
    ...startRollout(
      db,
      "system",
      { channel: "edge", releaseId, rolloutId },
      older,
      now
    ),
    move,
  ];
};

/** Resuming a channel's halted rollout. */
export const resumeSchema = z.object({ channel: z.enum(channelIds) });

/**
 * Sets `input.channel`'s halted rollout going again, as `staff`, audited
 * (`rollout.resume`, with how many failed organizations it cleared), in
 * one batch: its failed deploys cleared, so the pass deploys those
 * clients again in their turn, and its failures counted from 0 again.
 * Refused while the channel's rollout isn't halted (`not_halted`).
 */
export const resumeRollout = async (
  env: Env,
  staff: Staff,
  input: z.infer<typeof resumeSchema>
): Promise<void> => {
  const db = adminDatabase(env.DB);
  const { channel } = resumeSchema.parse(input);
  const halted = await db
    .select({ id: rollouts.id, releaseId: rollouts.releaseId })
    .from(rollouts)
    .where(and(eq(rollouts.channel, channel), eq(rollouts.status, "halted")))
    .get();
  if (halted === undefined) {
    throw new RolloutError("not_halted", `${channel}'s rollout isn't halted`);
  }
  const now = new Date();
  const still = sql`EXISTS (SELECT 1 FROM ${rollouts} WHERE ${rollouts.id} = ${halted.id} AND ${rollouts.status} = 'halted')`;
  const [, recorded] = await db.batch([
    db
      .delete(clientDeploys)
      .where(
        and(
          eq(clientDeploys.rolloutId, halted.id),
          eq(clientDeploys.status, "failed"),
          still
        )
      ),
    // Right after the delete, so it counts what that cleared.
    db
      .insert(auditEvents)
      .select(
        sql`SELECT ${crypto.randomUUID()}, ${now.getTime()}, ${staff.email}, 'rollout.resume', NULL, ${halted.id}, json_object('channel', ${channel}, 'release', ${halted.releaseId}, 'cleared', changes()) WHERE ${still}`
      )
      .returning({ id: auditEvents.id }),
    db
      .update(channels)
      .set({ stoppedBy: null })
      .where(and(eq(channels.id, channel), still)),
    db
      .update(rollouts)
      .set({ status: "running", resumedAt: now, failed: 0 })
      .where(and(eq(rollouts.id, halted.id), eq(rollouts.status, "halted"))),
  ]);
  if (recorded.length === 0) {
    throw new RolloutError("not_halted", `${channel}'s rollout isn't halted`);
  }
};

/** Retrying one client's failed deploy. */
export const retryClientSchema = z.object({ clientId: z.string().min(1) });

/**
 * Clears client `input.clientId`'s failed deploy, as `staff`, audited
 * (`client.retry`): the rollout pass then deploys it again in its turn,
 * pinned or not. Nothing when its last deploy didn't fail. Only a halt
 * stops a channel's rollout, and resuming it clears its own failures:
 * this is how any other failure is tried again.
 */
export const retryClient = async (
  env: Env,
  staff: Staff,
  input: z.infer<typeof retryClientSchema>
): Promise<void> => {
  const db = adminDatabase(env.DB);
  const { clientId } = retryClientSchema.parse(input);
  await actIfChanged(
    db,
    staff,
    db
      .delete(clientDeploys)
      .where(
        and(
          eq(clientDeploys.clientId, clientId),
          eq(clientDeploys.status, "failed")
        )
      ),
    { action: "client.retry", clientId }
  );
};

/** Client `clientId` refused unless the admin has it. */
const assertClient = async (
  db: AdminDatabase,
  clientId: string
): Promise<void> => {
  const client = await db
    .select({ id: clients.id })
    .from(clients)
    .where(eq(clients.id, clientId))
    .get();
  if (client === undefined) {
    throw new RolloutError("unknown_client", `No client ${clientId}`);
  }
};

/** Moving a client to a channel. */
export const channelSchema = z.object({
  clientId: z.string().min(1),
  channel: z.enum(channelIds),
});
export type ChannelInput = z.infer<typeof channelSchema>;

/**
 * Moves client `input.clientId` to `input.channel`, as `staff`, audited:
 * the rollout pass then takes it to the channel's release, unless it's
 * pinned. Nothing when it follows that channel already.
 */
export const setClientChannel = async (
  env: Env,
  staff: Staff,
  input: ChannelInput
): Promise<void> => {
  const db = adminDatabase(env.DB);
  const { clientId, channel } = channelSchema.parse(input);
  await assertClient(db, clientId);
  await actIfChanged(
    db,
    staff,
    db
      .update(clients)
      .set({ channel, updatedAt: new Date() })
      .where(and(eq(clients.id, clientId), ne(clients.channel, channel))),
    { action: "client.channel", clientId, detail: { channel } }
  );
};

/** Pinning a client: to a release, or to none (unpinned). */
export const pinSchema = z.object({
  clientId: z.string().min(1),
  releaseId: releaseIdSchema.nullable(),
});
export type PinInput = z.infer<typeof pinSchema>;

/**
 * Pins client `input.clientId` to release `input.releaseId`, as `staff`,
 * or unpins it (`null`), audited: the rollout pass then takes it to the
 * pinned release, or once unpinned to its channel's. Nothing when it
 * changes nothing.
 */
export const pinClient = async (
  env: Env,
  staff: Staff,
  input: PinInput
): Promise<void> => {
  const db = adminDatabase(env.DB);
  const { clientId, releaseId } = pinSchema.parse(input);
  await assertClient(db, clientId);
  if (releaseId !== null) {
    await assertDeployable(db, releaseId);
  }
  const pinned = clients.pinnedReleaseId;
  await actIfChanged(
    db,
    staff,
    db
      .update(clients)
      .set({ pinnedReleaseId: releaseId, updatedAt: new Date() })
      .where(
        and(
          eq(clients.id, clientId),
          releaseId === null
            ? isNotNull(pinned)
            : or(isNull(pinned), ne(pinned, releaseId))
        )
      ),
    releaseId === null
      ? { action: "client.unpin", clientId }
      : { action: "client.pin", clientId, target: releaseId }
  );
};
