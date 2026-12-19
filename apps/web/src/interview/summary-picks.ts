import { interviewLimits, nextFactId } from "@grasp-os/shared/interview-links";
import type {
  InterviewFact,
  InterviewProgress,
} from "@grasp-os/shared/interview-links";

import type { SummaryPoint } from "./summary-points.ts";

const labels = { drop: "Most frustrating", keep: "Least relevant" };
export type Choice = keyof typeof labels;
export interface SummaryPick {
  id: string;
  choice: Choice;
}

const wish = (label: string, text: string) =>
  `${label} — ${text}`.slice(0, interviewLimits.fact).trim();

// Only the card choices carry these fixed English prefixes in the record.
// Other wishes (including ones Stephen wrote down himself) stay untouched.
export const preference = (fact: InterviewFact): Choice | undefined =>
  fact.tag === "wish" && !fact.out
    ? (["drop", "keep"] as const).find((choice) =>
        fact.record.startsWith(`${labels[choice]} — `)
      )
    : undefined;

const matchingPoint = (
  points: SummaryPoint[],
  choice: Choice,
  record: string
) => points.find(({ text }) => wish(labels[choice], text) === record);

// A return visit may cover only new work. Replace a choice when it
// moved to a new card or its original card was available to clear.
const retainedFacts = (
  facts: InterviewFact[],
  points: SummaryPoint[],
  choices: Choice[]
) =>
  facts.filter((fact) => {
    const choice = preference(fact);
    return (
      !choice ||
      (!choices.includes(choice) && !matchingPoint(points, choice, fact.record))
    );
  });

// Once the card changes, its old wording would look like work from another visit.
export const withoutPointChoices = (
  progress: InterviewProgress,
  point: SummaryPoint
): InterviewProgress => ({
  ...progress,
  facts: retainedFacts(progress.facts, [point], []),
});

export type CanPick = (id: string, choice: Choice) => boolean;

export const availableChoices =
  (
    facts: InterviewFact[],
    points: SummaryPoint[],
    picks: SummaryPick[]
  ): CanPick =>
  (id, choice) => {
    if (facts.length + 2 <= interviewLimits.facts) {
      return true;
    }
    const choices = picks
      .filter((pick) => pick.id !== id && pick.choice !== choice)
      .map((pick) => pick.choice);
    choices.push(choice);
    return (
      retainedFacts(facts, points, choices).length + choices.length <=
      interviewLimits.facts
    );
  };

// What to ask them to pick next, if anything. Only unpicked cards can take it, and a full interview
// may still have room to replace a wish saved on an earlier visit.
export const nextChoice = (
  points: SummaryPoint[],
  picks: SummaryPick[],
  available: CanPick
): Choice | null => {
  const next = (["drop", "keep"] as const).find(
    (choice) => !picks.some((pick) => pick.choice === choice)
  );
  return next &&
    points.some(
      ({ id }) => !picks.some((pick) => pick.id === id) && available(id, next)
    )
    ? next
    : null;
};

// A reload can find choices saved during a goodbye. Resolve them in
// order, just like pressing the pills, with the most recent choice winning.
export const readChoices = (facts: InterviewFact[], points: SummaryPoint[]) => {
  let picks: SummaryPick[] = [];
  for (const fact of facts) {
    const choice = preference(fact);
    if (!choice) {
      continue;
    }
    const point = matchingPoint(points, choice, fact.record);
    if (point) {
      picks = picks.filter(
        (pick) => pick.id !== point.id && pick.choice !== choice
      );
      picks.push({ id: point.id, choice });
    }
  }
  // With no matching card, a new visit leaves previously approved work alone.
  return picks.length > 0 ? picks : undefined;
};

export const withChoices = (
  progress: InterviewProgress,
  points: SummaryPoint[],
  picks: SummaryPick[],
  localized: Record<Choice, string>
): InterviewProgress => {
  const active = picks.flatMap(({ id, choice }) => {
    const point = points.find((each) => each.id === id);
    return point ? [{ point, choice }] : [];
  });
  const facts = retainedFacts(
    progress.facts,
    points,
    active.map(({ choice }) => choice)
  );
  for (const { point, choice } of active) {
    if (facts.length >= interviewLimits.facts) {
      continue;
    }
    facts.push({
      id: nextFactId(facts),
      tag: "wish",
      text: wish(localized[choice], point.text),
      record: wish(labels[choice], point.text),
    });
  }
  return { ...progress, facts };
};
