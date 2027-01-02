import type { Trick } from "@grasp-os/souls/draw";

import { stephen } from "../interview/stage/stephen.ts";

// What Stephen does as something on the card is chosen. Each kind of choice
// has a few answers of its own, one after the other, so the same press never
// gets the same answer twice in a row. He finishes one before he starts
// another, and while someone goes down a list quickly he only looks on: he
// answers again once they take their time.

/** What was done: taken in or out, a team's lead marked or not, or one of a few chosen. */
type Choice = "chosen" | "in" | "lead" | "notLead" | "out";

const answers: Record<Choice, readonly Trick[]> = {
  in: ["nod", "wink", "giggle", "thanks", "closer"],
  out: ["shrug", "glance", "peek", "sigh"],
  lead: ["cheer", "show", "thanks", "giggle"],
  notLead: ["glance", "shrug"],
  chosen: ["wink", "nod", "closer", "show"],
};

/** Presses closer together than this are someone going down a list, in ms. */
const quick = 1100;

const next: Record<Choice, number> = {
  in: 0,
  out: 0,
  lead: 0,
  notLead: 0,
  chosen: 0,
};
let last = Number.NEGATIVE_INFINITY;

/** Answers `choice` made at `now` (ms), unless they come quickly one after the other or he is still busy with the one before. */
export const answer = (choice: Choice, now: number): void => {
  const hurried = now - last < quick;
  last = now;
  // A lead is a moment of its own, however quickly it came after a tick.
  if (hurried && choice !== "lead") {
    return;
  }
  const all = answers[choice];
  const act = all[next[choice] % all.length];
  if (act !== undefined && stephen.answers(act)) {
    next[choice] += 1;
  }
};

/** What a press on `target` chooses, by what it was before the press; null where it chooses nothing. */
export const choiceOf = (target: EventTarget | null): Choice | null => {
  const pressed =
    target instanceof Element
      ? target.closest("[aria-pressed], [role=radio], [role=checkbox]")
      : null;
  if (pressed === null) {
    return null;
  }
  const on =
    (pressed.getAttribute("aria-checked") ??
      pressed.getAttribute("aria-pressed")) === "true";
  if (pressed.matches("[data-lead]")) {
    return on ? "notLead" : "lead";
  }
  if (pressed.matches("[role=checkbox]")) {
    return on ? "out" : "in";
  }
  return "chosen";
};

/** Something on the card pressed: he answers what was chosen with it, and keeps what he feels. */
export const reacts = (target: EventTarget | null): void => {
  const choice = choiceOf(target);
  if (choice !== null) {
    answer(choice, performance.now());
  }
};
