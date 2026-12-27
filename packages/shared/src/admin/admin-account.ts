import type { AdminFailingJob } from "../admin-snapshot.ts";
import type {
  Agreed,
  Contact,
  ContactRole,
  OrgMember,
  Org,
  OrgState,
  OrgView,
} from "./onboarding-admin.ts";

/**
 * The company behind an onboarding, as Grasp keeps it: its own details, who Grasp deals with
 * there, the agreements it signs, and who is invited into its platform. Each is the
 * organization's own, with what a person at Grasp changed here on top. Days are ISO dates. Pure.
 */

/** The ISO day `months` after `day`; a day the month does not have becomes its last. */
export const addMonths = (day: string, months: number): string => {
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  const first = new Date(Date.UTC(year, month - 1 + months, 1, 12));
  const last = new Date(
    Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0, 12)
  ).getUTCDate();
  first.setUTCDate(Math.min(date, last));
  return first.toISOString().slice(0, 10);
};

/** The month an ISO day is in: "2026-10". */
export const monthOf = (day: string) => day.slice(0, 7);

/** Who Grasp deals with there, by what for. */
export const contactsOf = (org: Org): Partial<Record<ContactRole, Contact>> => {
  const own: Partial<Record<ContactRole, Contact>> = {};
  for (const contact of org.contacts) {
    own[contact.role] = contact;
  }
  return own;
};

/** The agreements that have to be in place before anyone is invited. */
export const AGREEMENTS = [
  "processing",
  "assessment",
  "council",
] as const satisfies readonly (keyof Agreed)[];

/** Where one agreement stands. */
export interface AgreementView {
  what: keyof Agreed;
  /** In place; still to sign; with the works council, which is deciding; or not needed, as there is no works council. */
  state: "signed" | "open" | "waiting" | "none";
  /** The day it was put in place, when that is known. */
  on: string | null;
}

export const agreementsOf = (state: OrgState): AgreementView[] =>
  AGREEMENTS.map((what): AgreementView => {
    const now = state.agreed[what];
    let stands: AgreementView["state"] = "open";
    if (now === true || now === "yes") {
      stands = "signed";
    } else if (now === "waiting" || now === "none") {
      stands = now;
    }
    return {
      what,
      state: stands,
      on: (stands === "signed" ? state.papers[what] : undefined) ?? null,
    };
  });

/** Where a member stands with the platform: ready for when it opens, or in. */
export type MemberState = "ready" | "active";

export interface MemberView extends OrgMember {
  state: MemberState;
}

/** Everyone with an account in the company's platform by `asOf`. */
export const membersOf = (
  view: OrgView,
  asOf: string,
  open: boolean
): MemberView[] =>
  view.org.members
    .filter((member) => member.joined <= asOf)
    .map((member) => ({ ...member, state: open ? "active" : "ready" }));

/** Which background jobs don't do their work, and how each fares, in a sentence. */
export const failingJobsLine = (jobs: readonly AdminFailingJob[]): string => {
  const each = jobs.map(({ name, failures }) =>
    failures === 0
      ? `${name} (not running on time)`
      : `${name} (${failures} ${failures === 1 ? "failure" : "failures"} in a row)`
  );
  const said =
    jobs.length === 1
      ? "A background job isn’t doing its work"
      : `${jobs.length} background jobs aren’t doing their work`;
  return `${said}: ${each.join(", ")}. The organization’s logs say why.`;
};
