import { nameTrouble } from "@grasp-os/shared/soul-names";
import type { Suggested } from "@grasp-os/shared/teammates";

import { nameIn } from "./answers.ts";
import { canAdd } from "./told.ts";
import type { Told } from "./told.ts";

// What somebody says while a Soul is made (creator.tsx), and what becomes of
// what it was told: mostly an answer, and sometimes they take something back,
// such as its name. Core tells which (`TeammatesApi.suggest`).

/** `told`, now called `name`, or why it can't be. */
const named = (told: Told, name: string): Told => {
  const called = nameIn(name);
  const trouble = nameTrouble(called);
  if (trouble === undefined) {
    return {
      ...told,
      answers: [called, ...told.answers.slice(1)],
      heard: "renamed",
    };
  }
  const again = told.heard === "rude" || told.heard === "rude again";
  return {
    ...told,
    heard: trouble === "rude" && again ? "rude again" : trouble,
  };
};

export const answeredBy = (told: Told, words: string): Told => {
  if (told.answers.length === 0) {
    const next = named(told, words);
    return next.heard === "renamed" ? { ...next, heard: undefined } : next;
  }
  return canAdd(told)
    ? { ...told, wishes: [...(told.wishes ?? []), words], heard: "wished" }
    : { ...told, answers: [...told.answers, words], heard: undefined };
};

/** Whether `words` are what nobody could make out last. */
export const isMissed = ({ heard }: Told, words: string): boolean =>
  typeof heard === "object" && "missed" in heard && heard.missed === words;

// A retry is still a conversation turn. A repeated request to finish or
// rename must never silently become the job if the provider is down.
export const unheard = (told: Told, words: string): Told => ({
  ...told,
  heard: { missed: words, unavailable: true },
});

const confirmation = (reply: string | null) =>
  reply !== null && !/[?？]/u.test(reply) ? { reply } : undefined;

const respond = (
  next: Told,
  words: string,
  reply: string | null,
  answer: string | null
): Told => {
  if (canAdd(next)) {
    return { ...next, heard: confirmation(reply) ?? next.heard ?? "ready" };
  }
  if (reply !== null) {
    return { ...next, heard: { reply } };
  }
  return answer === null
    ? { ...next, heard: { missed: words, unavailable: false } }
    : next;
};

/** Only the parts core could place in the person's own words count. */
export const understood = (
  told: Told,
  words: string,
  { reply, changes, answer }: Suggested
): Told => {
  const [name, job] = told.answers;
  const renamed = changes.name !== undefined && name !== undefined;
  let next: Told = { ...told, heard: undefined };
  if (changes.name !== undefined) {
    next = named(told, changes.name);
    if (next.heard !== "renamed") {
      return next;
    }
    if (!renamed) {
      next = { ...next, heard: undefined };
    }
  }
  if (
    job !== undefined &&
    told.ready === undefined &&
    changes.what !== undefined
  ) {
    next = {
      ...next,
      answers: [next.answers[0] ?? "", changes.what],
      heard: renamed ? "renamed" : "changed",
    };
  }
  if (answer !== null) {
    const added = answeredBy(next, answer);
    next = { ...added, heard: next.heard ?? added.heard };
  }
  if (changes.name !== undefined && !canAdd(next)) {
    return next;
  }
  if (job === undefined && canAdd(next)) {
    return { ...next, heard: confirmation(reply) };
  }
  if (next.heard === "renamed" || next.heard === "changed") {
    return next;
  }
  return respond(next, words, reply, answer);
};
