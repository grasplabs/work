/**
 * The admin's words for where an organization stands and what needs Grasp
 * there, in English, ported from the prototype (grasplabs/prototype
 * `components/admin/admin-words.ts`, `stage-lines.ts`, `need-lines.ts` and
 * `account-words.ts`). They say what the model worked out (`AdminView`)
 * and nothing more: numbers, days, and names (the company's, its teams',
 * its leads' and its works'), never anything someone wrote or said.
 */
import { VISION_FIELDS } from "@grasp-os/shared/admin/interviews";
import type {
  Phase,
  RecordField,
  WorkflowState,
} from "@grasp-os/shared/admin/interviews";
import {
  dateOn,
  listenDays,
  mayInvite,
} from "@grasp-os/shared/admin/onboarding-admin";
import type {
  ContractState,
  KnowledgeSource,
  LinkState,
  Need,
  OrgView,
  Settler,
  Stage,
} from "@grasp-os/shared/admin/onboarding-admin";
import { wentWell } from "@grasp-os/shared/interview-review";
import type {
  InterviewReview,
  ReviewGrade,
  ReviewProblem,
} from "@grasp-os/shared/interview-review";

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

/** "a, b and c". */
export const formatList = (items: string[]): string =>
  new Intl.ListFormat("en", { style: "long", type: "conjunction" }).format(
    items
  );

/** One for one, many for the rest: `${count} ${plural(count, "thing", "things")}`. */
export const plural = (count: number, one: string, other: string): string =>
  count === 1 ? one : other;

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
  saturating: "Nearly there",
  complete: "Complete",
  variants: "Complete, in more than one way",
  blocked: "Waits on an answer",
};

/** Where a contract stands. */
export const contractWords: Record<ContractState, string> = {
  draft: "Being written",
  sent: "Sent, not signed",
  signed: "Signed",
};

/** What each source of what Grasp knows about a company is (`knowledge-words.ts`). */
export const knowledgeWords: Record<KnowledgeSource, string> = {
  vision: "The first conversation and the research",
  directory: "Who works where, from the sign-in",
  sources: "Where the documents live, connected",
  documents: "Documents dropped in",
  leadsKnown: "Team leads, from the HR platform",
  leadsHeard: "Team leads interviewed",
  everyoneHeard: "Everyone else interviewed",
  review: "Workflows known",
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
    return "Not brought in yet";
  }
  if (conversation === "in") {
    return "Brought in, not read yet";
  }
  // What it brought, field by field, stays in the company's own Grasp: with
  // none of it here, nothing can be said to be missing or not.
  if (view.vision === null) {
    return "Read";
  }
  const missing = missingOf(view);
  return missing > 0
    ? `Read. ${missing} ${plural(missing, "thing", "things")} to ask the sponsor`
    : "Read, nothing is missing";
};

const researchLine = (view: OrgView): string => {
  const { org, state } = view;
  if (state.research === "done") {
    return org.research.some((finding) => (finding.conflict ?? "") !== "")
      ? "Done. Two sources disagree"
      : "Done";
  }
  return "Not started";
};

const agreedLine = (view: OrgView): string => {
  const { agreed } = view.state;
  if (mayInvite(agreed)) {
    return "Everything is in place";
  }
  return agreed.council === "waiting"
    ? "The works council is still deciding"
    : "Not signed yet";
};

const connectedLine = (view: OrgView): string => {
  const { client } = view.state;
  if (client === "none") {
    return "Waits on the company’s own admin";
  }
  return client === "directory"
    ? "Sign-in connected, team leads not named yet"
    : "Sign-in connected, team leads named";
};

const leadsLine = (view: OrgView): string => {
  if (!view.told) {
    return "They get their link when the team is told";
  }
  const taking = view.teams.filter((team) => !team.off);
  // Heard, not sent: a team's links can go out without its lead.
  const leads = taking.filter((team) => team.heard !== null).length;
  return `${leads} of ${taking.length} talked`;
};

const interviewsLine = (view: OrgView): string => {
  const talked = view.counts.completed;
  const days = listenDays(view.org);
  if (view.closed) {
    return `Closed. ${talked} of ${view.asked} talked`;
  }
  return view.told
    ? `Day ${interviewDay(view) ?? days} of ${days}. ${talked} of ${view.asked} talked`
    : `${days === 14 ? "Two weeks" : `${days} days`}, from the day the team is told`;
};

const openLine = (view: OrgView): string => {
  const { percent, threshold, opened, ready } = view.knowledge;
  if (opened !== null) {
    return `Open since ${formatDate(dateOn(view.org, opened))}`;
  }
  return ready
    ? `${percent}% known. Ready for Grasp’s go`
    : `${percent}% known. It opens at ${threshold}%`;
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
  processing: "The agreement on handling data is not signed yet.",
  assessment: "The company has not signed off its look at the risks yet.",
  council:
    "The works council is still deciding. Until it says yes, nobody is invited.",
};

const waitsOn: Record<Settler, string> = {
  owner: "the owner of the workflow",
  lead: "the team lead",
  sponsor: "the sponsor",
};

const endingLine = (until: string, days: number): string => {
  const on = formatDate(until);
  if (days === 0) {
    return `The contract ends today, on ${on}. Nothing is agreed for after.`;
  }
  if (days === 1) {
    return `The contract ends tomorrow, on ${on}. Nothing is agreed for after.`;
  }
  return `The contract ends in ${days} days, on ${on}. Nothing is agreed for after.`;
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
      return "The interviews are paused: nobody can open or finish theirs until Grasp resumes them.";
    }
    case "transcript": {
      return view.state.conversation === "in"
        ? "The first conversation is in. Have Stephen read it."
        : "Bring in the first conversation with the sponsor.";
    }
    case "ask": {
      const count = need.fields.length;
      return `The first conversation left ${count} ${plural(count, "thing", "things")} open. Ask the sponsor.`;
    }
    case "conflict": {
      return "Two sources disagree about the company. The company’s own account wins, so this goes to its admin.";
    }
    case "agreement": {
      return agreementLines[need.what];
    }
    case "lead": {
      return `${need.lead} has not talked yet, so ${need.team.name} has no links. A word from the sponsor helps.`;
    }
    case "quiet": {
      const closes = need.left === 1 ? "tomorrow" : `in ${need.left} days`;
      return `${need.team.name}: only ${need.talked} have talked, and the link closes ${closes}.`;
    }
    case "blocked": {
      return `${need.work.name}: people describe a step in two ways, and nobody can say why. It waits on ${waitsOn[view.state.rules.settles]}.`;
    }
    case "split": {
      return `${need.work.name}: so many interviews without settling that it is probably two workflows. Ask ${need.lead} to split it.`;
    }
    case "few": {
      const count = need.works.length;
      return count === 1
        ? "1 piece of work was heard from too few people before the link closed."
        : `${count} pieces of work were heard from too few people before the link closed.`;
    }
    case "go": {
      return `${need.percent}% of what Grasp needs is known: enough to open at ${need.threshold}%. The company comes in once Grasp gives its go.`;
    }
    case "short": {
      return `The interviews are over at ${need.percent}%, below the ${need.threshold}% it opens at. Decide whether to open it with what is still open shown.`;
    }
    case "contract": {
      return need.sent === null
        ? "The contract is still being written."
        : `The contract was sent on ${formatDate(need.sent)} and is not signed yet.`;
    }
    case "ending": {
      return endingLine(need.until, need.days);
    }
    case "signin": {
      return `${need.integration.name} stopped working until someone at the company signs in again. Ask its admin.`;
    }
    case "budget": {
      return `AI use came to ${euros(need.spend)} in ${formatMonth(need.month)}, above the ${euros(need.included)} a month the contract covers.`;
    }
    case "overdue": {
      const amount = money(need.amount, need.currency);
      const since = formatDate(need.since);
      return need.count === 1
        ? `An invoice of ${amount} is overdue: it was due on ${since}.`
        : `${need.count} invoices are overdue, ${amount} in all: the oldest was due on ${since}.`;
    }
    case "read": {
      return need.count === 1
        ? "1 interview waits to be read by a person at Grasp."
        : `${need.count} interviews wait to be read by a person at Grasp.`;
    }
    default: {
      return need satisfies never;
    }
  }
};

/** What a company whose Grasp is from before the summary needs: an update, to see its counts. */
export const olderLine = "Update to see its counts";

/**
 * Each kind of need as a label that names nothing (no team, lead, piece of
 * work or app) and reads right beside how many there are of it, as the
 * sidebar's Inbox lists them from the summaries. `needLine` says one in
 * full.
 */
export const needKindLines: Record<Need["kind"], string> = {
  paused: "Interviews paused",
  transcript: "First conversation waiting on Grasp",
  ask: "First conversation left things to ask the sponsor",
  conflict: "Sources that disagree about the company",
  agreement: "Agreements not in yet",
  lead: "Team leads who haven’t talked yet",
  quiet: "Quiet teams whose link closes soon",
  blocked: "Work people describe in two ways",
  split: "Work that is probably two workflows",
  few: "Work heard from too few people",
  read: "Interviews waiting to be read at Grasp",
  go: "Ready for Grasp’s go",
  short: "Interviews over, below what it opens at",
  contract: "Contract not signed yet",
  ending: "Contract ending with nothing agreed for after",
  signin: "Connections waiting for someone to sign in again",
  budget: "AI use over what the contract covers",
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

/** The parts of the record an interview brings, as its review says one was left open. */
export const recordFieldWords: Record<RecordField, string> = {
  trigger: "what starts one",
  done: "when one is done",
  steps: "the steps",
  handoffs: "handoffs",
  waits: "waits",
  exceptions: "exceptions",
  decisions: "decisions",
  workarounds: "workarounds",
  volume: "volume",
  time: "time",
  rework: "rework",
  result: "the result",
  cases: "a real case",
  terms: "their terms",
  next: "who gets it next",
};

/** Each side of an interview its review grades, when it wasn't good. */
const weakGradeWords: Record<
  "coverage" | "flow" | "understanding",
  Record<Exclude<ReviewGrade, "good">, string>
> = {
  coverage: {
    mixed: "Covered part of the work",
    poor: "Covered little of the work",
  },
  flow: { mixed: "Moved unevenly", poor: "Hardly moved" },
  understanding: {
    mixed: "Understood them in part",
    poor: "Understood them poorly",
  },
};

/**
 * How an interview went, as its review says it: in a word, then what
 * went wrong (each side that wasn't good, each problem in the part it was
 * in) and what it left open. Fixed words only, as the review is.
 */
export const reviewWords = (review: InterviewReview): string => {
  const sides = (["coverage", "flow", "understanding"] as const).flatMap(
    (side) => {
      const grade = review[side];
      return grade === "good" ? [] : [weakGradeWords[side][grade]];
    }
  );
  let verdict = "Went well";
  if (!wentWell(review)) {
    verdict = [review.coverage, review.flow, review.understanding].includes(
      "poor"
    )
      ? "Went poorly"
      : "Mixed";
  }
  const open =
    review.open.length === 0
      ? []
      : [
          `Left open: ${review.open.map((field) => recordFieldWords[field]).join(", ")}`,
        ];
  return [
    verdict,
    ...sides,
    ...review.problems.map(
      ({ kind, part }) =>
        `${reviewProblemWords[kind]} in ${interviewPhaseWords[part]}`
    ),
    ...open,
  ].join(" · ");
};

/** So many of so many have had their interview: "3 of 9 talked". */
export const talkedWords = (count: number, total: number): string =>
  `${count} of ${total} talked`;

/** What each source of what Grasp knows about a company is (the prototype's `knowledge-words.ts`). */
export const knowledgeSourceWords: Record<KnowledgeSource, string> = {
  vision: "The first conversation and the research",
  directory: "Who works where, from the sign-in",
  sources: "Where the documents live, connected",
  documents: "Documents dropped in",
  leadsKnown: "Team leads, from the HR platform",
  leadsHeard: "Team leads interviewed",
  everyoneHeard: "Everyone else interviewed",
  review: "Workflows known",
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
