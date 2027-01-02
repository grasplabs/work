import type { BrainPolled } from "@grasp-os/shared/brain-sync";
import { errorName, log } from "@grasp-os/shared/log";

import { spend } from "./budget.ts";
import type { Budget } from "./budget.ts";
import type { AtConnect } from "./connections.ts";
import type { ContinuingPage } from "./page.ts";
import { applyOutboxedBrainPages } from "./pages.ts";
import type { Database } from "./rows.ts";
import { connectorOfType } from "./taken.ts";

// A person's own drive listed from the start, when it is new or its place
// was lost, read on within a run. A page of OneDrive's brings a dozen files,
// so at one a minute a drive of 500 took most of an hour to reach the Brain.
// Never its daily relist, which takes turns with its changes.

/**
 * Most pages of these listings in a run that reads on, everyone's
 * together, the one each had already among them. SharePoint gives an app
 * 1,250 units a minute in an organization of up to 1,000 people
 * (https://learn.microsoft.com/en-us/sharepoint/dev/general-development/how-to-avoid-getting-throttled-or-blocked-in-sharepoint-online),
 * and a page of OneDrive's takes about 100: twelve files' permissions at 5
 * each, and their content. Google gives one person 325,000 a minute and all
 * of an app's people 1,000,000
 * (https://developers.google.com/workspace/drive/api/guides/quotas), and a
 * page of Drive's takes about 21,000.
 */
const pagesMax = 5;

/** How long into a run it starts another page, so the run ends within its minute as a rule. */
const readOnMs = 30_000;

type Drive = Pick<ContinuingPage, "connectionId" | "type"> & { owner: string };

const googleDrive = "google-workspace/drive";
const oneDrive = "microsoft-365/drive";

/**
 * The drives to read on, of the pages a run `applied` with more to come,
 * and how many more pages it may read of them (`left`), by what connect
 * `polled`: each page of a drive's listing it asked for counts, one with
 * nothing to tell core too, as each took its units. None while a source
 * that was due still waits, nor of a connector that was rate limited. Never
 * mail, whose pages take too much of what its vendor lets one person ask
 * for; nor OneDrive beside a SharePoint library's listing, whose page of a
 * hundred files takes its share of the same units.
 */
export const drivesToReadOn = (
  applied: readonly ContinuingPage[],
  polled: BrainPolled | undefined
): { drives: Drive[]; left: number } => {
  if (polled?.all !== true) {
    return { drives: [], left: 0 };
  }
  const pagesOf = (type: string) => polled.listings[type] ?? 0;
  const types = new Set([googleDrive]);
  if (pagesOf("microsoft-365/libraries") === 0) {
    types.add(oneDrive);
  }
  return {
    drives: applied.flatMap(({ connectionId, type, owner, stream }) =>
      stream === "listing" &&
      owner !== null &&
      types.has(type) &&
      !polled.limited.includes(connectorOfType(type))
        ? [{ connectionId, type, owner }]
        : []
    ),
    left: pagesMax - pagesOf(googleDrive) - pagesOf(oneDrive),
  };
};

/**
 * Reads the next pages of the drives `applied` lists (this run's pages with
 * more to come), a page of each in turn, once every source due has had its
 * own: until none has more, `pagesMax`, `budget`, or `readOnMs` from
 * `began`. One whose page connect couldn't read, or that waits or holds
 * folders alone (nothing to apply), goes on in a later run. Once a vendor
 * asks to be called less, or a page fails to apply, as it does when its
 * files are rate limited, no drive of its connector is read on: people share
 * their vendor's limit, and each read more could have another connection
 * paused.
 */
export const readOnDriveListings = async (
  env: Env,
  db: Database,
  budget: Budget,
  leaseId: string,
  atConnect: AtConnect,
  { applied, began }: { applied: readonly ContinuingPage[]; began: number }
): Promise<void> => {
  const { drives, left: most } = drivesToReadOn(applied, atConnect.polled);
  let left = most;
  const limited = new Set<string>();
  for (const drive of drives) {
    if (left <= 0 || Date.now() >= began + readOnMs) {
      return;
    }
    const connector = connectorOfType(drive.type);
    if (limited.has(connector)) {
      continue;
    }
    spend(budget, 1);
    let next: Awaited<ReturnType<Env["CONNECT"]["syncBrainDelta"]>>;
    try {
      // oxlint-disable-next-line no-await-in-loop -- a page at a time, within the vendor's pace
      next = await env.CONNECT.syncBrainDelta({
        ownerUserId: drive.owner,
        connections: [drive.connectionId],
        syncs: [drive.type],
        listing: true,
      });
    } catch (error) {
      log.warn("brain.sync.connect_failed", { errorName: errorName(error) });
      left -= 1;
      continue;
    }
    // Its daily relist, or a source gone since: connect read no page.
    if (next.notListing === true) {
      continue;
    }
    // Already paused or rate limited before polling: no page was read, and
    // no other drive of this connector is asked.
    if (next.paused === true) {
      limited.add(connector);
      continue;
    }
    left -= 1;
    if (next.limited === true) {
      limited.add(connector);
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- applied before the next is read
    const { more, erred } = await applyOutboxedBrainPages(
      env,
      db,
      budget,
      leaseId,
      atConnect,
      next.pages,
      true
    );
    if (erred.size > 0) {
      limited.add(connector);
      continue;
    }
    // Behind the others, so each has its turn.
    drives.push(...drivesToReadOn(more, atConnect.polled).drives);
  }
};
