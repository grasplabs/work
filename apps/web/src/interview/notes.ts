import { checkedTurn, notesSchema } from "@grasp-os/shared/interview-turn";
import type {
  InterviewPhase,
  NotesDropped,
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
  (Array.isArray(value) ? value : []).flatMap((item) => {
    const parsed = schema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });

/**
 * What of `noted`, as the agent sent it, may be kept: checked against
 * `said`, the conversation as the page heard it, with the IDs of the facts
 * there (`known`) and the part the interview is in. How many facts were
 * left out, and why, comes with it.
 */
export const checkedNotes = (
  noted: unknown,
  said: readonly VoiceLine[],
  known: readonly string[],
  phase: InterviewPhase
): {
  turn: Pick<StephenTurn, "facts" | "changes" | "phase">;
  dropped: NotesDropped;
} => {
  const body = z.record(z.string(), z.unknown()).safeParse(noted).data ?? {};
  const { turn, dropped } = checkedTurn(
    {
      facts: itemsOf(body.facts, notesSchema.shape.facts.element),
      changes: itemsOf(body.changes, notesSchema.shape.changes.element),
    },
    { answers: answersIn(said), known, phase }
  );
  return {
    turn: { facts: turn.facts, changes: turn.changes, phase: turn.phase },
    dropped,
  };
};

/**
 * What the agent is told back: the facts kept, by the ID it puts one right
 * by later, how many changes were made, and how many facts were left out.
 */
export const toldBack = (
  added: readonly { id: string; tag: string; text: string }[],
  changes: number,
  dropped: NotesDropped
): string => {
  const left = dropped.unknownTag + dropped.noText + dropped.notSaid;
  return [
    added.length === 0
      ? "Nothing new written down."
      : `Written down: ${added.map(({ id, tag, text }) => `[${id}] ${tag}: ${text}`).join(" ")}`,
    ...(changes === 0 ? [] : [`Changed: ${changes}.`]),
    ...(left === 0
      ? []
      : [
          `Left out: ${left}. A fact needs a known tag, a text, and a quote of their own words from their last answers.`,
        ]),
  ].join(" ");
};
