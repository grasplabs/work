import { nameTrouble } from "@grasp-os/shared/soul-names";
import type { Suggested } from "@grasp-os/shared/teammates";

import { nameIn } from "./answers.ts";
import { ALL } from "./told.ts";
import type { Told } from "./told.ts";

// What somebody says while a Soul is made (creator.tsx), and what becomes of
// what it was told: mostly an answer, and sometimes they take something back,
// such as its name. Core tells which (`TeammatesApi.suggest`).

/** The questions one of its own can take the place of: how it is done, and when it asks. */
const OWN = 2;

/** What was asked, `fitting`, with `now` for the name `was` in it: it goes into how the Soul works. */
const askedOf = (
  { answers: [was], fitting }: Told,
  now: string
): Told["fitting"] => {
  if (was === undefined || fitting === undefined) {
    return fitting;
  }
  const name = was.replaceAll(/[\\^$.*+?()[\]{}|]/gu, String.raw`\$&`);
  const alone = new RegExp(
    String.raw`(?<![\p{L}\p{N}])${name}(?![\p{L}\p{N}])`,
    "gu"
  );
  return Object.fromEntries(
    Object.entries(fitting).map(([nth, { question }]) => [
      nth,
      { question: question.replaceAll(alone, () => now) },
    ])
  );
};

/** `told`, now called `name`, or why it can't be. */
const named = (told: Told, name: string): Told => {
  const called = nameIn(name);
  const trouble = nameTrouble(called);
  if (trouble === undefined) {
    return {
      ...told,
      answers: [called, ...told.answers.slice(1)],
      fitting: askedOf(told, called),
      heard: "renamed",
    };
  }
  const again = told.heard === "rude" || told.heard === "rude again";
  return {
    ...told,
    heard: trouble === "rude" && again ? "rude again" : trouble,
  };
};

/** `told`, with `words` for an answer: to what was asked or, once all of that is known, one more thing they want. */
export const answeredBy = (told: Told, words: string): Told => {
  if (told.answers.length === 0) {
    const next = named(told, words);
    // Its first name is no other one.
    return next.heard === "renamed" ? { ...next, heard: undefined } : next;
  }
  return told.answers.length < ALL
    ? { ...told, answers: [...told.answers, words], heard: undefined }
    : { ...told, wishes: [...(told.wishes ?? []), words], heard: "wished" };
};

/** `told`, with `words` nobody could make out in time: an answer to what was asked or, once all of that is known, said again, as it may take something back. The next time it is written down as it is. */
export const unheard = (told: Told, words: string): Told => {
  if (told.answers.length < ALL) {
    return answeredBy(told, words);
  }
  return told.heard === "missed"
    ? { ...answeredBy(told, words), heard: "noted" }
    : { ...told, heard: "missed" };
};

/** `told`, with `words` as core understood them. What a ready-made one was told is ours: of that only its name changes, and the rest is a wish. */
export const understood = (
  told: Told,
  words: string,
  { question, changes, answer }: Suggested
): Told => {
  const { name } = changes;
  const [called, ...rest] = told.answers;
  if (called === undefined) {
    return answeredBy(told, name ?? words);
  }
  const others =
    told.ready === undefined ? [changes.what, changes.way, changes.when] : [];
  const changed = rest.some((_, nth) => others[nth] !== undefined);
  let next = told;
  if (changed) {
    const answers = [called, ...rest.map((was, nth) => others[nth] ?? was)];
    next = { ...told, answers, heard: "changed" };
  }
  if (name !== undefined) {
    next = named({ ...next, heard: told.heard }, name);
  }
  if (!changed && name === undefined) {
    next = answeredBy(told, words);
  } else if (answer !== null) {
    next = { ...answeredBy(next, answer), heard: next.heard };
  }
  const known = next.answers.length;
  return question === null || known < OWN || known >= ALL
    ? next
    : { ...next, fitting: { ...next.fitting, [known]: { question } } };
};
