/**
 * The two-person rule: a change that alters what organizations on Stable
 * run takes two staff members, one who asks and another who approves.
 * One person's account, or a stolen one, can't make it alone. What it
 * covers (`gatedAction`, from src/rollout/channels.ts):
 * - moving the Stable channel to another release, forward or back;
 * - pinning an organization that follows Stable to a release, or
 *   unpinning it;
 * - moving an organization onto Stable, or off it to Beta or Edge.
 * Edge and Beta, and organizations that follow them, move at once.
 *
 * A request (`approval_requests`) is exactly what was asked, and never
 * changes: approving it does exactly that, every check run again then,
 * in a batch that holds only while that very request still waits and
 * hasn't lapsed, so an approver never decides a request they didn't see.
 * Anyone may decline it, its asker too, which withdraws it. One waits a
 * subject (Stable, or one organization) at a time. One nobody decided
 * lapses after `requestLapseMs` (`tendRequests`, each rollout pass, which
 * also tells its alert again). With one staff member, nothing on Stable
 * changes: there is no bypass.
 *
 * Asking, deciding and lapsing are each one audit event naming both
 * people: `approval.request`, the action's own event by its approver
 * (`channel.promote`, `client.pin`, `client.unpin`, `client.channel`,
 * with `requestedBy`), `approval.decline`, `approval.lapse`.
 */
import "@tanstack/react-start/server-only";
import { eq, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { z } from "zod";

import type { Staff } from "../access.ts";
import { alert } from "../alerts/alert.ts";
import { adminDatabase, auditIfChanged } from "../db/act.ts";
import type { Actor, AdminDatabase } from "../db/act.ts";
import { approvalRequests, auditEvents } from "../db/schema.ts";
import type { Channel } from "./channel-ids.ts";
import { RolloutError } from "./errors.ts";

/** How long a request waits for approval before it lapses: a day. */
export const requestLapseMs = 24 * 60 * 60 * 1000;

/** What a request asks for: exactly what is done once it's approved. */
export type Asked =
  | {
      action: "channel.promote";
      channel: Channel;
      releaseId: string;
      /** The release the channel had when asked; null for none yet. */
      fromReleaseId: string | null;
    }
  | {
      action: "client.pin";
      clientId: string;
      /** The channel it followed when asked. */
      channel: Channel;
      /** The release to pin it to; null to unpin it. */
      releaseId: string | null;
      /** The release it was pinned to when asked; null for none. */
      fromReleaseId: string | null;
    }
  | {
      action: "client.channel";
      clientId: string;
      /** The channel it followed when asked. */
      channel: Channel;
      toChannel: Channel;
    };

/** A request that waits, as the admin keeps it. */
export interface ApprovalRequest {
  id: string;
  asked: Asked;
  requestedBy: string;
  requestedAt: Date;
  /** When it lapses unless someone approves it. */
  lapsesAt: Date;
}

/** Where `asked` belongs: one request waits a subject. */
export const subjectOf = (asked: Asked): string =>
  asked.action === "channel.promote"
    ? `channel:${asked.channel}`
    : `client:${asked.clientId}`;

type Row = typeof approvalRequests.$inferSelect;

/** Row `row` as the request it is; null for one of no shape this code writes. */
const requestOf = (row: Row): ApprovalRequest | null => {
  const base = {
    id: row.id,
    requestedBy: row.requestedBy,
    requestedAt: row.requestedAt,
    lapsesAt: new Date(row.requestedAt.getTime() + requestLapseMs),
  };
  if (row.action === "channel.promote" && row.releaseId !== null) {
    return {
      ...base,
      asked: {
        action: row.action,
        channel: row.channel,
        releaseId: row.releaseId,
        fromReleaseId: row.fromReleaseId,
      },
    };
  }
  if (row.action === "client.pin" && row.clientId !== null) {
    return {
      ...base,
      asked: {
        action: row.action,
        clientId: row.clientId,
        channel: row.channel,
        releaseId: row.releaseId,
        fromReleaseId: row.fromReleaseId,
      },
    };
  }
  if (
    row.action === "client.channel" &&
    row.clientId !== null &&
    row.toChannel !== null
  ) {
    return {
      ...base,
      asked: {
        action: row.action,
        clientId: row.clientId,
        channel: row.channel,
        toChannel: row.toChannel,
      },
    };
  }
  return null;
};

/** Every request that waits, the oldest first. */
export const waitingRequests = async (
  db: AdminDatabase
): Promise<ApprovalRequest[]> => {
  const rows = await db
    .select()
    .from(approvalRequests)
    .orderBy(approvalRequests.requestedAt);
  return rows.flatMap((row) => {
    const request = requestOf(row);
    return request === null ? [] : [request];
  });
};

/** Alerts that `request` waits for approval: once, however often it's told (`alert`). */
const alertWaiting = async (
  db: AdminDatabase,
  request: ApprovalRequest
): Promise<void> => {
  await alert(
    db,
    {
      kind: "approval_waiting",
      requestId: request.id,
      asked: request.asked,
      requestedBy: request.requestedBy,
      lapsesAt: request.lapsesAt.getTime(),
    },
    request.requestedAt
  );
};

/** What `asked` is, as an audit event's detail: identifiers only. */
export const detailOf = (asked: Asked): Record<string, string | boolean> => {
  if (asked.action === "channel.promote") {
    return {
      what: asked.action,
      channel: asked.channel,
      release: asked.releaseId,
      ...(asked.fromReleaseId === null ? {} : { from: asked.fromReleaseId }),
    };
  }
  if (asked.action === "client.pin") {
    return {
      what: asked.action,
      channel: asked.channel,
      ...(asked.releaseId === null
        ? { unpin: true }
        : { release: asked.releaseId }),
    };
  }
  return {
    what: asked.action,
    channel: asked.channel,
    to: asked.toChannel,
  };
};

/**
 * Asks for `asked`, as `staff`, audited (`approval.request`) and alerted:
 * the request, in one batch. Refused while another request of its
 * subject waits (`approval_pending`): the insert checks that in its own
 * statement, and the subject's unique index holds it too.
 */
export const askApproval = async (
  db: AdminDatabase,
  staff: Staff,
  asked: Asked
): Promise<void> => {
  const now = new Date();
  const id = crypto.randomUUID();
  const subject = subjectOf(asked);
  const values = {
    clientId: asked.action === "channel.promote" ? null : asked.clientId,
    releaseId: asked.action === "client.channel" ? null : asked.releaseId,
    fromReleaseId:
      asked.action === "client.channel" ? null : asked.fromReleaseId,
    toChannel: asked.action === "client.channel" ? asked.toChannel : null,
  };
  const [, recorded] = await db.batch([
    db
      .insert(approvalRequests)
      .select(
        sql`SELECT ${id}, ${subject}, ${asked.action}, ${asked.channel}, ${values.clientId}, ${values.releaseId}, ${values.fromReleaseId}, ${values.toChannel}, ${staff.email}, ${now.getTime()} WHERE NOT EXISTS (SELECT 1 FROM ${approvalRequests} WHERE ${approvalRequests.subject} = ${subject})`
      ),
    auditIfChanged(db, staff, {
      action: "approval.request",
      ...(values.clientId === null ? {} : { clientId: values.clientId }),
      target: id,
      detail: detailOf(asked),
    }),
  ]);
  if (recorded.length === 0) {
    throw new RolloutError(
      "approval_pending",
      `A request for ${subject} waits for approval already`
    );
  }
  // Told again by each rollout pass (`tendRequests`), which `alert`
  // records once: a Worker that stops right here never loses it.
  await alertWaiting(db, {
    id,
    asked,
    requestedBy: staff.email,
    requestedAt: now,
    lapsesAt: new Date(now.getTime() + requestLapseMs),
  });
};

/**
 * Deciding a request: the very one the staff member looked at, by its
 * id, and its subject, to tell them when another waits now instead.
 */
export const decideSchema = z.object({
  requestId: z.string().min(1),
  subject: z.string().min(1),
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
 * person's: the same mailbox by `mailboxOf`. Access's `sub` is one per
 * address and account, so it tells no more than the address does; one
 * person with two mailboxes Access admits stays two (the access policy
 * must give each person one identity).
 */
export const isSamePerson = (a: string, b: string): boolean =>
  mailboxOf(a) === mailboxOf(b);

/**
 * Request `requestId` as it waits now, to be decided by `staff`: refused
 * when it no longer waits (`no_request`), or another of its subject does
 * (`request_changed`: withdrawn, and asked again since).
 */
export const requestToDecide = async (
  db: AdminDatabase,
  { requestId, subject }: z.infer<typeof decideSchema>
): Promise<ApprovalRequest> => {
  const row = await db
    .select()
    .from(approvalRequests)
    .where(eq(approvalRequests.id, requestId))
    .get();
  const request = row === undefined ? null : requestOf(row);
  if (request === null) {
    const another = await db
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(eq(approvalRequests.subject, subject))
      .get();
    throw new RolloutError(
      another === undefined ? "no_request" : "request_changed",
      `Request ${requestId} no longer waits`
    );
  }
  return request;
};

/**
 * Whether request `requestId` still waits at `now` and hasn't lapsed, as
 * SQL: what an approval's batch holds on.
 */
export const stillWaiting = (requestId: string, now: Date): SQL =>
  sql`EXISTS (SELECT 1 FROM ${approvalRequests} WHERE ${approvalRequests.id} = ${requestId} AND ${approvalRequests.requestedAt} > ${now.getTime() - requestLapseMs})`;

/** The statement that takes request `requestId` away, once decided. */
export const takeAway = (db: AdminDatabase, requestId: string) =>
  db.delete(approvalRequests).where(eq(approvalRequests.id, requestId));

/**
 * A request `requestId` that an approval's batch didn't land refused as
 * it stands now: taken away (`no_request`), or lapsed while the pass
 * hasn't taken it away (`request_lapsed`). Nothing when it still waits.
 */
export const assertStillWaiting = async (
  db: AdminDatabase,
  requestId: string
): Promise<void> => {
  const row = await db
    .select({ requestedAt: approvalRequests.requestedAt })
    .from(approvalRequests)
    .where(eq(approvalRequests.id, requestId))
    .get();
  if (row === undefined) {
    throw new RolloutError(
      "no_request",
      `Request ${requestId} no longer waits`
    );
  }
  if (row.requestedAt.getTime() + requestLapseMs <= Date.now()) {
    throw new RolloutError("request_lapsed", `Request ${requestId} lapsed`);
  }
};

/**
 * Takes away request `request`, as `actor`, audited (`action`, with who
 * asked), in one batch: whether it still waited.
 */
const dropRequest = async (
  db: AdminDatabase,
  actor: Actor,
  action: "approval.decline" | "approval.lapse",
  request: ApprovalRequest
): Promise<boolean> => {
  const still = eq(approvalRequests.id, request.id);
  const clientId =
    request.asked.action === "channel.promote" ? null : request.asked.clientId;
  const detail = {
    ...detailOf(request.asked),
    requestedBy: request.requestedBy,
  };
  const [recorded] = await db.batch([
    // Before the delete, which it would otherwise see gone.
    db
      .insert(auditEvents)
      .select(
        sql`SELECT ${crypto.randomUUID()}, ${Date.now()}, ${typeof actor === "string" ? actor : actor.email}, ${action}, ${clientId}, ${request.id}, ${JSON.stringify(detail)} WHERE EXISTS (SELECT 1 FROM ${approvalRequests} WHERE ${still})`
      )
      .returning({ id: auditEvents.id }),
    db.delete(approvalRequests).where(still),
  ]);
  return recorded.length > 0;
};

/**
 * Declines request `input.requestId`, as `staff`, audited
 * (`approval.decline`, with who asked): nothing changes. Whoever asked
 * may too, which withdraws it. Refused when it no longer waits
 * (`no_request`).
 */
export const declineRequest = async (
  env: Env,
  staff: Staff,
  input: z.infer<typeof decideSchema>
): Promise<void> => {
  const db = adminDatabase(env.DB);
  const decision = decideSchema.parse(input);
  const request = await requestToDecide(db, decision);
  if (!(await dropRequest(db, staff, "approval.decline", request))) {
    throw new RolloutError(
      "no_request",
      `Request ${decision.requestId} no longer waits`
    );
  }
};

/**
 * Each request that waits, at `now`: one that waited `requestLapseMs`
 * and nobody approved lapses, as the admin itself, audited
 * (`approval.lapse`, with who asked); one still waiting is alerted
 * again, which `alert` records once, so an alert its request's Worker
 * stopped before recording is never lost. From the rollout pass, each
 * minute.
 */
export const tendRequests = async (
  db: AdminDatabase,
  now: Date
): Promise<void> => {
  for (const request of await waitingRequests(db)) {
    // oxlint-disable-next-line no-await-in-loop -- a handful at most
    await (request.lapsesAt.getTime() <= now.getTime()
      ? dropRequest(db, "system", "approval.lapse", request)
      : alertWaiting(db, request));
  }
};
