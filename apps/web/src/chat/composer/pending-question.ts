import { chatStartSchema } from "@grasp-os/shared/chat";
import type {
  ChatMessage,
  ChatQuestion,
  ChatQueued,
  ChatStart,
} from "@grasp-os/shared/chat";
import { chatMakeSchema } from "@grasp-os/shared/chat-plans";
import type { ChatMake } from "@grasp-os/shared/chat-plans";
import { chatQuestionCredentials, modelEfforts } from "@grasp-os/shared/models";
import { chatAboutSchema, chatSubjectSchema } from "@grasp-os/shared/subject";
import { useSyncExternalStore } from "react";
import { z } from "zod";

import { storeOverStills } from "../../souls/kept-stills.ts";
import { forgetStoredUnder, keyGoes, writesTyped } from "../../stored.ts";
import type { Whose } from "../../stored.ts";
import { startOf, startRefused, startTried, starting } from "../chat-starts.ts";
import { isMention } from "./drafts.ts";
import type { Draft } from "./drafts.ts";
import type { BoxMention } from "./mentions.tsx";
import { quoteOf, withQuote } from "./quote.ts";

// What the person asked that core has no copy of yet, shown in the thread
// the moment it is sent (as T3 Code and the AI SDK's `sendMessage` add the
// person's message before the request goes): the box empties at once, and
// the thread draws the question as its own until core's copy comes. One
// core doesn't take stays there, marked as not sent, with why, and the box
// never fills again on its own: the person sends it again from there, or
// takes it back into the box to change it.
//
// Each question is one record, from the moment it is sent: its words, its
// key, and all it was asked with. Trying again sends that record as it is,
// whatever the box says by then, so core takes it once however often it is
// tried. Records are kept for the page, by chat (a new one the page named,
// chat/chat-starts.ts), so the chat's page shows the question Chat's start sent
// as it opened that page; one not sent is in this browser's storage too,
// for its person alone, from the moment it fails until core has it or the
// person takes it back, so no reload loses its words. `forget` is the one
// place a record goes, from the page and from storage alike.

/** A file the question carries, as the box held it. */
export interface PendingFile {
  id: string;
  file: File;
  /** Position in the draft's words, without counting file tokens. */
  offset?: number;
  /** A space added to separate the draft's words, removed when restoring this chip. */
  spaceAfter?: true;
}

/** Why core didn't take a question, and whether sending it again as it is may help. */
export interface NotSent {
  why: string;
  mayPass: boolean;
}

/** A question on its way, taken by core, or not taken. */
export interface PendingQuestion {
  /** The chat it went to, which it may start. */
  chatId: string;
  /** Who asked it. */
  userId: string;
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
  /** The key it went with (`ChatQuestion.key`): sent again, it goes with the same. */
  key: string;
  /** What core was told beside its words: told the same when it is sent again. */
  told: Pick<
    ChatQuestion,
    "model" | "credential" | "effort" | "about" | "viewing" | "planMode"
  >;
  /**
   * All it was asked with, in the chat it went to (use-ask.ts
   * `askedWith`): taken back and sent as it was, it goes with the same key.
   */
  asked: string;
  /** What the chat it starts makes, if anything. */
  make?: ChatMake;
  /** The chat it starts, while the tab was starting it. */
  start?: ChatStart;
  /** The box that sent it: any other waits for it (use-ask.ts). */
  owner: string;
  /** Sent again from the thread, where its bubble stands already: it doesn't fly there from the box. */
  again?: true;
  state: "sending" | "sent" | NotSent;
}

/** A question core didn't take. */
export interface UnsentQuestion extends PendingQuestion {
  state: NotSent;
}

export const isUnsent = (
  question: PendingQuestion
): question is UnsentQuestion => typeof question.state === "object";

const noneAsked: readonly PendingQuestion[] = [];

/** The questions core has no copy of yet, by chat, in the order they were first sent. */
const questions = new Map<string, readonly PendingQuestion[]>();

/** The questions chat `chatId` has that core has no copy of yet, as they stand now (`questions`). */
export const questionsIn = (
  chatId: string | undefined
): readonly PendingQuestion[] =>
  chatId === undefined ? noneAsked : (questions.get(chatId) ?? noneAsked);

const listeners = new Set<() => void>();

const notify = (): void => {
  for (const listener of listeners) {
    listener();
  }
};

const prefix = "grasp.chat.unsent.";

/**
 * How long storage keeps a question not sent: a week, so one left behind
 * (its tab closed for good, its chat deleted elsewhere) doesn't stay there.
 */
const keptForMs = 7 * 24 * 60 * 60 * 1000;

/**
 * How long a question may be sent again: core knows its key for a day
 * (workspace.ts `requestKeyMs`), after which it would take it twice. An
 * hour less, for a slow send.
 */
const sentAgainForMs = 23 * 60 * 60 * 1000;

/** Whether core still knows `question`, first sent at `at`, by its key, so it takes it once. */
export const mayGoAgain = ({ at }: Pick<PendingQuestion, "at">): boolean =>
  Date.now() - Date.parse(at) < sentAgainForMs;

/** Where a question not sent is kept in storage; it names each record on the page too. */
const storedKeyOf = ({
  userId,
  chatId,
  key,
}: Pick<PendingQuestion, "userId" | "chatId" | "key">): string =>
  `${prefix}${userId}.${chatId}.${key}`;

/** A question not sent, as storage keeps it (`store`). */
const storedSchema = z.object({
  chatId: z.string(),
  userId: z.string(),
  text: z.string(),
  mentions: z.array(z.custom<BoxMention>(isMention)),
  at: z.string(),
  queues: z.boolean(),
  key: z.string(),
  told: z.object({
    model: z.string(),
    credential: z.enum(chatQuestionCredentials).optional(),
    effort: z.enum(modelEfforts).optional(),
    about: chatAboutSchema.optional(),
    viewing: chatSubjectSchema.optional(),
    planMode: z.literal(true).optional(),
  }),
  asked: z.string(),
  make: chatMakeSchema.optional(),
  start: chatStartSchema.optional(),
  state: z.object({ why: z.string(), mayPass: z.boolean() }),
});

/**
 * Keeps `question`, not sent, in storage. Nothing is stored of its files,
 * so one that had any is kept as its words alone, to be taken back and
 * sent with its files added anew; never sent again without them.
 */
const store = (question: UnsentQuestion): void => {
  const { files, draftText, state } = question;
  const words = draftText ?? question.text;
  if (!writesTyped() || words.trim() === "") {
    return;
  }
  const kept = storedSchema.safeParse({
    ...question,
    text: files.length === 0 ? question.text : words,
    state: { ...state, mayPass: state.mayPass && files.length === 0 },
  });
  // Storage refused, or full: kept only while the page is open.
  if (kept.success) {
    storeOverStills(storedKeyOf(question), JSON.stringify(kept.data));
  }
};

const storeUnsent = (there: readonly PendingQuestion[]): void => {
  for (const question of there.filter(isUnsent)) {
    store(question);
  }
};

/** Takes the questions whose stored key `gone` names out of storage. */
const unstore = (gone: (key: string) => boolean): void => {
  forgetStoredUnder(
    () => localStorage,
    prefix,
    (key) => !gone(key)
  );
};

/**
 * The question stored at `key`, which no box sent on this page; none when
 * it can't be read, or was kept long enough (`keptForMs`).
 */
const storedAt = (key: string): UnsentQuestion | undefined => {
  try {
    const { data } = storedSchema.safeParse(
      JSON.parse(localStorage.getItem(key) ?? "null")
    );
    return data !== undefined &&
      storedKeyOf(data) === key &&
      Date.parse(data.at) > Date.now() - keptForMs
      ? {
          ...data,
          files: [],
          owner: "",
          state: {
            ...data.state,
            mayPass: data.state.mayPass && mayGoAgain(data),
          },
        }
      : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Keeps `question` as one just sent: a new one after those there, one sent
 * again in its own place. One core took before it is core's to show.
 */
export const askQuestion = (question: PendingQuestion): void => {
  const { chatId, key } = question;
  const there = questionsIn(chatId).filter(
    (each) => each.key === key || each.state !== "sent"
  );
  questions.set(
    chatId,
    there.some((each) => each.key === key)
      ? there.map((each) => (each.key === key ? question : each))
      : [...there, question]
  );
  notify();
};

/**
 * Keeps how sending `question` ended: taken, or not, and why. One gone
 * meanwhile (its chat deleted, its person signed out) stays gone.
 */
export const settleQuestion = (
  question: PendingQuestion,
  state: "sent" | NotSent
): void => {
  const { chatId, key } = question;
  const there = questionsIn(chatId);
  if (!there.some((each) => each.key === key)) {
    return;
  }
  const settled = there.map((each) =>
    each.key === key ? { ...each, state } : each
  );
  questions.set(chatId, settled);
  if (state === "sent") {
    unstore((each) => each === storedKeyOf(question));
  } else {
    storeUnsent(settled.filter((each) => each.key === key));
  }
  notify();
};

/**
 * Chat `chatId` was made, or core refused to make it: none of its
 * questions starts it any more, after a reload either, so a chat deleted
 * since reads as gone, never as one still to be made.
 */
export const forgetStart = (chatId: string): void => {
  const there = questionsIn(chatId);
  if (there.some(({ start }) => start !== undefined)) {
    const left = there.map(({ start: _start, ...each }) => each);
    questions.set(chatId, left);
    storeUnsent(left);
    notify();
  }
};

/** Forgets every question whose stored key `gone` names, on the page and in storage: whether the page had any. */
const forget = (gone: (key: string) => boolean): boolean => {
  let any = false;
  for (const [chatId, there] of questions) {
    const left = there.filter((each) => !gone(storedKeyOf(each)));
    any ||= left.length < there.length;
    if (left.length === 0) {
      questions.delete(chatId);
    } else if (left.length < there.length) {
      questions.set(chatId, left);
    }
  }
  unstore(gone);
  notify();
  return any;
};

/** Forgets `question`: core has it, or the person took it back. False when it was gone already. */
export const forgetQuestion = (question: PendingQuestion): boolean => {
  const key = storedKeyOf(question);
  return forget((each) => each === key);
};

/** Forgets every question of chat `chatId`: it was deleted. */
export const forgetChatQuestions = (chatId: string): void => {
  forget((key) => key.includes(`.${chatId}.`));
};

/** Forgets the questions of those `whose` names, as their drafts (drafts.ts `forgetDrafts`). */
export const forgetQuestions = (whose?: Whose): void => {
  forget(
    keyGoes(whose, (key, userId) => key.startsWith(`${prefix}${userId}.`))
  );
};

/**
 * Brings back what `userId` asked in this browser that wasn't sent, from
 * storage, as they sign in or load the page: in its chat's thread, with
 * the chat it was starting still to be started, so that chat's page shows
 * it rather than "not found".
 */
export const restoreQuestions = (userId: string): void => {
  const kept: UnsentQuestion[] = [];
  // Whoever's it is, one nobody can have back goes.
  unstore((key) => {
    const question = storedAt(key);
    if (question?.userId === userId) {
      kept.push(question);
    }
    return question === undefined;
  });
  for (const question of kept.toSorted((a, b) => (a.at < b.at ? -1 : 1))) {
    const { chatId, key, start } = question;
    const there = questionsIn(chatId);
    if (!there.some((each) => each.key === key)) {
      questions.set(chatId, [...there, question]);
      if (start !== undefined && startOf(chatId) === undefined) {
        starting(chatId, start);
      }
    }
  }
  notify();
};

/**
 * Another tab forgot a question (sent since, or taken back there): so does
 * this one, unless it is sending it. The chat it was starting is looked for
 * again: there if it was sent, and gone if not, unless another starts it.
 */
const forgottenElsewhere = ({ key, newValue }: StorageEvent): void => {
  if (key === null || newValue !== null || !key.startsWith(prefix)) {
    return;
  }
  const question = [...questions.values()]
    .flat()
    .find((each) => isUnsent(each) && storedKeyOf(each) === key);
  if (question === undefined) {
    return;
  }
  forget((each) => each === key);
  const { chatId } = question;
  if (questionsIn(chatId).some(({ start }) => start !== undefined)) {
    startTried(chatId);
  } else {
    startRefused(chatId);
  }
};

const subscribe = (listener: () => void): (() => void) => {
  if (listeners.size === 0) {
    window.addEventListener("storage", forgottenElsewhere);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      window.removeEventListener("storage", forgottenElsewhere);
    }
  };
};

/** `questionsIn`, followed as they change. */
export const useQuestions = (
  chatId: string | undefined
): readonly PendingQuestion[] =>
  useSyncExternalStore(subscribe, () => questionsIn(chatId));

/** The question on its way into chat `chatId`; none without a chat. */
export const usePending = (
  chatId: string | undefined
): PendingQuestion | undefined =>
  useQuestions(chatId).findLast((each) => !isUnsent(each));

/** The questions core didn't take in chat `chatId`, in the order they were first sent. */
export const useNotSent = (
  chatId: string | undefined
): readonly UnsentQuestion[] => useQuestions(chatId).filter(isUnsent);

/**
 * What the box holds once `question`, not sent, is taken back into it over
 * what it holds by then (`now`, with `own` for files): its words first, a
 * blank line between, unless it was only pictures over the box. Quotes
 * lead a question's text (quote.ts), so both go first, as one, and each
 * file in the words keeps its place in the words it was in.
 */
export const takenBack = (
  question: PendingQuestion,
  now: Draft,
  own: readonly PendingFile[]
): { draft: Draft; files: readonly PendingFile[] } => {
  const back = quoteOf(question.draftText ?? question.text);
  const since = quoteOf(now.text);
  const inWords = (files: readonly PendingFile[]): boolean =>
    files.some(({ offset }) => offset !== undefined);
  const gap =
    (back.words.trim() === "" && !inWords(question.files)) ||
    (since.words === "" && !inWords(own))
      ? ""
      : "\n\n";
  const shift = back.words.length + gap.length;
  const files = [
    ...question.files,
    ...own.map((each) =>
      each.offset === undefined
        ? each
        : { ...each, offset: each.offset + shift }
    ),
  ];
  return {
    draft: {
      text: withQuote(
        `${back.words}${gap}${since.words}`,
        back.quote,
        since.quote
      ),
      mentions: [
        ...question.mentions,
        ...now.mentions.filter(
          (each) =>
            !question.mentions.some(
              ({ kind, id }) => kind === each.kind && id === each.id
            )
        ),
      ],
    },
    files,
  };
};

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
