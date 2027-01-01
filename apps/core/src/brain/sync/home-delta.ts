import { brainDeltaConnectionsMax } from "@grasp-os/shared/brain-sync";
import { errorFields, log } from "@grasp-os/shared/log";
import { drizzle } from "drizzle-orm/d1";

import { spend, stoppedFor } from "./budget.ts";
import type { Budget } from "./budget.ts";
import type { AtConnect } from "./connections.ts";
import { applyOutboxedBrainPages } from "./pages.ts";
import { homeDeltaSyncTypes } from "./taken.ts";

// One person's mail and calendars synced on demand, for their Home.

/** Tight bounds for an on-demand Home delta sync (`syncPersonalHomeDelta`). */
const homeDeltaCallsMax = 150;

const homeDeltaMaxPasses = 2;

/**
 * Fast, bounded on-demand delta sync for one person's Home-enabled personal
 * mail and calendar connections (`HomeRpc.makeBrief`): wakes quiet sources in
 * connect (respecting rate-limit and error backoff), pulls at most 2 pages per
 * source within a tight subrequest budget, and applies them straight into the
 * person's personal Brain store. Strictly non-fatal: logs and returns on any
 * error or budget limit so "Look again" always proceeds on existing Brain
 * state. Answers the connections whose newest items it didn't bring in: after
 * a failure, all of them.
 */
export const syncPersonalHomeDelta = async (
  env: Env,
  personId: string,
  connectionIds: readonly string[]
): Promise<ReadonlySet<string>> => {
  const asked = [...new Set(connectionIds)];
  const connections = asked.slice(0, brainDeltaConnectionsMax);
  const past = asked.slice(brainDeltaConnectionsMax);
  if (connections.length === 0 || homeDeltaSyncTypes.length === 0) {
    return new Set(past);
  }
  const db = drizzle(env.DB);
  const budget: Budget = { left: homeDeltaCallsMax };
  const leaseId = crypto.randomUUID();
  const atConnect: AtConnect = {
    named: new Set(connections),
    personal: new Map(),
    erasable: new Set(),
    polledAll: true,
  };
  // What the last pass left: each pass goes on where the one before stopped.
  let left: string[] = [];
  const notApplied = new Set<string>();
  try {
    for (let pass = 0; pass < homeDeltaMaxPasses; pass += 1) {
      spend(budget, 1);
      // oxlint-disable-next-line no-await-in-loop -- at most 2 bounded delta passes
      const { pages, behind } = await env.CONNECT.syncBrainDelta({
        ownerUserId: personId,
        connections,
        syncs: [...homeDeltaSyncTypes],
      });
      left = behind;
      if (pages.length === 0) {
        break;
      }
      // oxlint-disable-next-line no-await-in-loop -- apply and ack before checking page 2
      const taken = await applyOutboxedBrainPages(
        env,
        db,
        budget,
        leaseId,
        atConnect,
        pages,
        // The brief this sync is for is the refresh: no mark for another.
        false
      );
      for (const id of taken.behind) {
        notApplied.add(id);
      }
      if (taken.settled === 0 || !taken.read.some(({ goesOn }) => goesOn)) {
        break;
      }
    }
    return new Set([...past, ...left, ...notApplied]);
  } catch (error) {
    if (stoppedFor(error, "budget")) {
      log.info("home.delta_sync_budget_spent", { personId });
    } else {
      log.warn("home.delta_sync_failed", {
        personId,
        ...errorFields(error),
      });
    }
    return new Set(asked);
  }
};
