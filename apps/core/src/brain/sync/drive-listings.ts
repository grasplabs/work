import { errorName, log } from "@grasp-os/shared/log";

import { spend } from "./budget.ts";
import type { Budget } from "./budget.ts";
import type { AtConnect } from "./connections.ts";
import type { BrainPage } from "./page.ts";
import { applyOutboxedBrainPages } from "./pages.ts";
import type { Database } from "./rows.ts";

// A person's own drive listed from the start, when it is new, its place was
// lost or its daily relist is due, read on within a run. A page of OneDrive's brings a dozen files,
// so at one a minute a drive of 500 took most of an hour to reach the Brain.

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

type Drive = Pick<BrainPage, "connectionId" | "type"> & { owner: string };

/**
 * The drives to read on, of a run's `pages` with more to come. Never mail,
 * whose pages take too much of what its vendor lets one person ask for; nor
 * OneDrive beside a SharePoint library's listing, whose page of a hundred
 * files takes its share of the same units.
 */
export const drivesToReadOn = (
  pages: readonly Pick<
    BrainPage,
    "connectionId" | "type" | "owner" | "stream"
  >[]
): Drive[] => {
  const listings = pages.filter(({ stream }) => stream === "listing");
  const types = new Set(["google-workspace/drive"]);
  if (!listings.some(({ type }) => type === "microsoft-365/libraries")) {
    types.add("microsoft-365/drive");
  }
  return listings.flatMap(({ connectionId, type, owner }) =>
    owner !== null && types.has(type) ? [{ connectionId, type, owner }] : []
  );
};

/**
 * Reads the next pages of the drives `applied` lists (this run's pages with
 * more to come), a page of each in turn, once every source due has had its
 * own: until none has more, `pagesMax`, `budget`, or `readOnMs` from
 * `began`. One whose page fails or waits, or
 * holds folders alone (nothing to apply), goes on in a later run.
 */
export const readOnDriveListings = async (
  env: Env,
  db: Database,
  budget: Budget,
  leaseId: string,
  atConnect: AtConnect,
  { applied, began }: { applied: readonly BrainPage[]; began: number }
): Promise<void> => {
  const drives = drivesToReadOn(applied);
  let left = pagesMax - drives.length;
  for (const drive of drives) {
    if (left <= 0 || Date.now() >= began + readOnMs) {
      return;
    }
    left -= 1;
    spend(budget, 1);
    let read: Awaited<ReturnType<Env["CONNECT"]["syncBrainDelta"]>>;
    try {
      // oxlint-disable-next-line no-await-in-loop -- a page at a time, within the vendor's pace
      read = await env.CONNECT.syncBrainDelta({
        ownerUserId: drive.owner,
        connections: [drive.connectionId],
        syncs: [drive.type],
      });
    } catch (error) {
      log.warn("brain.sync.connect_failed", { errorName: errorName(error) });
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- applied before the next is read
    const { more } = await applyOutboxedBrainPages(
      env,
      db,
      budget,
      leaseId,
      atConnect,
      read.pages,
      true
    );
    // Behind the others, so each has its turn.
    drives.push(...drivesToReadOn(more));
  }
};
