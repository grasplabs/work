import type { AuditEvent } from "@grasp-os/shared/audit";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { drizzle } from "drizzle-orm/d1";

import { drainAuditOutboxes } from "./audit-drains.ts";
import { uuidFromHash } from "./audit-outbox.ts";
import { eventsDropNoticed, eventsStopNoticed } from "./notifications.ts";
import { listenersOf } from "./workflows/connector-events.ts";

// Telling people that connect stopped hearing a source their triggers
// listen to, a mailbox or drive whose provider refused access, or whose
// reads kept failing; or that it began leaving out records of a source
// that don't fit what its connector declares, so their triggers start
// nothing for them. Connect records each once, as it happens
// (`connection.events.refused` or `connection.events.failed`, or the
// poll's `connection.events.read` or `connection.events.dropped` with
// `droppingBegan`, connect's events.ts), and can't reach core; its audit
// events reach core as the clock drains connect's outbox, and that is
// where this tells the owners of the triggers listening there, as core
// lists them for connect (`listenersOf`: the owners of the connector
// triggers listening there). What could go wrong, and what stops it:
//
// - Told twice, or never: a drain cut short hands the same events over
//   again, and each notice's ID comes from the event's and the person's,
//   so it is written once. Written before the events leave the outbox, so
//   a drain that stops first writes it the next time.
// - Told on every poll: connect says a source began leaving records out
//   only on the first poll that does since one kept every record it read
//   (events.ts `keepRead`), so a connector that matches nothing tells
//   once, not once a minute. One whose records fit and don't by turns
//   (someone outside making their own unfit, say) tells a person once
//   while their last such notice of the source is unread.
// - Never told, for joining late: a person who creates a trigger on a
//   source already leaving records out is told as it lands
//   (trigger-resources.ts), with the same notice and guard.
// - Telling someone of a source that isn't theirs: only owners of
//   triggers that listen at that very connection, type and part are told,
//   and on a personal connection only its owner listens. Each is told only
//   while they are a member.
// - An event forged by someone else: only connect's own outbox is read
//   here, and only these actions.
// - A notice that fails holding up the audit log: it is logged, and the
//   events go on into the log (audit-outbox.ts).

/** Connect's actions that say it stopped hearing a source, and why. */
const stopReasons: Readonly<Record<string, "refused" | "failed">> = {
  "connection.events.refused": "refused",
  "connection.events.failed": "failed",
};

/** Connect's actions that say a poll left out records that don't fit. */
const dropActions = new Set([
  "connection.events.read",
  "connection.events.dropped",
]);

/** What connect says of a source, as its audit event says it. */
interface Heard {
  eventId: string;
  at: Date;
  connection: string;
  type: string;
  resource: string | null;
  /** It stopped hearing it, and why; or it began leaving records out. */
  reason: "refused" | "failed" | "dropping";
}

/** What `event` says of a source that tells its listeners, if anything. */
const heardOf = (event: AuditEvent): Heard | undefined => {
  const { type, resource, droppingBegan } = event.detail ?? {};
  let reason: Heard["reason"] | undefined = Object.hasOwn(
    stopReasons,
    event.action
  )
    ? stopReasons[event.action]
    : undefined;
  if (dropActions.has(event.action) && droppingBegan === true) {
    reason = "dropping";
  }
  if (
    reason === undefined ||
    event.source !== "connect" ||
    event.target?.type !== "connection" ||
    typeof type !== "string"
  ) {
    return undefined;
  }
  return {
    eventId: event.id,
    at: new Date(event.at),
    connection: event.target.id,
    type,
    resource: typeof resource === "string" ? resource : null,
    reason,
  };
};

/**
 * Tells the owners of the triggers listening where `events` say connect
 * stopped hearing events, or began leaving them out: one notice each per
 * stop or beginning, however often the events are handed over.
 */
export const noticeSources = async (
  env: Env,
  events: readonly AuditEvent[]
): Promise<void> => {
  const heard = events.flatMap((event) => heardOf(event) ?? []);
  if (heard.length === 0) {
    return;
  }
  const listeners = await listenersOf(env);
  const notices = await Promise.all(
    heard.flatMap((one) =>
      [
        ...new Set(
          listeners
            .filter(
              (listener) =>
                listener.connection === one.connection &&
                listener.type === one.type &&
                listener.resource === one.resource
            )
            .map(({ owner }) => owner)
        ),
      ].map(async (personId) => ({
        ...one,
        personId,
        id: uuidFromHash(await sha256Hex(`${one.eventId}:${personId}`)),
      }))
    )
  );
  const db = drizzle(env.DB);
  const [first, ...rest] = notices.map(({ reason, ...notice }) =>
    reason === "dropping"
      ? eventsDropNoticed(env, db, notice)
      : eventsStopNoticed(env, db, { ...notice, reason })
  );
  if (first !== undefined) {
    await db.batch([first, ...rest]);
  }
};

/** Drains every audit outbox, telling people of the sources connect stopped hearing or began leaving out. */
export const drainAuditOutboxesNoticing = async (env: Env): Promise<number> =>
  await drainAuditOutboxes(env, async (events) => {
    await noticeSources(env, events);
  });
