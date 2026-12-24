/**
 * The admin's words for where an organization stands and what needs Grasp
 * there, in English, ported from the prototype (grasplabs/prototype
 * `components/admin/admin-words.ts`, `stage-lines.ts`, `need-lines.ts` and
 * `account-words.ts`). They say what the model worked out (`AdminView`)
 * and nothing more: numbers, days, and names (the company's, its teams',
 * its leads' and its works'), never anything someone wrote or said.
 */
import { VISION_FIELDS } from "@grasp-os/shared/admin/interviews";
import type { Phase, WorkflowState } from "@grasp-os/shared/admin/interviews";
import {
  dateOn,
  listenDays,
  mayInvite,
} from "@grasp-os/shared/admin/onboarding-admin";
import type {
  Agreed,
  ContractState,
  KnowledgeSource,
  LinkState,
  Need,
  OrgView,
  Settler,
  Stage,
} from "@grasp-os/shared/admin/onboarding-admin";
import type { ReviewProblem } from "@grasp-os/shared/interview-review";
import {
  orgSettingsErrors,
  staffAccessOffCode,
} from "@grasp-os/shared/org-settings";

import { wordsOf } from "../shared-words.ts";
import { interviewDay } from "./standing.ts";

const months = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** The parts of an ISO day, "2026-09-02". */
const partsOf = (iso: string): { year: string; month: string; day: number } => {
  const [year = "", month = "", day = ""] = iso.slice(0, 10).split("-");
  return {
    year,
    month: months[Number(month) - 1] ?? "",
    day: Number(day),
  };
};

/** "2026-09-02" as "2 Sep 2026". */
export const formatDate = (iso: string): string => {
  const { year, month, day } = partsOf(iso);
  return `${day} ${month} ${year}`;
};

/** "2026-09-02" as "2 Sep". */
export const formatDay = (iso: string): string => {
  const { month, day } = partsOf(iso);
  return `${day} ${month}`;
};

/** "2026-09" as "Sep 2026". */
export const formatMonth = (iso: string): string => {
  const { year, month } = partsOf(`${iso}-01`);
  return `${month} ${year}`;
};

const wholeEuros = new Intl.NumberFormat("en", {
  style: "currency",
  currency: "EUR",
  maximumFractionDigits: 0,
});

const euroCents = new Intl.NumberFormat("en", {
  style: "currency",
  currency: "EUR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const wholeNumber = new Intl.NumberFormat("en", { maximumFractionDigits: 0 });

/** A fee or a value: always in whole euros. */
export const euros = (amount: number): string => wholeEuros.format(amount);

/** An amount in euros: to the cent while it is small, in whole euros from ten on. */
export const euro = (amount: number): string =>
  amount >= 10 ? euros(amount) : euroCents.format(amount);

/**
 * An amount in the currency Stripe names (`eur`), to the cent, as an
 * invoice says it: "€1,815.00".
 */
export const money = (amount: number, currency: string): string => {
  try {
    return new Intl.NumberFormat("en", {
      style: "currency",
      currency: currency.toUpperCase(),
    }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency.toUpperCase()}`;
  }
};

const dollarCents = new Intl.NumberFormat("en", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** The least amount said to the cent. */
const cent = 0.01;

/** An amount in US dollars, to the cent: "under $0.01" for less than a cent but not nothing. */
export const dollars = (amount: number): string =>
  amount > 0 && amount < cent
    ? `under ${dollarCents.format(cent)}`
    : dollarCents.format(amount);

const wholeDollars = new Intl.NumberFormat("en", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

/** An amount in whole US dollars: what a month of AI costs, said at a glance. */
export const dollarsWhole = (amount: number): string =>
  wholeDollars.format(amount);

/** Hours and the like, as whole numbers. */
export const whole = (value: number): string => wholeNumber.format(value);

const compactCount = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumSignificantDigits: 3,
});

/**
 * A count said short, such as tokens or requests: "312K", "17.2M", "1.2B",
 * or the number itself below a thousand. Rounded before its unit is
 * chosen, so 999,950 is "1M", never "1,000K".
 */
export const shortCount = (count: number): string => compactCount.format(count);

const threeDigits = new Intl.NumberFormat("en", {
  maximumSignificantDigits: 3,
});

/**
 * `value` in the largest of `units` (each its size and name, smallest
 * first) it reaches, to three figures, rounded before the unit is chosen:
 * a value that rounds up to the next unit's size is said in that unit.
 */
const scaled = (
  value: number,
  units: readonly (readonly [number, string])[]
): string => {
  const magnitude = Math.abs(value);
  const index = Math.max(
    0,
    units.findLastIndex(([size]) => magnitude >= size)
  );
  const [size = 1, name = ""] = units[index] ?? [];
  const [nextSize, nextName] = units[index + 1] ?? [];
  const rounded = Number(
    threeDigits.format(magnitude / size).replaceAll(",", "")
  );
  return nextSize !== undefined &&
    nextName !== undefined &&
    rounded >= nextSize / size
    ? `${threeDigits.format(value / nextSize)} ${nextName}`
    : `${threeDigits.format(value / size)} ${name}`;
};

/** A size in decimal units, as Cloudflare bills them: "820 bytes", "912 KB", "3.4 GB". */
export const byteSize = (bytes: number): string =>
  bytes === 1
    ? "1 byte"
    : scaled(bytes, [
        [1, "bytes"],
        [1e3, "KB"],
        [1e6, "MB"],
        [1e9, "GB"],
        [1e12, "TB"],
      ]);

/** How long something took, from milliseconds: "0.4 ms", "35 ms", "1.2 s", "13.5 min", "2.4 h". */
export const duration = (ms: number): string =>
  scaled(ms, [
    [1, "ms"],
    [1000, "s"],
    [60_000, "min"],
    [3_600_000, "h"],
  ]);

const wholePercent = new Intl.NumberFormat("en", {
  style: "percent",
  maximumFractionDigits: 0,
});

/** A share, 0.42, as "42%". */
export const formatPercent = (share: number): string =>
  wholePercent.format(share);

/** A positive allowance can be exceeded even when part of an estimate is missing. */
export const allowanceUse = (
  spend: number,
  allowance: number,
  partial: boolean
) => {
  const over = spend > allowance;
  const amount = euro(allowance);
  if (partial) {
    return {
      over,
      value: over ? "Over allowance" : "Incomplete",
      detail: over
        ? `Priced usage alone exceeds ${amount}`
        : `Unpriced usage prevents comparison with ${amount}`,
    };
  }
  if (over) {
    const excess = spend - allowance;
    return {
      over,
      value: "Over allowance",
      detail:
        excess < 0.01
          ? `Less than one cent above ${amount}`
          : `${euro(excess)} over ${amount}`,
    };
  }
  return {
    over,
    value: formatPercent(spend / allowance),
    detail: `of ${amount} monthly allowance`,
  };
};

/** "a, b and c". */
export const formatList = (items: string[]): string =>
  new Intl.ListFormat("en", { style: "long", type: "conjunction" }).format(
    items
  );

/** One for one, many for the rest: `${count} ${plural(count, "thing", "things")}`. */
export const plural = (count: number, one: string, other: string): string =>
  count === 1 ? one : other;

/** `count` and the noun for it: "1 thing", "2 things". */
export const counted = (count: number, one: string, other: string): string =>
  `${count} ${plural(count, one, other)}`;

/** `text` with its first letter a capital, as a sentence starts. */
export const capitalized = (text: string): string =>
  `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/** How long ago `at` was at `now`: "just now", "5 minutes ago", "yesterday". */
export const agoWords = (at: number, now: number): string => {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) {
    return "just now";
  }
  if (minutes < 60) {
    return relative.format(-minutes, "minute");
  }
  const hours = Math.floor(minutes / 60);
  return hours < 24
    ? relative.format(-hours, "hour")
    : relative.format(-Math.floor(hours / 24), "day");
};

/** How long until `at` from `now`: "in 20 minutes", "in 3 hours", "in 2 days". */
export const untilWords = (at: number, now: number): string => {
  const minutes = Math.max(1, Math.round((at - now) / 60_000));
  if (minutes < 60) {
    return `in ${counted(minutes, "minute", "minutes")}`;
  }
  const hours = Math.round(minutes / 60);
  return hours < 36
    ? `in ${counted(hours, "hour", "hours")}`
    : `in ${Math.round(hours / 24)} days`;
};

/** Today in the browser's own calendar: YYYY-MM-DD. */
export const localToday = (): string => {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
};

/** Each agreement by name. */
export const agreementWords: Record<keyof Agreed, string> = {
  processing: "Data processing agreement",
  assessment: "Risk assessment",
  council: "Works council",
};

/** What staff read when an organization's core didn't take a request, by why. */
export const coreRefusalWords = {
  not_deployed:
    "This organization’s Grasp isn’t deployed yet or can’t be reached.",
  // Core's own, in its English (@grasp-os/shared/org-settings): one wording.
  shut_out: wordsOf(orgSettingsErrors)(staffAccessOffCode),
  refused: "This organization’s Grasp rejected the request.",
  not_answered:
    "This organization’s Grasp didn’t respond. Try again in a moment.",
} as const;

/** The steps of an onboarding. */
export const stageWords: Record<Stage, string> = {
  conversation: "First conversation",
  research: "Research",
  agreed: "Agreed",
  connected: "Connected",
  leads: "Team leads",
  interviews: "Interviews",
  open: "Grasp opens",
};

/** How far a piece of work is known. */
export const workflowWords: Record<WorkflowState, string> = {
  mapping: "Still mapping",
  saturating: "Nearly complete",
  complete: "Complete",
  variants: "Complete with variants",
  blocked: "Waiting for clarification",
};

/** Where a contract stands. */
export const contractWords: Record<ContractState, string> = {
  draft: "Draft",
  sent: "Sent, unsigned",
  signed: "Signed",
};

/** How many things the first conversation left open, to ask the sponsor. */
const missingOf = (view: OrgView): number => {
  const { vision } = view;
  return vision === null
    ? 0
    : VISION_FIELDS.filter((field) => !vision.fields[field]).length;
};

const conversationLine = (view: OrgView): string => {
  const { conversation } = view.state;
  if (conversation === "none") {
    return "Not uploaded yet";
  }
  if (conversation === "in") {
    return "Uploaded, pending review";
  }
  // What it brought, field by field, stays in the company's own Grasp: with
  // none of it here, nothing can be said to be missing or not.
  if (view.vision === null) {
    return "Reviewed";
  }
  const missing = missingOf(view);
  return missing > 0
    ? `Reviewed. ${missing} open ${plural(missing, "question", "questions")} for the sponsor`
    : "Reviewed, complete";
};

const researchLine = (view: OrgView): string => {
  const { org, state } = view;
  if (state.research === "done") {
    return org.research.some((finding) => (finding.conflict ?? "") !== "")
      ? "Done. Conflicting details found"
      : "Done";
  }
  return "Not started";
};

const agreedLine = (view: OrgView): string => {
  const { agreed } = view.state;
  if (mayInvite(agreed)) {
    return "All agreements in place";
  }
  return agreed.council === "waiting"
    ? "Awaiting works council decision"
    : "Not signed yet";
};

const connectedLine = (view: OrgView): string => {
  const { client } = view.state;
  if (client === "none") {
    return "Waiting on organization admin";
  }
  return client === "directory"
    ? "Sign-in connected, team leads not assigned"
    : "Sign-in connected, team leads assigned";
};

const leadsLine = (view: OrgView): string => {
  if (!view.told) {
    return "Links are sent once the team is notified";
  }
  const taking = view.teams.filter((team) => !team.off);
  // Heard, not sent: a team's links can go out without its lead.
  const leads = taking.filter((team) => team.heard !== null).length;
  return `${leads} of ${taking.length} interviewed`;
};

const interviewsLine = (view: OrgView): string => {
  const talked = view.counts.completed;
  const days = listenDays(view.org);
  if (view.closed) {
    return `Closed. ${talked} of ${view.asked} interviewed`;
  }
  return view.told
    ? `Day ${interviewDay(view) ?? days} of ${days}. ${talked} of ${view.asked} interviewed`
    : `${days === 14 ? "Two weeks" : `${days} days`}, starting when the team is notified`;
};

const openLine = (view: OrgView): string => {
  const { percent, threshold, opened, ready } = view.knowledge;
  if (opened !== null) {
    return `Open since ${formatDate(dateOn(view.org, opened))}`;
  }
  return ready
    ? `${percent}% known. Ready to open`
    : `${percent}% known. Opens at ${threshold}%`;
};

/** Where each step of an onboarding stands, in one line. */
export const stageLines = (view: OrgView): Record<Stage, string> => ({
  conversation: conversationLine(view),
  research: researchLine(view),
  agreed: agreedLine(view),
  connected: connectedLine(view),
  leads: leadsLine(view),
  interviews: interviewsLine(view),
  open: openLine(view),
});

const agreementLines: Record<
  Extract<Need, { kind: "agreement" }>["what"],
  string
> = {
  processing: "Data processing agreement is not signed yet.",
  assessment: "Risk assessment is not signed off yet.",
  council:
    "Works council decision is pending. Invitations are held until approved.",
};

const waitsOn: Record<Settler, string> = {
  owner: "the workflow owner",
  lead: "the team lead",
  sponsor: "the sponsor",
};

const endingLine = (until: string, days: number): string => {
  const on = formatDate(until);
  if (days === 0) {
    return `Contract ends today (${on}) with no renewal agreed.`;
  }
  if (days === 1) {
    return `Contract ends tomorrow (${on}) with no renewal agreed.`;
  }
  return `Contract ends in ${days} days (${on}) with no renewal agreed.`;
};

/**
 * What needs someone at Grasp, said in a sentence. A finding the research
 * turned up is said without its words: they are free text, and the
 * overview shows only what the model counts and names.
 */
// oxlint-disable-next-line complexity -- one line for each kind of need, as the prototype has them.
export const needLine = (need: Need, view: OrgView): string => {
  switch (need.kind) {
    case "paused": {
      return "Interviews are paused. No one can open or finish an interview until Grasp resumes them.";
    }
    case "transcript": {
      return view.state.conversation === "in"
        ? "First conversation uploaded. Ready for Stephen to review."
        : "Upload the first conversation with the sponsor.";
    }
    case "ask": {
      const count = need.fields.length;
      return `First conversation left ${count} open ${plural(count, "question", "questions")} for the sponsor.`;
    }
    case "conflict": {
      return "Two sources disagree about the organization. The organization’s own details take precedence, so follow up with its admin.";
    }
    case "agreement": {
      return agreementLines[need.what];
    }
    case "lead": {
      return `${need.lead} has not completed their interview yet, so ${need.team.name} has no links. Ask the sponsor to follow up.`;
    }
    case "quiet": {
      const closes = need.left === 1 ? "tomorrow" : `in ${need.left} days`;
      return `${need.team.name}: only ${need.talked} interviewed, and links close ${closes}.`;
    }
    case "blocked": {
      return `${need.work.name}: conflicting descriptions of a step. Waiting on ${waitsOn[view.state.rules.settles]}.`;
    }
    case "split": {
      return `${need.work.name}: interviews haven’t converged, likely two separate workflows. Ask ${need.lead} to split it.`;
    }
    case "few": {
      const count = need.works.length;
      return count === 1
        ? "1 workflow had too few interviews before links closed."
        : `${count} workflows had too few interviews before links closed.`;
    }
    case "go": {
      return `${need.percent}% known, meeting the ${need.threshold}% opening threshold. Ready for Grasp to open access.`;
    }
    case "short": {
      return `Interviews closed at ${need.percent}%, below the ${need.threshold}% threshold. Decide whether to open with gaps marked.`;
    }
    case "contract": {
      return need.sent === null
        ? "Contract is still in draft."
        : `Contract sent on ${formatDate(need.sent)} is not signed yet.`;
    }
    case "ending": {
      return endingLine(need.until, need.days);
    }
    case "signin": {
      return `${need.integration.name} requires a new sign-in. Ask the organization admin to reconnect it.`;
    }
    case "budget": {
      return `Estimated AI cost in ${formatMonth(need.month)} · ${allowanceUse(need.spend, need.included, false).detail}.`;
    }
    case "overdue": {
      const amount = money(need.amount, need.currency);
      const since = formatDate(need.since);
      return need.count === 1
        ? `1 invoice overdue (${amount}), due ${since}.`
        : `${need.count} invoices overdue (${amount} total), oldest due ${since}.`;
    }
    case "read": {
      return need.count === 1
        ? "1 interview awaiting review."
        : `${need.count} interviews awaiting review.`;
    }
    default: {
      return need satisfies never;
    }
  }
};

/** What a company whose Grasp is from before the summary needs: an update, to see its counts. */
export const olderLine = "Update release to see counts";

/** What a need of a kind this admin doesn't name, from a newer core, reads as. */
export const unnamedNeedsLine =
  "Needs this admin can't name yet: deploy the current admin to see them";

/**
 * Each kind of need as a label that names nothing (no team, lead, piece of
 * work or app) and reads right beside how many there are of it, as the
 * sidebar's Inbox lists them from the summaries. `needLine` says one in
 * full.
 */
export const needKindLines: Record<Need["kind"], string> = {
  paused: "Interviews paused",
  transcript: "First conversation awaiting upload or review",
  ask: "Open questions from first conversation",
  conflict: "Conflicting organization details",
  agreement: "Agreements pending",
  lead: "Lead interviews due",
  quiet: "Low-response teams closing soon",
  blocked: "Workflows with conflicting steps",
  split: "Workflows that may need splitting",
  few: "Workflows with too few interviews",
  read: "Review interviews",
  go: "Ready to open",
  short: "Interviews closed below threshold",
  contract: "Contract not signed",
  ending: "Contract ending without renewal",
  signin: "Connectors needing sign-in",
  budget: "AI usage over contract limit",
  overdue: "Overdue invoices",
};

/** Where someone stands with their link (the prototype's `link` words). */
export const linkWords: Record<LinkState, string> = {
  waiting: "No link yet",
  invited: "Invited",
  opened: "Opened",
  progress: "Talking now",
  incomplete: "Stopped halfway",
  completed: "Completed",
  expired: "Link expired",
  away: "Away",
};

/** The parts of an interview, as the person going through it sees them named. */
export const interviewPhaseWords: Record<Phase, string> = {
  open: "Hello",
  week: "Your week",
  you: "You and AI",
  anchor: "One real case",
  story: "Your story",
  steps: "Step by step",
  exceptions: "When it goes differently",
  numbers: "The numbers",
  result: "Done right",
  readback: "Reading it back",
};

/** What can go wrong in an interview, as its review names it. */
export const reviewProblemWords: Record<ReviewProblem, string> = {
  stalled: "Stalled",
  circled: "Went in circles",
  misunderstood: "Misunderstood them",
  cut_short: "Cut short",
};

/** So many of so many have had their interview: "3 of 9 talked". */
export const talkedWords = (count: number, total: number): string =>
  `${count} of ${total} talked`;

/** What each source of what Grasp knows about a company is. */
export const knowledgeSourceWords: Record<KnowledgeSource, string> = {
  vision: "First conversation and research",
  directory: "Team directory from sign-in",
  sources: "Connected document sources",
  documents: "Uploaded documents",
  leadsKnown: "Team leads from HR platform",
  leadsHeard: "Team leads interviewed",
  everyoneHeard: "Team members interviewed",
  review: "Mapped workflows",
};

/**
 * What staff do to give the admin secret `secret` it runs without until
 * then (scripts/optional-secrets.ts): every secret lives in the stage's
 * 1Password Environment, and Deploy platform copies it into Secrets
 * Store and binds it. Putting it in the store alone does nothing: the
 * admin was deployed without its binding, as Cloudflare refuses a deploy
 * that binds a secret the store doesn't have.
 */
export const addSecretStep = (secret: string): string =>
  `Add ${secret} to the stage’s 1Password Environment, then run Deploy platform.`;
