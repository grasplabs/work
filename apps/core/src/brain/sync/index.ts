import { drizzle } from "drizzle-orm/d1";

import { asFarAsItGoes } from "./budget.ts";
import type { Budget, FailedErasures } from "./budget.ts";
import { refreshPersonal, syncAtConnect } from "./connections.ts";
import { completeSyncErasures } from "./disconnects.ts";
import { readOnDriveListings } from "./drive-listings.ts";
import { completeDroppedPlaces, dropErasedPlaces } from "./dropped-places.ts";
import { applyBrainPages } from "./pages.ts";

// Connect reads each connector's sync and owns its cursor. Core applies
// pages from the Brain's outbox lane, then acknowledges the page. A
// source is a connection, feed and place. A whole account has place '',
// a listed mailbox folder or picked shared drive has its provider ID.
// A name given here without its file is in this folder.
// - Each item is a Brain source under `sync:`, keyed by its connection,
//   a generation, and a hash of its sync and the provider's ID
//   (`keyOf`): the generation goes up each time the item leaves the
//   Brain, so an erased key is never added to again. Each version's
//   change key is the item's change marker with its readers and its
//   text, so reading a page again adds nothing twice. Every add and
//   every change of readers carries when core read the page (`readAt`),
//   never the item's own `changedAt`, which a change of sharing doesn't
//   move: a run that lost its lease and lands late is refused as older.
// - Where it goes: mail and events, and a file only its owner may read
//   (or whose readers couldn't be read whole), to the owner's own store,
//   in the connection's group; any other file to the shared store, read
//   by exactly its readers (`readersOf`). A file that crosses is erased
//   where it was, then added where it goes, under its next key.
// - A shared connection has no owner: everything of a place picked on it
//   goes to the shared store for that place's group, whatever its own
//   readers say (none are read), so never to whoever connected it. Core
//   puts a reader in the place's group only beside the connection's own,
//   which its audience holds (GRA-1831), and only while the place
//   is picked (brain/readers.ts `withConnections`). So an un-pick hides the
//   place in one statement (`hideUnpickedPlaces`), before the admin's
//   save answers; the clock then erases it (`completeDroppedPlaces`), as
//   it erases every place of a connection whose records an admin erases
//   (`dropErasedPlaces`). Nothing is read or kept while the audience is
//   nobody, an erasure of the connection's records is under way, or a
//   disconnect closed it.
// - A sync sees what changed, never who made the change. Audit the page
//   counts without attributing steps to the connection owner.
// - A page is applied in order: what went away, what lost the shared
//   store, and every change of readers (the narrowings) first, then the
//   adds, then the sequence in one batch with the page's audit event.
//   A page that fails, is throttled or runs out of budget part-way is
//   delivered again: what was done is in each item's row
//   and is not done again.
// - A disconnect closes the connection for the sync before connect's
//   event leaves its outbox (`closeSyncOfDisconnect`): the owner's own
//   group is erased at once, and every key the shared store was given is
//   erased by the clock, a page at a time (`stepSyncErasure`). A key is
//   named here before the Brain is given it, in a statement that refuses
//   a closed connection, so nothing added after the close escapes.
// - Cost: one run spends at most a stated share of the platform's
//   subrequest limit (`syncCallsPerTick`), each call charged before it is
//   made.
// - The audit log gets counts per page and connection, never an item's
//   ID, title or readers.

/**
 * Most subrequests one run of the clock spends on Brain sync: half of
 * Cloudflare's default for an invocation, 10,000, which the erasures and
 * the clock's other tasks share (connections/captures/shared-reads.ts
 * `brainCallsPerTick`). A new mail takes about six, so a run keeps some 800 at
 * most. What is left waits for the next run.
 */
const syncCallsPerTick = 5000;

/**
 * Most of those its erasures take. They run before the pages, one call
 * after another, so more of them would hold the pages up for minutes.
 */
const erasureCallsPerTick = 500;

/**
 * One run on core's clock. Finish owed erasures, reconcile sources and
 * picks with connect, then apply and acknowledge pages, each page that
 * changes a person's own mail or calendar marking their Home due as it
 * commits (`marksHomeDue`). It asks connect once. After a page that says
 * more follow, connect reads on in the next run, but for a person's own
 * drive listed from the start (`readOnDriveListings`). Gmail gives one
 * person 6,000 units a minute, and a new message takes 120: 60 read for its
 * page and 60 for its content. A second page of 40 could have it refuse that
 * person's own tools too. Erasures take a share of what the run may spend
 * (`erasureCallsPerTick`, at most half), so one of a large drive, many runs
 * long, never holds up the pages, which also take away what people may no
 * longer read. Answers how many owed erasures failed, also when a budget
 * ran out; waiting for a Brain restore isn't one.
 */
export const runSync = async (env: Env, granted?: Budget): Promise<number> => {
  const began = Date.now();
  const owed: FailedErasures = { failed: 0 };
  const budget = granted ?? { left: syncCallsPerTick };
  const db = drizzle(env.DB);
  const leaseId = crypto.randomUUID();
  let share = Math.min(Math.floor(budget.left / 2), erasureCallsPerTick);
  /** Runs an erasure on what is left of its share, charged to the run. */
  const erasing = async (
    work: (own: Budget) => Promise<void>
  ): Promise<void> => {
    const given = Math.min(share, budget.left);
    const own = { left: given };
    await asFarAsItGoes(async () => {
      await work(own);
    });
    share = own.left;
    budget.left -= given - own.left;
  };
  await erasing(async (own) => {
    await completeSyncErasures(env, own, leaseId, owed);
  });
  await asFarAsItGoes(async () => {
    const personal = await refreshPersonal(env, db, budget);
    await dropErasedPlaces(db, budget);
    const atConnect = await syncAtConnect(env, db, budget, personal);
    if (atConnect !== undefined) {
      if (atConnect.erasable.size > 0) {
        await erasing(async (own) => {
          await completeDroppedPlaces(
            env,
            db,
            own,
            leaseId,
            atConnect.erasable,
            owed
          );
        });
      }
      const applied = await applyBrainPages(
        env,
        db,
        budget,
        leaseId,
        atConnect
      );
      await readOnDriveListings(env, db, budget, leaseId, atConnect, {
        applied,
        began,
      });
    }
  });
  return owed.failed;
};
