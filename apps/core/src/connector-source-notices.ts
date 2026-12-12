import type { AuditEvent } from "@grasp-os/shared/audit";
import { eventListenersMax } from "@grasp-os/shared/connect";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { canonicalJson } from "@grasp-os/shared/json";
import { sourceEventDetailSchema } from "@grasp-os/shared/notifications";
import type {
  EventsStopReason,
  SourceEventDetail,
} from "@grasp-os/shared/notifications";
import { drizzle } from "drizzle-orm/d1";

import { drainAuditOutboxes } from "./audit-drains.ts";
import { uuidFromHash } from "./audit-outbox.ts";
import {
  eventsDropNoticeStatements,
  eventsStopNoticed,
} from "./notifications.ts";
import { triggerListeners } from "./workflows/connector-triggers.ts";

// Telling people that connect stopped hearing a source their triggers
// listen to, a mailbox or drive whose provider refused access, or whose
// reads kept failing; or that it is leaving out records of a source that
// don't fit what its connector declares, so their triggers start nothing
// for them. Connect records each as it happens (`connection.events.refused`
// or `connection.events.failed`, marked `serviceOff` when the service isn't
// switched on for Grasp, `orgBlocked` when the company's own settings there
// don't allow Grasp, `failsSource` when the source itself failed, or
// `rateLimited` when the vendor has had a sync wait over a day; or
// each poll's `connection.events.read` or
// `connection.events.dropped` with `droppingSince`, when its source began
// leaving records out: connect's events.ts), and can't reach core; its audit
// events reach core as the clock drains connect's outbox, and that is
// where this tells the owners of the triggers listening there, as core
// lists them for connect (`triggerListeners`: the owners of the connector
// triggers listening there; a waiting run's binding tells no one). What could go wrong, and what stops it:
//
// - Told twice, or never: a drain cut short hands the same events over
//   again, and each notice's ID comes from the stop's event, or from the
//   source and when it began leaving records out, and the person's, so it
//   is written once. Written before the events leave the outbox, so a
//   drain that stops first writes it the next time.
// - Told on every poll: every poll that leaves records out says since
//   when its source has, which stays the same until a poll keeps every
//   record it read (events.ts `keepRead`), so a connector that matches
//   nothing tells each person once, not once a minute, even once they
//   read it: once for as long as the notice's row is kept. A read notice
//   is dropped 30 days on (notifications.ts `keptReadMs`), and an episode
//   that outlasts it tells them once more, on purpose: a reminder that
//   the source still leaves records out, at most one a month, with no
//   record kept of it beside the notice. One whose records fit and
//   don't by turns (someone outside making their own unfit, say) tells a
//   person once while their last such notice of the source is unread.
// - Told of what their triggers didn't miss: a person is told by a poll
//   that left records out while their trigger listened, never as they
//   make a trigger or are granted to hear: one that joins while records
//   are being left out is told by the next poll that leaves one out.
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

/**
 * Why `event`, a stop, says connect stopped hearing its source, as its
 * `detail` says it: a failure connect marked with what it was (events.ts
 * `failedDetail`) is the service not switched on for Grasp
 * (`service_off`), the company's own settings not allowing Grasp
 * (`org_blocked`), the source itself failing (`source_failed`), or the
 * vendor having had a sync wait on every read for more than a day
 * (`rate_limited`); one without a mark, as every failure recorded before connect marked them,
 * `failed`.
 */
const stopReasonOf = (
  event: AuditEvent,
  detail: SourceEventDetail
): EventsStopReason | undefined => {
  const reason = Object.hasOwn(stopReasons, event.action)
    ? stopReasons[event.action]
    : undefined;
  if (reason !== "failed") {
    return reason;
  }
  if (detail.serviceOff === true) {
    return "service_off";
  }
  if (detail.orgBlocked === true) {
    return "org_blocked";
  }
  if (detail.rateLimited === true) {
    return "rate_limited";
  }
  return detail.failsSource === true ? "source_failed" : "failed";
};

/** What connect says of a source, as its audit event says it. */
interface Heard {
  /** What names its notices, with each person: the same however often it is handed over. */
  named: string;
  at: Date;
  connection: string;
  type: string;
  resource: string | null;
  /** It stopped hearing it, and why; or it began leaving records out. */
  reason: EventsStopReason | "dropping";
}

/** What `event` says of a source that tells its listeners, if anything. */
const heardOf = (event: AuditEvent): Heard | undefined => {
  if (
    event.source !== "connect" ||
    event.target?.type !== "connection" ||
    !(Object.hasOwn(stopReasons, event.action) || dropActions.has(event.action))
  ) {
    return undefined;
  }
  const parsed = sourceEventDetailSchema.safeParse(event.detail);
  // A source the Brain reads tells no trigger's owner: a trigger that
  // names the same place listens through a source of its own, or none.
  if (!parsed.success || parsed.data.consumer === "brain") {
    return undefined;
  }
  const { type, resource, droppingSince } = parsed.data;
  const dropping = dropActions.has(event.action) && droppingSince !== undefined;
  let reason: Heard["reason"] | undefined = stopReasonOf(event, parsed.data);
  if (dropping) {
    reason = "dropping";
  }
  if (reason === undefined) {
    return undefined;
  }
  const source = {
    connection: event.target.id,
    type,
    resource: resource ?? null,
  };
  return {
    ...source,
    // One episode of a source's records left out is one notice a person.
    named: dropping
      ? `left-out:${canonicalJson(source)}:${droppingSince}`
      : event.id,
    at: new Date(event.at),
    reason,
  };
};

/**
 * Tells the owners of the triggers listening where `events` say connect
 * stopped hearing events, or left them out: one notice each per stop, or
 * per time a source began leaving them out, however often the events are
 * handed over.
 */
export const noticeSources = async (
  env: Env,
  events: readonly AuditEvent[]
): Promise<void> => {
  const heard = events.flatMap((event) => heardOf(event) ?? []);
  if (heard.length === 0) {
    return;
  }
  const listeners = await triggerListeners(env, eventListenersMax);
  const notices = await Promise.all(
    heard.flatMap(({ named, ...one }) =>
      [
        ...new Set(
          listeners
            .filter(
              (listener) =>
                listener.connection === one.connection &&
                listener.type === one.type &&
                listener.resource === one.resource
            )
            .flatMap(({ owner }) => (owner === null ? [] : [owner]))
        ),
      ].map(async (personId) => ({
        ...one,
        personId,
        id: uuidFromHash(await sha256Hex(`${named}:${personId}`)),
      }))
    )
  );
  // A source that goes on leaving records out names the same notice in
  // each of its polls' events: each is written once, by the first.
  const written = new Set<string>();
  const once = notices.filter(({ id }) => {
    const fresh = !written.has(id);
    written.add(id);
    return fresh;
  });
  const db = drizzle(env.DB);
  const [first, ...rest] = once.flatMap(({ reason, ...notice }) =>
    reason === "dropping"
      ? eventsDropNoticeStatements(env, db, notice)
      : [eventsStopNoticed(env, db, { ...notice, reason })]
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
