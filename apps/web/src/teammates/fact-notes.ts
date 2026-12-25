import type { Card } from "@grasp-os/shared/teammates";
import { useLingui } from "@lingui/react/macro";

import { firstFew } from "../home/home-mail-words.ts";

// What to look at before a Soul's words are used, said the same wherever
// they stand: on its desk (checking.tsx) and on a mail's card on Home
// (home/home-writer.tsx).

/** What stands in the text that the company never gave the Soul, a line for each kind. */
export const useFactNotes = (
  found: Readonly<Card["notes"]>,
  name: string
): string[] => {
  const { t } = useLingui();
  const shownFor = (why: Card["notes"][number]["why"]) =>
    found.flatMap((note) => (note.why === why ? [note.shown] : []));
  const nowhere = shownFor("nowhere");
  const outsider = shownFor("outsider");
  const notes: string[] = [];
  if (nowhere.length > 0) {
    const items = firstFew(nowhere);
    notes.push(t`${name} couldn’t find this anywhere: ${items}. Is it right?`);
  }
  if (outsider.length > 0) {
    const items = firstFew(outsider);
    notes.push(
      t`Only someone outside your company says this: ${items}. Is it right?`
    );
  }
  const prices = shownFor("price");
  if (prices.length > 0) {
    const items = firstFew(prices);
    notes.push(
      t`No price list says this: ${items}. Is it the price for this customer?`
    );
  }
  const customers = shownFor("customer");
  if (customers.length > 0) {
    const items = firstFew(customers);
    notes.push(
      t`A price in this quote is meant for ${items}. Is this mail really from them?`
    );
  }
  for (const sentence of shownFor("done")) {
    notes.push(
      t`It says “${sentence}”. ${name} only writes, so did that really happen?`
    );
  }
  return notes;
};

/** What is in doubt of all of it, with no words to point at. */
export const useDoubts = (): Record<"conflict" | "lookup", string> => {
  const { t } = useLingui();
  return {
    conflict: t`Two sources disagree. Which one is right?`,
    lookup: t`This couldn’t be looked up in your apps. Are the facts right?`,
  };
};
