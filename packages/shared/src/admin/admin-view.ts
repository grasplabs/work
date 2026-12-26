import { agreementsOf, contactsOf, membersOf } from "./admin-account.ts";
import type { AgreementView, MemberView } from "./admin-account.ts";
import { asOf, isOpen, usageOf, valueOf } from "./admin-usage.ts";
import type { Usage, Value } from "./admin-usage.ts";
import { logOf } from "./onboarding-admin-record.ts";
import type { LogEvent } from "./onboarding-admin-record.ts";
import { viewOf } from "./onboarding-admin.ts";
import type {
  Agreed,
  Contact,
  ContactRole,
  Need,
  Org,
  OrgState,
  OrgView,
} from "./onboarding-admin.ts";
import { present } from "./present.ts";

/**
 * Everything the admin shows about one organization on one day: its onboarding, and around it the
 * company itself, who is in its platform, what it costs in AI and what its work is worth in
 * hours. And across organizations: what they add up to. Pure.
 */
export interface AdminView extends OrgView {
  /** The day everything is counted up to. */
  asOf: string;
  /** Grasp is open for the company. */
  open: boolean;
  contacts: Partial<Record<ContactRole, Contact>>;
  agreements: AgreementView[];
  members: MemberView[];
  usage: Usage;
  value: Value;
}

/**
 * What needs Grasp first: interviews it paused, as nobody gets on until it
 * resumes them, then background jobs that fail, as erasures and revocations
 * may wait on them, then a go to give, then what holds people up, then the
 * first conversation that Stephen prepares from, then what can wait a day.
 */
export const NEED_ORDER: readonly Need["kind"][] = [
  "paused",
  "jobs",
  "go",
  "short",
  "overdue",
  "blocked",
  "lead",
  "quiet",
  "transcript",
  "agreement",
  "split",
  "few",
];

export const byUrgency = (a: Need, b: Need): number =>
  NEED_ORDER.indexOf(a.kind) - NEED_ORDER.indexOf(b.kind);

export const adminViewOf = (
  org: Org,
  state: OrgState,
  today: string
): AdminView => {
  const view = viewOf(org, state);
  const day = asOf(view, today);
  const open = isOpen(view);
  // Beside its onboarding: what its platform reported.
  const { failingJobs = [] } = org.real;
  const jobs: Need[] =
    failingJobs.length > 0 ? [{ kind: "jobs", jobs: failingJobs }] : [];

  return {
    ...view,
    needs: [...view.needs, ...jobs].toSorted(byUrgency),
    asOf: day,
    open,
    contacts: contactsOf(org),
    agreements: agreementsOf(state),
    members: membersOf(view, day, open),
    usage: usageOf(view, day),
    value: valueOf(view),
  };
};

/** Something that happened at a company around its interviews: its agreements and its platform. */
export type AccountEvent = { on: string } & (
  | { kind: "agreement"; paper: keyof Agreed }
  /** People who made their account that day. */
  | { kind: "joined"; count: number }
);

/** How things that happened on the same day follow each other, the latest first. */
const HISTORY_ORDER: (LogEvent | AccountEvent)["kind"][] = [
  "closed",
  "go",
  "talked",
  "reminded",
  "lead",
  "told",
  "joined",
  "agreement",
];

/**
 * Everything that happened at a company so far, the newest first: its interviews day by day, and
 * around them the agreements, and who came in.
 */
export const historyOf = (view: AdminView): (LogEvent | AccountEvent)[] => {
  const events: (LogEvent | AccountEvent)[] = [...logOf(view)];
  const add = (event: AccountEvent) => {
    if (event.on <= view.asOf) {
      events.push(event);
    }
  };
  for (const agreement of view.agreements) {
    if (agreement.state === "signed" && present(agreement.on)) {
      add({ kind: "agreement", on: agreement.on, paper: agreement.what });
    }
  }
  const days = new Map<string, number>();
  for (const { joined } of view.members) {
    days.set(joined, (days.get(joined) ?? 0) + 1);
  }
  for (const [on, count] of days) {
    add({ kind: "joined", on, count });
  }
  return events.toSorted(
    (a, b) =>
      b.on.localeCompare(a.on) ||
      HISTORY_ORDER.indexOf(a.kind) - HISTORY_ORDER.indexOf(b.kind)
  );
};
