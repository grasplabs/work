/**
 * The admin's own links of each organization to Grasp's other tools, as
 * someone at Grasp made them by hand (`org_links`): its Stripe customer
 * (src/billing/link.ts) and its Attio company (src/crm/link.ts). Kept
 * apart from the deploy pipeline's records.
 */
import "@tanstack/react-start/server-only";
import type { Staff } from "@grasp-os/shared/access-token";
import { and, eq, isNotNull, isNull, ne, or } from "drizzle-orm";

import { actIfChanged } from "../db/act.ts";
import type { AdminDatabase, AdminEvent } from "../db/act.ts";
import { orgLinks } from "../db/schema.ts";

/** A link an organization may have. */
export type OrgLink = "stripeCustomerId" | "attioCompanyId";

/**
 * Sets organization `clientId`'s `link` to `value`, or takes it away for
 * null, as `staff`, audited as `event` in the same batch, and only when it
 * changes something. Returns whether it changed.
 */
export const setOrgLink = async (
  db: AdminDatabase,
  staff: Staff,
  clientId: string,
  link: OrgLink,
  value: string | null,
  event: AdminEvent
): Promise<boolean> => {
  const column = orgLinks[link];
  if (value === null) {
    return await actIfChanged(
      db,
      staff,
      db
        .update(orgLinks)
        .set(
          link === "stripeCustomerId"
            ? { stripeCustomerId: null }
            : { attioCompanyId: null }
        )
        .where(and(eq(orgLinks.clientId, clientId), isNotNull(column))),
      event
    );
  }
  const set =
    link === "stripeCustomerId"
      ? { stripeCustomerId: value }
      : { attioCompanyId: value };
  return await actIfChanged(
    db,
    staff,
    db
      .insert(orgLinks)
      .values({ clientId, ...set })
      .onConflictDoUpdate({
        target: orgLinks.clientId,
        set,
        setWhere: or(isNull(column), ne(column, value)),
      }),
    event
  );
};

/**
 * Takes away every link organization `clientId` has, as `staff` start it,
 * audited (`client.links_cleared`) when it had one: one an earlier
 * organization with its id had, discarded since, is not its link. Until
 * then such a link shows nowhere, as only organizations the directory has
 * are shown with theirs.
 */
export const clearOrgLinks = async (
  db: AdminDatabase,
  staff: Staff,
  clientId: string
): Promise<void> => {
  await actIfChanged(
    db,
    staff,
    db
      .delete(orgLinks)
      .where(
        and(
          eq(orgLinks.clientId, clientId),
          or(
            isNotNull(orgLinks.stripeCustomerId),
            isNotNull(orgLinks.attioCompanyId)
          )
        )
      ),
    { action: "client.links_cleared", clientId }
  );
};

/** Every organization's `link`, by id, where it has one. */
export const orgLinksOf = async (
  db: AdminDatabase,
  link: OrgLink
): Promise<Map<string, string>> => {
  const column = orgLinks[link];
  const rows = await db
    .select({ id: orgLinks.clientId, value: column })
    .from(orgLinks)
    .where(isNotNull(column));
  return new Map(
    rows.flatMap(({ id, value }) => (value === null ? [] : [[id, value]]))
  );
};
