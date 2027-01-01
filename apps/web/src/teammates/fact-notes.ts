import type { Card } from "@grasp-os/shared/teammates";
import { stripIgnorables } from "@grasp-os/shared/visible-text";
import { useLingui } from "@lingui/react/macro";

import { firstFew } from "../home/mail/mail-words.ts";

// What to look at before a Soul's words are used, said the same wherever
// they stand: on its desk (draft-review.tsx) and on a mail's card on Home
// (home/home-writer.tsx). What the person took out of them is not asked about.

type Note = Card["notes"][number];

/**
 * `text` as core reads it to find what to check (teammates/draft-facts.ts
 * `seen`): "1.200 €" has another space in it as a rule.
 */
const seen = (text: string) => stripIgnorables(text, "plain").normalize("NFKC");

/** A figure, cents and all where a currency stands beside it: "€85" isn't in "€85.50". */
const figure = /\p{Sc}\s?\d+[.,]\d\d(?!\d)|\d+[.,]\d\d(?=\s?\p{Sc})|\d+/gu;

/** The figures of `text`, and those it has with nothing in between: "1.200,00" may be written "1200", an account number in one piece. */
const figuresOf = (text: string): string[][] =>
  [text, text.replaceAll(/[.,]00(?!\d)|(?<=\d)[.,'’ /-](?=\d)/gu, "")].map(
    (each) =>
      (each.match(figure) ?? []).map((one) => one.replaceAll(/\D/gu, ""))
  );

/** Whether what `note` points at may stand in `text`: by its figures where it has any, as "9 March" does in "9 maart" once it is rewritten, and a whole sentence by its words. */
const mayStandIn = (text: string, { why, shown }: Note): boolean => {
  const [said, words] = [seen(text), seen(shown)];
  if (why === "done" || !/\d/u.test(words)) {
    return said.toLowerCase().includes(words.toLowerCase());
  }
  const inText = new Set(figuresOf(said).flat());
  return figuresOf(words).some((each) => each.every((one) => inText.has(one)));
};

/**
 * Whether `note`, of a reply as it was `written`, is still to be looked at in
 * `text`, the reply as it stands now. What can't be found in it as it was
 * written can't be seen to be gone, and for whom a price is meant doesn't
 * hang on the reply's words: both stay.
 */
export const isStillIn = (text: string, written: string, note: Note): boolean =>
  note.why === "customer" ||
  !mayStandIn(written, note) ||
  mayStandIn(text, note);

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
  const older = shownFor("older");
  if (older.length > 0) {
    const items = firstFew(older);
    notes.push(
      t`Only an earlier mail says this: ${items}. Does it still hold?`
    );
  }
  for (const { why, shown, from } of found) {
    if (why === "counted" && from !== undefined) {
      notes.push(
        t`${shown} is counted from ${from}, a day only their mail gives. Is that day right?`
      );
    }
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
