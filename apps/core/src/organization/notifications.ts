import { brainRecordSchema } from "@grasp-os/shared/brain-records";
import {
  listedNotifications,
  notificationErrors,
} from "@grasp-os/shared/notifications";
import type {
  EventsStopReason,
  Notification,
  NotificationCursor,
  PackageNotification,
  NotificationPage,
  NotificationsApi,
} from "@grasp-os/shared/notifications";
import type { Identity } from "@grasp-os/shared/rpc";
import {
  and,
  count,
  desc,
  eq,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  not,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { z } from "zod";

import { appsFoundBy, appsReadableBy } from "../apps/access.ts";
import { activeMember } from "../auth/membership-sql.ts";
import {
  apps,
  brainGapStates,
  brainRecords,
  brainSyncDisconnects,
  homeItemState,
  notifications,
  triggerResources,
  workflowResources,
} from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";
import { insertWhere } from "../db/insert-where.ts";
import { withPerson } from "../rpc/session-check.ts";
import type { SessionCheck } from "../rpc/session-check.ts";
import { CoreRpcTarget } from "../rpc/target.ts";

// What core tells a person in the product: that an admin asked them one
// of the brain's open questions (`gap_asked`, written by brain/gaps.ts in the batch that
// records the ask), or that a schedule trigger they own stopped
// (`trigger_stopped`, written by workflows/schedule-triggers.ts in the
// batch that stops it), or that someone else made another version of a
// workflow their triggers start live (`trigger_workflow_changed`, written
// by workflows/publish.ts in the batch that makes it live, through
// workflows/trigger-resources.ts), or that connect stopped hearing a mailbox or
// drive their triggers listen to (`events_stopped`), or began leaving out
// records of a source their triggers listen to that don't fit its event
// (`events_dropped`), or stopped reading a source the Brain syncs on a
// connection they own (`brain_sync_stopped`) or a company one they
// administer (`company_brain_sync_stopped`), all written by
// workflows/connector-source-notices.ts as connect's audit events reach core,
// or that the clock found the approved packages of an App they build
// reported as malware, and revoked them (`package_revoked`), or a new
// advisory against them (`package_advisory`), both written by
// packages/rescan.ts in the batch that records it, or what an App's
// server code told them (`app_message`, written by apps/notifications.ts).
// A question is listed while it is open: once anyone answers or closes
// it, it goes from the list by itself; a stopped trigger, or a workflow
// changed under one, while the trigger is still theirs and not deleted; a package notice or an App's message
// while they can still open the App; a company connection's sync that
// stopped, while they are an admin.
//
// App messages can contain arbitrary copies of App data. Delivery checks
// alone would leave old messages visible to someone who lost access to a
// connection or team. Check the App's sources again for both feeds before
// counting or paging, so even the badge reveals nothing of those messages.

/** How long a person's read notifications are kept. */
const keptReadMs = 30 * 24 * 60 * 60 * 1000;

type NotificationRow = typeof notifications.$inferSelect;

/** The notifications that connect stopped hearing a source. */
const stopTypes = [
  "events_stopped",
  "brain_sync_stopped",
  "company_brain_sync_stopped",
] as const;

/**
 * The statement that inserts the notification `fields` say while
 * `condition` holds: updated as it was made, unread, and every other
 * column null.
 */
export const notificationWhere = (
  db: DrizzleD1Database,
  fields: Pick<NotificationRow, "id" | "personId" | "type" | "createdAt"> &
    Partial<Omit<NotificationRow, "id" | "personId" | "type" | "createdAt">>,
  condition: SQL
) =>
  insertWhere(
    db,
    notifications,
    {
      id: fields.id,
      personId: fields.personId,
      type: fields.type,
      createdAt: fields.createdAt,
      appId: fields.appId ?? null,
      workflowId: fields.workflowId ?? null,
      gapId: fields.gapId ?? null,
      updatedAt: fields.updatedAt ?? fields.createdAt,
      readAt: fields.readAt ?? null,
      triggerId: fields.triggerId ?? null,
      packageName: fields.packageName ?? null,
      packageVersion: fields.packageVersion ?? null,
      advisory: fields.advisory ?? null,
      connectionId: fields.connectionId ?? null,
      eventType: fields.eventType ?? null,
      eventResource: fields.eventResource ?? null,
      stopReason: fields.stopReason ?? null,
      title: fields.title ?? null,
      body: fields.body ?? null,
    },
    condition
  );

/** A trigger that stopped, or whose workflow changed, and whom it tells: its owner. */
export interface StopNotice {
  triggerId: string;
  workflowId: string;
  personId: string;
  /** That the stop is recorded, as SQL on what the batch wrote before. */
  recorded: SQL;
}

/**
 * The statement that tells `personId` their trigger stopped, in the batch
 * that stops it, only while they are a member of the organization.
 */
export const stopNoticed = (
  env: Pick<Env, "SIGN_IN">,
  db: DrizzleD1Database,
  { triggerId, workflowId, personId, recorded }: StopNotice
) =>
  notificationWhere(
    db,
    {
      id: crypto.randomUUID(),
      personId,
      type: "trigger_stopped",
      workflowId,
      createdAt: new Date(),
      triggerId,
    },
    sql`${recorded} AND ${activeMember(env, personId)}`
  );

/**
 * The statement that tells `personId` someone else made another version
 * of workflow `workflowId` live, which their trigger `triggerId` (and any
 * other of theirs on it) starts from then on, in the batch that makes it
 * live, only while they are a member of the organization: one unread
 * notice per person and workflow, of the first change since they read
 * the last.
 */
export const triggerWorkflowNoticed = (
  env: Pick<Env, "SIGN_IN">,
  db: DrizzleD1Database,
  { triggerId, workflowId, personId, recorded }: StopNotice
) =>
  notificationWhere(
    db,
    {
      id: crypto.randomUUID(),
      personId,
      type: "trigger_workflow_changed",
      workflowId,
      createdAt: new Date(),
      triggerId,
    },
    sql`${recorded} AND ${activeMember(env, personId)}
        AND NOT EXISTS (SELECT 1 FROM ${notifications} WHERE ${notifications.personId} = ${personId}
          AND ${notifications.type} = 'trigger_workflow_changed'
          AND ${notifications.workflowId} = ${workflowId} AND ${notifications.readAt} IS NULL)`
  );

/** A source connect stopped hearing, and whom it tells. */
export interface EventsStopNotice {
  /** Its own ID, the same however often it is written. */
  id: string;
  personId: string;
  /** When connect stopped hearing it. */
  at: Date;
  connection: string;
  type: string;
  resource: string | null;
  reason: EventsStopReason;
}

/**
 * What a stopped source tells a person as: one their triggers listen to
 * (`events_stopped`), one the Brain syncs on a connection of their own
 * (`brain_sync_stopped`), or on a company connection, as an admin
 * (`company_brain_sync_stopped`).
 */
export type StopToldAs = (typeof stopTypes)[number];

/**
 * The statement that tells `personId` connect stopped hearing a source,
 * as `as` says, once (by its ID), only while they are a member of the
 * organization, an admin for a company connection's sync, and never of a
 * sync whose connection a disconnect closed meanwhile
 * (brain/sync/disconnects.ts `closeSyncOfDisconnect`, which took those written
 * before it).
 */
export const eventsStopNoticed = (
  env: Pick<Env, "SIGN_IN">,
  db: DrizzleD1Database,
  notice: EventsStopNotice,
  as: StopToldAs
) =>
  notificationWhere(
    db,
    {
      id: notice.id,
      personId: notice.personId,
      type: as,
      createdAt: notice.at,
      connectionId: notice.connection,
      eventType: notice.type,
      eventResource: notice.resource,
      stopReason: notice.reason,
    },
    and(
      activeMember(
        env,
        notice.personId,
        as === "company_brain_sync_stopped" ? ["admin"] : undefined
      ),
      as === "events_stopped"
        ? undefined
        : notExists(
            db
              .select({ id: brainSyncDisconnects.connectionId })
              .from(brainSyncDisconnects)
              .where(eq(brainSyncDisconnects.connectionId, notice.connection))
          )
    ) ?? sql`0`
  ).onConflictDoNothing({ target: notifications.id });

/** A source whose records connect began to leave out, and whom it tells. */
export type EventsDropNotice = Omit<EventsStopNotice, "reason">;

/**
 * The batch statements that tell `personId` connect began leaving out records
 * of a source their triggers listen to, once (by its ID) for as long as
 * its row is kept, only while they are a member of the organization, and
 * only while they have no unread notice of it: one whose records fit and
 * don't by turns tells them once until they read it. A read notice is
 * dropped {@link keptReadMs} on, and the same episode then tells them
 * once more, on purpose (workflows/connector-source-notices.ts).
 */
export const eventsDropNoticeStatements = (
  env: Pick<Env, "SIGN_IN">,
  db: DrizzleD1Database,
  notice: EventsDropNotice
) =>
  [
    notificationWhere(
      db,
      {
        id: notice.id,
        personId: notice.personId,
        type: "events_dropped",
        createdAt: notice.at,
        connectionId: notice.connection,
        eventType: notice.type,
        eventResource: notice.resource,
      },
      sql`${activeMember(env, notice.personId)}
        AND NOT EXISTS (SELECT 1 FROM ${notifications} WHERE ${notifications.personId} = ${notice.personId}
          AND ${notifications.type} = 'events_dropped'
          AND ${notifications.connectionId} = ${notice.connection}
          AND ${notifications.eventType} = ${notice.type}
          AND ${notifications.eventResource} IS ${notice.resource}
          AND ${notifications.readAt} IS NULL)`
    ).onConflictDoNothing({ target: notifications.id }),
    // Keep this directly after the insert. A replay or a poll suppressed
    // by an unread notice changes no rows and must keep the dismissal.
    db
      .delete(homeItemState)
      .where(
        and(
          sql`changes() > 0`,
          eq(homeItemState.userId, notice.personId),
          eq(homeItemState.itemId, `droppedEvents:${notice.id}`),
          eq(homeItemState.status, "dismissed")
        )
      ),
  ] as const;

/**
 * The notifications about a source connect reads for the person's
 * triggers, or for the Brain on a connection they own or administer.
 */
const sourceTypes = [...stopTypes, "events_dropped"] as const;

/** The notifications about one of the person's triggers. */
const triggerTypes = ["trigger_stopped", "trigger_workflow_changed"] as const;

/** The notifications of what core's rescan found of approved packages. */
const packageTypes = ["package_revoked", "package_advisory"] as const;

/**
 * What core's rescan found of an App's approved packages
 * (packages/rescan.ts), and whom it tells: its builders.
 */
export interface PackageNotice {
  type: PackageNotification["type"];
  app: string;
  package: { name: string; version: string };
  advisory: string;
  personIds: readonly string[];
  /** That what it tells is recorded, as SQL on what the batch wrote before. */
  recorded: SQL;
}

/**
 * The statements that tell each of `personIds` what was found, in the
 * batch that records it, each only while they are a member of the
 * organization.
 */
export const packageNoticed = (
  env: Pick<Env, "SIGN_IN">,
  db: DrizzleD1Database,
  { type, app, package: found, advisory, personIds, recorded }: PackageNotice
) => {
  const now = new Date();
  return [...new Set(personIds)].map((personId) =>
    notificationWhere(
      db,
      {
        id: crypto.randomUUID(),
        personId,
        type,
        appId: app,
        createdAt: now,
        packageName: found.name,
        packageVersion: found.version,
        advisory,
      },
      sql`${recorded} AND ${activeMember(env, personId)}`
    )
  );
};

/**
 * That a notification isn't one kept from its person since their role
 * changed, as a SQL condition on its row: a company connection's stopped
 * sync is an admin's alone. Part of every statement that lists, counts,
 * marks read or sets aside one, so each goes by the role they hold as it
 * runs. The person is the row's own, looked up by index, and only for such
 * a row.
 */
export const withinRole = (env: Pick<Env, "SIGN_IN">): SQL =>
  sql`(${notifications.type} <> 'company_brain_sync_stopped' OR ${activeMember(env, notifications.personId, ["admin"])})`;

/**
 * `person`'s notifications: of Apps they can still open, of gaps still
 * open, of triggers still theirs, of the sources connect stopped hearing
 * or began leaving out for them, a company connection's stopped sync only
 * while they are an admin, and of package notices of Apps they can still open. Read with
 * `apps`, `brain_records` and `brain_gap_states` joined on the row
 * (`appOn`, `gapOn`, `gapStateOn`).
 */
const visibleTo = (
  env: Env,
  person: Identity,
  readable: ReadonlySet<string>
): SQL | undefined =>
  and(
    eq(notifications.personId, person.userId),
    withinRole(env),
    or(
      and(
        eq(notifications.type, "app_message"),
        inList(apps.id, [...readable]),
        appsFoundBy(env, person)
      ),
      and(
        eq(notifications.type, "gap_asked"),
        isNotNull(brainRecords.id),
        isNull(brainGapStates.closedAt)
      ),
      and(
        inList(notifications.type, triggerTypes),
        eq(triggerResources.ownerId, person.userId),
        isNull(triggerResources.deletedAt)
      ),
      inList(notifications.type, sourceTypes),
      and(
        inList(notifications.type, packageTypes),
        isNotNull(apps.id),
        appsFoundBy(env, person),
        isNull(apps.removedAt)
      )
    )
  );

/** Joins `apps` to a notification: the App of an `app_message` or a revocation. */
const appOn = eq(apps.id, notifications.appId);
/** Joins `brain_records` to a notification: a `gap_asked` row's gap. */
const gapOn = and(
  eq(brainRecords.type, "gap"),
  eq(brainRecords.id, notifications.gapId)
);
/** Joins `brain_gap_states` to a notification: what became of its gap. */
const gapStateOn = eq(brainGapStates.gapId, notifications.gapId);
/** Joins `trigger_resources` to a notification: a stopped trigger. */
const triggerOn = eq(triggerResources.id, notifications.triggerId);
/** Joins `workflow_resources` to a notification: its trigger's workflow. */
const workflowOn = and(
  inList(notifications.type, triggerTypes),
  eq(workflowResources.id, notifications.workflowId)
);

/** A notification as `listNotifications` reads its row. */
interface ListedRow {
  id: string;
  type:
    | "gap_asked"
    | (typeof triggerTypes)[number]
    | PackageNotification["type"]
    | (typeof sourceTypes)[number]
    | "app_message";
  app: string | null;
  appName: string | null;
  workflow: string | null;
  gap: string | null;
  gapBody: string | null;
  trigger: string | null;
  workflowName: string | null;
  packageName: string | null;
  packageVersion: string | null;
  advisory: string | null;
  connection: string | null;
  eventType: string | null;
  eventResource: string | null;
  stopReason: EventsStopReason | null;
  eventDescription: string | null;
  title: string | null;
  body: string | null;
  updatedAt: Date;
  readAt: Date | null;
}

/** The gap a `gap_asked` row is about, as added: its question and owner. */
const askedGapOf = (
  body: string | null
): { question: string; owner: string } | null => {
  if (body === null) {
    return null;
  }
  const record = brainRecordSchema.safeParse(JSON.parse(body));
  return record.success && record.data.type === "gap" ? record.data : null;
};

/** The package notice a listed row holds, if it reads. */
const packageNoticeOf = (
  row: ListedRow,
  type: PackageNotification["type"]
): Notification[] => {
  const { app, appName, packageName, packageVersion, advisory } = row;
  return app === null ||
    appName === null ||
    packageName === null ||
    packageVersion === null ||
    advisory === null
    ? []
    : [
        {
          id: row.id,
          type,
          app,
          appName,
          package: { name: packageName, version: packageVersion },
          advisory,
          at: row.updatedAt.toISOString(),
          read: row.readAt !== null,
        },
      ];
};

/** The `app_message` notification a listed row holds, if it reads. */
const appMessageOf = (row: ListedRow): Notification[] => {
  const { app, appName, title } = row;
  return app === null || appName === null || title === null
    ? []
    : [
        {
          id: row.id,
          type: "app_message",
          app,
          appName,
          title,
          body: row.body,
          at: row.updatedAt.toISOString(),
          read: row.readAt !== null,
        },
      ];
};

/** The notification a listed row holds; none for a row it can't read. */
const notificationOf = (row: ListedRow): Notification[] => {
  const at = row.updatedAt.toISOString();
  const read = row.readAt !== null;
  if (row.type === "gap_asked") {
    const gap = askedGapOf(row.gapBody);
    return row.gap === null || gap === null
      ? []
      : [
          {
            id: row.id,
            type: "gap_asked",
            gap: row.gap,
            question: gap.question,
            owner: gap.owner,
            at,
            read,
          },
        ];
  }
  if (
    row.type === "events_stopped" ||
    row.type === "brain_sync_stopped" ||
    row.type === "company_brain_sync_stopped"
  ) {
    const { connection, eventType, eventResource, stopReason } = row;
    return connection === null || eventType === null || stopReason === null
      ? []
      : [
          {
            id: row.id,
            type: "events_stopped",
            readFor: row.type === "events_stopped" ? "triggers" : "brain",
            connection,
            event: eventType,
            resource: eventResource,
            reason: stopReason,
            at,
            read,
          },
        ];
  }
  if (row.type === "events_dropped") {
    const { connection, eventType, eventResource, eventDescription } = row;
    return connection === null || eventType === null
      ? []
      : [
          {
            id: row.id,
            type: "events_dropped",
            connection,
            event: eventType,
            description: eventDescription,
            resource: eventResource,
            at,
            read,
          },
        ];
  }
  if (row.type === "package_revoked" || row.type === "package_advisory") {
    return packageNoticeOf(row, row.type);
  }
  if (row.type === "app_message") {
    return appMessageOf(row);
  }
  return row.trigger === null ||
    row.workflow === null ||
    row.workflowName === null
    ? []
    : [
        {
          id: row.id,
          type: row.type,
          trigger: row.trigger,
          workflow: row.workflow,
          workflowName: row.workflowName,
          at,
          read,
        },
      ];
};

/** Where a page goes on from, as the page passes it. */
const cursorSchema = z
  .object({ at: z.iso.datetime(), id: z.string().max(64) })
  .optional();

/** Both lists apply the same visibility rules, including to older urgent notices. */
const notificationQueries = async (env: Env, person: Identity) => {
  const db = drizzle(env.DB);
  // One source walk for the distinct Apps that have told this person
  // something. No walk when there are none. Recheck the App role in the
  // listing itself and never include a new sender we haven't checked.
  const senders = await db
    .selectDistinct({ id: apps.id })
    .from(notifications)
    .innerJoin(apps, appOn)
    .where(
      and(
        eq(notifications.personId, person.userId),
        eq(notifications.type, "app_message"),
        appsFoundBy(env, person)
      )
    );
  const readable = await appsReadableBy(
    env,
    person,
    senders.map(({ id }) => id)
  );
  const visible = visibleTo(env, person, readable);
  const rows = (condition?: SQL) =>
    db
      .select({
        id: notifications.id,
        type: notifications.type,
        app: notifications.appId,
        appName: apps.name,
        workflow: notifications.workflowId,
        gap: notifications.gapId,
        gapBody: brainRecords.body,
        trigger: notifications.triggerId,
        // Named, so it doesn't share `name` with the App's in the batch's
        // rows, which D1 keys by column name.
        workflowName: sql<string | null>`${workflowResources.name}`.as(
          "workflow_name"
        ),
        packageName: notifications.packageName,
        packageVersion: notifications.packageVersion,
        advisory: notifications.advisory,
        connection: notifications.connectionId,
        eventType: notifications.eventType,
        eventResource: notifications.eventResource,
        stopReason: notifications.stopReason,
        // What the person's own trigger at the source says its event is,
        // as the connector words it (`trigger_resources.event_description`):
        // named, as the joined trigger has the column too. Of several, the
        // least, an aggregate rather than an order, so the page reads in
        // the person's index's order with no sort of its own.
        eventDescription: sql<
          string | null
        >`CASE WHEN ${notifications.type} = 'events_dropped' THEN (
          SELECT min(own.event_description) FROM trigger_resources own
          WHERE own.principal_binding = ${notifications.personId}
            AND own.connection_id = ${notifications.connectionId}
            AND own.event_type = ${notifications.eventType}
            AND own.connection_resource IS ${notifications.eventResource}
            AND own.deleted_at IS NULL) END`.as("event_description"),
        // Named, as the workflow's: `body` is the gap's record's too.
        title: sql<string | null>`${notifications.title}`.as("message_title"),
        body: sql<string | null>`${notifications.body}`.as("message_body"),
        updatedAt: notifications.updatedAt,
        readAt: notifications.readAt,
      })
      .from(notifications)
      .leftJoin(apps, appOn)
      .leftJoin(brainRecords, gapOn)
      .leftJoin(brainGapStates, gapStateOn)
      .leftJoin(triggerResources, triggerOn)
      .leftJoin(workflowResources, workflowOn)
      .where(and(visible, condition))
      .orderBy(desc(notifications.updatedAt), desc(notifications.id));
  const unread = db
    .select({ count: count() })
    .from(notifications)
    .leftJoin(apps, appOn)
    .leftJoin(brainRecords, gapOn)
    .leftJoin(brainGapStates, gapStateOn)
    .leftJoin(triggerResources, triggerOn)
    .leftJoin(workflowResources, workflowOn)
    .where(and(visible, isNull(notifications.readAt)));
  return { db, rows, unread };
};

/** One page of ordinary notices, plus every open question and urgent notice.
 * Keep these sets disjoint so neither buries the other. The feed orders them. */
export const waitingNotifications = async (env: Env, person: Identity) => {
  const queries = await notificationQueries(env, person);
  const priority = inList(notifications.type, [
    "gap_asked",
    ...sourceTypes,
    "package_revoked",
  ]);
  const [recent, important, [unread]] = await queries.db.batch([
    queries.rows(not(priority)).limit(listedNotifications),
    queries.rows(priority),
    queries.unread,
  ]);
  return {
    notifications: [...important, ...recent].flatMap(notificationOf),
    unread: unread?.count ?? 0,
  };
};

/**
 * A page of the person's notifications, the latest or those older than
 * `before`, and how many of all they can see are unread: two reads of the
 * person's index, in its order (time, then ID), joined to each App by its
 * key.
 */
export const listNotifications = async (
  env: Env,
  person: Identity,
  before?: unknown
): Promise<NotificationPage> => {
  const cursor = cursorSchema.safeParse(before);
  if (!cursor.success) {
    throw notificationErrors.create("notification.invalid");
  }
  const after =
    cursor.data === undefined
      ? undefined
      : sql`(${notifications.updatedAt}, ${notifications.id}) < (${new Date(cursor.data.at).getTime()}, ${cursor.data.id})`;
  const queries = await notificationQueries(env, person);
  const [rows, [unread]] = await queries.db.batch([
    queries.rows(after).limit(listedNotifications + 1),
    queries.unread,
  ]);
  return {
    notifications: rows.slice(0, listedNotifications).flatMap(notificationOf),
    unread: unread?.count ?? 0,
    more: rows.length > listedNotifications,
  };
};

/** What `markRead` is told the person saw: IDs, and the newest time. */
const shownSchema = z.object({
  ids: z.array(z.string().max(64)).max(listedNotifications),
  upTo: z.iso.datetime(),
});

/**
 * Marks read the person's notifications `ids` whose latest failure is no
 * later than `upTo`, but none kept from them (`withinRole`), and drops those they read over {@link keptReadMs}
 * ago, but for a question still open that they were asked, which stays
 * in their inbox until it closes.
 */
export const markNotificationsRead = async (
  env: Env,
  person: Identity,
  ids: unknown,
  upTo: unknown
): Promise<void> => {
  const shown = shownSchema.safeParse({ ids, upTo });
  if (!shown.success) {
    throw notificationErrors.create("notification.invalid");
  }
  const db = drizzle(env.DB);
  const now = new Date();
  await db.batch([
    db
      .update(notifications)
      .set({ readAt: now })
      .where(
        and(
          eq(notifications.personId, person.userId),
          isNull(notifications.readAt),
          inList(notifications.id, shown.data.ids),
          withinRole(env),
          lte(notifications.updatedAt, new Date(shown.data.upTo))
        )
      ),
    db.delete(notifications).where(
      and(
        eq(notifications.personId, person.userId),
        lt(notifications.readAt, new Date(now.getTime() - keptReadMs)),
        or(
          ne(notifications.type, "gap_asked"),
          notExists(
            db
              .select({ id: brainRecords.id })
              .from(brainRecords)
              .leftJoin(
                brainGapStates,
                eq(brainGapStates.gapId, brainRecords.id)
              )
              .where(
                and(
                  eq(brainRecords.id, notifications.gapId),
                  eq(brainRecords.type, "gap"),
                  isNull(brainRecords.forgottenAt),
                  isNull(brainGapStates.closedAt)
                )
              )
          )
        )
      )
    ),
    // A dismissal of a notification lasts as long as its notice. One of a
    // brief's card, a routine's answer or a Soul's in a chat has none, and is
    // never dropped here.
    // Only look for orphans if the preceding statement actually dropped notices.
    db.delete(homeItemState).where(
      and(
        sql`changes() > 0`,
        eq(homeItemState.userId, person.userId),
        eq(homeItemState.status, "dismissed"),
        sql`${homeItemState.itemId} NOT LIKE 'brief:%'`,
        sql`${homeItemState.itemId} NOT LIKE 'routine:%'`,
        sql`${homeItemState.itemId} NOT LIKE 'teammateChat:%'`,
        notExists(
          db
            .select({ id: notifications.id })
            .from(notifications)
            .where(
              and(
                eq(notifications.personId, person.userId),
                eq(
                  notifications.id,
                  sql`substr(${homeItemState.itemId}, instr(${homeItemState.itemId}, ':') + 1)`
                )
              )
            )
        )
      )
    ),
  ]);
};

/** The signed-in person's notifications, over `/rpc`. */
export class NotificationsRpc
  extends CoreRpcTarget
  implements NotificationsApi
{
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  async list(before?: NotificationCursor): Promise<NotificationPage> {
    return await withPerson(
      this.#check,
      async (person) => await listNotifications(this.#env, person, before)
    );
  }

  async markRead(ids: string[], upTo: string): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await markNotificationsRead(this.#env, person, ids, upTo);
    });
  }
}
