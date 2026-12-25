import type { Card } from "@grasp-os/shared/teammates";
import { useLingui } from "@lingui/react/macro";

import { formatList } from "../format.ts";

// What to look at before a Soul's words are used, said the same wherever
// they stand: on its desk (checking.tsx) and on a mail's card on Home
// (home/home-writer.tsx).

/** What stands in the text that the company never gave the Soul, a line for each kind. All of it is named: nobody can check "and 1 more". */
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
    const items = formatList(nowhere);
    notes.push(
      t`Not in anything ${name} was given: ${items}. Check it before you use it.`
    );
  }
  if (outsider.length > 0) {
    const items = formatList(outsider);
    notes.push(
      t`Only someone outside your company says this: ${items}. Check it before you use it.`
    );
  }
  for (const sentence of shownFor("done")) {
    notes.push(
      t`It says “${sentence}”. ${name} only writes, so make sure that really happened.`
    );
  }
  return notes;
};

/** What is in doubt of all of it, with no words to point at. */
export const useDoubts = (): Record<"conflict" | "lookup", string> => {
  const { t } = useLingui();
  return {
    conflict: t`Two sources disagree. Check which one is right.`,
    lookup: t`This couldn’t be looked up in your apps. Check the facts yourself.`,
  };
};
