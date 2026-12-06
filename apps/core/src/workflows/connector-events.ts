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
import type {
  ConnectorEvent,
  DeliveredConnectorEvent,
} from "@grasp-os/shared/workflows";

import { countingQueries } from "../db/d1.ts";
import {
  startConnectorTriggers,
  triggerListenerCount,
  triggerListeners,
} from "./connector-triggers.ts";
import {
  connectorEventsInUse,
  deliveryQueries,
  eventsPerMinute,
  keptWindowMs,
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

/** A delivered connector event, read: as runs get it, under its ID. */
interface Delivered {
  delivered: DeliveredConnectorEvent;
  /** What runs get: without the stamp its message carried. */
  event: ConnectorEvent;
  /** Its ID for triggers: a hash, short, saying nothing of the event. */
  same: string;
}

/** Reads `input` as a delivered connector event (`workflow.invalid` otherwise). */
const deliveredOf = async (input: unknown): Promise<Delivered> => {
  const delivered = workflowErrors.parse(
    "workflow.invalid",
    deliveredConnectorEventSchema,
    input
  );
  // The run gets the event without the stamp its message carried: what
  // its sender wrote, which only core's own record vouches for.
  const { stamp: _stamp, ...event } = delivered;
  const same = await sha256Hex(JSON.stringify([event.connection, event.id]));
  return { delivered, event, same };
};

/** The run whose own mail `read` is, as core's own record says, if any. */
type Stamped = Awaited<ReturnType<typeof stampedEventRun>>;

/**
 * Starts the runs an event a connection reported starts, then hands it to
 * the runs waiting on a match it has, at once: how many workflows it
 * started (or had started, delivered before). A waiting run or a trigger
 * that may take it another time fails the delivery, after the rest are
 * tried, so it is delivered again, the same event to each. The minute's
 * delivery (`pumpConnectorEvents`) puts the routing off when its share is
 * spent.
 */
export const deliverConnectorEvent = async (
  env: Env,
  input: unknown,
  tally: DeliveryTally = newTally()
): Promise<{ runs: number }> => {
  const read = await deliveredOf(input);
  const stamped = await stampedEventRun(env, read.delivered);
  // Triggers first: they never wait on a waiting run's owner's object
  // (event-waits.ts `keyedIn`), nor on how many runs wait.
  const triggered = await startConnectorTriggers(
    env,
    read.event,
    read.same,
    stamped
  ).then(
    (started) => ({ started }),
    (error: unknown) => ({ error })
  );
  const outcome = await routeConnectorEvent(
    env,
    read.event,
    stamped?.runId,
    tally
  );
  if ("error" in triggered) {
    throw triggered.error;
  }
  if (outcome === "retry") {
    throw new Error(`Event ${read.event.type} didn't reach every waiting run`);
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
 * Trigger starts one clock run makes, at most: `eventsPerMinute` (connect
 * hands no more at once), fewer in tests (`CONNECTOR_EVENTS_PER_RUN`).
 */
const eventsPerRun = (env: Env): number => {
  const configured = Number(env.CONNECTOR_EVENTS_PER_RUN);
  return Number.isInteger(configured) && configured > 0
    ? configured
    : eventsPerMinute;
};

/** How the minute settles each event it took (connect's `ConnectorEventsAck`). */
type Settled = Record<
  "done" | "failed" | "triggered" | "expired" | "rejected",
  string[]
>;

/** One taken event, read, or why not. */
type Taken =
  | { outboxed: OutboxedConnectorEvent; read: Delivered }
  | { outboxed: OutboxedConnectorEvent; rejected: true };

/** Reads each taken event: one never to be taken is rejected, logged. */
const takenOf = async (
  outboxed: readonly OutboxedConnectorEvent[]
): Promise<Taken[]> =>
  await Promise.all(
    outboxed.map(async (each): Promise<Taken> => {
      try {
        return {
          outboxed: each,
          read: await deliveredOf(JSON.parse(each.event)),
        };
      } catch (error) {
        log.error(
          "workflow.event_invalid",
          error instanceof SyntaxError ? {} : errorFields(error)
        );
        return { outboxed: each, rejected: true };
      }
    })
  );

/** A taken event, read. */
interface Read {
  outboxed: OutboxedConnectorEvent;
  read: Delivered;
}

/**
 * Starts the triggers of each of `read` whose triggers haven't started,
 * as before waits came: those that failed, and each one's stamp, which
 * its routing reuses.
 */
const triggersStarted = async (
  env: Env,
  read: readonly Read[]
): Promise<{ failed: Set<string>; stampedOf: Map<string, Stamped> }> => {
  const failed = new Set<string>();
  const stampedOf = new Map<string, Stamped>();
  for (const { outboxed: each, read: delivered } of read) {
    if (each.triggered) {
      continue;
    }
    try {
      // oxlint-disable-next-line no-await-in-loop -- one event at a time
      const stamped = await stampedEventRun(env, delivered.delivered);
      stampedOf.set(each.id, stamped);
      // oxlint-disable-next-line no-await-in-loop -- as above
      await startConnectorTriggers(
        env,
        delivered.event,
        delivered.same,
        stamped
      );
    } catch {
      failed.add(each.id);
    }
  }
  return { failed, stampedOf };
};

/**
 * Routes `each` to waiting runs (`routeConnectorEvent`), its stamp read
 * if its triggers didn't read it now (`stamped`): whether it is done, and
 * the D1 queries it made, counted on a copy of `env` whose `DB` counts
 * them (a proxy, so the env stays its object's own).
 */
const routedOne = async (
  env: Env,
  each: Read,
  stamped: Stamped | undefined
): Promise<{ done: boolean; queries: number }> => {
  const counting = countingQueries(env.DB);
  const counted = new Proxy(env, {
    get: (target, key): unknown =>
      key === "DB" ? counting.db : Reflect.get(target, key),
  });
  try {
    const run =
      stamped ?? (await stampedEventRun(counted, each.read.delivered));
    const outcome = await routeConnectorEvent(
      counted,
      each.read.event,
      run?.runId,
      newTally()
    );
    return { done: outcome !== "retry", queries: counting.queries() };
  } catch (error) {
    log.error("workflow.event_route_failed", errorFields(error));
    return { done: false, queries: counting.queries() };
  }
};

/**
 * Settles `read` (put-off events first) once their triggers started
 * (`triggers`): routes those with a use (`used`) while the minute's share
 * of D1 queries lasts, puts the rest off; one past its day (`late`) is
 * put off without routing, a put-off one already dropped.
 */
const routedAll = async (
  env: Env,
  read: readonly Read[],
  {
    used,
    late,
    triggers,
  }: {
    used: ReadonlySet<Read>;
    late: ReadonlySet<Read>;
    triggers: Awaited<ReturnType<typeof triggersStarted>>;
  },
  settled: Settled
): Promise<void> => {
  let spent = 0;
  const routeFirst = [
    ...read.filter(({ outboxed: each }) => each.triggered),
    ...read.filter(({ outboxed: each }) => !each.triggered),
  ];
  for (const each of routeFirst) {
    const { id, triggered } = each.outboxed;
    const failedBefore = triggers.failed.has(id);
    if (triggered && late.has(each)) {
      // Dropped already (`expired`).
    } else if (!used.has(each)) {
      // Nothing to route: done once its triggers started.
      settled[failedBefore ? "failed" : "done"].push(id);
    } else if (spent >= deliveryQueries || late.has(each)) {
      // Its routing waits: a just-triggered one in the second queue, a
      // put-off one where it is, one whose triggers failed delivered
      // again whole.
      if (failedBefore) {
        settled.failed.push(id);
      } else if (!triggered) {
        settled.triggered.push(id);
      }
    } else {
      // oxlint-disable-next-line no-await-in-loop -- one event at a time
      const { done, queries } = await routedOne(
        env,
        each,
        triggers.stampedOf.get(id)
      );
      spent += queries;
      settled[done && !failedBefore ? "done" : "failed"].push(id);
    }
  }
};

/**
 * Every minute, from the clock (`at`, its time): tells connect who
 * listens for events where, takes the events it read, and settles them.
 * Those read before are delivered even when telling connect fails.
 *
 * Connect hands two queues (connect's events.ts `takeConnectorEvents`):
 * events whose triggers haven't started, oldest first, and events whose
 * triggers started and whose routing to waiting runs was put off
 * (`triggered`), each connection's oldest first. Triggers are never held
 * back by waits: every event of the first queue starts its triggers, as
 * many as connect hands at once (`eventsPerRun`), as before waits came,
 * their queries not counted, as then. Routing to waits spends the
 * minute's share of D1 queries (event-waits.ts `deliveryQueries`), each
 * event charged the queries its routing actually made: the put-off ones
 * first, then those just triggered, only those with a use
 * (`connectorEventsInUse`, one query for all of them: a filter, the
 * routing's own statements the authority). Once the share is spent, an
 * event just triggered is put off (`triggered`: its triggers don't start
 * again), and a put-off one waits for the next minute where it is. An
 * event first read more than a day ago (`keptWindowMs`) is routed no
 * more: its waits have taken what they would, and its takes and
 * refusals are gone; a put-off one is dropped (`expired`, audited by
 * connect with how many a connection), and one not yet triggered (a
 * backlog a day long) is put off once its triggers start, so the next
 * minute drops it the same way.
 */
export const pumpConnectorEvents = async (
  env: Env,
  at: Date = new Date()
): Promise<void> => {
  try {
    await env.CONNECT.syncEventSources(await listenersOf(env));
  } catch (error) {
    log.error("workflow.event_sync_failed", errorFields(error));
  }
  const outboxed = await env.CONNECT.takeConnectorEvents();
  if (outboxed.length === 0) {
    return;
  }
  const settled: Settled = {
    done: [],
    failed: [],
    triggered: [],
    expired: [],
    rejected: [],
  };
  const taken = await takenOf([
    ...outboxed
      .filter(({ triggered }) => !triggered)
      .slice(0, eventsPerRun(env)),
    ...outboxed.filter(({ triggered }) => triggered),
  ]);
  const read: Read[] = [];
  for (const each of taken) {
    if ("rejected" in each) {
      settled.rejected.push(each.outboxed.id);
    } else {
      read.push(each);
    }
  }
  // Routed no more past its day: a put-off one dropped, one just
  // triggered put off, so the next minute drops it as any put-off one.
  const since = at.getTime() - keptWindowMs;
  const late = new Set(
    read.filter(({ outboxed: each }) => each.createdAt <= since)
  );
  for (const each of late) {
    if (each.outboxed.triggered) {
      settled.expired.push(each.outboxed.id);
    }
  }
  const inUse = await connectorEventsInUse(
    env,
    read.map(({ read: { event } }) => event)
  );
  const used = new Set(read.filter((_, place) => inUse[place] === true));
  // Triggers first, then routing while the share lasts.
  const triggers = await triggersStarted(env, read);
  await routedAll(env, read, { used, late, triggers }, settled);
  await env.CONNECT.ackConnectorEvents(settled);
};
