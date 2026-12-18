import {
  erasedFact,
  interviewFeedbackLimit,
  interviewLimits,
  nextFactId,
  readBackOrder,
  removedLine,
  shareByDefault,
} from "@grasp-os/shared/interview-links";
import type {
  InterviewFact,
  InterviewLine,
  InterviewProgress,
} from "@grasp-os/shared/interview-links";
import { spanOf } from "@grasp-os/shared/interview-turn";
import type {
  FactTag,
  InterviewEvent,
  InterviewPhase,
  InterviewWants,
  StephenTurn,
} from "@grasp-os/shared/interview-turn";
import type { InterviewKind, Interviewer } from "@grasp-os/shared/onboarding";

import type { PointChange } from "./summary-points.ts";

// Where someone's interview stands, as their page keeps it and sends it to
// core to be kept (`InterviewProgress`), and how each thing that happens
// moves it on. Pure, so the page and its tests go through the same steps.
// Ported from the prototype (grasplabs/prototype, packages/grasp:
// src/data/interviews.ts).

/** The link as it was sent: nothing said, nothing written down. */
export const freshProgress: InterviewProgress = {
  person: "opened",
  told: false,
  mode: null,
  lines: [],
  facts: [],
  phase: "open",
  wants: "answer",
  startedAt: null,
  confirmed: 0,
  readBack: readBackOrder,
  adding: false,
  addedAt: 0,
};

/** Whether they are in the conversation: started, and not agreed to it all. */
export const isTalking = ({ person }: InterviewProgress): boolean =>
  person === "progress" || person === "incomplete";

/** Whether what is on screen is the read-back. */
export const isReading = ({ wants }: InterviewProgress): boolean =>
  wants === "readback" || wants === "end";

/** They chose who they talk with: that one's text and voice every turn uses. */
export const chose = (
  progress: InterviewProgress,
  interviewer: Interviewer
): InterviewProgress =>
  progress.interviewer === interviewer
    ? progress
    : { ...progress, interviewer };

/**
 * They pressed start, to talk or by typing: they have read what this is.
 * An interview they agreed to stays agreed to: they read what it says now,
 * and are back where they were.
 */
export const begun = (
  progress: InterviewProgress,
  now: number,
  by: "talk" | "type"
): InterviewProgress => ({
  ...progress,
  person: progress.person === "completed" ? "completed" : "progress",
  told: true,
  mode: by,
  startedAt: progress.startedAt ?? now,
  seenAt: progress.seenAt ?? now,
});

/**
 * Longer than this between two turns, they were away: called off, the page
 * closed, back the next day. A long pause to think fits inside it; what is
 * beyond it is not interview time.
 */
export const awayAfterMs = 5 * 60_000;

/**
 * The clock moved on to a turn at `at`: what of the gap since their last
 * turn was beyond `awayAfterMs` is added to the time away. A page reopened
 * and a tab left open come to the same, so it needs no visibility events.
 * Before they start it stands still; an interview kept before this clock
 * has no `seenAt`, and starts counting gaps from this turn.
 */
export const ticked = (
  progress: InterviewProgress,
  at: number
): InterviewProgress => {
  if (progress.startedAt === null) {
    return progress;
  }
  const gap =
    progress.seenAt === undefined ? 0 : Math.max(0, at - progress.seenAt);
  return {
    ...progress,
    seenAt: at,
    awayMs: (progress.awayMs ?? 0) + Math.max(0, gap - awayAfterMs),
  };
};

/** The interview's one budget, in minutes, said the same everywhere. */
export const budgetMinutes = 20;

/**
 * The seconds of the budget left as Stephen is told the time is up (loop.ts `timeIsUp`), well
 * before its end: his summary took 80 to 110 seconds to say in December's interviews, and one told
 * only at the end was cut off in the middle of it by the agent's own limit (2026-12-11).
 */
export const timeUpSecondsLeft = 150;

/** The most minutes a turn may say, as core reads them (`interviewTurnRequestSchema`). */
const mostMinutes = 240;

/**
 * The minutes the interview has taken at `at`, as Stephen is told them:
 * from the start, less the time away. Someone back the next day is where
 * they left off, not at the end of the clock (GRA-1468).
 */
export const minutesAt = (progress: InterviewProgress, at: number): number =>
  progress.startedAt === null
    ? 0
    : Math.min(
        mostMinutes,
        Math.max(0, (at - progress.startedAt - (progress.awayMs ?? 0)) / 60_000)
      );

/** They stopped for now: their place is kept, and the link carries on later. */
export const leftFor = (progress: InterviewProgress): InterviewProgress =>
  progress.person === "progress"
    ? { ...progress, person: "incomplete" }
    : progress;

/** Back on the link after stopping. */
export const resumed = (progress: InterviewProgress): InterviewProgress =>
  progress.person === "incomplete"
    ? { ...progress, person: "progress" }
    : progress;

/** One more line in the conversation, as long as the interview holds more. */
export const withLine = (
  progress: InterviewProgress,
  line: InterviewLine
): InterviewProgress =>
  progress.lines.length >= interviewLimits.lines
    ? progress
    : { ...progress, lines: [...progress.lines, line] };

/**
 * A line heard in a live session (live.ts): the agent hears an answer in
 * stretches, and says a line of his in stretches too. A stretch after one
 * of the same speaker is the same line, its words after the others; after
 * the other's, it is a line of its own.
 */
/** How long a line has to be for a repeat of it straight after itself to stand once: never a short "Yes." */
const repeatMin = 12;

export const spokenLines = (
  lines: InterviewLine[],
  line: InterviewLine,
  apart = false
): InterviewLine[] => {
  const last = lines.at(-1);
  const said = line.text.trim();
  // The same line again right after itself ("Welcome back. Ready to continue?" after each pause,
  // a goodbye said twice): it stands once (Ruben: not five times over).
  if (
    last !== undefined &&
    last.from === line.from &&
    last.removed !== true &&
    said.length >= repeatMin &&
    last.text.trim().endsWith(said)
  ) {
    return lines;
  }
  const joined = `${last?.text ?? ""} ${line.text}`.trim();
  if (
    last === undefined ||
    apart ||
    joined.length > interviewLimits.line ||
    last.from !== line.from ||
    last.removed === true ||
    last.typed === true ||
    last.file !== undefined
  ) {
    return lines.length >= interviewLimits.lines ? lines : [...lines, line];
  }
  return [...lines.slice(0, -1), { ...last, text: joined }];
};

export const withSpoken = (
  progress: InterviewProgress,
  line: InterviewLine,
  /** His first line after returning stands apart from his earlier goodbye. */
  apart = false
): InterviewProgress => {
  const lines = spokenLines(progress.lines, line, apart);
  return lines === progress.lines ? progress : { ...progress, lines };
};

/**
 * It wasn't the person the link is for: what was said in the conversation since `from` by whoever
 * it was is taken out, their lines and what was written down from them, so none of it stands in
 * the interview as the person's own (a simulated interview, 2026-11-28).
 */
export const withoutStranger = (
  progress: InterviewProgress,
  from: Pick<InterviewProgress, "lines" | "facts">
): InterviewProgress => ({
  ...progress,
  lines: progress.lines.map((line, at) =>
    at >= from.lines.length ? removedLine(line) : line
  ),
  // His own lines can repeat their words. A changed fact can also hold
  // them, even if the fact itself dates from an earlier conversation.
  facts: progress.facts.map((fact, at) => from.facts[at] ?? erasedFact(fact)),
});

/** Where the interview goes, known with his line, before what he wrote down. */
export const steered = (
  progress: InterviewProgress,
  { phase, wants }: { phase: InterviewPhase | null; wants: InterviewWants }
): InterviewProgress => ({
  ...progress,
  wants,
  phase: phase ?? progress.phase,
});

/** Words as they are compared: small letters, one space, no full stop. */
const sameWords = (text: string): string =>
  text
    .toLowerCase()
    .replaceAll(/\s+/gu, " ")
    .replace(/[.!\s]+$/u, "")
    .trim();

/** A fact without the fields it doesn't have, as the store keeps it. */
const withoutEmpty = (fact: InterviewFact): InterviewFact => {
  const { out, pin, agreed, share, ...rest } = fact;
  return {
    ...rest,
    ...(out === true ? { out } : {}),
    ...(pin === undefined ? {} : { pin }),
    ...(agreed === true ? { agreed } : {}),
    ...(share === undefined ? {} : { share }),
  };
};

/**
 * What the notes brought after an answer: what he marked in what was just
 * said, what he wrote down, what he put right, and where the interview is now.
 * `answered` is the line his marks go on: the last thing the person said,
 * as it stands in the conversation. In the read-back, what is new is
 * pinned to the part on screen (`pin`).
 */
export const afterTurn = (
  progress: InterviewProgress,
  turn: Pick<StephenTurn, "facts" | "changes" | "phase" | "wants">,
  {
    answered,
    pin,
    kind,
  }: { answered: number; pin?: number; kind: InterviewKind }
): InterviewProgress => {
  const marks = turn.facts
    .filter(({ quote }) => quote !== "")
    .map(({ quote, tag }) => ({ quote, tag }));
  const lines = progress.lines.map((line, at) =>
    // A line they removed meanwhile takes no marks: it holds nothing.
    at === answered && marks.length > 0 && line.removed !== true
      ? {
          ...line,
          marks: [...(line.marks ?? []), ...marks].slice(
            0,
            interviewLimits.marks
          ),
        }
      : line
  );
  const changed = progress.facts.map((fact): InterviewFact => {
    const change = turn.changes.find(({ id }) => id === fact.id);
    if (change === undefined) {
      return fact;
    }
    // What is put right is read back again, also when it was agreed to before.
    const { agreed: _agreed, ...rest } = fact;
    return change.text === null
      ? { ...rest, out: true }
      : {
          ...rest,
          text: change.text,
          record: change.record ?? change.text,
          out: undefined,
        };
  });
  // The same thing is written down once.
  const have = new Set(
    changed.filter(({ out }) => out !== true).map(({ text }) => sameWords(text))
  );
  const added: InterviewFact[] = [];
  for (const fact of turn.facts) {
    const words = sameWords(fact.text);
    if (
      words !== "" &&
      !have.has(words) &&
      changed.length + added.length < interviewLimits.facts
    ) {
      have.add(words);
      // Where it goes starts from what kind of thing it is: theirs to move before they agree.
      const share = shareByDefault(fact.tag, kind);
      added.push({
        id: nextFactId([...changed, ...added]),
        tag: fact.tag,
        text: fact.text,
        record: fact.record,
        ...(pin === undefined ? {} : { pin }),
        ...(share === undefined ? {} : { share }),
      });
    }
  }
  return {
    ...progress,
    lines,
    facts: [...changed, ...added].map(withoutEmpty),
    phase: turn.phase,
    wants: turn.wants,
  };
};

/**
 * A point of his summary put right or taken out on the page: the facts it
 * stood for change as his notes would change them, and words of theirs no
 * fact held are written down as one. Where that one goes is the strict
 * side, only counted anonymously: nobody judged what kind of thing it is.
 */
export const withPointChange = (
  progress: InterviewProgress,
  { changes, added }: Pick<PointChange, "changes" | "added">,
  kind: InterviewKind
): InterviewProgress => {
  const next = afterTurn(
    progress,
    {
      facts:
        added === null
          ? []
          : [{ tag: "step", text: added, record: added, quote: "" }],
      changes,
      phase: progress.phase,
      wants: progress.wants,
    },
    { answered: -1, kind }
  );
  return {
    ...next,
    facts: next.facts.map((fact, at) => {
      if (at < progress.facts.length) {
        return fact;
      }
      const { share: _share, ...rest } = fact;
      return rest;
    }),
  };
};

/**
 * `progress` with the line `at` removed by them (GRA-1897): its words, its
 * marks and its file's name gone, its place kept, so a turn under way
 * still finds the line it answers.
 */
export const withoutLine = (
  progress: InterviewProgress,
  at: number
): InterviewProgress => ({
  ...progress,
  lines: progress.lines.map((line, each) =>
    each === at ? removedLine(line) : line
  ),
});

/**
 * A line of theirs, put right by them in the transcript: their words now,
 * keeping only what he marked that is still in them, word for word.
 */
export const withLineText = (
  progress: InterviewProgress,
  at: number,
  text: string
): InterviewProgress => ({
  ...progress,
  lines: progress.lines.map((line, each) => {
    if (each !== at || line.from !== "person" || line.removed === true) {
      return line;
    }
    const { marks, ...rest } = line;
    const kept = (marks ?? []).filter(
      ({ quote }) => spanOf(text, quote) !== null
    );
    return kept.length > 0 ? { ...rest, text, marks: kept } : { ...rest, text };
  }),
});

/** They said yes to the last part: what is left in counts from now, and is not read back again. */
export const approved = (progress: InterviewProgress): InterviewProgress => ({
  ...progress,
  confirmed: progress.confirmed + 1,
  person: "completed",
  wants: "end",
  adding: false,
  // What they took out is erased for good now, in its place, as core keeps
  // it (GRA-1897): no copy of this page holds its words any more.
  facts: progress.facts.map((fact) =>
    fact.out === true ? erasedFact(fact) : { ...fact, agreed: true as const }
  ),
});

/** Back after agreeing, to add something: only what is new will be read back. */
export const reopened = (progress: InterviewProgress): InterviewProgress =>
  progress.person === "completed"
    ? {
        ...progress,
        person: "progress",
        wants: "answer",
        confirmed: 0,
        adding: true,
        addedAt: progress.lines.length,
      }
    : progress;

/** How they found it, from 1 to 5. */
export const rated = (
  progress: InterviewProgress,
  rating: number
): InterviewProgress =>
  progress.person === "completed"
    ? { ...progress, rating: Math.min(Math.max(Math.round(rating), 1), 5) }
    : progress;

/** What they wrote with their rating, trimmed and as long as core takes; empty is none. */
export const feedbackWords = (feedback: string): string | undefined => {
  const words = feedback.trim().slice(0, interviewFeedbackLimit);
  return words === "" ? undefined : words;
};

/** The event a conversation starts with, by where it stands: the first line, back to add something, an answer never answered, or coming back. */
export const openingEvent = (progress: InterviewProgress): InterviewEvent => {
  if (progress.lines.length === 0) {
    return "start";
  }
  if (progress.adding && progress.lines.length === progress.addedAt) {
    return "add";
  }
  return progress.lines.at(-1)?.from === "person" ? "answer" : "resume";
};

/** A piece of what someone said: plain words, or words Stephen marked, with what they are. */
export interface Piece {
  /** Where it starts in the line. */
  at: number;
  text: string;
  tag: FactTag | null;
}

/** A line with what is marked in it, in pieces; a mark inside or across another is left out. */
export const markedPieces = (
  said: string,
  marks: { quote: string; tag: FactTag }[] = []
): Piece[] => {
  const spans = marks
    .flatMap(({ quote, tag }) => {
      const span = spanOf(said, quote);
      return span === null ? [] : [{ from: span[0], to: span[1], tag }];
    })
    .toSorted((a, b) => a.from - b.from || b.to - a.to);
  const pieces: Piece[] = [];
  let at = 0;
  for (const span of spans) {
    if (span.from >= at) {
      if (span.from > at) {
        pieces.push({ at, text: said.slice(at, span.from), tag: null });
      }
      pieces.push({
        at: span.from,
        text: said.slice(span.from, span.to),
        tag: span.tag,
      });
      at = span.to;
    }
  }
  if (at < said.length) {
    pieces.push({ at, text: said.slice(at), tag: null });
  }
  return pieces;
};
