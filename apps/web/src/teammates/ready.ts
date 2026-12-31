import { useLingui } from "@lingui/react/macro";

import { shapes } from "./look.ts";
import type { Colour, Look } from "./look.ts";
import type { Listed } from "./pages.tsx";
import { readySouls } from "./ready-souls.ts";
import type { ReadySoulId } from "./ready-souls.ts";
import type { Told } from "./told.ts";

// The Souls somebody can take as they are: what New Soul asks was answered for
// them already, so a press on one opens its chat, where it says what it does.
// It is theirs only once they add it there (creator.tsx).

interface Words {
  /** Its job in a few words, as on a business card. */
  role: string;
  /** What it does, on its card: one short sentence of five to seven words. */
  about: string;
  /** When it asks first, as it says it itself: `asks` of ready-souls.ts in short. */
  first: string;
}

/** What each does, in the reader's own language. */
const useWords = (): Record<ReadySoulId, Words> => {
  const { t } = useLingui();
  return {
    "customer-questions": {
      role: t`Customer questions`,
      about: t`I draft answers to your customers’ questions.`,
      first: t`I ask you first when the answer isn’t written down, or somebody wants an exception.`,
    },
    quotes: {
      role: t`Quotes`,
      about: t`I turn requests into priced draft quotes.`,
      first: t`I ask you first about discounts, and about anything that isn’t on the price list.`,
    },
    demos: {
      role: t`Demos and appointments`,
      about: t`I answer meeting requests with free times.`,
      first: t`I ask you first when you’d have to travel, or a colleague has to join.`,
    },
    complaints: {
      role: t`Complaints`,
      about: t`I draft calm replies to customer complaints.`,
      first: t`I ask you first when somebody got hurt, or wants more than your rules allow.`,
    },
    "late-payments": {
      role: t`Payment reminders`,
      about: t`I draft clear reminders for unpaid invoices.`,
      first: t`I ask you first when somebody wants more time, or disputes the invoice.`,
    },
    "quote-follow-up": {
      role: t`Quote follow-up`,
      about: t`I draft follow-ups on quotes gone quiet.`,
      first: t`I ask you first when they want a lower price or a different quote.`,
    },
    applicants: {
      role: t`Applicant replies`,
      about: t`I draft respectful replies to job applicants.`,
      first: t`I ask you first about pay that isn’t public, and about anything private.`,
    },
    "supplier-dates": {
      role: t`Supplier delivery dates`,
      about: t`I draft emails about late supplier deliveries.`,
      first: t`I ask you first when a new date is too late, or a change costs extra.`,
    },
    "weekly-report": {
      role: t`Weekly report`,
      about: t`I write weekly briefs from your apps.`,
      first: t`I ask you first which figures to follow, and when two apps disagree.`,
    },
    "market-watch": {
      role: t`Market watch`,
      about: t`I track what changes in your market.`,
      first: t`I ask you first which topics and companies to watch.`,
    },
    "meeting-preparation": {
      role: t`Meeting preparation`,
      about: t`I write a one-page brief before meetings.`,
      first: t`I ask you first when it isn’t clear which meeting you mean.`,
    },
    "new-customers": {
      role: t`Welcoming new customers`,
      about: t`I draft welcome messages for new customers.`,
      first: t`I ask you first when they want more than they bought, or have doubts.`,
    },
    reviews: {
      role: t`Review replies`,
      about: t`I draft public replies to customer reviews.`,
      first: t`I ask you first when a review looks fake, or names a colleague.`,
    },
    tenders: {
      role: t`Tenders`,
      about: t`I break down tenders and draft answers.`,
      first: t`I ask you first when you don’t meet a requirement, or a price is needed.`,
    },
    "colleague-questions": {
      role: t`Colleague questions`,
      about: t`I draft answers to everyday colleague questions.`,
      first: t`I ask you first about pay, health or performance, and when no rule exists.`,
    },
    renewals: {
      role: t`Contract renewals`,
      about: t`I draft messages about contracts that end.`,
      first: t`I ask you first when they want to cancel, or to talk about the price.`,
    },
  };
};

/** Beside each other in this order, no two alike. */
const hues = [
  "cobalt",
  "coral",
  "mint",
  "violet",
  "amber",
  "rose",
  "leaf",
  "tangerine",
] as const satisfies readonly Colour[];

/** How the `nth` of them all looks: on its card, and in its chat. */
const lookAt = (nth: number): Look => ({
  hue: hues[nth % hues.length] ?? "cobalt",
  shape:
    shapes[(nth * 3 + Math.floor(nth / hues.length)) % shapes.length] ?? "orb",
});

/** One of them, as it is shown. */
export type Ready = (typeof readySouls)[number] & Words & { look: Look };

/** Those nobody of `mine` does the work of yet. */
export const useReady = (
  mine: readonly { name: string; role: string }[]
): Ready[] => {
  const words = useWords();
  return readySouls
    .map((soul, nth) => ({ ...soul, ...words[soul.id], look: lookAt(nth) }))
    .filter(
      ({ name, role }) =>
        !mine.some((soul) => soul.name === name && soul.role === role)
    );
};

/** Those the person can take, `mine` being all of their own; undefined where those couldn't be read, so it isn't known which they have. */
export const useToTake = (
  mine: Pick<Listed<{ name: string; role: string }>, "items" | "unread">
): Ready[] | undefined => {
  const ready = useReady(mine.items);
  return mine.unread === true ? undefined : ready;
};

/** What New Soul begins with for `soul`: everything it asks is known. */
export const toldOf = ({
  name,
  role,
  starter,
  job,
  way,
  asks,
  about,
  first,
  look,
}: Ready): Told => ({
  answers: [name, job, way, asks],
  talk: [],
  ready: { role, starter, about, first },
  key: crypto.randomUUID(),
  look,
});
