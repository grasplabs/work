import { errorName, log } from "@grasp-os/shared/log";

import { spend } from "./budget.ts";
import type { Budget } from "./budget.ts";
import type { AtConnect } from "./connections.ts";
import { applyOutboxedBrainPages } from "./pages.ts";
import type { ReadPage } from "./pages.ts";
import type { Database } from "./rows.ts";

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

type Drive = Pick<ReadPage, "connectionId" | "type"> & { owner: string };

const ownDrives = new Set(["google-workspace/drive", "microsoft-365/drive"]);

/**
 * The drives to read on, of the pages a run `read`, and how many more pages
 * it may read of them (`left`): each page of a drive's listing counts, its
 * last one and one not applied too, as each took its units. Never mail,
 * whose pages take too much of what its vendor lets one person ask for; nor
 * OneDrive beside a SharePoint library's listing, its end too, whose page
 * of a hundred files takes its share of the same units.
 */
export const drivesToReadOn = (
  read: readonly ReadPage[]
): { drives: Drive[]; left: number } => {
  const listings = read.filter(({ stream }) => stream === "listing");
  const libraries = listings.some(
    ({ type }) => type === "microsoft-365/libraries"
  );
  const ofDrives = listings.filter(({ type }) => ownDrives.has(type));
  return {
    drives: ofDrives.flatMap(({ connectionId, type, owner, goesOn }) =>
      goesOn && owner !== null && !(libraries && type === "microsoft-365/drive")
        ? [{ connectionId, type, owner }]
        : []
    ),
    left: pagesMax - ofDrives.length,
  };
};

/**
 * Reads the next pages of the drives the run's pages (`read`) list, a page
 * of each in turn, once every source due has had its own: until none has
 * more, `pagesMax`, `budget`, or `readOnMs` from `began`. One whose page
 * fails or waits, or holds folders alone (nothing to apply), goes on in a
 * later run.
 */
export const readOnDriveListings = async (
  env: Env,
  db: Database,
  budget: Budget,
  leaseId: string,
  atConnect: AtConnect,
  { read, began }: { read: readonly ReadPage[]; began: number }
): Promise<void> => {
  const { drives, left: most } = drivesToReadOn(read);
  let left = most;
  for (const drive of drives) {
    if (left <= 0 || Date.now() >= began + readOnMs) {
      return;
    }
    left -= 1;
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
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- applied before the next is read
    const applied = await applyOutboxedBrainPages(
      env,
      db,
      budget,
      leaseId,
      atConnect,
      next.pages,
      true
    );
    // Behind the others, so each has its turn.
    drives.push(...drivesToReadOn(applied.read).drives);
  }
};
