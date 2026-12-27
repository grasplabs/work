import { z } from "zod";

import {
  companyToolClassSchema,
  companyToolClasses,
} from "./company-tool-classes.ts";
import { connectionIdSchema, identifierSchema } from "./ids.ts";
import { permissionActionSchema } from "./permissions.ts";
import { eventTypeSchema } from "./workflows.ts";

/**
 * An event a connection reports (`ConnectApi.connectionEvents`): its type,
 * one of connect's own (`m365.mail.received`) or one its connector
 * declares (`<connector>/<event>`); what it says happened, in English, as
 * connect or the connector's manifest words it; the read action whose
 * data it carries, which whoever hears it must be allowed; and whether a
 * trigger on it names a part of the connection (a mailbox, a drive, a
 * pipeline): never, either way, or always.
 */
export interface ConnectionEvent {
  type: string;
  description: string;
  action: string;
  resource: "none" | "optional" | "required";
}

/**
 * The event types the release's own connections report: connect's own
 * (`m365.mail.received`) and any a connector of the release declares
 * (`<connector>/<event>`). The web words each in the page's language (its
 * connections/event-names.ts), keyed by type, where a connection's own
 * English (`ConnectionEvent.description`) would read as the one English
 * phrase on the page; connect reports exactly its own types of these, and
 * its build refuses a release connector declaring an event not here.
 */
export const ownEventTypes = [
  "m365.mail.received",
  "m365.file.created",
  "google.mail.received",
  "google.file.created",
] as const;

/** One of the release's own event types (`ownEventTypes`). */
export type OwnEventType = (typeof ownEventTypes)[number];

/** Most listeners core sends connect at once (`syncEventSources`). */
export const eventListenersMax = 5000;

/**
 * Who listens for events of `type` on a connection: an independent
 * workflow's connector trigger, live and enabled, holding an active
 * permission on the connection that allows `action`, the read action the
 * trigger keeps for its event, as the connection reported it when the
 * trigger was created (`ConnectionEvent.action`); or a workflow's event
 * binding, its approval naming the workflow's own such permission, the
 * action as the connection reported it when the binding was approved
 * (core's workflows/event-waits.ts). The permission is on the whole
 * connection (`resource` null) or on one resource of it (a mailbox, a
 * drive). `owner` is the person the trigger's runs act for, or, for a
 * binding, the personal connection's owner, whose runs alone it wakes;
 * null for a binding on a shared connection, which is no one person's.
 * On a personal connection connect listens only for its owner's;
 * core checks each event again as it delivers it.
 *
 * Connect listens only where `action` is the read action of the type as
 * connect itself knows it (its own types' or the declaring connector's
 * manifest), never by core's word alone.
 */
export const eventListenerSchema = z.strictObject({
  type: eventTypeSchema,
  connection: connectionIdSchema,
  resource: identifierSchema.nullable(),
  owner: identifierSchema.nullable(),
  action: permissionActionSchema,
});

export type EventListener = z.infer<typeof eventListenerSchema>;

export const eventListenersSchema = z
  .array(eventListenerSchema)
  .max(eventListenersMax);

/**
 * What core tells connect each minute (`ConnectApi.syncEventSources`):
 * who listens for events where, and the classes on for anyone, as a
 * call's capability carries them (capability.ts `classesOn`). A poll the
 * vendor refuses is weighed by them as a refused call is: connect marks
 * its connection for connecting again only where the grant lacks a right
 * of a class that is on, which connecting again would give.
 */
export const syncEventSourcesSchema = z.strictObject({
  listeners: eventListenersSchema,
  classesOn: z.array(companyToolClassSchema).max(companyToolClasses.length),
});

export type SyncEventSources = z.input<typeof syncEventSourcesSchema>;

/**
 * Most connector events of each queue connect hands core at once: those
 * whose triggers haven't started, and those whose triggers started and
 * whose routing to waiting runs core put off (`triggered`).
 */
export const connectorEventsTakeMax = 100;

/**
 * How long after connect first read it a connector event is routed to
 * waiting runs: a day. Core routes one no more after that, and acks one it
 * put off as expired; connect drops one put off that core can't take
 * meanwhile (its connection not active) itself.
 */
export const connectorEventDayMs = 24 * 60 * 60 * 1000;

/** A connector event waiting in connect's outbox. */
export interface OutboxedConnectorEvent {
  id: string;
  /** The event as JSON. */
  event: string;
  /** When connect first read it, in milliseconds since the epoch. */
  createdAt: number;
  /**
   * Its triggers started, and core put off its routing to waiting runs
   * (`ConnectorEventsAck.triggered`): core routes it, and starts nothing.
   */
  triggered: boolean;
}

/**
 * What core settles of the events it took: those it delivered (`done`,
 * removed), those whose delivery failed (`failed`, tried again later,
 * each an attempt), those whose triggers started and whose routing core
 * put off (`triggered`: kept, no attempt counted, taken again from the
 * second queue), those whose routing it put off too long to route now
 * (`expired`: removed, recorded in the audit log with how many), and
 * those that will never be taken (`rejected`: not an event core takes,
 * removed and recorded in the audit log).
 */
export const connectorEventsAckSchema = z
  .strictObject({
    done: z.array(z.uuid()),
    failed: z.array(z.uuid()),
    triggered: z.array(z.uuid()),
    expired: z.array(z.uuid()),
    rejected: z.array(z.uuid()),
  })
  .refine(
    ({ done, failed, triggered, expired, rejected }) =>
      done.length +
        failed.length +
        triggered.length +
        expired.length +
        rejected.length <=
      2 * connectorEventsTakeMax,
    { message: `At most ${2 * connectorEventsTakeMax} events` }
  );

export type ConnectorEventsAck = z.input<typeof connectorEventsAckSchema>;
