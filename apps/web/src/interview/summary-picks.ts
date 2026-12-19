import { interviewLimits, nextFactId } from "@grasp-os/shared/interview-links";
import type {
  InterviewFact,
  InterviewProgress,
} from "@grasp-os/shared/interview-links";

import type { SummaryPoint } from "./summary-points.ts";

const labels = { drop: "Drop first", keep: "Keep doing" };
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

export const choiceSlots = (facts: InterviewFact[]) =>
  interviewLimits.facts - facts.filter((fact) => !preference(fact)).length;

// A reload can find choices saved during a goodbye. Resolve them in
// order, just like pressing the pills, with the most recent choice winning.
export const readChoices = (facts: InterviewFact[], points: SummaryPoint[]) => {
  let picks: SummaryPick[] = [];
  for (const fact of facts) {
    const choice = preference(fact);
    if (!choice) {
      continue;
    }
    const point = points.find(
      ({ text }) => wish(labels[choice], text) === fact.record
    );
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
  const facts = progress.facts.filter((fact) => !preference(fact));
  for (const { id, choice } of picks) {
    const point = points.find((each) => each.id === id);
    if (!point || facts.length >= interviewLimits.facts) {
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
