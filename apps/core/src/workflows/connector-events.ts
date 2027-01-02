import {
  connectorEventDayMs,
  eventListenersMax,
} from "@grasp-os/shared/connector-events";
import type {
  EventListener,
  OutboxedConnectorEvent,
} from "@grasp-os/shared/connector-events";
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
import { clockPeriods } from "@grasp-os/workerflow/clock";

import {
  connectionsTo,
  hiddenAmong,
  hiddenEntries,
} from "../connections/hidden-connectors.ts";
import { classesOn } from "../connections/tool-classes.ts";
import { queriesPerInvocationMax } from "../db/d1.ts";
import { countedWork } from "./clock-batch.ts";
import {
  connectorTakers,
  startConnectorTrigger,
  triggerListenerCount,
  triggerListeners,
} from "./connector-triggers.ts";
import type { Outcome, Taker } from "./connector-triggers.ts";
import {
  connectorEventsInUse,
  deliveryQueries,
  eventsPerMinute,
  routeConnectorEvent,
  waitListenerCount,
  waitListeners,
} from "./event-waits.ts";
import { stampedEventRun } from "./mail-stamps.ts";
import { runsRoom } from "./starts.ts";

// Events connections report, to independent workflows' connector
// triggers (connector-triggers.ts) and to the runs waiting on a match
// they have (event-waits.ts), each by its own grants. Connect can't
// reach core, so core drives it, as it drains connect's audit outbox:
// every minute, the clock tells connect who listens for events where
// (`listenersOf`), which is where connect listens and nowhere else, then
// takes the events connect read, delivers each here, and settles them
// (`pumpConnectorEvents`); a burst it takes up again in seconds, telling
// connect nothing then. The event types a connection reports, and
// their read actions, are connect's to say (its events/event-listening.ts);
// each trigger keeps its event's as it was created (trigger-resources.ts).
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
 * Most times one kind of listener is read again without hidden ones: each
 * time takes more than `eventListenersMax` on connectors that are off.
 */
const listenerRetriesMax = 5;

/**
 * Every listener, each once, triggers' first, then waits', up to one past
 * `eventListenersMax` of each read, so a caller sees whether some are left
 * out. None on a connection whose entry an admin hid: where those fill a
 * read, that read alone is made again without them, so they take no one's
 * place, at most `listenerRetriesMax` times. Connect is asked of each
 * connection once.
 */
const listenersUpToCap = async (env: Env): Promise<EventListener[]> => {
  const most = eventListenersMax + 1;
  const entries = await hiddenEntries(env);
  const hidden = new Set<string>();
  const visible = new Set<string>();
  const offeredOf = async (
    read: typeof triggerListeners
  ): Promise<EventListener[]> => {
    for (let retries = 0; ; retries += 1) {
      // oxlint-disable-next-line no-await-in-loop -- a read again leaves out what the last found hidden
      const listeners = await read(env, most, [...hidden]);
      const unknown = listeners
        .map(({ connection }) => connection)
        .filter((id) => !visible.has(id));
      // oxlint-disable-next-line no-await-in-loop -- as above
      const found = await connectionsTo(env, entries, unknown);
      for (const id of unknown) {
        (found.has(id) ? hidden : visible).add(id);
      }
      if (
        found.size === 0 ||
        listeners.length < most ||
        retries === listenerRetriesMax
      ) {
        return listeners.filter(({ connection }) => visible.has(connection));
      }
    }
  };
  const triggers = await offeredOf(triggerListeners);
  const waits = await offeredOf(waitListeners);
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
 * and telling its run's owner is GRA-2474's. None on a connection whose
 * entry an admin hid: connect reads nothing there, so no trigger starts on
 * it and no wait hears it until the entry is offered again.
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

// Trigger starts get 300 of the 1,000 D1 queries one alarm may make
// (`queriesPerInvocationMax`). The cost of
// each turn depends on its bindings and outcome. The "a minute's delivery"
// tests in connector-event-waits.test.ts measure those paths through D1.
// countedWork reserves a full drain for each potential audit outbox write,
// even when a conditional insert stores nothing.
//
// A turn can start with 299 queries already spent. Allow the last turn
// all of triggerStartQueries, including 64 bindings, fixed work and drains.
// Listeners, hidden entries and event use take six queries, and reading the
// triggers' and the waits' listeners again without hidden ones at most
// `listenerRetriesMax` each, ten more. With 190 for routing, the alarm
// needs at most 16 + 299 + 320 + 190 = 825.

/** The minute's share of an invocation's D1 queries, for trigger starts. */
export const startQueries = (queriesPerInvocationMax * 3) / 10;

/** What starting the minute's triggers left to do. */
interface Started {
  /** Events to deliver again whole: a trigger's start may go another time. */
  failed: Set<string>;
  /** Events the share ran out before: taken again by the next run, as they are. */
  left: Set<string>;
  /** Each event's stamp, as its triggers read it: its routing reuses it. */
  stampedOf: Map<string, Stamped>;
  /** Whether any trigger's turn is to go another time. */
  retried: boolean;
}

/**
 * The starts a minute's share pays for, about (the "a minute's delivery"
 * tests measure it): the room for live runs a run asked for sooner leaves
 * each workflow, so the minute's own run finds room for all it can start.
 */
export const startsPerMinute = 12;

/** How soon a backlog the share for starts left is taken up again, as `runDue`'s. */
const backlogAgainMs = 5000;

/**
 * How late in its minute a run may still be asked for sooner: one under way
 * as the next minute begins delays that minute's own run, and with it
 * telling connect who listens (`syncSources`), by which new mail is read.
 */
const soonerUntilMs = 45_000;

/**
 * `taker`'s turn at `heard` (`startConnectorTrigger`); one that throws
 * before its start's own refusals take it (its input mapping unreadable,
 * core's database failing) is logged and tried again with the event,
 * never keeping the event's other triggers from their turns.
 */
const turnAt = async (
  env: Env,
  taker: Taker,
  heard: Read["read"],
  stamped: Stamped
): Promise<Outcome> => {
  try {
    return await startConnectorTrigger(env, taker, heard, stamped);
  } catch (error) {
    log.error("workflow.trigger_failed", {
      type: "connector",
      trigger: taker.id,
      // A parse error's message quotes what it couldn't parse.
      ...(error instanceof SyntaxError ? {} : errorFields(error)),
    });
    return "retry";
  }
};

/**
 * Whether a run asked for `sooner` may give a trigger its turn: only while
 * its workflow has more room for live runs than the minute's own run may
 * fill (`startsPerMinute`). Each workflow's room is read once, and each turn
 * given counted against it.
 */
const roomBeyondMinute = (env: Env): ((taker: Taker) => Promise<boolean>) => {
  const rooms = new Map<string, number>();
  return async ({ workflowId, principal }) => {
    const key = JSON.stringify([workflowId, principal]);
    const room = rooms.get(key) ?? (await runsRoom(env, workflowId, principal));
    const more = room > startsPerMinute;
    rooms.set(key, more ? room - 1 : room);
    return more;
  };
};

/**
 * The turn of each of `takers` at `heard`, one after another, until `spent`
 * reaches the share for starts, but for those that `mayStart` refuses.
 */
const turnsAt = async (
  env: Env,
  takers: readonly Taker[],
  heard: Read["read"],
  stamped: Stamped,
  spent: () => number,
  mayStart: (taker: Taker) => Promise<boolean>
): Promise<{
  /** Whether a turn came to an end. */
  moved: boolean;
  /** Whether a turn is to go another time. */
  retry: boolean;
  /** Whether some had no turn. */
  stopped: boolean;
}> => {
  const turns = { moved: false, retry: false, stopped: false };
  for (const taker of takers) {
    if (spent() >= startQueries) {
      return { ...turns, stopped: true };
    }
    // oxlint-disable-next-line no-await-in-loop -- one turn at a time, each charged
    if (await mayStart(taker)) {
      // oxlint-disable-next-line no-await-in-loop -- as above
      const outcome = await turnAt(env, taker, heard, stamped);
      turns[outcome === "retry" ? "retry" : "moved"] = true;
    } else {
      turns.stopped = true;
    }
  }
  return turns;
};

/**
 * Starts the triggers of each of `read` whose triggers haven't started,
 * in the order connect hands them (oldest due first), one trigger's turn
 * at a time, while the minute's share lasts (`startQueries`): each turn
 * is charged the D1 queries it made, counted on a copy of `env` whose `DB`
 * counts them, plus a reserve for possible audit drains (`countedWork`).
 * Once the share is spent, no other turn starts:
 * the event it stopped in, and every event after it, is left as connect
 * handed it (`left`), not acknowledged, neither routed nor settled, so
 * connect hands it to the next run, counting no attempt; the
 * triggers that started drop out of its takers then (`connectorTakers`),
 * and those held back take their turn again first. An event cut off
 * where it was the minute's first to take turns, none of them getting
 * anywhere (each to be tried again: held back at its hourly limit or for
 * a refusal that may pass, core failing), is delivered again (`failed`), its attempt counted: left, it
 * would spend every minute's share the same way, and connect would never
 * give up on it. An event all of whose triggers had their turn, one of
 * which may go another time, is delivered again whole (`failed`).
 *
 * A run asked for `sooner` only takes what the minute's own run would leave
 * over, so no event waits longer for it than without it: a trigger whose
 * workflow has no more room than that run may fill (`startsPerMinute`) has
 * no turn, and an event that couldn't start all its triggers is `left`,
 * never `failed`, which would make it wait a minute or more.
 */
const triggersStarted = async (
  counted: Env,
  read: readonly Read[],
  spent: () => number,
  sooner: boolean
): Promise<Started> => {
  const started: Started = {
    failed: new Set(),
    left: new Set(),
    stampedOf: new Map(),
    retried: false,
  };
  /** Delivers event `id` again, as a trigger of it is to go another time. */
  const retry = (id: string): void => {
    started.retried = true;
    (sooner ? started.left : started.failed).add(id);
  };
  const mayStart = sooner
    ? roomBeyondMinute(counted)
    : async () => await Promise.resolve(true);
  const fresh = read.filter(({ outboxed: each }) => !each.triggered);
  let takers: Taker[][];
  try {
    takers = await connectorTakers(
      counted,
      fresh.map(({ read: { event, same } }) => ({ event, same }))
    );
  } catch (error) {
    log.error("workflow.trigger_failed", errorFields(error));
    for (const { outboxed: each } of fresh) {
      retry(each.id);
    }
    return started;
  }
  // Whether an event before took turns this minute.
  let turned = false;
  for (const [place, { outboxed: each, read: delivered }] of fresh.entries()) {
    const its = takers[place] ?? [];
    if (its.length > 0 && spent() >= startQueries) {
      started.left.add(each.id);
      continue;
    }
    const first = !turned;
    try {
      const stamped =
        its.length === 0
          ? undefined
          : // oxlint-disable-next-line no-await-in-loop -- one event at a time
            await stampedEventRun(counted, delivered.delivered);
      if (its.length > 0) {
        started.stampedOf.set(each.id, stamped);
      }
      // oxlint-disable-next-line no-await-in-loop -- as above
      const turns = await turnsAt(
        counted,
        its,
        delivered,
        stamped,
        spent,
        mayStart
      );
      turned ||= turns.moved || turns.retry;
      // The minute's first to take turns, which spent its share on turns
      // that all go another time.
      const stuck = first && turns.retry && !turns.moved;
      if (turns.retry && (stuck || !turns.stopped)) {
        retry(each.id);
      } else if (turns.stopped) {
        // Taken again by the next run, its started triggers left out then.
        started.left.add(each.id);
      }
      started.retried ||= turns.retry;
    } catch (error) {
      log.error("workflow.trigger_failed", errorFields(error));
      retry(each.id);
    }
  }
  return started;
};

/**
 * Routes `each` to waiting runs (`routeConnectorEvent`), its stamp read
 * if its triggers didn't read it now (`stampedOf`): whether it is done, and
 * the D1 queries it made, counted on a copy of `env` whose `DB` counts
 * them (a proxy, so the env stays its object's own).
 */
const routedOne = async (
  env: Env,
  each: Read,
  stampedOf: Started["stampedOf"]
): Promise<{ done: boolean; queries: number }> => {
  const { counted, spent } = countedWork(env);
  try {
    // Read already, and most often of no run: its entry says so.
    const { id } = each.outboxed;
    const run = stampedOf.has(id)
      ? stampedOf.get(id)
      : await stampedEventRun(counted, each.read.delivered);
    const outcome = await routeConnectorEvent(
      counted,
      each.read.event,
      run?.runId
    );
    return { done: outcome !== "retry", queries: spent() };
  } catch (error) {
    log.error("workflow.event_route_failed", errorFields(error));
    return { done: false, queries: spent() };
  }
};

/**
 * Settles `read` (put-off events first) once their triggers started
 * (`triggers`): routes those with a use (`used`) while the minute's share
 * of D1 queries lasts, puts the rest off; one past its day (`late`) is
 * put off without routing, a put-off one already dropped. One whose
 * routing failed after its triggers started is put off as well, so only
 * its routing is tried again, its attempts counted in the second queue;
 * one whose triggers failed is delivered again whole (`failed`).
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
    triggers: Started;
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
      const { done, queries } = await routedOne(env, each, triggers.stampedOf);
      spent += queries;
      if (failedBefore) {
        // Delivered again whole, its triggers with it.
        settled.failed.push(id);
      } else if (done) {
        settled.done.push(id);
      } else if (triggered) {
        // Tried again in the second queue, its attempts counted.
        settled.failed.push(id);
      } else {
        // Its triggers started: its routing alone is tried again, in the
        // second queue, where its attempts count, its triggers never
        // started twice and its page committed as it goes.
        settled.triggered.push(id);
      }
    }
  }
};

/**
 * Tells connect who listens for events where, and the classes on for
 * anyone; connect then reads the sources due. One that fails is logged:
 * what was read before is delivered all the same.
 */
const syncSources = async (env: Env): Promise<void> => {
  try {
    await env.CONNECT.syncEventSources({
      listeners: await listenersOf(env),
      classesOn: await classesOn(env),
    });
  } catch (error) {
    log.error("workflow.event_sync_failed", errorFields(error));
  }
};

/**
 * Every minute, and sooner while a burst lasts (below), from the clock
 * (`at`, its time): tells connect who
 * listens for events where, and the classes on for anyone, by which
 * connect weighs a poll the vendor refuses (`classesOn`), takes the
 * events it read, and settles them.
 * Those read before are delivered even when telling connect fails.
 *
 * Connect hands two queues (connect's events/event-outbox.ts
 * `takeConnectorEvents`): events whose triggers haven't started, oldest first,
 * and events whose triggers started and whose routing to waiting runs was put
 * off (`triggered`), each connection's oldest first. Triggers are never held
 * back by waits: the events of the first queue start their triggers, in
 * the order connect hands them, while the minute's share of D1 queries for
 * starts lasts (`startQueries`, `triggersStarted`); those it doesn't reach
 * are taken again by the next run, counting no attempt. Routing to waits spends the
 * minute's share of D1 queries (event-waits.ts `deliveryQueries`), each
 * event charged the queries its routing actually made: the put-off ones
 * first, then those just triggered, only those with a use
 * (`connectorEventsInUse`, one query for all of them: a filter, the
 * routing's own statements the authority). Once the share is spent, an
 * event just triggered is put off (`triggered`: its triggers don't start
 * again), and a put-off one waits for the next minute where it is. An
 * event first read more than a day ago (`connectorEventDayMs`) is routed no
 * more: its waits have taken what they would, and its takes and
 * refusals are gone; a put-off one is dropped (`expired`, audited by
 * connect with how many a connection), and one not yet triggered (a
 * backlog a day long) is put off once its triggers start, so the next
 * minute drops it the same way. One on a connection whose entry an admin
 * hid since it was read is dropped too (`done`).
 *
 * Resolves to when it next needs to run: in a few seconds where events are
 * left and no trigger's turn is to go another time, as the clock's other
 * queues do with a backlog (clock-batch.ts `runDue`), each run with a share
 * of its own (`triggersStarted`), but for the minute's last seconds
 * (`soonerUntilMs`). Otherwise at its next
 * minute, as also once it put an event off: so a minute still puts off at
 * most the events of one take, as connect's outbox counts on. Such a
 * `sooner` run delivers only: connect is told who listens, and reads the
 * vendors, once a minute, as their limits are set for.
 */
export const pumpConnectorEvents = async (
  source: Env,
  at: Date = new Date(),
  sooner = false
): Promise<Date | undefined> => {
  const started = Date.now();
  const { counted: env, spent } = countedWork(source);
  if (!sooner) {
    await syncSources(env);
  }
  const outboxed = await env.CONNECT.takeConnectorEvents();
  if (outboxed.length === 0) {
    return undefined;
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
  const readable: Read[] = [];
  for (const each of taken) {
    if ("rejected" in each) {
      settled.rejected.push(each.outboxed.id);
    } else {
      readable.push(each);
    }
  }
  // One read before an admin hid its connection's entry reaches nobody: it
  // is settled as delivered, never kept for when the entry is offered again.
  const hidden = await hiddenAmong(
    env,
    readable.map(({ read: { event } }) => event.connection)
  );
  const read: Read[] = [];
  for (const each of readable) {
    if (hidden.has(each.read.event.connection)) {
      settled.done.push(each.outboxed.id);
    } else {
      read.push(each);
    }
  }
  // Routed no more past its day: a put-off one dropped, one just
  // triggered put off, so the next minute drops it as any put-off one.
  const since = at.getTime() - connectorEventDayMs;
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
  // Triggers first, then routing while the share lasts; an event whose
  // triggers' share ran out is neither routed nor settled.
  const beforeStarts = spent();
  const triggers = await triggersStarted(
    env,
    read,
    () => spent() - beforeStarts,
    sooner
  );
  await routedAll(
    env,
    read.filter(({ outboxed: each }) => !triggers.left.has(each.id)),
    { used, late, triggers },
    settled
  );
  await env.CONNECT.ackConnectorEvents(settled);
  const acknowledged = Object.values(settled).reduce(
    (sum, ids) => sum + ids.length,
    0
  );
  log.info("workflow.clock_batch", {
    task: "connector_events",
    queries: spent(),
    processed: acknowledged,
    deferred: outboxed.length - acknowledged + settled.triggered.length,
    oldestEventMs:
      at.getTime() - Math.min(...outboxed.map((each) => each.createdAt)),
    elapsedMs: Date.now() - started,
  });
  const again = at.getTime() + backlogAgainMs;
  const until =
    Math.floor(at.getTime() / clockPeriods.minute) * clockPeriods.minute +
    soonerUntilMs;
  // Asked for even where a sooner run started nothing: what it left waits
  // for room (`roomBeyondMinute`), which any run that ends may make. A run
  // that took longer than the wait is followed at once: by now, then.
  return triggers.left.size > 0 &&
    !triggers.retried &&
    settled.triggered.length === 0 &&
    Math.max(again, Date.now()) < until
    ? new Date(again)
    : undefined;
};
