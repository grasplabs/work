import type { Opportunity } from "@grasp-os/shared/opportunities";

import { folded } from "../plain-letters.ts";

// What the Opportunities page shows: the active filter tab, search matching,
// concise weekly hours (rebuilt from the demo's brain-first rounding) and the
// opportunity open in the page's panel, read strictly from the address.

/** Filter tabs for open opportunities by proposed form, alongside All and Hidden. */
export const formFilters = ["workflow", "app", "skill"] as const;
export type FormFilter = (typeof formFilters)[number];
export type OpportunitiesTab = "all" | FormFilter | "hidden";

/** The address's search, as the route keeps it. */
interface OpportunitiesSearch {
  opportunity?: string;
}

/** A non-empty string id from the address, else undefined. */
const routineOf = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;

/** The address's search, read strictly so malformed values open the list alone. */
export const opportunitiesSearchOf = (
  search: Record<string, unknown>
): OpportunitiesSearch => {
  const opportunity = routineOf(search.opportunity);
  return opportunity === undefined ? {} : { opportunity };
};

/**
 * Hours a week as the row says them: whole hours, under a half (`"under"`),
 * or undefined when unknown.
 */
export const hoursOf = (
  hoursPerWeek: number | null
): number | "under" | undefined => {
  if (hoursPerWeek === null) {
    return undefined;
  }
  return hoursPerWeek < 0.5 ? "under" : Math.round(hoursPerWeek);
};

/** Whether an open opportunity belongs in `tab` (`"all"` or a form filter). */
export const inOpenTab = (
  opportunity: Opportunity,
  tab: Exclude<OpportunitiesTab, "hidden">
): boolean => tab === "all" || opportunity.form === tab;

/**
 * Whether `opportunity` matches `query` across its display title, team name,
 * described steps, setup systems, covered App, seen steps and form label.
 */
export const matchesOpportunity = (
  opportunity: Opportunity,
  title: string,
  formLabel: string,
  query: string
): boolean => {
  const needle = folded(query.trim());
  if (needle === "") {
    return true;
  }
  const fields: (string | undefined)[] = [
    title,
    opportunity.teamName,
    formLabel,
    opportunity.covers?.name,
    ...opportunity.steps,
    ...opportunity.setup,
    ...(opportunity.seen?.steps.flatMap(({ system, step }) => [system, step]) ??
      []),
  ];
  return fields.some(
    (field) => field !== undefined && folded(field).includes(needle)
  );
};
