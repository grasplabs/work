import { z } from "zod";

import { defineErrorFamily } from "./errors.ts";

/** Why a call on notifications was refused. */
export const notificationErrors = defineErrorFamily({
  "notification.invalid": "Those aren't notifications as the list showed them.",
});

// What core tells a signed-in person in the product (core's
// notifications.ts): that an admin asked them one of the brain's open
// questions, that a
// schedule trigger of theirs stopped, that someone else made another
// version of a workflow their triggers start live, that connect stopped hearing a
// mailbox or drive their triggers listen to, or that packages of an App
// or workflow they build or approved were revoked as malware, or what an
// App's server code told them (`ctx.notifyPeople`, core's
// app-notifications.ts).
// Only they see their own; nobody else is told.

/**
 * An admin asked the person one of the brain's open questions, as the
 * role that can answer it (core's brain/gaps.ts): listed while the
 * question is open, and gone once anyone answers or closes it.
 */
export interface GapAskedNotification {
  id: string;
  type: "gap_asked";
  /** The question's id: `brain.answerGap` takes it. */
  gap: string;
  question: string;
  /** The role it was asked of, as the question names it. */
  owner: string;
  /** When they were asked (ISO 8601). */
  at: string;
  read: boolean;
}

/**
 * A schedule trigger the person owns stopped after its starts failed too
 * many times in a row (core's workflows/schedule-triggers.ts): it starts
 * nothing more until they enable it again. Listed while the trigger is
 * still theirs and not deleted.
 */
export interface TriggerStoppedNotification {
  id: string;
  type: "trigger_stopped";
  trigger: string;
  /** The workflow the trigger starts: its ID and name. */
  workflow: string;
  workflowName: string;
  /** When it stopped (ISO 8601). */
  at: string;
  read: boolean;
}

/**
 * Someone else made another version of a workflow the person's triggers
 * start live (core's workflow-publish.ts): their triggers start it from
 * then on, acting as them. Listed while the trigger is still theirs and
 * not deleted.
 */
export interface TriggerWorkflowChangedNotification {
  id: string;
  type: "trigger_workflow_changed";
  trigger: string;
  /** The workflow the trigger starts: its ID and name. */
  workflow: string;
  workflowName: string;
  /** When it first changed since they read the last of these (ISO 8601). */
  at: string;
  read: boolean;
}

/**
 * Why connect stopped hearing events where the person's triggers listen
 * (a mailbox, a drive): the provider refused access (`refused`: connect
 * then asks only daily, until the connection is signed in to again or its
 * access is given back), or its reads kept failing, connect going on
 * trying: as the service isn't switched on for Grasp (`service_off`: only
 * Grasp's support switches it on), as the company's own settings there
 * don't allow Grasp (`org_blocked`: only whoever manages it there lifts
 * that), as the source itself failed, its list of changes starting over
 * (`source_failed`), or for another cause (`failed`); or as the vendor
 * has asked connect to wait on every read of a sync for more than a day
 * (`rate_limited`: connect goes on waiting as it asks). No change to the
 * connection helps the middle three, nor the last.
 */
export const eventsStopReasons = [
  "refused",
  "failed",
  "service_off",
  "org_blocked",
  "source_failed",
  "rate_limited",
] as const;
export type EventsStopReason = (typeof eventsStopReasons)[number];

/**
 * Connect stopped hearing events where the person's triggers listen, and
 * why (`EventsStopReason`). Their triggers there start nothing new
 * meanwhile. Or it stopped reading a source the Brain syncs, for as long
 * (`readFor`), which tells the connection's owner, or a company
 * connection's admins (core's connector-source-notices.ts): nothing new
 * from there reaches the Brain meanwhile.
 */
export interface EventsStoppedNotification {
  id: string;
  type: "events_stopped";
  /** Whom connect read it for: the person's triggers there, or the Brain. */
  readFor: "triggers" | "brain";
  /** The connection's ID. */
  connection: string;
  /** The event type it stopped hearing, such as `m365.mail.received`. */
  event: string;
  /** The part of the connection (a mailbox, a drive); null for the account's own. */
  resource: string | null;
  reason: EventsStopReason;
  /** When connect stopped hearing it (ISO 8601). */
  at: string;
  read: boolean;
}

/**
 * What connect's audit events of a source say of it (connect's event-sources.ts
 * `sourceEntry`), as core reads them to tell the owners of the triggers
 * listening there (core's connector-source-notices.ts): its event type
 * and part (none for the account's own) and whose it is (`consumer`); on
 * a poll's record, since when
 * the source has been leaving records out (`droppingSince`); and on a
 * stop for failures in a row, what the last of them was where no change
 * to the connection helps: the service not switched on for Grasp
 * (`serviceOff`), the company's own settings there not allowing Grasp
 * (`orgBlocked`), or the source itself failing (`failsSource`); or that
 * the vendor has had a sync wait on every read for more than a day
 * (`rateLimited`). Its other members are the record's own.
 */
export const sourceEventDetailSchema = z.object({
  type: z.string(),
  resource: z.string().optional(),
  /**
   * Whose source it is: the workflows' or the Brain's. No trigger's owner
   * is told of the Brain's: its stop tells the connection's owner, or a
   * company connection's admins (core's connector-source-notices.ts). An
   * event that names neither tells nobody.
   */
  consumer: z.enum(["workflows", "brain"]),
  droppingSince: z.number().optional(),
  serviceOff: z.literal(true).optional(),
  orgBlocked: z.literal(true).optional(),
  failsSource: z.literal(true).optional(),
  rateLimited: z.literal(true).optional(),
});
export type SourceEventDetail = z.infer<typeof sourceEventDetailSchema>;

/**
 * Connect began leaving out records where the person's triggers listen,
 * as they don't fit what the connection's connector says the event holds
 * (connect's event-polling.ts `keepRead`): their triggers start nothing for
 * those, and connect never reads them again. It goes on reading the rest.
 * Told once each time it begins, after a poll kept every record it read.
 */
export interface EventsDroppedNotification {
  id: string;
  type: "events_dropped";
  /** The connection's ID. */
  connection: string;
  /** The event type whose records are left out, such as `sample-deals/deal.won`. */
  event: string;
  /**
   * What the event is, as the connector words it on the person's trigger
   * there (`Deal won`); null once they have none there.
   */
  description: string | null;
  /** The part of the connection the event is of; null for the account's own. */
  resource: string | null;
  /**
   * When the person was first told of it: the poll that left records out
   * as their trigger listened (ISO 8601).
   */
  at: string;
  read: boolean;
}

/**
 * What core's rescan found of the approved packages of an App the person
 * builds (core's packages/rescan.ts): `package_revoked`, one was reported
 * as malware, so they were revoked and nothing of them is built or served
 * until a builder removes it and approves a new set; `package_advisory`,
 * an advisory not known as they were approved, which a builder decides
 * about (the approval stands). Listed while the person can still open the
 * App, by its name now.
 */
export interface PackageNotification {
  id: string;
  type: "package_revoked" | "package_advisory";
  app: string;
  appName: string;
  /** The package version it is about. */
  package: { name: string; version: string };
  /** The advisory or report, such as an OSV or GHSA ID. */
  advisory: string;
  /** When it was found (ISO 8601). */
  at: string;
  read: boolean;
}

/**
 * What an App's server code told the person (`ctx.notifyPeople`, core's
 * app-notifications.ts): its title and body; it opens the App.
 * Listed while they can still open the App, by its name now.
 */
export interface AppMessageNotification {
  id: string;
  type: "app_message";
  app: string;
  appName: string;
  title: string;
  body: string | null;
  /** When it was sent (ISO 8601). */
  at: string;
  read: boolean;
}

export type Notification =
  | AppMessageNotification
  | GapAskedNotification
  | TriggerStoppedNotification
  | TriggerWorkflowChangedNotification
  | PackageNotification
  | EventsStoppedNotification
  | EventsDroppedNotification;

/** Most notifications `list` returns: the latest. */
export const listedNotifications = 50;

/**
 * Where a page of notifications goes on from: the last one shown, by its
 * time (`at`) and ID. The next page lists those older than it.
 */
export interface NotificationCursor {
  at: string;
  id: string;
}

/** A page of the person's notifications. */
export interface NotificationPage {
  /** At most {@link listedNotifications}, latest first. */
  notifications: Notification[];
  /** How many of all those they can see are unread. */
  unread: number;
  /** Whether older ones follow: list again from the last one's cursor. */
  more: boolean;
}

/** The signed-in person's notifications. */
export interface NotificationsApi {
  /**
   * Their notifications of Apps they can still open, and of questions
   * still open, latest first: the latest page, or the page older than
   * `before`.
   */
  list: (before?: NotificationCursor) => Promise<NotificationPage>;
  /**
   * Marks read the notifications `list` showed (their IDs, at most
   * {@link listedNotifications}) as they were shown: each only while its
   * latest failure is no later than `upTo`, the newest `at` shown, so a
   * failure counted on one since leaves it unread.
   */
  markRead: (ids: string[], upTo: string) => Promise<void>;
}

// What App code may send (`ctx.notifyPeople`): bounded, so one send can't fill
// someone's notifications or the database, and rate-limited per App.

/** The longest title an App's notification has, in characters. */
export const appNotificationTitleMax = 120;

/** The longest body an App's notification has, in characters. */
export const appNotificationBodyMax = 1000;

/**
 * The most people one send reaches: a team larger than this is told up to
 * here, and the rest skipped.
 */
export const appNotificationMaxRecipients = 50;

/**
 * The most notifications (one per person told) an App sends in an hour,
 * all its people's calls together: a send that would go past it is
 * refused whole (`permission.limit_reached`, `{ limit: "hour" }`).
 */
export const appNotificationsPerHour = 200;

/**
 * What App code sends: a title, a body if it has one, and the App's page
 * to open on (`link`), the App's first when it names none or one the App
 * doesn't have. Never a URL: a notification opens the App, nothing else.
 */
export const appNotificationMessageSchema = z.strictObject({
  title: z.string().trim().min(1).max(appNotificationTitleMax),
  body: z.string().trim().max(appNotificationBodyMax).optional(),
});

export type AppNotificationMessage = z.infer<
  typeof appNotificationMessageSchema
>;

/** Whom App code tells: a person's ID or a team's. */
export const appNotificationRecipientSchema = z.string().min(1).max(128);

/**
 * What a send did: how many people it told. Never who, nor how many it
 * skipped, which would tell App code a team's size.
 */
export interface AppNotificationReceipt {
  delivered: number;
}

/**
 * The permission alias App code's channel names to tell people
 * (`channel.permission(peopleAlias, "notify", [to, notification])`): no
 * alias an App declares is one, as each starts with a letter.
 */
export const peopleAlias = "~people";
