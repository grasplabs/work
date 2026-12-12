import { interviewLimits } from "@grasp-os/shared/interview-links";
import { checkedTurn, notesSchema } from "@grasp-os/shared/interview-turn";
import type {
  InterviewPhase,
  LeftOutFact,
  LeftOutWhy,
  SaidAnswer,
  StephenTurn,
} from "@grasp-os/shared/interview-turn";
import type { VoiceLine } from "@grasp-os/shared/interview-voice";
import { z } from "zod";

// What the agent writes down as it talks, through the page's `note` tool
// (live.ts), checked before the loop keeps it (loop.ts). What the agent
// sent is the browser's to change, so nothing of it is taken on its word:
// each part is checked against `notesSchema`, and what doesn't hold is
// dropped; each fact is kept only when its words stand in their last
// answers as the page heard them (`checkedTurn`), and a change only for a
// fact that is there.

/**
 * Their answers in `lines`, as the notes are checked against them: their
 * lines that nothing of his came between as one answer, so a quote across
 * a pause the agent split an answer at stands. An answer counts as typed,
 * its words as they stand, only when every part of it was.
 */
const answersIn = (lines: readonly VoiceLine[]): SaidAnswer[] => {
  const answers: SaidAnswer[] = [];
  let theirs = false;
  for (const line of lines) {
    if (line.from !== "person") {
      theirs = false;
      continue;
    }
    const typed = line.typed === true;
    const last = answers.at(-1);
    if (theirs && last !== undefined) {
      answers[answers.length - 1] = {
        text: `${last.text} ${line.text}`,
        typed: last.typed === true && typed,
      };
    } else {
      answers.push({ text: line.text, typed });
    }
    theirs = true;
  }
  return answers;
};

/** Each of `value`'s items `schema` takes; none of what it doesn't. */
const itemsOf = <T>(value: unknown, schema: z.ZodType<T>): T[] =>
  (Array.isArray(value) && value.length <= interviewLimits.facts
    ? value
    : []
  ).flatMap((item) => {
    const parsed = schema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });

/**
 * What of `noted`, as the agent sent it, may be kept: checked against
 * `said`, the conversation as the page heard it, with the IDs of the facts
 * there (`known`) and the part the interview is in. The facts left out,
 * and why, come with it.
 */
export const checkedNotes = (
  noted: unknown,
  said: readonly VoiceLine[],
  known: readonly string[],
  phase: InterviewPhase
): {
  turn: Pick<StephenTurn, "facts" | "changes" | "phase">;
  left: LeftOutFact[];
} => {
  const body = z.record(z.string(), z.unknown()).safeParse(noted).data ?? {};
  // The live tool records answers. It has no shared file to quote from
  // and cannot start writing or changing facts before anyone answers.
  if (!said.some((line) => line.from === "person" && line.text.trim() !== "")) {
    return { turn: { facts: [], changes: [], phase }, left: [] };
  }
  const { turn, left } = checkedTurn(
    {
      facts: itemsOf(body.facts, notesSchema.shape.facts.element),
      changes: itemsOf(body.changes, notesSchema.shape.changes.element),
    },
    { answers: answersIn(said), known, phase }
  );
  return {
    turn: { facts: turn.facts, changes: turn.changes, phase: turn.phase },
    left,
  };
};

/**
 * Why a fact was left out, as the agent is told it: the one reason, so it
 * neither guesses nor sends the same again. A quote not found is most of
 * them, and the agent sent one again and again in silence while someone
 * waited (2026-12-11).
 */
const whyTold: Record<LeftOutWhy, (tag: string) => string> = {
  unknownTag: (tag) => `"${tag}" is not one of the note tool's tags`,
  noText: () => "it has no text",
  noQuote: () => "it has no quote of their own words",
  notSaid: () =>
    "its quote is not in their last answers as they said them; a quote copies a stretch of their words exactly, never in other words",
};

/**
 * What the agent is told back: the facts kept, by the ID it puts one right
 * by later, how many changes were made, and each fact left out with why,
 * and that it goes on talking rather than send it again.
 */
export const toldBack = (
  added: readonly { id: string; tag: string; text: string }[],
  changes: number,
  left: readonly LeftOutFact[]
): string =>
  [
    added.length === 0
      ? "Nothing new written down."
      : `Written down: ${added.map(({ id, tag, text }) => `[${id}] ${tag}: ${text}`).join(" ")}`,
    ...(changes === 0 ? [] : [`Changed: ${changes}.`]),
    ...left.map(
      ({ why, tag, text }) =>
        `Left out: ${tag}${text === "" ? "" : ` "${text}"`}: ${whyTold[why](tag)}.`
    ),
    ...(left.length === 0
      ? []
      : [
          `Do not send ${left.length === 1 ? "it" : "them"} again. Carry on talking with them now.`,
        ]),
  ].join(" ");
