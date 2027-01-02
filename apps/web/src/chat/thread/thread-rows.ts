import type {
  ChatMessage,
  ChatPartial,
  ChatQueued,
} from "@grasp-os/shared/chat";
import type { ShownMention } from "@grasp-os/shared/chat-mentions";
import type { ChatPlanned, ChatSoul } from "@grasp-os/shared/chat-plans";
import type { ChatCode } from "@grasp-os/shared/chat-tools";
import type { ReactNode } from "react";

import type { ThreadAppPlan } from "../cards/app-plan-card.tsx";
import { plannedOf } from "../cards/app-plan.ts";
import { soulOf } from "../cards/soul-card.tsx";
import { bubbleText } from "../chat-files.tsx";
import type { CardFile } from "../chat-files.tsx";
import { askedOf } from "../composer/asked-questions-data.ts";
import { shownMentionsOf } from "../composer/mentions.tsx";
import type {
  PendingQuestion,
  UnsentQuestion,
} from "../composer/pending-question.ts";
import { quoteOf } from "../composer/quote.ts";
import { visibleTool } from "./answer-parts.ts";
import type { RailQuestion } from "./question-rail.tsx";
import type { Turn } from "./turns.ts";
import { signOf } from "./work-state.ts";
import type { WorkState } from "./work-state.ts";

// The thread's rows, worked out from the chat's messages and what is on its
// way: which row stands where, and under which ID, so nothing is drawn twice
// or moves as core's copy comes.

export type Result = Extract<ChatMessage, { role: "result" }>;

export type Answer = Extract<ChatMessage, { role: "assistant" }> & {
  /** The plan it proposed, while the apps it needs are looked up: no card yet. */
  proposing?: ChatPlanned;
  /** The Soul it proposed, until the tool took it: no card yet. */
  proposingSoul?: ChatSoul;
};

type Asked = Extract<ChatMessage, { role: "user" }>;

/** A question a stop withdrew before it was asked. */
type Unanswered = Extract<ChatMessage, { role: "unanswered" }>;

/** One answer of Grasp's in the thread: what it stood on while it worked. */
export interface AnswerTurn {
  kind: "answer";
  id: string;
  /** Its stored replies, oldest first. */
  replies: Answer[];
  /** What their steps gave back, and no other answer's: a later one may use a call's ID again. */
  results: Result[];
  /** The reply being written, once it shows something. */
  partial: ChatPartial | null;
  /** Grasp works on this answer now. */
  live: boolean;
  /**
   * It answers a question asked again (`asksAgain`), which has no row of
   * its own: it is where the thread goes, as a question's row is.
   */
  again?: true;
  /** It has a reply further up written again: that one's card stands here now, and nowhere else. */
  rewrites?: true;
  /**
   * What waits for the person (`ChatThread`'s `forYou`), when this answer
   * is the thread's last: in the answer, a block of it like its words, at
   * the answer's own rhythm, not a row's room and its unseen actions away.
   */
  forYou?: ReactNode;
}

/** One row of the thread. */
export type Row =
  | {
      kind: "question";
      id: string;
      message: Asked;
      asked: Answer["asked"];
      /** Asked after the step whose change waits: answered once it is decided. */
      waits?: boolean;
      /** The emoji the Soul it was said to put on it. */
      reaction?: string;
    }
  | {
      kind: "pending";
      id: string;
      question: PendingQuestion;
      /** The questions it answers, so it reads as core's copy of it will. */
      asked: Answer["asked"];
      /** Core didn't take it: why, and what the person can do. */
      unsent?: Unsent;
    }
  | AnswerTurn
  | {
      /**
       * The questions a stop withdrew before they were asked,
       * oldest first: part of that stop, so one block under it, never
       * taken for a question of a turn.
       */
      kind: "unanswered";
      id: string;
      messages: Unanswered[];
    }
  | { kind: "after"; id: string; children: ReactNode }
  | {
      kind: "queued";
      id: string;
      message: {
        text: string;
        mentions?: readonly ShownMention[];
        files?: readonly CardFile[];
      };
      /** Only on the newest: has Grasp take them all now. */
      onSendNow: (() => void) | undefined;
      /** A change waits for the person: it is answered once they decide. */
      waits: boolean;
    };

/**
 * A question's row ID: the key the page sent it with, where it has one,
 * so the question drawn as it was sent (`pendingRowId`) and core's copy
 * are one row, never drawn twice nor moved. A key a question before it
 * took already (`used`: core forgets a key after a day, and the page may
 * send it again) gives way to its ID, so no two rows share one.
 */
const questionRowId = (
  key: string | undefined,
  id: number,
  used: Set<string>
): string => {
  if (key === undefined || used.has(key)) {
    return `q${id}`;
  }
  used.add(key);
  return `q:${key}`;
};

/** The row ID of the question on its way: the one core's copy takes. */
const pendingRowId = (question: PendingQuestion): string => `q:${question.key}`;

/**
 * The row ID of a question queued behind the answer: its key's, as
 * `pendingRowId`, so core's copy takes the place of the one on its way.
 */
const queuedRowId = (key: string): string => `queued:${key}`;

/**
 * The row ID of a question core has no copy of yet: its own, or the queue's
 * where it was sent while Grasp answered. The same whether it is on its way
 * or not sent, so its row stays put as it fails.
 */
const ownRowId = (question: PendingQuestion): string =>
  question.queues ? queuedRowId(question.key) : pendingRowId(question);

/** The row ID of the question on its way as it goes into the thread; none for one that stands there already. */
export const flyingRowId = (
  question: PendingQuestion | undefined
): string | undefined =>
  question === undefined || question.again === true
    ? undefined
    : ownRowId(question);

/**
 * An answer's row ID: after the question it answers, and how many answers
 * came before it there; never its first reply's, so the row Grasp works in
 * stays the same row once that reply is kept.
 */
const answerRowId = (question: string, answers: number): string =>
  `${question}a${answers + 1}`;

/**
 * How many answer rows follow the last question in `rows`, and that
 * question's row ID ("" before any question).
 */
const lastAsked = (rows: readonly Row[]): { id: string; answers: number } => {
  const at = rows.findLastIndex(({ kind }) => kind === "question");
  return {
    id: rows[at]?.id ?? "",
    answers: rows.slice(at + 1).filter(({ kind }) => kind === "answer").length,
  };
};

/**
 * Whether `message` asks again what was asked last, after it was stopped
 * or failed (Try again, Ask again, or the same words sent again): the
 * question it repeats is the last one, nothing after it was answered to
 * the end, and it carries nothing of its own to show (files, a Build it).
 * Until core marks a retry itself, the words say it. The one rule for a
 * question core has and one on its way (`withLast`), so a retry never
 * shows a second bubble, not even for a moment.
 */
const asksAgain = (
  rows: readonly Row[],
  message: Pick<Asked, "text" | "built"> & { files?: readonly unknown[] }
): boolean => {
  const at = rows.findLastIndex(({ kind }) => kind === "question");
  const asked = rows[at];
  return (
    asked?.kind === "question" &&
    asked.message.text === message.text &&
    (message.files ?? []).length === 0 &&
    message.built === undefined &&
    rows
      .slice(at + 1)
      .every(
        (row) =>
          row.kind === "answer" &&
          ["cancelled", "failed"].includes(row.replies.at(-1)?.end ?? "")
      )
  );
};

/**
 * An answer's row: live for the one Grasp works on now, and marked when
 * it answers a question asked again.
 */
const answerRow = (
  id: string,
  replies: Answer[],
  partial: ChatPartial | null,
  again: boolean,
  live = false
): AnswerTurn => ({
  kind: "answer",
  id,
  replies,
  results: [],
  partial,
  live,
  ...(again ? { again: true as const } : {}),
});

/**
 * `message` as the thread draws it: without the questions (`askedOf`), the
 * plan (`plannedOf`) or the Soul (`soulOf`) the tool didn't take, which asked
 * and proposed nothing. Any other is the message itself, which the rows
 * find again by it.
 */
const withoutRefused = (
  message: Answer,
  messages: readonly ChatMessage[]
): Answer => {
  const asked = askedOf(message, messages);
  const planned = plannedOf(message, messages);
  const soul = soulOf(message, messages);
  if (
    asked === message.asked &&
    planned === message.planned &&
    soul === message.soul
  ) {
    return message;
  }
  const { asked: _asked, planned: plan, soul: proposed, ...reply } = message;
  const hasNoResult = (callId: string): boolean =>
    !messages.some(
      (result) =>
        result.role === "result" &&
        result.id > message.id &&
        result.callId === callId
    );
  const looksUp =
    planned === undefined && plan !== undefined && hasNoResult(plan.callId);
  const proposes =
    soul === undefined &&
    proposed !== undefined &&
    hasNoResult(proposed.callId);
  return {
    ...reply,
    ...(looksUp ? { proposing: plan } : {}),
    ...(proposes ? { proposingSoul: proposed } : {}),
    ...(asked === undefined ? {} : { asked }),
    ...(planned === undefined ? {} : { planned }),
    ...(soul === undefined ? {} : { soul }),
  };
};

/**
 * Takes the questions a stop withdrew off the end of `rows`, where they
 * end it, to put back once a reply is in: they stay under the stop's
 * answer, whichever entry pi kept first.
 */
const withdrawnOff = (rows: Row[]): Row[] =>
  rows.at(-1)?.kind === "unanswered" ? rows.splice(-1) : [];

/** `rows` with `message`, a question a stop withdrew: in the block that ends them, else a block of its own. */
const addWithdrawn = (rows: Row[], message: Unanswered): void => {
  const last = rows.at(-1);
  if (last?.kind === "unanswered") {
    last.messages.push(message);
  } else {
    rows.push({
      kind: "unanswered",
      id: `u${message.id}`,
      messages: [message],
    });
  }
};

/**
 * `rows` with `reply`: joined to the answer that ends them, else an answer
 * of its own (`again`: to a question asked again); over the questions a
 * stop withdrew that end them (`withdrawnOff`). Returns that answer.
 */
const addReply = (rows: Row[], reply: Answer, again: boolean): AnswerTurn => {
  const withdrawn = withdrawnOff(rows);
  let answer = rows.at(-1);
  if (!again && answer?.kind === "answer") {
    answer.replies.push(reply);
  } else {
    const question = lastAsked(rows);
    answer = answerRow(
      answerRowId(question.id, question.answers),
      [reply],
      null,
      again
    );
    rows.push(answer);
  }
  rows.push(...withdrawn);
  return answer;
};

/** Puts the emoji a Soul gave (`reacted`), if it did, on the question it answers: the last one given stands. */
const putReaction = (rows: readonly Row[], { reacted }: Result): void => {
  const asked = rows.findLast((row) => row.kind === "question");
  if (reacted !== undefined && asked !== undefined) {
    asked.reaction = reacted;
  }
};

/** The person's own words in a question: without what they quote, and its files. */
const wordsAsked = ({
  text,
  files,
}: {
  text: string;
  files?: readonly CardFile[] | undefined;
}): string => bubbleText(quoteOf(text).words, files);

/**
 * The thread's rows: each question, then its replies as one answer. A
 * question asked again after it was stopped or failed is drawn once, as the
 * references draw a retry: its new answer follows the one that stopped,
 * under it. The questions a stop withdrew, one block under the stop's
 * answer. With whether the last question was asked again (`again`) and has
 * no reply yet.
 */
export const rowsOf = (
  messages: readonly ChatMessage[]
): { rows: readonly Row[]; again: boolean } => {
  const rows: Row[] = [];
  // Asked again: its answer starts a row of its own, never joined to the
  // answer that stopped.
  let again = false;
  // The answer whose steps' results come now: none from a question on until
  // its first reply, so no result joins the answer before it.
  let answering: AnswerTurn | undefined;
  const keys = new Set<string>();
  // A reply changed since stands under the answer that changed it, once.
  const replied = new Map(
    messages.flatMap((message) =>
      message.role === "result" && typeof message.reply?.draftId === "string"
        ? [[message.reply.draftId, message.id] as const]
        : []
    )
  );
  const moved = new Set<number>();
  for (const message of messages) {
    if (message.role === "user") {
      answering = undefined;
    }
    if (message.role === "result") {
      putReaction(rows, message);
      const { reply, ...result } = message;
      const at = replied.get(reply?.draftId ?? "") ?? message.id;
      answering?.results.push(at === message.id ? message : result);
      if (at !== message.id) {
        moved.add(at);
      } else if (answering !== undefined && moved.has(at)) {
        answering.rewrites = true;
      }
    } else if (message.role === "unanswered") {
      addWithdrawn(rows, message);
    } else if (message.role === "user" && asksAgain(rows, message)) {
      again = true;
    } else if (message.role === "user") {
      again = false;
      const before = rows.at(-1);
      rows.push({
        kind: "question",
        id: questionRowId(message.key, message.id, keys),
        message,
        asked:
          before?.kind === "answer" ? before.replies.at(-1)?.asked : undefined,
      });
    } else if (message.role === "assistant") {
      answering = addReply(rows, withoutRefused(message, messages), again);
      again = false;
    }
  }
  return { rows, again };
};

/**
 * The draft of the last reply a Soul wrote here, while something the person
 * asked isn't answered yet: only that one can be changed from the chat, and
 * until then nobody knows whether it will be.
 */
export const askedOver = (
  messages: readonly ChatMessage[],
  running: boolean,
  pending: PendingQuestion | undefined,
  queued: readonly ChatQueued[]
): string | undefined =>
  running || pending !== undefined || queued.length > 0
    ? messages
        .flatMap((message) =>
          message.role === "result" ? [message.reply?.draftId] : []
        )
        .findLast((draftId) => typeof draftId === "string")
    : undefined;

/**
 * `said`, the thread's rows, while Grasp works on the last question: its
 * answer goes on, or begins, the reply being written (`partial`) joined to
 * it. Every other row is the very one it was.
 */
export const withLive = (
  { rows: said, again }: ReturnType<typeof rowsOf>,
  partial: ChatPartial | null
): Row[] => {
  const rows = [...said];
  const withdrawn = withdrawnOff(rows);
  const last = rows.at(-1);
  if (!again && last?.kind === "answer") {
    rows.splice(-1, 1, { ...last, partial, live: true });
  } else {
    const asked = lastAsked(rows);
    rows.push(
      answerRow(answerRowId(asked.id, asked.answers), [], partial, again, true)
    );
  }
  rows.push(...withdrawn);
  return rows;
};

/**
 * Where Grasp stands on the last question: the answer being written,
 * once it shows its first thoughts, words or code; and what it does on it
 * while it works.
 */
export const progressOf = (
  turns: readonly Turn[],
  partial: ChatPartial | null,
  running: boolean
): {
  shown: ChatPartial | null;
  doing: WorkState | undefined;
  /** The code step being written or run: the newest answer's last. */
  step: ChatCode | undefined;
} => {
  const shown =
    partial !== null &&
    (partial.text.trim() !== "" ||
      partial.code.length > 0 ||
      partial.tools.length > 0 ||
      partial.documents !== undefined ||
      partial.reasoning.trim() !== "")
      ? partial
      : null;
  const current = running ? turns.at(-1) : undefined;
  const replies = current?.replies ?? [];
  const ran = new Set(current?.results.map(({ callId }) => callId));
  return {
    shown,
    doing: running
      ? signOf({ partial: shown, replies, ran: (id) => ran.has(id) })
      : undefined,
    step: (shown ?? replies.at(-1))?.code.at(-1),
  };
};

/**
 * The last answer, whether it answers the last question, and whether it
 * failed doing so: "Ask again" asks that question, only under the answer
 * to it, never under an earlier one when a later question stopped
 * unanswered; Continue goes under it once it failed.
 */
export const lastAnswerOf = (
  messages: readonly ChatMessage[]
): {
  lastAnswer: Answer | undefined;
  answersLast: boolean;
  lastFailed: boolean;
} => {
  const lastAnswer = messages.findLast(
    (message): message is Answer => message.role === "assistant"
  );
  const answersLast =
    lastAnswer !== undefined &&
    messages.findLastIndex(({ role }) => role === "user") <
      messages.indexOf(lastAnswer);
  return {
    lastAnswer,
    answersLast,
    lastFailed: answersLast && lastAnswer.end === "failed",
  };
};

/** The chat's questions, each with its answer, as the rail beside the chat goes between them. */
export const questionsOf = (rows: readonly Row[]): RailQuestion[] => {
  const questions: (RailQuestion & { rows: string[] })[] = [];
  for (const row of rows) {
    if (row.kind === "question") {
      const { text, files } = row.message;
      questions.push({
        id: row.id,
        rows: [row.id],
        words: wordsAsked({ text, files }).trim() || text.trim(),
        answer: "",
      });
    } else if (row.kind === "answer") {
      const question = questions.at(-1);
      if (question !== undefined) {
        question.rows.push(row.id);
        question.answer ||= row.replies
          .map(({ text }) => text.trim())
          .filter((text) => text !== "")
          .join("\n\n");
      }
    }
  }
  return questions;
};

/**
 * Whether Grasp's live answer goes with the messages above: always, but
 * while the question on its way is the one it answers.
 */
export const answersAbove = (
  running: boolean,
  pending: PendingQuestion | undefined
): boolean => running && (pending === undefined || pending.queues);

/**
 * Whether all an answer that is over gave is an emoji on the question, which
 * shows there: no words, no step its person sees (`visibleTool`), and nothing
 * else that came of a call.
 */
const onlyReacted = ({ live, replies, results }: AnswerTurn): boolean => {
  const steps = new Set(
    replies.flatMap(({ tools }) => tools.map(({ callId }) => callId))
  );
  return (
    !live &&
    results.some(({ reacted }) => reacted !== undefined) &&
    results.every(
      ({ callId, failed, reacted }) =>
        reacted !== undefined || failed || steps.has(callId)
    ) &&
    replies.every(
      ({ text, code, tools, end }) =>
        text.trim() === "" &&
        code.length === 0 &&
        !tools.some(visibleTool) &&
        end === "done"
    )
  );
};

/** `items` without the answers that are only an emoji on their question: nothing is left to draw of them. */
export const withoutReacted = (items: readonly Row[]): Row[] =>
  items.filter((row) => row.kind !== "answer" || !onlyReacted(row));

/**
 * `items` with what waits for the person in the last answer, where the
 * thread's last messages are one; else a row of its own after them.
 */
export const withForYou = (items: Row[], forYou: ReactNode): Row[] => {
  if (forYou === undefined || forYou === null) {
    return items;
  }
  const at = items.findLastIndex(({ kind }) => kind !== "after");
  const last = items[at];
  return last?.kind === "answer"
    ? items.with(at, { ...last, forYou })
    : [...items, { kind: "after", id: "for-you", children: forYou }];
};

/**
 * `rows`, the questions after the last answer marked as answered once the
 * person decides on the change that waits (`waits`), once nothing runs:
 * the run waits on that decision, and answers them after it.
 */
export const waitsOnDecision = (
  rows: readonly Row[],
  waits: boolean,
  running: boolean
): readonly Row[] => {
  if (!waits || running) {
    return rows;
  }
  const answered = rows.findLastIndex(({ kind }) => kind === "answer");
  return rows.map((row, at) =>
    row.kind === "question" && at > answered ? { ...row, waits: true } : row
  );
};

/**
 * The questions `queued` behind the answer, oldest first, as rows: Send
 * now on the newest while Grasp works (`running`), none while a change
 * waits for the person (`waits`), which each then says it waits on.
 */
export const queuedRowsOf = (
  queued: readonly ChatQueued[],
  {
    running,
    waits,
    onSendNow,
  }: { running: boolean; waits: boolean; onSendNow: (() => void) | undefined }
): Row[] =>
  queued.map((message, index) => ({
    kind: "queued",
    id: queuedRowId(message.key ?? message.id),
    message,
    onSendNow:
      running && !waits && index === queued.length - 1 ? onSendNow : undefined,
    waits,
  }));

/** The row of the answer to the last question; none while that has none yet. */
export const answeringRow = (rows: readonly Row[]): string | undefined => {
  const last = rows.findLast(
    (row) =>
      row.kind === "answer" ||
      row.kind === "question" ||
      (row.kind === "pending" && row.unsent === undefined)
  );
  return last?.kind === "answer" ? last.id : undefined;
};

/** The last answer among `rows`. */
export const lastAnswerIn = (rows: readonly Row[]): AnswerTurn | undefined =>
  rows.findLast((row) => row.kind === "answer");

/** What the thread shows after its messages, as a row, if anything. */
export const afterRow = (children: ReactNode): Row | undefined =>
  children === undefined || children === null
    ? undefined
    : { kind: "after", id: "after", children };

/** The question on its way as the person's bubble shows it. */
export const pendingMessage = ({
  text,
  files,
  at,
  mentions,
}: PendingQuestion) => ({
  mentions: shownMentionsOf(mentions),
  text,
  at,
  files: files.map(({ id, file }) => ({
    id,
    name: file.name,
    bytes: file.size,
    file,
  })),
});

/**
 * The thread's rows after its messages: the question on its way, as the
 * last question, and the answer Grasp works on (`live`, from `partial`)
 * after it, never under the answer before while core's copy of the
 * question is on its way; then what is queued behind the answer, and the
 * question on its way among them when it was sent while Grasp answered;
 * then what the thread shows after (`after`). With nothing on its way
 * nor queued, the questions a stop withdrew as the thread ends come last,
 * under what it shows after: the line that says why the turn stopped.
 * Anything queued since (a turn gone on) comes after them.
 */
export const withLast = (
  rows: readonly Row[],
  pending: PendingQuestion | undefined,
  live: { running: boolean; partial: ChatPartial | null },
  queuedRows: Row[],
  after: Row | undefined
): Row[] => {
  const ending = after === undefined ? [] : [after];
  if (pending === undefined) {
    const withdrawn =
      queuedRows.length === 0 && rows.at(-1)?.kind === "unanswered"
        ? rows.slice(-1)
        : [];
    return [
      ...rows.slice(0, rows.length - withdrawn.length),
      ...queuedRows,
      ...ending,
      ...withdrawn,
    ];
  }
  if (pending.queues) {
    // On its way, it may yet be a question of its own, which declines
    // what waits: nothing said of a change.
    const waiting: Row = {
      kind: "queued",
      id: queuedRowId(pending.key),
      message: pendingMessage(pending),
      onSendNow: undefined,
      waits: false,
    };
    return [...rows, ...queuedRows, waiting, ...ending];
  }
  // Asked again after it stopped: no second bubble, its answer under the
  // one that stopped (`asksAgain`). Else under the question core's copy
  // of it takes the place of, as one row.
  const again = asksAgain(rows, pending);
  const before = rows.at(-1);
  const asked: Row[] = again
    ? []
    : [
        {
          kind: "pending",
          id: pendingRowId(pending),
          question: pending,
          asked:
            before?.kind === "answer"
              ? before.replies.at(-1)?.asked
              : undefined,
        },
      ];
  const last = lastAsked(rows);
  const answerId = again
    ? answerRowId(last.id, last.answers)
    : answerRowId(pendingRowId(pending), 0);
  // The first question opens the chat before its watch can say it is running.
  const answering: Row[] =
    live.running || again || rows.length === 0
      ? [answerRow(answerId, [], live.partial, again, true)]
      : [];
  return [...rows, ...asked, ...answering, ...queuedRows, ...ending];
};

/** What a question core didn't take says and can do, in its row. */
export interface Unsent {
  why: string;
  /** Why it can't be sent again just now: another is on its way. */
  busy: string | undefined;
  /** Only where sending it again may help. */
  onRetry: (() => void) | undefined;
  onEdit: () => void;
}

/** The questions core didn't take, and sending one again or taking it back into the box. */
export interface NotTaken {
  questions: readonly UnsentQuestion[];
  /** How many of them stand before the question on its way, one of them sent again. */
  before: number;
  busy: string | undefined;
  onRetry: ((question: UnsentQuestion) => void) | undefined;
  onEdit: (question: UnsentQuestion) => void;
}

/**
 * `rows` with the questions core didn't take, each in the row it was sent
 * in: last of what was asked, the questions a stop withdrew included, before
 * what the thread shows after its messages. One of them sent again
 * (`pending`) goes from its own place, those before it still before it.
 */
export const withUnsent = (
  rows: Row[],
  notSent: NotTaken | undefined,
  pending: PendingQuestion | undefined
): Row[] => {
  if (notSent === undefined) {
    return rows;
  }
  const { questions, before, busy, onRetry, onEdit } = notSent;
  const unsent = questions.map((question): Row => ({
    kind: "pending",
    id: ownRowId(question),
    question,
    asked: undefined,
    unsent: {
      why: question.state.why,
      busy,
      onRetry:
        question.state.mayPass && onRetry !== undefined
          ? () => {
              onRetry(question);
            }
          : undefined,
      onEdit: () => {
        onEdit(question);
      },
    },
  }));
  const own = pending === undefined ? undefined : ownRowId(pending);
  const end = rows.findLastIndex(({ kind }) => kind !== "after") + 1;
  const found = rows.findIndex(({ id }) => id === own);
  const at = found === -1 ? end : found;
  return [
    ...rows.slice(0, at),
    ...unsent.slice(0, before),
    ...rows.slice(at, end),
    ...unsent.slice(before),
    ...rows.slice(end),
  ];
};

/** When what a row says was said; none for one that says nothing of its own. */
const saidAt = (row: Row): string | undefined => {
  if (row.kind === "question") {
    return row.message.at;
  }
  if (row.kind === "pending") {
    return row.question.at;
  }
  return row.kind === "answer" ? row.replies[0]?.at : undefined;
};

/** Whether `turn` proposed the App's plan that stands, the one whose card acts. */
const holdsPlan = (
  { replies }: AnswerTurn,
  plan: ThreadAppPlan | undefined
): boolean => {
  const standing = plan?.standing?.callId;
  return (
    standing !== undefined &&
    replies.some(({ appPlan }) => appPlan?.callId === standing)
  );
};

/**
 * Whether `turn` is drawn as any answer at rest: neither written now, nor the
 * last one (`isLast`), nor the one whose plan stands.
 */
export const isAsAtRest = (
  turn: AnswerTurn,
  isLast: boolean,
  plan: ThreadAppPlan | undefined
): boolean => !turn.live && !isLast && !holdsPlan(turn, plan);

/**
 * When each row was said, and what came before it, where the thread `talks`:
 * the same words for as long as the messages are, so a row that starts a
 * group (TalkTime) is not drawn again for a word of an answer. A greeting
 * over them has the time of the `first` instead.
 */
export const talkTimes = (
  rows: readonly Row[],
  talks: boolean,
  greets: boolean
) => {
  const times: { at: string | undefined; before: string | undefined }[] = [];
  const said = talks ? rows.map(saidAt) : [];
  let before = greets ? said[0] : undefined;
  for (const at of said) {
    times.push({ at, before });
    before = at ?? before;
  }
  return { first: said[0], rows: times };
};
