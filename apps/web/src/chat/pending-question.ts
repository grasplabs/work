import type { ChatMake, ChatMessage, ChatQueued } from "@grasp-os/shared/chat";
import { useSyncExternalStore } from "react";

import { draftFor, keepDraft } from "./drafts.ts";
import type { Draft } from "./drafts.ts";
import type { BoxMention } from "./mentions.tsx";
import { quoteOf } from "./quote.ts";

// The question on its way to core, shown in the thread the moment it is
// sent (as T3 Code and the AI SDK's `sendMessage` add the person's message
// before the request goes): the box empties at once, and the thread draws
// the question as its own until core's copy comes. A question from the box
// that core doesn't take stays in the thread, marked as not sent, with why:
// the box never fills again on its own. The person sends it again from
// there, or takes it back into the box to change it. Kept for the page, by
// chat (a new one the page named, chat-starts.ts), so the chat's page shows
// the question Chat's start sent as it opened that page. A page that goes
// leaves the words not sent in the chat's draft (drafts.ts), which the box
// holds after a reload.

/** A file the question carries, as the box held it. */
export interface PendingFile {
  id: string;
  file: File;
  /** Position in the draft's words, without counting file tokens. */
  offset?: number;
  /** A space added to separate the draft's words, removed when restoring this chip. */
  spaceAfter?: true;
}

/** Where a question on its way stands. */
export type PendingState = "sending" | "sent";

/** A question on its way, or taken by core. */
export interface PendingQuestion {
  text: string;
  /** The draft without the inline references, for taking back a failed send. */
  draftText?: string;
  mentions: readonly BoxMention[];
  files: readonly PendingFile[];
  /** When it was sent, as this browser's clock says. */
  at: string;
  /**
   * Sent while the agent answered: core queues it behind that answer
   * (`ChatUpdate.queued`), so it is drawn as queued, not answered yet.
   */
  queues: boolean;
  /** The key it went with (`ChatQuestion.key`): the same question again goes with it. */
  key: string;
  /**
   * All it was asked with, in the chat it went to (use-ask.ts
   * `askedWith`): sent again as it was, it goes with the same key.
   */
  asked: string;
  /** What the chat it starts makes, if anything. */
  make?: ChatMake;
  /** The box that sent it: any other waits for it (use-ask.ts). */
  owner: string;
  /** Sent again from the thread, where its bubble stands already: it doesn't fly there from the box. */
  again?: true;
  state: PendingState;
}

/** A question core didn't take, and why. */
export interface UnsentQuestion extends PendingQuestion {
  why: string;
  /** Whether sending it again as it is may help. */
  mayPass: boolean;
  /** Whose draft its words go to if the page goes. */
  userId: string;
}

const pending = new Map<string, PendingQuestion>();

const noneUnsent: readonly UnsentQuestion[] = [];

/** The questions core didn't take, by chat, oldest first. */
const unsent = new Map<string, readonly UnsentQuestion[]>();

const listeners = new Set<() => void>();

const told = (): void => {
  for (const listener of listeners) {
    listener();
  }
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Sets, or with none clears, the question kept at `key`. */
export const setPending = (
  key: string,
  question: PendingQuestion | undefined
): void => {
  if (question === undefined) {
    pending.delete(key);
  } else {
    pending.set(key, question);
  }
  told();
};

/** Clears `question` from `key`, unless another took its place since. */
export const clearPending = (key: string, question: PendingQuestion): void => {
  if (pending.get(key) === question) {
    setPending(key, undefined);
  }
};

/** The question kept at `key`, as it stands now. */
export const pendingAt = (key: string): PendingQuestion | undefined =>
  pending.get(key);

/** The question on its way into chat `chatId`; none without a chat. */
export const usePending = (
  chatId: string | undefined
): PendingQuestion | undefined =>
  useSyncExternalStore(subscribe, () =>
    chatId === undefined ? undefined : pending.get(chatId)
  );

/**
 * What parts the words of a question taken back from those typed since: a
 * blank line, or nothing where it was only pictures over the box.
 */
export const gapAfter = ({ draftText, text, files }: PendingQuestion): string =>
  quoteOf(draftText ?? text).words.trim() === "" &&
  files.every(({ offset }) => offset === undefined)
    ? ""
    : "\n\n";

/** The words of `question` back over those of `now`, with what they mention. */
export const wordsBack = (question: PendingQuestion, now: Draft): Draft => {
  const words = question.draftText ?? question.text;
  return {
    text: now.text === "" ? words : `${words}${gapAfter(question)}${now.text}`,
    mentions: [
      ...question.mentions,
      ...now.mentions.filter(
        (each) =>
          !question.mentions.some(
            ({ kind, id }) => kind === each.kind && id === each.id
          )
      ),
    ],
  };
};

/**
 * The page goes for good, and what wasn't sent with it: the words wait in
 * their chat's draft. Its files can't: nothing is stored of them.
 */
const leaving = (event: PageTransitionEvent): void => {
  if (event.persisted) {
    return;
  }
  for (const [chatId, questions] of unsent) {
    for (const question of questions.toReversed()) {
      const { userId } = question;
      // The slot names a draft only before there is a chat.
      keepDraft(
        userId,
        chatId,
        "chat",
        wordsBack({ ...question, files: [] }, draftFor(userId, chatId, "chat"))
      );
    }
  }
};

/** Keeps `questions` as those not sent in chat `chatId`. */
const setNotSent = (
  chatId: string,
  questions: readonly UnsentQuestion[]
): void => {
  if (questions.length === 0) {
    unsent.delete(chatId);
  } else {
    unsent.set(chatId, questions);
  }
  // The same listener each time: added once, however often.
  if (unsent.size === 0) {
    window.removeEventListener("pagehide", leaving);
  } else {
    window.addEventListener("pagehide", leaving);
  }
  told();
};

/** Keeps `question` in chat `chatId`'s thread as not sent, in place of the one on its way. */
export const keepNotSent = (chatId: string, question: UnsentQuestion): void => {
  pending.delete(chatId);
  setNotSent(chatId, [...(unsent.get(chatId) ?? []), question]);
};

/** Takes `question` out of those not sent in chat `chatId`: it goes again, or back into the box. */
export const forgetNotSent = (
  chatId: string,
  question: UnsentQuestion
): void => {
  setNotSent(
    chatId,
    (unsent.get(chatId) ?? []).filter((each) => each !== question)
  );
};

/** Forgets every question not sent in chat `chatId`: it was deleted. */
export const forgetChatNotSent = (chatId: string): void => {
  setNotSent(chatId, noneUnsent);
};

/** The questions core didn't take in chat `chatId`, oldest first. */
export const useNotSent = (
  chatId: string | undefined
): readonly UnsentQuestion[] =>
  useSyncExternalStore(subscribe, () =>
    chatId === undefined ? noneUnsent : (unsent.get(chatId) ?? noneUnsent)
  );

/**
 * Whether core has its own copy of `question`: queued behind the answer
 * being written, or in `messages`, with the key it went with
 * (`ChatMessage.key`), never another question that came meanwhile (an
 * older one queued, now taken). Core keeps the key in the question's own
 * entry, so its copy has it whatever restarted on the way.
 */
export const taken = (
  question: PendingQuestion,
  messages: readonly ChatMessage[],
  queued: readonly ChatQueued[] = []
): boolean =>
  queued.some(({ key }) => key === question.key) ||
  // Its copy, or the one a stop kept as not answered.
  messages.some(
    (message) =>
      (message.role === "user" || message.role === "unanswered") &&
      message.key === question.key
  );

/**
 * The question to draw in a chat of `messages` and `queued`: one on its
 * way, or taken, until core's copy of it is there, so it is drawn once.
 */
export const shownPending = (
  question: PendingQuestion | undefined,
  messages: readonly ChatMessage[],
  queued: readonly ChatQueued[] = []
): PendingQuestion | undefined =>
  question === undefined || taken(question, messages, queued)
    ? undefined
    : question;

/**
 * Those of `questions` to draw as not sent: a try whose answer was lost
 * may have reached core all the same, whose copy then stands in its place.
 */
export const shownNotSent = (
  questions: readonly UnsentQuestion[],
  messages: readonly ChatMessage[],
  queued: readonly ChatQueued[] = []
): readonly UnsentQuestion[] =>
  questions.filter((question) => !taken(question, messages, queued));
