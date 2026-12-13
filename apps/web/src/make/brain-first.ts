import type { ChatPlanKind } from "@grasp-os/shared/chat";
import type { Opportunity } from "@grasp-os/shared/opportunities";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";

import type { Session } from "../core.ts";

// What the Apps and Workflows pages lead with while they are empty, for
// an admin (make-start.tsx): the largest of the Brain's opportunities
// (Brain › Opportunities) proposed as what the page makes, open and
// covered by no App. Only admins read opportunities
// (`session.opportunities`): anyone else, and an admin whose read fails,
// has none here, and the page leads with its general start.

/** The opportunities to lead with on the page that makes `kind`, the largest first, as core ranks them. */
export const openFindingsOf = (
  listed: readonly Opportunity[],
  kind: ChatPlanKind
): Opportunity[] =>
  listed.filter(
    ({ dismissed, covers, form }) =>
      !dismissed && covers === null && form === kind
  );

/**
 * The opportunities for the page that makes `kind`, read for `role`: none
 * for who isn't an admin, nor where the read fails. Never a failure of
 * the page.
 */
export const readFindings = async (
  session: Session,
  role: Identity["role"],
  kind: ChatPlanKind
): Promise<Opportunity[]> => {
  if (!isAdmin(role)) {
    return [];
  }
  try {
    return openFindingsOf(await session.opportunities.list(), kind);
  } catch {
    return [];
  }
};

/**
 * Hours a week as the start says them: whole hours, none under a half
 * (`under`), none at all when nobody knows.
 */
export const hoursOf = (
  hoursPerWeek: number | null
): number | "under" | undefined => {
  if (hoursPerWeek === null) {
    return undefined;
  }
  return hoursPerWeek < 0.5 ? "under" : Math.round(hoursPerWeek);
};
