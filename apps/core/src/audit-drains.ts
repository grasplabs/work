import type { AuditEvent } from "@grasp-os/shared/audit";
import { errorName } from "@grasp-os/shared/log";
import { waitUntil } from "cloudflare:workers";

import {
  connectOutbox,
  coreOutbox,
  drainLogged,
  drainMaxBatches,
} from "./audit-outbox.ts";
import type { Held, Outbox } from "./audit-outbox.ts";
import { recordCallEvents } from "./brain-events.ts";
import { loneNotesPerDrain } from "./brain-hand-overs.ts";
import {
  eraseCapturesOfDisconnects,
  stoppedConnectionOf,
} from "./capture-erasures.ts";
import { deleteKeptOfConnections } from "./workflows/event-waits.ts";

// The drains that reach connect's outbox (audit-outbox.ts), each with
// what must be done with connect's events before they leave it: the
// captures of every connection a disconnect stopped erased
// (capture-erasures.ts, GRA-1827), and the events it reported that waits
// may take deleted (workflows/event-waits.ts). Apart from audit-outbox.ts, which
// core's Brain module depends on through its own imports, so that module
// never imports the Brain's.

/**
 * Deletes the kept events of every connection a disconnect among `events`
 * stopped: the disconnects held, all of them, when it fails or has more
 * left than one call deletes (the next drain goes on).
 */
const keptOfDisconnectsDeleted = async (
  env: Env,
  events: readonly AuditEvent[]
): Promise<Held> => {
  const stopped = events.flatMap((event) => {
    const connectionId = stoppedConnectionOf(event);
    return connectionId === undefined ? [] : [{ event, connectionId }];
  });
  try {
    const done = await deleteKeptOfConnections(
      env,
      stopped.map(({ connectionId }) => connectionId)
    );
    return {
      ids: done ? [] : stopped.map(({ event }) => event.id),
      errors: [],
    };
  } catch (error) {
    return {
      ids: stopped.map(({ event }) => event.id),
      errors: [errorName(error)],
    };
  }
};

/**
 * Connect's outbox, with what must be done before its events leave it,
 * and besides: its calls kept as the Brain's events (brain-events.ts),
 * which never fails, then `besides`.
 */
const connectOf = (env: Env, besides?: Outbox["appended"]): Outbox =>
  connectOutbox(
    env,
    async (events) => {
      const [captures, kept] = await Promise.all([
        eraseCapturesOfDisconnects(env, events),
        keptOfDisconnectsDeleted(env, events),
      ]);
      return {
        ids: [...new Set([...captures.ids, ...kept.ids])],
        errors: [...new Set([...captures.errors, ...kept.errors])],
      };
    },
    async (events) => {
      await recordCallEvents(env, events);
      await besides?.(events);
    }
  );

/**
 * Drains every outbox: core's database's and connect's,
 * each on its own, so one that fails (connect unreachable, say) is logged
 * and leaves the others to drain. Returns how many events it appended.
 * The clock calls it, with what connect's events are to tell people
 * (connector-source-notices.ts).
 */
export const drainAuditOutboxes = async (
  env: Env,
  /** What is done with connect's events besides (`Outbox.appended`). */
  connectAppended?: Outbox["appended"]
): Promise<number> => {
  const counts = await Promise.all(
    [
      // The one drain of its invocation that tries notes alone.
      coreOutbox(env, loneNotesPerDrain),
      connectOf(env, connectAppended),
    ].map(async (outbox) => await drainLogged(env, outbox, drainMaxBatches))
  );
  return counts.reduce((total, count) => total + count, 0);
};

/**
 * Drains connect's outbox soon, one batch, in the background: after a
 * change connect recorded in its own outbox (an AI provider's key), so its
 * event reaches the log a moment later rather than at the clock's next
 * drain. A drain that fails is logged; the clock drains it later.
 */
export const drainConnectOutboxSoon = (env: Env): void => {
  waitUntil(drainLogged(env, connectOf(env), 1));
};
