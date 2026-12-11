import { matchedDescriptionOf } from "../connections/descriptions.ts";
import type { CatalogApp } from "./setup-model.ts";

// Which of the company's apps suit an agent (agent-apps-card.tsx): the
// words of its name, its job and its instructions, matched against each
// app's name, categories and description. Words, not a model.

const wordBreak = /[^\p{L}\p{N}]+/u;

/** A word long enough to point anywhere: "the" or "and" would match too much. */
const shortest = 4;

/** The words of `text`, lowercase, long enough to mean something. */
export const wordsOf = (text: string): string[] =>
  text
    .toLowerCase()
    .split(wordBreak)
    .filter((word) => word.length >= shortest);

/** How well `app` suits the words; 0 when none of them points to it. */
export const scoreOf = (
  app: Pick<
    CatalogApp,
    "source" | "id" | "name" | "categories" | "description"
  >,
  words: readonly string[]
): number => {
  const about = [app.id, app.name, ...app.categories, matchedDescriptionOf(app)]
    .join(" ")
    .toLowerCase();
  return words.filter((word) => about.includes(word)).length;
};
