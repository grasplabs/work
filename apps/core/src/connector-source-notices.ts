import type { AuditEvent } from "@grasp-os/shared/audit";
import {
  connectionOwnersMax,
  eventListenersMax,
} from "@grasp-os/shared/connect";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { canonicalJson } from "@grasp-os/shared/json";
import { errorFields, errorName, log } from "@grasp-os/shared/log";
import { sourceEventDetailSchema } from "@grasp-os/shared/notifications";
import type {
  EventsStoppedNotification,
  EventsStopReason,
  SourceEventDetail,
} from "@grasp-os/shared/notifications";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import { uuidFromHash } from "./audit-outbox.ts";
import type { Held } from "./audit-outbox.ts";
import { organizationId } from "./auth/auth.ts";
import { members } from "./db/core/schema.ts";
import { chunks } from "./db/d1.ts";
import {
  eventsDropNoticeStatements,
  eventsStopNoticed,
} from "./notifications.ts";
import type { StopToldAs } from "./notifications.ts";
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
// events reach core as a drain of connect's outbox takes them
// (audit-drains.ts), and that is where this tells the owners of the triggers listening there, as core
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
// - Never told, as the notice failed once (core's database or connect out
//   of reach) and connect says a stop once a stretch: the stop's event is
//   held in connect's outbox, and the next drain tells it. It holds up no
//   other event, and is in the audit log already (audit-outbox.ts
//   `required`). A poll that left records out is never held: the next one
//   says the same.
//
// A source the Brain reads (`consumer`: `brain`) has no trigger's owner:
// connect's stop of it (the same events, at the same bound: events.ts
// `failSyncRead`, `waitedOutLimit`) tells whoever can fix it instead
// (`brainNoticesOf`): the owner of a personal connection, or the admins
// of a company one, as connect says whose the connection is now
// (`connectionOwners`). Never a trigger's owner, nor anyone of a
// connection disconnected since. Once a stretch: connect writes the stop
// once until a page of its changes is kept or the connection is signed in
// to again (`failing_told_at`), and each notice's ID comes from the stop's
// event and the person, so a drain handed it again writes nothing new.
// Only what the event says leaves for the notice: codes, never what the
// vendor said, which connect never records. Each admin is told only while
// they are an admin who may act, and reads it only while they are one
// (notifications.ts `visibleTo`). A disconnect takes the notices of its
// connection with it, and none is written after it (brain-sync.ts
// `closeSyncOfDisconnect`).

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
  /** The event that says it, by its ID. */
  event: string;
  /** What names its notices, with each person: the same however often it is handed over. */
  named: string;
  at: Date;
  connection: string;
  type: string;
  resource: string | null;
  /** It stopped hearing it, and why; or it began leaving records out. */
  reason: EventsStopReason | "dropping";
  /** Whom connect read it for: triggers, or the Brain. */
  readFor: EventsStoppedNotification["readFor"];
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
  if (!parsed.success) {
    return undefined;
  }
  // A source the Brain reads tells no trigger's owner (a trigger that
  // names the same place listens through a source of its own, or none),
  // and only of its stop.
  const readFor = parsed.data.consumer === "brain" ? "brain" : "triggers";
  const { type, resource, droppingSince } = parsed.data;
  const dropping =
    readFor === "triggers" &&
    dropActions.has(event.action) &&
    droppingSince !== undefined;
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
    readFor,
    event: event.id,
  };
};

/** A notice to write: its source, whom it tells, its ID, and for what. */
interface Notice extends Omit<Heard, "named" | "event" | "readFor"> {
  personId: string;
  id: string;
  /** Whom a stop tells, and so as what (`eventsStopNoticed`). */
  as: StopToldAs;
}

/** The notice of `one` to `personId`: its ID from what names it and them. */
const noticeOf = async (
  { named, event: _event, readFor: _readFor, ...one }: Heard,
  personId: string,
  as: StopToldAs
): Promise<Notice> => ({
  ...one,
  personId,
  id: uuidFromHash(await sha256Hex(`${named}:${personId}`)),
  as,
});

/** The notices of `heard` to the owners of the triggers listening there. */
const triggerNoticesOf = async (
  env: Env,
  _db: DrizzleD1Database,
  heard: readonly Heard[]
): Promise<Notice[]> => {
  const listeners = await triggerListeners(env, eventListenersMax);
  return await Promise.all(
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
            .flatMap(({ owner }) => (owner === null ? [] : [owner]))
        ),
      ].map(async (personId) => await noticeOf(one, personId, "events_stopped"))
    )
  );
};

/**
 * The notices of `heard`, stops of sources the Brain reads, to whoever can
 * fix each: a personal connection's owner, or a company connection's
 * admins, as connect says whose it is now; none for a connection
 * disconnected since, or one connect no longer knows.
 */
const brainNoticesOf = async (
  env: Env,
  db: DrizzleD1Database,
  heard: readonly Heard[]
): Promise<Notice[]> => {
  const ids = [...new Set(heard.map(({ connection }) => connection))];
  const asked: string[][] = [];
  for (let at = 0; at < ids.length; at += connectionOwnersMax) {
    asked.push(ids.slice(at, at + connectionOwnersMax));
  }
  const found = await Promise.all(
    asked.map(async (some) => await env.CONNECT.connectionOwners(some))
  );
  const owners = new Map(
    found
      .flat()
      .filter(({ status }) => status !== "disconnected")
      .map((owner) => [owner.id, owner.ownerUserId])
  );
  const admins = heard.some(({ connection }) => owners.get(connection) === null)
    ? await db
        .select({ userId: members.userId })
        .from(members)
        .where(
          and(
            eq(members.organizationId, organizationId),
            eq(members.role, "admin")
          )
        )
    : [];
  return await Promise.all(
    heard.flatMap((one) => {
      const owner = owners.get(one.connection);
      if (owner === undefined) {
        return [];
      }
      return owner === null
        ? admins.map(
            async ({ userId }) =>
              await noticeOf(one, userId, "company_brain_sync_stopped")
          )
        : [noticeOf(one, owner, "brain_sync_stopped")];
    })
  );
};

/**
 * Most notices one D1 batch writes: a drain's events name one for each
 * admin for each stopped source, hundreds for a company's libraries, and a
 * batch too much for D1 would fail the same way at every drain.
 */
export const noticesPerBatch = 100;

/**
 * Writes `notices`, each once by its ID, {@link noticesPerBatch} at a
 * time. A batch that fails leaves those before it written: the next drain
 * writes all of them again, and those already there stay as they are, as
 * each is inserted only once by its ID. A notice's own statements are
 * never parted: the second goes by what the first changed
 * (`eventsDropNoticeStatements`).
 */
const writeNotices = async (
  env: Env,
  db: DrizzleD1Database,
  notices: readonly Notice[]
): Promise<void> => {
  // A source that goes on leaving records out names the same notice in
  // each of its polls' events: each is written once, by the first.
  // They stay in connect's order: of two times it began, the earlier tells.
  const written = new Set<string>();
  const once = notices.filter(({ id }) => {
    const fresh = !written.has(id);
    written.add(id);
    return fresh;
  });
  for (const some of chunks(once, noticesPerBatch)) {
    const [first, ...rest] = some.flatMap(({ reason, as, ...notice }) =>
      reason === "dropping"
        ? eventsDropNoticeStatements(env, db, notice)
        : [eventsStopNoticed(env, db, { ...notice, reason }, as)]
    );
    if (first !== undefined) {
      // oxlint-disable-next-line no-await-in-loop -- in connect's order
      await db.batch([first, ...rest]);
    }
  }
};

/**
 * Tells the owners of the triggers listening where `events` say connect
 * stopped hearing events, or left them out: one notice each per stop, or
 * per time a source began leaving them out, however often the events are
 * handed over. And whoever can fix a source the Brain reads that connect
 * stopped reading (`brainNoticesOf`), one notice each per stop. Triggers'
 * and the Brain's each on its own: one that fails is logged, and answers
 * its stops as held, for the next drain to tell (audit-outbox.ts
 * `required`).
 */
export const noticeSources = async (
  env: Env,
  events: readonly AuditEvent[]
): Promise<Held> => {
  const heard = events.flatMap((event) => heardOf(event) ?? []);
  const db = drizzle(env.DB);
  const held = await Promise.all(
    [
      {
        of: heard.filter(({ readFor }) => readFor === "triggers"),
        noticesOf: triggerNoticesOf,
      },
      {
        of: heard.filter(({ readFor }) => readFor === "brain"),
        noticesOf: brainNoticesOf,
      },
    ].map(async ({ of, noticesOf }): Promise<Held> => {
      if (of.length === 0) {
        return { ids: [], errors: [] };
      }
      try {
        await writeNotices(env, db, await noticesOf(env, db, of));
        return { ids: [], errors: [] };
      } catch (error) {
        log.error("audit.source_notices.failed", errorFields(error));
        const stops = of.filter(({ reason }) => reason !== "dropping");
        return {
          ids: stops.map(({ event }) => event),
          errors: stops.length === 0 ? [] : [errorName(error)],
        };
      }
    })
  );
  return {
    ids: held.flatMap(({ ids }) => ids),
    errors: held.flatMap(({ errors }) => errors),
  };
};
