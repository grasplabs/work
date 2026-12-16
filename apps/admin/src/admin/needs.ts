import { NEED_ORDER } from "@grasp-os/shared/admin/admin-view";
import type { Need } from "@grasp-os/shared/admin/onboarding-admin";

import type { ClientSummary } from "../clients/summary.ts";
import { needWhere } from "./sections.ts";
import type { OrgSection } from "./sections.ts";
import {
  billingNeeds,
  organizationOf,
  rolloutNeedLine,
  rolloutNeeds,
} from "./views.ts";
import type { Organization } from "./views.ts";
import { needKindLines, needLine, olderLine, plural } from "./words.ts";

/**
 * Something that needs Grasp at one organization, how many of it there
 * are, and where it is settled: its section, and the tab there when not
 * the first.
 */
export interface OrgNeed {
  text: string;
  sidebar?: string;
  count: number;
  section: OrgSection;
  search: { tab: "contract" } | undefined;
}

/** Short destinations for the narrow Inbox rail. Full instructions stay on the page. */
const sidebarNames: Partial<Record<Need["kind"], string>> = {
  transcript: "Kickoff transcript",
  ask: "Kickoff questions",
  conflict: "Conflicting details",
  agreement: "Agreements due",
  lead: "Lead interviews",
  quiet: "Low response",
  blocked: "Workflow conflicts",
  split: "Review scope",
  few: "Few interviews",
  read: "Review interviews",
  short: "Below threshold",
  ending: "Renewal due",
  signin: "Sign-in needed",
  budget: "Over AI allowance",
};
const setupSection: OrgSection = "setup";

/** What its own platform needs, settled in its Setup: the first of what needs Grasp. */
const rolloutOf = (client: ClientSummary["client"]): OrgNeed[] =>
  rolloutNeeds(client).map((need) => ({
    text: rolloutNeedLine(need),
    sidebar: {
      channel_stopped: "Rollout stopped",
      deploy_failed: "Deploy failed",
      behind: "Release overdue",
    }[need.kind],
    count: 1,
    section: setupSection,
    search: undefined,
  }));

/**
 * What needs Grasp at one organization, the most pressing first, each in
 * full: what its own platform needs, then what its core's view says. Home
 * and the open organization's level of the sidebar list it.
 */
export const needsOf = ({ admin, view }: Organization): OrgNeed[] => [
  ...rolloutOf(admin.client),
  ...(view === null
    ? []
    : view.needs.map((need) => ({
        text: needLine(need, view),
        count: 1,
        ...needWhere(need),
      }))),
];

/**
 * What needs Grasp at one organization as its summary says it, the most
 * pressing first: what its own platform needs, then what its summary and
 * its billing say, a line for each kind with how many of it, naming
 * nothing (`needKindLines`); for a core from before the summary, in full
 * from its snapshot. The sidebar's counts and its Inbox list it.
 */
export const summaryNeedsOf = (entry: ClientSummary): OrgNeed[] => {
  // A core from before the summary: its update first, settled from its
  // Setup, then its needs in full, as before, until it updates.
  if (entry.state === "older") {
    return [
      {
        text: olderLine,
        sidebar: "Update required",
        count: 1,
        section: setupSection,
        search: undefined,
      },
      ...needsOf(organizationOf(entry.admin)),
    ];
  }
  const rollout = rolloutOf(entry.client);
  if (entry.state !== "answered") {
    return rollout;
  }
  const kinds: { kind: Need["kind"]; count: number }[] = [
    ...entry.summary.needs,
    ...billingNeeds(entry.billing).map(({ kind }) => ({ kind, count: 1 })),
  ];
  return [
    ...rollout,
    ...kinds
      .toSorted(
        (a, b) => NEED_ORDER.indexOf(a.kind) - NEED_ORDER.indexOf(b.kind)
      )
      .map(({ kind, count }) => ({
        text: needKindLines[kind],
        sidebar: sidebarNames[kind],
        count,
        ...needWhere({ kind }),
      })),
  ];
};

/** What a list of what needs Grasp says while Stripe can't be read: it may be missing overdue invoices. */
export const billingUnreadLine =
  "Stripe couldn’t be reached, so overdue invoices may be missing.";

/**
 * Whether Stripe couldn't be read for `entry` now: what needs Grasp there
 * may then lack an overdue invoice, so nothing may claim none waits.
 */
export const billingUnread = (entry: ClientSummary): boolean => {
  if (entry.state === "answered") {
    return entry.billing.state === "unread";
  }
  return entry.state === "older" && entry.admin.billing.state === "unread";
};

/** Coverage for the same open items on Home, in the sidebar and in the Inbox. */
export const needsCoverage = (summaries: readonly ClientSummary[]) => {
  const missing = summaries.filter(
    (entry) => entry.state === "unreachable"
  ).length;
  const billingMissing = summaries.some(billingUnread);
  const note = [
    missing > 0
      ? `${missing} ${plural(missing, "organization", "organizations")} couldn’t be reached.`
      : "",
    billingMissing ? billingUnreadLine : "",
  ]
    .filter(Boolean)
    .join(" ");
  return { partial: missing > 0 || billingMissing, note };
};

/** How many things need Grasp in `needs`, each counted as many times as there are of it. */
export const needCount = (needs: readonly OrgNeed[]): number =>
  needs.reduce((sum, need) => sum + need.count, 0);
