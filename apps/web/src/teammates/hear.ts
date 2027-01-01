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

/** Whether `words` are what nobody could make out last. */
export const isMissed = ({ heard }: Told, words: string): boolean =>
  typeof heard === "object" && "missed" in heard && heard.missed === words;

/** `told`, with `words` nobody could make out in time. They may take something back, such as its name, so they are asked for once more; the same words again are written down as they are. */
export const unheard = (told: Told, words: string): Told => {
  if (!isMissed(told, words)) {
    return { ...told, heard: { missed: words } };
  }
  const next = answeredBy(told, words);
  return next.heard === "wished" ? { ...next, heard: "noted" } : next;
};

/** What was asked before stays only for answers that weren't replaced: anything unanswered, or whose own answer changed, is stale. */
const keeping = (
  { answers, fitting }: Told,
  others: readonly (string | undefined)[]
): Told["fitting"] => {
  if (fitting === undefined) {
    return undefined;
  }
  const kept = Object.entries(fitting).filter(([key]) => {
    const nth = Number(key);
    return nth < answers.length && others[nth - 1] === undefined;
  });
  return kept.length === 0 ? undefined : Object.fromEntries(kept);
};

/** `next`, with `question` as what is asked for its current step where one fits. */
const withQuestion = (next: Told, question: string | null): Told => {
  const known = next.answers.length;
  return question === null || known < OWN || known >= ALL
    ? next
    : { ...next, fitting: { ...next.fitting, [known]: { question } } };
};

/** `told`, with `words` as core understood them when no name was known yet. */
const firstUnderstood = (
  told: Told,
  words: string,
  { question, changes: { name }, answer }: Suggested
): Told => {
  let next = answeredBy(told, name ?? words);
  if (name !== undefined && next.answers.length > 0 && answer !== null) {
    next = answeredBy(next, answer);
  }
  return withQuestion(next, question);
};

/** `text`, however it is written: said again like that, nothing changed. */
const plain = (text: string): string =>
  text.normalize("NFKC").toLowerCase().replaceAll(/\s+/gu, " ").trim();

/** `told`, with `words` that answer nothing and take nothing back: they belong in the conversation, never in the playbook. */
const aside = (told: Told, words: string, question: string | null): Told =>
  question === null
    ? unheard(told, words)
    : { ...told, heard: { reply: question } };

/** `told`, with `words` as core understood them. What a ready-made one was told is ours: of that only its name changes, and the rest is a wish. */
export const understood = (
  told: Told,
  words: string,
  suggested: Suggested
): Told => {
  const { question, changes, answer } = suggested;
  if (answer === null && Object.keys(changes).length === 0) {
    return aside(told, words, question);
  }
  const [called, ...rest] = told.answers;
  if (called === undefined) {
    return firstUnderstood(told, words, suggested);
  }
  const others =
    told.ready === undefined
      ? rest.map((was, nth) => {
          const now = [changes.what, changes.way, changes.when][nth];
          return now === undefined || plain(now) === plain(was)
            ? undefined
            : now;
        })
      : [];
  const changed = others.some((now) => now !== undefined);
  // The name it has already is said again only on its own: beside anything else it is an echo.
  const alone = answer === null && !changed;
  const name =
    changes.name !== undefined && (alone || nameIn(changes.name) !== called)
      ? changes.name
      : undefined;
  if (name !== undefined) {
    const renamed = named(told, name);
    if (renamed.heard !== "renamed") {
      return renamed;
    }
  }
  if (!changed && name === undefined) {
    // All of it is known like that: only an answer beside it is new.
    return answer === null
      ? aside(told, words, question)
      : withQuestion(answeredBy(told, words), question);
  }
  let next = told;
  if (changed) {
    const answers = [called, ...rest.map((was, nth) => others[nth] ?? was)];
    next = {
      ...told,
      answers,
      fitting: keeping(told, others),
      heard: "changed",
    };
  }
  if (name !== undefined) {
    next = named({ ...next, heard: told.heard }, name);
  }
  if (answer !== null) {
    next = { ...answeredBy(next, answer), heard: next.heard };
  }
  // Beside a correction alone it is only a remark: what was asked is still open, and that is what the answer goes with.
  return next.answers.length > told.answers.length
    ? withQuestion(next, question)
    : next;
};
