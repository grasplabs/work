import type { ChatMessage, ChatPartial } from "@grasp-os/shared/chat";
import type { ChatToolCall, ChatToolEvent } from "@grasp-os/shared/chat-tools";
import type { ChatId } from "@grasp-os/shared/ids";

import type { StepStatus } from "../chat-states.ts";

/** What kind of step it is: its mark. */
export type StepKind =
  | "search"
  | "read"
  | "write"
  | "remember"
  | "connect"
  | "code"
  | "tool";

/** One step of an answer, as the line over it and its own line show it. */
export interface AnswerStep {
  id: string;
  kind: StepKind;
  /** What it did, in the past once finished; as it goes until then. */
  label: string;
  /** What it does while it works: the line over the steps says it. */
  active: string;
  /** The same in fewer words, where the line over the steps has no room for all of it. */
  now?: string;
  status: StepStatus;
  /** What ran: a code step, or a tool. */
  from: "code" | "tool";
  /** What it gave back, as core gave it to the model (step-result.ts). */
  result: string | undefined;
  /** The Soul that was asked, and the chat of its own it worked in. */
  asked?: { soul: string; chat: ChatId } | undefined;
  /** The calls a code step's code made, in order, each a step of its own. */
  calls: readonly AnswerStep[];
  connection?: string;
  action?: string | undefined;
  count?: number;
}

/** One line of an answer's work, in the order it happened. */
export type AnswerWork =
  | {
      kind: "thought";
      /** What the model thought, in Markdown, as far as it came. */
      text: string;
      /** It is still arriving. */
      streaming: boolean;
    }
  | { kind: "note"; text: string; inBody?: boolean }
  | { kind: "step"; step: AnswerStep }
  | { kind: "asked"; words: string };

type Reply = Extract<ChatMessage, { role: "assistant" }>;
type Result = Extract<ChatMessage, { role: "result" }>;

export interface AnswerParts {
  /** Replies whose words stand beside their steps, in reply order. */
  notes: Set<number>;
  /** Text outside the folded work, including any explanation a card needs. */
  body: string;
  copyText: string;
}

/**
 * Automatic pre-turn Brain recall (`recall_*`, with no model `question`) runs
 * quietly as background context and never shows as a visible tool step. Every
 * explicit search the model chooses to run stays visible.
 */
export const visibleTool = (call: ChatToolCall): boolean =>
  call.tool !== "searchBrain" ||
  !call.callId.startsWith("recall_") ||
  "question" in call.input;

/** One short line of plain words that ends with an emoji, with more under it. */
const helloPattern =
  /^(?<hello>[^\n*_`~[\]<>#|\\]{1,80}\p{Extended_Pictographic}[\u{FE0F}\p{Emoji_Modifier}]*)[ \t]*\n\s*\n(?=\S)/u;

/**
 * A Soul's hello apart from what it says next, as a colleague sends the two:
 * "Hi, I'm Pip 👋", then the rest. All of it is the rest where an answer opens
 * otherwise, or isn't said by a Soul.
 */
export const helloApart = (
  text: string,
  bySoul: boolean
): { hello?: string; rest: string } => {
  const match = bySoul ? helloPattern.exec(text) : null;
  const hello = match?.groups?.hello;
  // A list's first line that ends with an emoji is no hello.
  return match === null || hello === undefined || /^\s*[-+\d]/u.test(hello)
    ? { rest: text }
    : { hello, rest: text.slice(match[0].length) };
};

/** Classify the same transcript on every update and reload. A note remains
 * the answer until a later reply actually contributes words. */
export const answerParts = (
  replies: readonly (Reply | ChatPartial)[],
  live: boolean,
  calls: readonly Pick<ChatToolEvent, "callId" | "outcome">[],
  results: ReadonlyMap<string, Result>
): AnswerParts => {
  const pending = new Set(
    calls
      .filter((call) => call.outcome === "pending")
      .map((call) => call.callId)
  );
  const last = replies.findLastIndex((reply) => reply.text.trim() !== "");
  const notes = new Set<number>();
  const body: string[] = [];
  for (const [at, reply] of replies.entries()) {
    if (reply.text.trim() === "") {
      continue;
    }
    const steps = [...reply.tools, ...reply.code];
    const card =
      ("role" in reply &&
        (reply.planned ??
          reply.appPlan ??
          reply.secretRequest ??
          reply.asked) !== undefined) ||
      steps.some(({ callId }) => {
        const result = results.get(callId);
        return (
          pending.has(callId) ||
          result?.connectorProposal !== undefined ||
          result?.routine !== undefined ||
          result?.note !== undefined ||
          result?.rename !== undefined ||
          result?.reply !== undefined ||
          result?.thinking !== undefined
        );
      });
    const otherCall =
      reply.taskCall === true ||
      ("role" in reply && (reply.documents?.length ?? 0) > 0);
    const narrates =
      reply.code.length > 0 ||
      reply.tools.some(
        (call) => call.tool !== "remember" && visibleTool(call)
      ) ||
      otherCall;
    if (!card && narrates && (live || at < last)) {
      notes.add(at);
    } else {
      body.push(reply.text);
    }
  }
  const joined = body.join("\n\n");
  return {
    notes,
    body: joined,
    copyText: joined.trim(),
  };
};

/**
 * The same for a Soul, which talks: each reply's words are one thing it says,
 * in a bubble of its own that stays (`spoken`), the last the answer. Nothing it
 * said turns into something else as it goes to work, nor goes as it ends.
 */
export const spokenParts = (
  replies: readonly (Reply | ChatPartial)[]
): AnswerParts & { spoken: string[] } => {
  const spoken = replies
    .map(({ text }) => text)
    .filter((text) => text.trim() !== "");
  // Copied whole: what can be done with it stands once, beside the last.
  const copyText = spoken.map((words) => words.trim()).join("\n\n");
  const body = spoken.pop() ?? "";
  return { notes: new Set(), body, copyText, spoken };
};

/** Format the vendor identifier alone. Reject payloads passed as names. */
export const actionName = (action: unknown): string | undefined => {
  if (typeof action !== "string") {
    return undefined;
  }
  const clean = action.replaceAll(
    /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu,
    ""
  );
  if (clean.length > 200 || !/^[\p{L}\p{N}_.:/ -]+$/u.test(clean)) {
    return undefined;
  }
  const words = clean
    .replaceAll(/(?<=\p{Ll})(?=\p{Lu})/gu, " ")
    .split(/[_.:/ -]+/u)
    .filter(Boolean);
  return (
    words
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
      .join(" ") || undefined
  );
};

const statusRank: Record<StepStatus, number> = {
  done: 0,
  retried: 1,
  stopped: 2,
  failed: 3,
  refused: 4,
  writing: 5,
  running: 6,
  waiting: 7,
};

const isWorking = (status: StepStatus): boolean =>
  status === "writing" || status === "running";

/** Aggregate only the displayed action and its outcome. */
const countAction = (group: AnswerStep, call: AnswerStep): void => {
  group.count = (group.count ?? 0) + 1;
  if (statusRank[call.status] > statusRank[group.status]) {
    group.status = call.status;
  }
  const label = call.action ?? call.label;
  const same = group.calls.find(
    (each) => each.label === label && each.status === call.status
  );
  if (same) {
    same.count = (same.count ?? 1) + 1;
  } else {
    group.calls = [...group.calls, { ...call, label, active: label, count: 1 }];
  }
};

/** A connector occupies its first call's position until the next note.
 * Keep calls with distinct outcomes separate so a refusal stays legible. */
export const groupActivity = (work: readonly AnswerWork[]): AnswerWork[] => {
  const groups = new Map<string, AnswerStep>();
  const lines: AnswerWork[] = [];
  for (const item of work) {
    if (item.kind === "note" || item.kind === "asked") {
      groups.clear();
      // Promoting a note to the final answer on stop must not merge the
      // two stretches of work on either side of it.
      if (item.kind === "note" && item.inBody === true) {
        continue;
      }
    }
    if (
      item.kind !== "step" ||
      item.step.from !== "code" ||
      !item.step.calls.some((call) => call.connection !== undefined)
    ) {
      lines.push(item);
      continue;
    }
    const { step } = item;
    const other = step.calls.filter((call) => call.connection === undefined);
    const hasActiveConnection = step.calls.some(
      (call) => call.connection !== undefined && isWorking(call.status)
    );
    if (
      other.length > 0 ||
      step.status === "failed" ||
      step.status === "retried" ||
      (isWorking(step.status) && !hasActiveConnection)
    ) {
      lines.push({ kind: "step", step: { ...step, calls: other } });
    }
    for (const call of step.calls) {
      const { connection } = call;
      if (connection === undefined) {
        continue;
      }
      let group = groups.get(connection);
      if (!group) {
        group = {
          ...call,
          id: `group-${call.id}`,
          status: "done",
          count: 0,
          calls: [],
        };
        groups.set(connection, group);
        lines.push({ kind: "step", step: group });
      }
      countAction(group, call);
    }
  }
  return lines;
};
