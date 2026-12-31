import { useLingui } from "@lingui/react/macro";

import type { CoreConnection } from "../core/core-connection.ts";
import { shapes } from "./look.ts";
import type { Colour, Look } from "./look.ts";
import { readySouls } from "./ready-souls.ts";
import type { ReadySoul, ReadySoulId } from "./ready-souls.ts";
import type { Told } from "./told.ts";
import { keep, keptAs } from "./unsent-drafts.ts";

// The Souls somebody can take as they are: what New Soul asks was answered for
// them already, so a press on one opens its chat, where it reads up on the
// company before it says hello (creator.tsx).

interface Words {
  /** Its job in a few words, as on a business card. */
  role: string;
  /** What it does, on its card: one short sentence of five to seven words. */
  about: string;
}

/** What each does, in the reader's own language. */
const useWords = (): Record<ReadySoulId, Words> => {
  const { t } = useLingui();
  return {
    "customer-questions": {
      role: t`Customer questions`,
      about: t`I draft answers to your customers’ questions.`,
    },
    quotes: {
      role: t`Quotes`,
      about: t`I turn requests into priced draft quotes.`,
    },
    demos: {
      role: t`Demos and appointments`,
      about: t`I answer meeting requests with free times.`,
    },
    complaints: {
      role: t`Complaints`,
      about: t`I draft calm replies to customer complaints.`,
    },
    "late-payments": {
      role: t`Payment reminders`,
      about: t`I draft clear reminders for unpaid invoices.`,
    },
    "quote-follow-up": {
      role: t`Quote follow-up`,
      about: t`I draft follow-ups on quotes gone quiet.`,
    },
    applicants: {
      role: t`Applicant replies`,
      about: t`I draft respectful replies to job applicants.`,
    },
    "supplier-dates": {
      role: t`Supplier delivery dates`,
      about: t`I draft emails about late supplier deliveries.`,
    },
    "weekly-report": {
      role: t`Weekly report`,
      about: t`I write weekly briefs from your apps.`,
    },
    "market-watch": {
      role: t`Market watch`,
      about: t`I track what changes in your market.`,
    },
    "meeting-preparation": {
      role: t`Meeting preparation`,
      about: t`I write a one-page brief before meetings.`,
    },
    "new-customers": {
      role: t`Welcoming new customers`,
      about: t`I draft welcome messages for new customers.`,
    },
    reviews: {
      role: t`Review replies`,
      about: t`I draft public replies to customer reviews.`,
    },
    tenders: {
      role: t`Tenders`,
      about: t`I break down tenders and draft answers.`,
    },
    "colleague-questions": {
      role: t`Colleague questions`,
      about: t`I draft answers to everyday colleague questions.`,
    },
    renewals: {
      role: t`Contract renewals`,
      about: t`I draft messages about contracts that end.`,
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

/** How the `nth` of them all looks: on its card, and as it is born. */
const lookAt = (nth: number): Look => ({
  hue: hues[nth % hues.length] ?? "cobalt",
  shape:
    shapes[(nth * 3 + Math.floor(nth / hues.length)) % shapes.length] ?? "orb",
});

/** One of them, as it is shown. */
type Ready = ReadySoul & Words & { look: Look };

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

/** Where the one somebody took is kept, beside one they were making themselves. */
export const readyPlace = (you: string): string => `ready ${you}`;

/**
 * `soul` is the next to be born in New Soul. Pressed again while core still
 * makes it, it is that one: a second key would make a second. Nobody typed
 * any of it, so leaving the page loses nothing.
 */
export const take = (
  core: CoreConnection,
  you: string,
  { name, role, starter, job, way, asks, look }: Ready
): void => {
  const place = readyPlace(you);
  const told: Told = {
    answers: [name, job, way, asks],
    ready: { role, starter },
    key: crypto.randomUUID(),
    look,
  };
  // SAFETY: nothing else is ever kept there.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const making = keptAs(core, place) as Told | undefined;
  if (making?.ready?.role !== role) {
    keep(core, place, told, true);
  }
};
