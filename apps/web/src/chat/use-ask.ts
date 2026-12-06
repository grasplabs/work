import { agentErrors } from "@grasp-os/shared/agent";
import {
  chatFileMaxBytes,
  chatFilesPerQuestionMax,
  chatFileTypeOf,
  seedTitleOf,
} from "@grasp-os/shared/chat";
import type {
  ChatHandedBack,
  ChatMake,
  ChatStart,
} from "@grasp-os/shared/chat";
import type { ModelEffort, ModelEfforts } from "@grasp-os/shared/models";
import type { Subject } from "@grasp-os/shared/subject";
import { useRouteContext } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import type { Session } from "../core.ts";
import { failureText } from "../error-words.ts";
import { useCoreAction } from "../use-core-action.ts";
import { useHoldAlive, useHoldHeartbeat } from "../use-core-reach.ts";
import { activeChat, setActiveChat } from "./active-chat.ts";
import type { ChatSlot } from "./active-chat.ts";
import {
  chatMade,
  startOf,
  startRefused,
  startTried,
  starting,
} from "./chat-starts.ts";
import { useFollowedChat } from "./chat-watch.ts";
import type { Problem, StopNote } from "./dictation.ts";
import { emptyDraft, moveNewDraft, useDraft } from "./drafts.ts";
import type { Draft } from "./drafts.ts";
import type { BoxMention } from "./mentions.tsx";
import { chatMentionsOf } from "./mentions.tsx";
import {
  readChoice,
  resolveChoice,
  switchModel,
  writeChoice,
} from "./model-choice.ts";
import type { ModelChoice } from "./model-choice.ts";
import {
  clearPending,
  pendingAt,
  setPending,
  taken,
  takesBack,
  useBoxOwner,
  useSenderHere,
  usePending,
} from "./pending-question.ts";
import type { PendingQuestion } from "./pending-question.ts";
import { useReconnecting } from "./reconnecting.ts";

// Asking in a chat, from the chat page or the chat dock on any other page:
// the box's text, model, effort and files, and asking in the open chat, or
// in a new one named after the question, which the page names itself and
// the question makes (`ChatStart`, chat-starts.ts), so its page opens with
// the question in it at once. A question's files are attached to its chat
// as it is sent, one at a time, then the question names them.
// What is typed belongs to the chat it was typed in, kept as its draft
// (drafts.ts): once the box is another chat's, it holds that chat's draft,
// never sending one chat's words or files to the next (the chat a
// question here just made takes what was typed meanwhile).

/** A file in the box, waiting for its question, by an ID of the page's own. */
interface BoxFile {
  id: string;
  file: File;
}

/** Why core wouldn't take `file`, as core says it, before it is sent at all. */
const problemOf = (file: File): string | undefined => {
  if (chatFileTypeOf(file.name) === undefined) {
    return failureText(agentErrors.create("agent.file_unsupported"));
  }
  if (file.size > chatFileMaxBytes) {
    return failureText(agentErrors.create("agent.file_too_large"));
  }
  return undefined;
};

/**
 * Where each of the page's box files went, by its ID in the box: the
 * chat, the key it is attached there with (`ChatsApi.attachFile`), and
 * its ID there once core answered. A send that failed after core took
 * one names it again in the same chat, from whichever box asks again;
 * one whose answer was lost goes again with the same key, which core
 * attaches once.
 */
const attachedFiles = new Map<
  string,
  { chatId: string; key: string; fileId?: string }
>();

/** Where each of the box's files went, by its ID in the box. */
type Attached = typeof attachedFiles;

/**
 * Attaches the box's files `carried` to `chatId`, one at a time in the
 * order they were added, and answers their IDs there; one core took for
 * that chat already (a send that failed after it) is named again, not
 * sent twice, and one whose answer was lost with the connection goes
 * again with the key it went with, so core attaches it once. Each file
 * is one large message, which a ping waits behind: the heartbeat holds
 * off while they go (`hold`), or a slow upload would read as a dead
 * connection.
 */
const attachAll = async (
  session: Session,
  chatId: string,
  carried: readonly BoxFile[],
  attached: Attached,
  hold: () => () => void,
  /** The chat the question starts, which its first file's call makes. */
  start: ChatStart | undefined,
  /** Told as each call goes, before its answer: the chat's page may open. */
  going: () => void
): Promise<string[]> => {
  const fileIds: string[] = [];
  const letGo = carried.length > 0 ? hold() : undefined;
  try {
    for (const { id: boxId, file } of carried) {
      const known = attached.get(boxId);
      if (known?.chatId === chatId && known.fileId !== undefined) {
        fileIds.push(known.fileId);
        continue;
      }
      const key = known?.chatId === chatId ? known.key : crypto.randomUUID();
      attached.set(boxId, { chatId, key });
      // oxlint-disable-next-line no-await-in-loop -- one at a time, in the order they were added
      const bytes = new Uint8Array(await file.arrayBuffer());
      const attaching = session.chats.attachFile(
        chatId,
        { name: file.name, bytes },
        key,
        start
      );
      going();
      // oxlint-disable-next-line no-await-in-loop -- one at a time, in the order they were added
      const { id: fileId } = await attaching;
      attached.set(boxId, { chatId, key, fileId });
      fileIds.push(fileId);
    }
  } finally {
    letGo?.();
  }
  return fileIds;
};

/**
 * The files a question taken back carries (`carried`), and the box's own
 * (`own`), into the box: at most as many as a question carries, its own
 * first; any over that stay out, and the box says so.
 */
const filesBack = (
  carried: readonly BoxFile[],
  own: readonly BoxFile[]
): { files: readonly BoxFile[]; problem: string | undefined } => {
  const back = [...carried, ...own];
  return {
    files: back.slice(0, chatFilesPerQuestionMax),
    problem:
      back.length > chatFilesPerQuestionMax
        ? failureText(agentErrors.create("agent.too_many_files"))
        : undefined,
  };
};

/** No model takes an effort, as before core says which do. */
const noModelEfforts: Readonly<Record<string, ModelEfforts>> = {};

/** Where a question goes when there is no chat yet, and what follows it. */
export interface AskOptions {
  /**
   * The new chat a question starts, named by the page, as the question
   * goes on its way: its page opens at once, and shows it.
   */
  onChat?: (chatId: string) => void;
  /**
   * What each question is about: the page it is asked on (chat-subject.ts).
   */
  subject?: Subject;
  /**
   * What "Make something" started the new chat to make (`ChatMake`),
   * which the chat keeps: the first question makes the chat with it.
   */
  make?: ChatMake;
  /**
   * Whose draft a box with no chat yet keeps (drafts.ts): the slot's
   * next chat's unless given, as a start with a purpose of its own has
   * (Make something, an opportunity's brief), so what it
   * fills in never takes the place of the person's own.
   */
  draft?: string;
}

const noOptions: AskOptions = {};

/** A question that failed to send, and the key it went with. */
export interface Unsent {
  key: string;
  /** Its words. */
  question: string;
  /**
   * All it was asked with ({@link askedWith}); none for one this box took
   * back from another (Chat's start, gone once it opened the chat): then
   * its words alone say it is the same question.
   */
  asked: string | undefined;
  /** The chat it went to, which it may have started: asked again, there. */
  chatId: string;
}

/**
 * All a question is asked with, as one text: its words, the chat, the
 * model and effort, its files, what it mentions, and what it is about. Two asks with the same are the same
 * question.
 */
export const askedWith = (asked: {
  question: string;
  chatId: string | undefined;
  model: string | undefined;
  effort: string | undefined;
  files: readonly string[];
  mentions: readonly unknown[];
  subject: unknown;
}): string => JSON.stringify(asked);

/**
 * The key a question goes with (`ChatQuestion.key`): the one it failed to
 * send with when it is asked again with all the same (`asked`), so core
 * takes it once however often it is asked again, and answers the chat a
 * first try made, which may have reached core with only its answer lost on
 * the way; else a new one. Anything changed (another file, model, chat)
 * makes it a new question, which core takes as one.
 */
export const questionKeyFor = (
  unsent: Unsent | null,
  question: string,
  asked: string
): string =>
  unsent !== null &&
  (unsent.asked === undefined
    ? unsent.question === question
    : unsent.asked === asked)
    ? unsent.key
    : crypto.randomUUID();

/**
 * The chat a question with `key` goes to, and the start it goes with: the
 * box's chat, with its start while the tab is still starting it
 * (chat-starts.ts); else a new chat the page names, the one a first try
 * named when it is asked again with the same key, which the question
 * starts under its own key (`ChatStart`).
 */
const chatFor = (
  chatId: string | undefined,
  unsent: Unsent | null,
  key: string,
  newChat: Omit<ChatStart, "key">
): { chatId: string; start: ChatStart | undefined } =>
  chatId === undefined
    ? {
        chatId: unsent?.key === key ? unsent.chatId : crypto.randomUUID(),
        start: { key, ...newChat },
      }
    : { chatId, start: startOf(chatId) };

/**
 * `typed` with the questions `back` before it, the oldest first: what a
 * stop dropped, or a turn handed back unasked, into the box again, to send
 * again or let go.
 */
export const withQuestionsBack = (
  back: readonly string[],
  typed: string
): string => [...back, typed].filter((each) => each.trim() !== "").join("\n\n");

/**
 * The turns whose hand-back a box of this tab said why of, by chat and
 * turn: once a turn.
 */
const handedBackSaid = new Set<string>();

/**
 * Puts what chat `chatId`'s last turn handed back unasked (core's
 * `ChatHandedBack`: it ended on a change it held after they were queued) into
 * the box before what is typed, as a stop's dropped questions go, and says
 * why under the box, as kept rather than failed (`said`). Each question once, by its ID,
 * which the draft keeps (`Draft.restored`): core sends them until the next
 * question starts, over a reload and to every tab, and the box may hold the
 * same words typed again.
 */
const useHandedBack = (
  chatId: string | undefined,
  handedBack: ChatHandedBack | null,
  draft: Draft,
  changeDraft: (change: (now: Draft) => Draft) => void,
  said: (why: string) => void
): void => {
  const handedTurn =
    handedBack === null || chatId === undefined
      ? undefined
      : `${chatId}/${handedBack.turnId}`;
  const [handedIn, setHandedIn] = useState<string>();
  if (
    handedBack !== null &&
    handedTurn !== undefined &&
    handedTurn !== handedIn &&
    !handedBackSaid.has(handedTurn)
  ) {
    setHandedIn(handedTurn);
    said(failureText(handedBack.stop, "own"));
  }
  useEffect(() => {
    if (handedIn !== undefined) {
      handedBackSaid.add(handedIn);
    }
  }, [handedIn]);
  const restoredNow = draft.restored ?? [];
  const fresh =
    chatId !== undefined &&
    handedBack?.questions.some(({ id }) => !restoredNow.includes(id)) === true;
  useEffect(() => {
    if (handedBack === null || !fresh) {
      return;
    }
    // As the draft is now: another box, or tab, may have taken them.
    changeDraft((now) => {
      const restored = now.restored ?? [];
      const back = handedBack.questions.filter(
        ({ id }) => !restored.includes(id)
      );
      return back.length === 0
        ? now
        : {
            ...now,
            text: withQuestionsBack(
              back.map(({ text }) => text),
              now.text
            ),
            // This hand-back's alone: core sends one at a time.
            restored: handedBack.questions.map(({ id }) => id),
          };
    });
  }, [handedBack, fresh, changeDraft]);
};

/**
 * What the box to ask in needs: the text, model and effort, and asking in
 * `chatId`, or in a new chat named after the question.
 */
export const useAsk = (
  chatId: string | undefined,
  /** The models a question may name, once core has said which. */
  models: readonly string[] | undefined,
  /** The efforts each of `models` takes (`chats.offered()`). */
  efforts: Readonly<Record<string, ModelEfforts>> = noModelEfforts,
  /** Which of the tab's open chats a new chat becomes. */
  slot: ChatSlot = "chat",
  { onChat, subject, make, draft: drafting }: AskOptions = noOptions
) => {
  const { identity } = useRouteContext({ from: "/_shell" });
  const { busy, failure, run } = useCoreAction();
  const holdHeartbeat = useHoldHeartbeat();
  const holdAlive = useHoldAlive();
  const draftScope = drafting ?? slot;
  const [draft, changeDraft] = useDraft(identity.userId, chatId, draftScope);
  const { text, mentions } = draft;
  // Why dictating into the text stopped on its own, kept with it: the box
  // it stopped in may have gone (dictation.ts).
  const [stopped, setStopped] = useState<Problem>();
  const stopNote: StopNote = [stopped, setStopped];
  // What the person mentioned in the box (`@`), each once, is the draft's
  // too: what the question names exactly, beside its words, and the chips
  // the box shows.
  const [files, setFiles] = useState<readonly BoxFile[]>([]);
  // Why a file the person chose stays out of the box.
  const [fileProblem, setFileProblem] = useState<string>();
  // Why the question the box took back didn't go, until the next is sent.
  const [returnedWhy, setReturnedWhy] = useState<string>();
  // Why what a turn handed back into the box wasn't sent yet, until the
  // next is sent: nothing failed.
  const [keptWhy, setKeptWhy] = useState<string>();
  // The chat what is typed belongs to, and the chat a question asked here
  // made: the box is that one's still once it opens.
  const [draftOf, setDraftOf] = useState(chatId);
  // The chat the box is now, for what comes back after an await.
  const boxOf = useRef(chatId);
  useEffect(() => {
    boxOf.current = chatId;
  }, [chatId]);
  const [made, setMade] = useState<string>();
  // Which box the draft is in: another once the box shows another chat's
  // draft, the same when a question made the chat it shows from its own.
  const [box, setBox] = useState(0);
  if (chatId !== draftOf) {
    setDraftOf(chatId);
    if (chatId === undefined || chatId !== made) {
      setBox(box + 1);
      setFiles([]);
      setFileProblem(undefined);
      setStopped(undefined);
      setReturnedWhy(undefined);
      setKeptWhy(undefined);
    }
  }
  // A question that failed to send: asked again, it goes with the same
  // key, so a chat made for it, or the question itself, is never made
  // twice (`questionKeyFor`).
  const unsent = useRef<Unsent | null>(null);
  // The question on its way here (pending-question.ts), and the box's own
  // ID, which only it takes back.
  const owner = useBoxOwner();
  const here = usePending(chatId);
  // Whether the box that sent it is still on the page: once it goes, this
  // one takes back what failed (`takesBack`).
  const senderHere = useSenderHere(here);
  const { messages, queued, running, handedBack } =
    useFollowedChat(chatId).view;
  const reconnecting = useReconnecting(busy || running);
  // A question from the box that failed to send comes back into it, which
  // says why: the box that sent it, or, once that one is gone (Chat's
  // start, after it opened the chat's page), the one that shows its chat.
  // Before what was typed since, never in place of it.
  const [takenBack, setTakenBack] = useState<PendingQuestion>();
  if (takesBack(here, owner, senderHere) && here !== takenBack) {
    setTakenBack(here);
    setReturnedWhy(here.state.failed);
    // The box's own: none when it just turned to this chat, its files
    // left with the chat it showed.
    const back = filesBack(here.files, chatId === draftOf ? files : []);
    setFiles(back.files);
    if (back.problem !== undefined) {
      setFileProblem(back.problem);
    }
  }
  // What the chat's last turn handed back unasked, into this box.
  useHandedBack(chatId, handedBack, draft, changeDraft, setKeptWhy);
  // Taken back, or core's copy in the thread: it is no longer on its way.
  // Taken back, its key is this box's to send it again with, so core
  // takes it once even if the first try reached it.
  useEffect(() => {
    if (here === undefined || chatId === undefined) {
      return;
    }
    if (takesBack(here, owner, senderHere)) {
      unsent.current = {
        key: here.key,
        question: here.text,
        asked: undefined,
        chatId,
      };
      // Its words and what they mention, into the draft.
      changeDraft((now) => ({
        ...now,
        text: now.text === "" ? here.text : `${here.text}\n\n${now.text}`,
        mentions: [
          ...here.mentions,
          ...now.mentions.filter(
            (each) =>
              !here.mentions.some(
                ({ kind, id }) => kind === each.kind && id === each.id
              )
          ),
        ],
      }));
      clearPending(chatId, here);
    } else if (here.state === "sent" && taken(here, messages, queued)) {
      clearPending(chatId, here);
    }
  }, [here, senderHere, owner, messages, queued, chatId, changeDraft]);
  // Another box's question on its way into this chat (Chat's start, which
  // opened it): this one waits for it, so the two never pass each other.
  const otherOnItsWay = here?.state === "sending" && here.owner !== owner;
  // The box's files core already took, by chat: asking again in the same
  // chat names them rather than attaching them twice.
  const attached = attachedFiles;
  // The person's last choice in this browser, against what core offers
  // now: until they make one, the default model at its default effort.
  const [choice, setChoice] = useState<ModelChoice>(() =>
    readChoice(identity.userId)
  );
  const shown = resolveChoice(models ?? [], efforts, choice);
  const { model, effort, levels } = shown;
  const choose = (chosen: ModelChoice): void => {
    setChoice(chosen);
    writeChoice(identity.userId, chosen);
  };
  // One question at a time: a second click on Send or Try again while one
  // is on its way would ask it twice. A ref, as `busy` is only seen on the
  // next render.
  const sending = useRef(false);
  const attach = (chosen: readonly File[]): void => {
    const problems = chosen.flatMap((file) => problemOf(file) ?? []);
    const added = chosen
      .filter((file) => problemOf(file) === undefined)
      .map((file) => ({ id: crypto.randomUUID(), file }));
    const room = chatFilesPerQuestionMax - files.length;
    setFiles([...files, ...added.slice(0, Math.max(0, room))]);
    setFileProblem(
      added.length > room
        ? failureText(agentErrors.create("agent.too_many_files"))
        : problems[0]
    );
  };
  const removeFile = (id: string): void => {
    // Not while the question is on its way: its files are being attached
    // and named, so one taken out now would still be sent.
    if (sending.current) {
      return;
    }
    setFiles((now) => now.filter((each) => each.id !== id));
    // Core took it already (a send that failed after it): removed there
    // too, so it holds none of the chat's places for files.
    const known = attached.get(id);
    attached.delete(id);
    setFileProblem(undefined);
    const fileId = known?.fileId;
    if (known !== undefined && fileId !== undefined) {
      void run(async (session) => {
        await session.chats.removeFile(known.chatId, fileId);
      });
    }
  };
  /**
   * Asks `question`: true once core took it, false when it was not sent.
   * From the box (`fromBox`), a question that fails goes back into it.
   */
  const ask = async (
    question: string,
    carried: readonly BoxFile[] = [],
    mentioned: readonly BoxMention[] = [],
    fromBox = false
  ): Promise<boolean> => {
    if (sending.current || otherOnItsWay) {
      return false;
    }
    sending.current = true;
    setReturnedWhy(undefined);
    setKeptWhy(undefined);
    const named = chatMentionsOf(mentioned);
    // The same question goes with the same key (`questionKeyFor`).
    const askedAs = askedWith({
      question,
      chatId,
      model,
      effort,
      files: carried.map(({ id }) => id),
      mentions: named,
      subject,
    });
    const key = questionKeyFor(unsent.current, question, askedAs);
    const { chatId: askedIn, start } = chatFor(chatId, unsent.current, key, {
      title: seedTitleOf(question),
      ...(make === undefined ? {} : { make }),
    });
    if (start !== undefined) {
      starting(askedIn, start);
    }
    // The thread shows the question at once, and the box lets go of it.
    const asked: PendingQuestion = {
      text: question,
      mentions: mentioned,
      files: carried,
      at: new Date().toISOString(),
      queues: running,
      alreadyQueued: queued.filter((each) => each.text === question).length,
      key,
      owner,
      fromBox,
      state: "sending",
    };
    setPending(askedIn, asked);
    if (fromBox) {
      // Clears the box only of what was sent from it: asking again sends
      // an earlier question, and a draft the person started stays.
      // What it took of a hand-back stays taken (`useHandedBack`).
      changeDraft((now) =>
        now.text === question
          ? {
              ...emptyDraft,
              ...(now.restored === undefined ? {} : { restored: now.restored }),
            }
          : now
      );
      setFiles((now) => now.filter((each) => !carried.includes(each)));
    }
    // A new chat is the open one, unless another was opened meanwhile, and
    // its page opens, once its first call is on its way: a read of it
    // after that call waits on core for it to be made.
    let opened = chatId !== undefined;
    const going = (): void => {
      if (opened) {
        return;
      }
      opened = true;
      // The box is the chat's still once it opens.
      setMade(askedIn);
      // It takes what was typed for the next chat while it went.
      moveNewDraft(identity.userId, draftScope, askedIn);
      if (activeChat(slot) === undefined) {
        setActiveChat(askedIn, slot);
      }
      onChat?.(askedIn);
    };
    const askIn = async (session: Session): Promise<void> => {
      const fileIds = await attachAll(
        session,
        askedIn,
        carried,
        attached,
        holdHeartbeat,
        start,
        going
      );
      const sent = session.chats.send(askedIn, {
        text: question,
        model,
        ...(effort === undefined ? {} : { effort }),
        ...(fileIds.length === 0 ? {} : { files: fileIds }),
        ...(subject === undefined ? {} : { subject }),
        ...(named.length === 0 ? {} : { mentions: named }),
        ...(start === undefined ? {} : { start }),
        key,
      });
      going();
      await sent;
    };
    // Whether core refused the chat's start for good: its ID is no chat
    // this person may make, whatever is sent again.
    let refused = false;
    const asking = async (session: Session): Promise<void> => {
      try {
        await askIn(session);
      } catch (error) {
        if (
          start !== undefined &&
          agentErrors.codeOf(error) === "agent.chat_not_found"
        ) {
          refused = true;
        }
        throw error;
      }
    };
    // Why it failed, kept with the question for whichever box takes it back.
    let why: string | undefined;
    // Checked for as long as it is on its way, whatever box shows it then:
    // Chat's start goes as the chat's page opens.
    const letGo = holdAlive();
    // Asked once more on the next connection when the one it went on
    // broke: with the same keys, core takes the question, its chat and its
    // files once either way. A file the browser couldn't read (moved since
    // it was added) says so itself.
    const sent = await run(
      async (session) => {
        await asking(session);
        return true;
      },
      fromBox
        ? (reason) => {
            why = reason;
          }
        : undefined,
      { repeatable: true }
    );
    letGo();
    sending.current = false;
    if (sent === undefined) {
      // From the box, the question leaves the thread and goes back into a
      // box, which says why it wasn't sent; asked for the person, it only
      // leaves the thread, and this box says why. A new chat it started
      // goes with the same start when asked again, and opens now if it
      // failed before its first call went: the question comes back into
      // its box there.
      if (why === undefined) {
        clearPending(askedIn, asked);
      } else {
        setPending(askedIn, { ...asked, state: { failed: why } });
      }
      unsent.current = { key, question, asked: askedAs, chatId: askedIn };
      going();
      if (refused) {
        startRefused(askedIn);
      } else {
        startTried(askedIn);
      }
      return false;
    }
    unsent.current = null;
    chatMade(askedIn);
    for (const { id } of carried) {
      attached.delete(id);
    }
    // Taken: drawn until core's copy is in the thread.
    if (pendingAt(askedIn) === asked) {
      setPending(askedIn, { ...asked, state: "sent" });
    }
    return true;
  };
  // A stop drops what was queued behind the answer (core's `cancel` says
  // which): it comes back into the box, the oldest first and before what
  // is typed there, as Codex hands queued messages back on an interrupt,
  // to send again or let go. Only while the box is still that chat's.
  const stop = async (id: string): Promise<void> => {
    const ended = await run(async (session) => await session.chats.cancel(id));
    if (
      ended === undefined ||
      ended === false ||
      ended.dropped.length === 0 ||
      boxOf.current !== id
    ) {
      return;
    }
    const { dropped } = ended;
    changeDraft((now) => ({
      ...now,
      text: withQuestionsBack(dropped, now.text),
    }));
  };
  /** Has the agent take the questions queued behind its answer at once. */
  const sendNow = async (id: string): Promise<void> => {
    await run(async (session) => {
      await session.chats.sendNow(id);
    });
  };
  /**
   * Picks up chat `id`'s last turn where it was cut off, with the model and
   * effort chosen now: one at a time, as a question goes, so a second press
   * takes nothing twice.
   */
  const continueTurn = async (id: string): Promise<void> => {
    if (sending.current) {
      return;
    }
    sending.current = true;
    await run(async (session) => {
      await session.chats.continueTurn(id, {
        model,
        ...(effort === undefined ? {} : { effort }),
      });
    });
    sending.current = false;
  };
  return {
    composer: {
      text,
      onText: (typed: string) => {
        changeDraft((now) => ({ ...now, text: typed }));
        // Changed since it failed to send: whatever is sent next is a new
        // question, even in the same words.
        if (unsent.current !== null && typed !== unsent.current.question) {
          unsent.current = null;
        }
      },
      stopNote,
      mentions,
      onMentions: (named: readonly BoxMention[]) => {
        changeDraft((now) => ({ ...now, mentions: named }));
      },
      models,
      model,
      onModel: (chosen: string) => {
        choose(switchModel(efforts, shown, chosen));
      },
      efforts: levels,
      effort,
      onEffort: (chosen: ModelEffort) => {
        choose({ model, effort: chosen });
      },
      busy: busy || otherOnItsWay,
      failure: fileProblem ?? failure ?? returnedWhy,
      kept: keptWhy,
      reconnecting,
      files: files.map(({ id, file }) => ({
        id,
        name: file.name,
        bytes: file.size,
      })),
      onAttach: attach,
      onRemoveFile: removeFile,
      onSend: () => {
        setFileProblem(undefined);
        void ask(text, files, mentions, true);
      },
      // Only in a chat: before there is one, nothing is answered to stop.
      ...(chatId === undefined
        ? {}
        : {
            onStop: () => {
              void stop(chatId);
            },
          }),
    },
    ask,
    /**
     * Changes when the box shows another chat's draft, not when a question
     * made the chat it shows: the box's editor starts afresh with it.
     */
    box,
    sendNow,
    continueTurn,
  };
};
