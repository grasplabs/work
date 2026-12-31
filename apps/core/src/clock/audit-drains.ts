import type { AuditEvent } from "@grasp-os/shared/audit";
import { errorName } from "@grasp-os/shared/log";
import { waitUntil } from "cloudflare:workers";

import {
  connectOutbox,
  coreOutbox,
  drainLogged,
  drainMaxBatches,
} from "../audit/outbox.ts";
import type { Held, Outbox } from "../audit/outbox.ts";
import { recordCallEvents } from "../brain/call-events.ts";
import { loneNotesPerDrain } from "../brain/handover-notes.ts";
import { recheckConnectionSources } from "../connections/audiences.ts";
import {
  eraseCapturesOfDisconnects,
  stoppedConnectionOf,
} from "../connections/captures/erasures.ts";
import { forgetRemovedConnectors } from "../connections/removed-connectors.ts";
import { noticeSources } from "../workflows/connector-source-notices.ts";
import { deleteKeptOfConnections } from "../workflows/event-waits.ts";

// The drains that reach connect's outbox (audit/outbox.ts), each with
// what must be done with connect's events before they leave it: open
// Apps told to recheck access after a connection change, the captures
// of every connection a disconnect stopped erased
// (connections/captures/erasures.ts, GRA-1827), the events it reported that
// waits may take deleted (workflows/event-waits.ts), what core keeps of a
// connector an admin removed deleted (connections/removed-connectors.ts), and
// whoever a source it stopped reading concerns told
// (workflows/connector-source-notices.ts). It is done by every drain of
// connect's outbox, as connect says each once: a drain without it would lose
// what it passed over. Apart from audit/outbox.ts, which core's Brain module
// depends on through its own imports, so that module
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
 * Shared disconnects already recheck open Apps when the audience goes
 * (connections/captures/shared-reads.ts). A personal disconnect or a shared
 * sign-in expiring changes no audience. A connector move can expire many
 * sign-ins in one event (connect's mcp/server-providers.ts).
 */
const recheckApps = async (
  env: Env,
  events: readonly AuditEvent[]
): Promise<Held> => {
  const disconnected: string[] = [];
  const reauth: string[] = [];
  const ids: string[] = [];
  let moved = false;
  for (const event of events) {
    const stopped = stoppedConnectionOf(event);
    if (stopped !== undefined && event.detail.scope === "personal") {
      disconnected.push(stopped);
    } else if (
      event.action === "connection.needs_reauth" &&
      event.target?.type === "connection"
    ) {
      reauth.push(event.target.id);
    } else if (
      (event.action === "connector.moved" ||
        event.action === "connector.client_entered") &&
      typeof event.detail.needsReauth === "number" &&
      event.detail.needsReauth > 0
    ) {
      moved = true;
    } else {
      continue;
    }
    ids.push(event.id);
  }
  try {
    if (ids.length > 0) {
      await recheckConnectionSources(env, disconnected, moved ? null : reauth);
    }
    return { ids: [], errors: [] };
  } catch (error) {
    return { ids, errors: [errorName(error)] };
  }
};

/**
 * Connect's outbox, with what must be done before its events leave it,
 * and besides: its calls kept as the Brain's events (brain/call-events.ts),
 * which never fails.
 */
const connectOf = (env: Env): Outbox =>
  connectOutbox(
    env,
    async (events) => {
      const held = await Promise.all([
        recheckApps(env, events),
        eraseCapturesOfDisconnects(env, events),
        keptOfDisconnectsDeleted(env, events),
        forgetRemovedConnectors(env, events),
        noticeSources(env, events),
      ]);
      return {
        ids: [...new Set(held.flatMap(({ ids }) => ids))],
        errors: [...new Set(held.flatMap(({ errors }) => errors))],
      };
    },
    async (events) => {
      await recordCallEvents(env, events);
    }
  );

/**
 * Drains every outbox: core's database's and connect's,
 * each on its own, so one that fails (connect unreachable, say) is logged
 * and leaves the others to drain. Returns how many events it appended.
 * The clock calls it.
 */
export const drainAuditOutboxes = async (env: Env): Promise<number> => {
  const counts = await Promise.all(
    [
      // The one drain of its invocation that tries notes alone.
      coreOutbox(env, loneNotesPerDrain),
      connectOf(env),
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
