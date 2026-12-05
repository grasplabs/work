import { eventListenersMax } from "@grasp-os/shared/connect";
import type {
  EventListener,
  OutboxedConnectorEvent,
} from "@grasp-os/shared/connect";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  deliveredConnectorEventSchema,
  workflowErrors,
} from "@grasp-os/shared/workflows";

import {
  startConnectorTriggers,
  triggerListenerCount,
  triggerListeners,
} from "./connector-triggers.ts";
import {
  deliveryCost,
  deliveryQueries,
  eventsPerMinute,
  newTally,
  routeConnectorEvent,
  waitListenerCount,
  waitListeners,
} from "./event-waits.ts";
import type { DeliveryTally } from "./event-waits.ts";
import { stampedEventRun } from "./mail-stamps.ts";

// Events connections report, to independent workflows' connector
// triggers (connector-triggers.ts) and to the runs waiting on a match
// they have (event-waits.ts), each by its own grants. Connect can't
// reach core, so core drives it, as it drains connect's audit outbox:
// every minute, the clock tells connect who listens for events where
// (`listenersOf`), which is where connect listens and nowhere else, then
// takes the events connect read, delivers each here, and settles them
// (`pumpConnectorEvents`). The event types a connection reports, and
// their read actions, are connect's to say (its events.ts); each trigger
// keeps its event's as it was created (trigger-resources.ts).
//
// A message a run sent to a mailbox it watches carries the run's stamp
// (mail-stamps.ts): the run never gets the stamp, and the triggers decide
// from core's own record whether the event is the run's own mail
// (`stampedEventRun`).

/**
 * Starts the runs an event a connection reported starts, then hands it to
 * the runs waiting on a match it has: how many workflows it started (or
 * had started, delivered before). A waiting run or a trigger that may
 * take it another time fails the delivery, after the rest are tried, so
 * connect delivers it again, the same event to each.
 */
export const deliverConnectorEvent = async (
  env: Env,
  input: unknown,
  tally: DeliveryTally = newTally()
): Promise<{ runs: number }> => {
  const delivered = workflowErrors.parse(
    "workflow.invalid",
    deliveredConnectorEventSchema,
    input
  );
  // The run gets the event without the stamp its message carried: what
  // its sender wrote, which only core's own record vouches for.
  const { stamp: _stamp, ...event } = delivered;
  // A hash, so the key (in the audit log too) stays short and says
  // nothing of the event.
  const same = await sha256Hex(JSON.stringify([event.connection, event.id]));
  const stamped = await stampedEventRun(env, delivered);
  tally.stamped = delivered.stamp !== undefined;
  // Triggers first: they never wait on a waiting run's owner's object
  // (event-waits.ts `keyedIn`), nor on how many runs wait.
  const triggered = await startConnectorTriggers(
    env,
    event,
    same,
    stamped
  ).then(
    (started) => ({ started }),
    (error: unknown) => ({ error })
  );
  const routed = await routeConnectorEvent(env, event, stamped?.runId, tally);
  if ("error" in triggered) {
    throw triggered.error;
  }
  if (routed === "retry") {
    throw new Error(`Event ${event.type} didn't reach every waiting run`);
  }
  return triggered.started;
};

/** What one listener is known by: connect listens by each once. */
const listenerKey = (listener: EventListener): string =>
  JSON.stringify([
    listener.type,
    listener.connection,
    listener.resource,
    listener.owner,
    listener.action,
  ]);

/**
 * Every listener, each once, triggers' first, then waits', up to one past
 * `eventListenersMax`, so a caller sees whether some are left out.
 */
const listenersUpToCap = async (env: Env): Promise<EventListener[]> => {
  const [triggers, waits] = await Promise.all([
    triggerListeners(env, eventListenersMax + 1),
    waitListeners(env, eventListenersMax + 1),
  ]);
  const seen = new Set<string>();
  return [...triggers, ...waits].filter((listener) => {
    const key = listenerKey(listener);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
};

/**
 * Who listens for events where, for every event type connections report:
 * each listener once, triggers' first, then waits'. Past
 * `eventListenersMax` the rest are left out and logged: connect stops
 * listening for them (and says so in the audit log), while everyone else
 * goes on hearing their events. A wait whose run reaches it past that is
 * refused (`listened`); one whose listener is left out later times out,
 * and telling its run's owner is GRA-2474's.
 */
export const listenersOf = async (env: Env): Promise<EventListener[]> => {
  const all = await listenersUpToCap(env);
  if (all.length > eventListenersMax) {
    // Telling the owners of the runs whose waits are left out is GRA-2474's.
    log.error("workflow.event_listeners_capped", {
      listeners: all.length,
      kept: eventListenersMax,
    });
  }
  return all.slice(0, eventListenersMax);
};

/**
 * Whether connect is told to listen by each of `wanted`, as the next
 * minute's `listenersOf` tells it: a wait whose run reaches it past the
 * most listeners connect is told of is refused, so its run says why it
 * won't wake (event-waits.ts `enterMatchWait`). A read, not part of the
 * wait's write: what connect is told of is the triggers' and approvals'
 * rows, which the wait's own row doesn't change, and any of them may
 * change a minute later all the same. Two counts while there are no more
 * listeners than connect is told of, as nearly always; past that, the
 * listing connect is told.
 */
export const listened = async (
  env: Env,
  wanted: readonly EventListener[]
): Promise<boolean> => {
  const [triggers, waits] = await Promise.all([
    triggerListenerCount(env),
    waitListenerCount(env),
  ]);
  if (triggers + waits <= eventListenersMax) {
    // Each once in both lists, so none of them is left out.
    return true;
  }
  const all = await listenersUpToCap(env);
  const told = new Set(all.slice(0, eventListenersMax).map(listenerKey));
  return wanted.every((listener) => told.has(listenerKey(listener)));
};

/**
 * Events one clock run delivers, at most: `eventsPerMinute`, fewer in
 * tests (`CONNECTOR_EVENTS_PER_RUN`), and fewer still when those reaching
 * waits spend its share of D1 queries first (`pumpConnectorEvents`).
 */
const eventsPerRun = (env: Env): number => {
  const configured = Number(env.CONNECTOR_EVENTS_PER_RUN);
  return Number.isInteger(configured) && configured > 0
    ? configured
    : eventsPerMinute;
};

/**
 * Delivers one event connect read: `done` once it started its runs,
 * `rejected` when it never will be taken (`workflow.invalid`, or not
 * JSON), `failed` otherwise, to be delivered again later.
 */
const deliverOne = async (
  env: Env,
  { event }: OutboxedConnectorEvent,
  tally: DeliveryTally
): Promise<"done" | "failed" | "rejected"> => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(event);
  } catch {
    log.error("workflow.event_invalid", {});
    return "rejected";
  }
  try {
    await deliverConnectorEvent(env, parsed, tally);
    return "done";
  } catch (error) {
    if (workflowErrors.codeOf(error) === "workflow.invalid") {
      log.error("workflow.event_invalid", errorFields(error));
      return "rejected";
    }
    return "failed";
  }
};

/**
 * Every minute, from the clock: tells connect who listens for
 * events where, then delivers the events it read, in order, until it
 * delivered `eventsPerRun` or spent its share of D1 queries
 * (event-waits.ts `deliveryQueries`), each charged what its delivery made
 * (`deliveryCost`: one read for an event no wait may take), and settles
 * them; the rest wait for the next run, neither tried nor dropped. Those
 * read before are delivered even when telling connect fails.
 */
export const pumpConnectorEvents = async (env: Env): Promise<void> => {
  try {
    await env.CONNECT.syncEventSources(await listenersOf(env));
  } catch (error) {
    log.error("workflow.event_sync_failed", errorFields(error));
  }
  const taken = await env.CONNECT.takeConnectorEvents();
  const settled: Record<"done" | "failed" | "rejected", string[]> = {
    done: [],
    failed: [],
    rejected: [],
  };
  const most = eventsPerRun(env);
  let spent = 0;
  let delivered = 0;
  for (const outboxed of taken) {
    if (spent >= deliveryQueries || delivered >= most) {
      break;
    }
    const tally = newTally();
    // oxlint-disable-next-line no-await-in-loop -- one event at a time
    settled[await deliverOne(env, outboxed, tally)].push(outboxed.id);
    spent += deliveryCost(tally);
    delivered += 1;
  }
  if (taken.length > 0) {
    await env.CONNECT.ackConnectorEvents(settled);
  }
};
