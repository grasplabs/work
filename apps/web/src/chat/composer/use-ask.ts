import { agentErrors } from "@grasp-os/shared/agent";
import { seedTitleOf } from "@grasp-os/shared/chat";
import type {
  ChatMessage,
  ChatMode,
  ChatPlanStanding,
  ChatQueued,
  ChatStart,
} from "@grasp-os/shared/chat";
import {
  chatFileMaxBytes,
  chatFilesPerQuestionMax,
  chatFileTypeOf,
  chatPictureMaxBytes,
  withoutFileReferences,
} from "@grasp-os/shared/chat-files";
import type { ChatMake } from "@grasp-os/shared/chat-plans";
import { sha256HexOfBytes } from "@grasp-os/shared/encoding";
import type {
  ChatQuestionCredential,
  ModelEffort,
  ModelEfforts,
} from "@grasp-os/shared/models";
import type { ChatAbout, ChatSubject } from "@grasp-os/shared/subject";
import { announce } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import { useRouteContext } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";

import type { Session } from "../../core/core.ts";
import { onItsWay } from "../../core/newer-build.ts";
import { useCoreAction } from "../../core/use-core-action.ts";
import { useHoldAlive, useHoldHeartbeat } from "../../core/use-core-reach.ts";
import { failureText } from "../../errors/error-words.ts";
import { activeChat, setActiveChat, startAfresh } from "../active-chat.ts";
import type { ChatSlot } from "../active-chat.ts";
import { pictureType } from "../chat-files.tsx";
import { repairAsked } from "../chat-repairs.ts";
import {
  chatMade,
  startOf,
  startRefused,
  startTried,
  starting,
} from "../chat-starts.ts";
import { useFollowedChat } from "../chat-watch.ts";
import type { ChatView } from "../follow-chat.ts";
import { asRead, scalesForModel } from "../picture-size.ts";
import type { Problem, StopNote } from "./dictation.ts";
import {
  changeDraftAt,
  draftFilesAt,
  draftFor,
  draftKeyOf,
  emptyDraft,
  forgetUnsent,
  isEmptyAt,
  keepDraft,
  keepDraftFiles,
  keepUnsent,
  moveNewDraft,
  unsentAt,
  useDraft,
  useDraftFiles,
} from "./drafts.ts";
import type { Draft, Unsent } from "./drafts.ts";
import type { BoxMention } from "./mentions.tsx";
import { chatMentionsOf } from "./mentions.tsx";
import {
  chosenEffort,
  readChoice,
  resolveChoice,
  switchModel,
  writeChoice,
} from "./model-choice.ts";
import type { ModelChoice } from "./model-choice.ts";
import {
  askQuestion,
  forgetQuestion,
  forgetStart,
  isUnsent,
  mayGoAgain,
  questionsIn,
  settleQuestion,
  taken,
  takenBack,
  usePending,
  useQuestions,
} from "./pending-question.ts";
import type {
  NotSent,
  PendingFile,
  PendingQuestion,
  UnsentQuestion,
} from "./pending-question.ts";
import { useReconnecting } from "./reconnecting.ts";
import { mayPass } from "./retryable-errors.ts";
import { whyNotSent } from "./why-not-sent.ts";

// Asking in a chat, from the chat page or the chat dock on any other page:
// the box's text, model, effort and files, and asking in the open chat, or
// in a new one named after the question, which the page names itself and
// the question makes (`ChatStart`, chat/chat-starts.ts), so its page opens with
// the question in it at once. A question's files are attached to its chat
// as it is sent, one at a time, then the question names them.
// What is typed, and each file picked, belongs to the chat it was typed
// in, kept as its draft (drafts.ts): once the box is another chat's, it
// holds that chat's draft and files, never sending one chat's to the next,
// and back in the first it has them again (the chat a question here just
// made takes what was typed meanwhile).

/** Why core wouldn't take `file`, as core says it, before it is sent at all. */
const problemOf = (file: File): string | undefined => {
  const picture = pictureType(file) !== undefined;
  if (!picture && chatFileTypeOf(file.name) === undefined) {
    return failureText(agentErrors.create("agent.file_unsupported"));
  }
  if (file.size > (picture ? chatPictureMaxBytes : chatFileMaxBytes)) {
    return failureText(agentErrors.create("agent.file_too_large"));
  }
  return undefined;
};

/**
 * Identity of the bytes uploaded for a box file: `"original"` when the
 * immutable `File` went as-is (so unmodified files need no hashing), or
 * `"scaled:<sha256>"` when `asRead` produced transformed bytes.
 */
type PayloadMark = "original" | `scaled:${string}`;

const payloadMarkOf = async (
  whole: Uint8Array<ArrayBuffer>,
  bytes: Uint8Array<ArrayBuffer>
): Promise<PayloadMark> =>
  bytes === whole ? "original" : `scaled:${await sha256HexOfBytes(bytes)}`;

/**
 * Where each of the page's box files went, by its ID in the box: the
 * chat, the key it is attached there with (`ChatsApi.attachFile`), the
 * identity of the bytes that went under that key (`payload`), whether
 * the question asked a model that scales photos (`scales`), its ID there
 * once core answered, and any earlier unused ready file ID whose
 * retirement failed transiently (`retire`). A send that failed after
 * core took one names it again in the same chat while its payload still
 * fits the next model; one whose answer was lost goes again with the
 * same key only for identical bytes, which core attaches once and checks
 * by SHA-256.
 */
interface AttachedFile {
  chatId: string;
  key: string;
  payload: PayloadMark;
  scales: boolean;
  fileId?: string;
  retire?: string;
}

const attachedFiles = new Map<string, AttachedFile>();

/** Where each of the box's files went, by its ID in the box. */
type Attached = typeof attachedFiles;

/** Shared inputs for attaching a question's carried files to a chat. */
interface AttachOptions {
  chatId: string;
  model: string | undefined;
  attached: Attached;
  hold: () => () => void;
  /** The chat the question starts, which its first file's call makes. */
  start: ChatStart | undefined;
  /** Told as each call goes, before its answer: the chat's page may open. */
  going: () => void;
  claimed: (fileId: string) => boolean;
}

/** Whether `fileId` is already carried by a message or queued question core pushed. */
const isCarried = (
  fileId: string,
  messages: readonly ChatMessage[],
  queued: readonly ChatQueued[]
): boolean =>
  queued.some(({ files }) => files?.some(({ id }) => id === fileId) === true) ||
  messages.some(
    (message) =>
      (message.role === "user" || message.role === "unanswered") &&
      message.files?.some(({ id }) => id === fileId) === true
  );

/**
 * Retires an unused ready attachment `fileId` before a replacement upload
 * takes its place, unless a sent or queued question carries it. Returns
 * `true` once it is gone or no longer removable (carried or not found),
 * and `false` when removal failed transiently so a later retry or discard
 * can try again without blocking the replacement send.
 */
const retireUnused = async (
  session: Session,
  chatId: string,
  fileId: string,
  claimed: (id: string) => boolean
): Promise<boolean> => {
  if (claimed(fileId)) {
    return true;
  }
  try {
    await session.chats.removeFile(chatId, fileId);
    return true;
  } catch (error) {
    // Core refuses a file a question already carried (`agent.file_not_found`)
    // or one whose chat is gone: stop trying. Ready files aren't swept by
    // core, so keep the ID on transient failures (e.g. `agent.busy` or a
    // dropped socket) for the next retry or discard.
    const code = agentErrors.codeOf(error);
    return code === "agent.file_not_found" || code === "agent.chat_not_found";
  }
};

/**
 * What a new chat is first called: after its question's words, from which
 * core then names it (`named`), or of files alone after the first one with
 * a name, which stays. A pasted picture may have none.
 */
const firstTitleOf = (
  question: string,
  files: readonly PendingFile[]
): { title: string; named: boolean } => {
  const words = seedTitleOf(withoutFileReferences(question, files.length));
  const names = files.map(({ file }) => seedTitleOf(file.name));
  return {
    title:
      words || (names.find((name) => name !== "") ?? seedTitleOf(question)),
    named: words !== "",
  };
};

/** Whether an unused ready copy fits `willScale` without re-reading the file. */
const fitsReady = (sameChat: AttachedFile, willScale: boolean): boolean =>
  sameChat.scales === willScale ||
  (sameChat.payload === "original" && !willScale);

/** Retires `fileId` if set, returning it only when removal failed transiently. */
const tryRetire = async (
  session: Session,
  chatId: string,
  fileId: string | undefined,
  claimed: (id: string) => boolean
): Promise<string | undefined> =>
  fileId !== undefined &&
  !(await retireUnused(session, chatId, fileId, claimed))
    ? fileId
    : undefined;

/** Attaches one box file to `chatId`, reusing a ready copy or pending key only when its payload fits. */
const attachOne = async (
  session: Session,
  { id: boxId, file }: PendingFile,
  { chatId, model, attached, start, going, claimed }: AttachOptions
): Promise<string> => {
  const willScale = scalesForModel(model);
  const known = attached.get(boxId);
  const sameChat = known?.chatId === chatId ? known : undefined;
  const unused = (id: string | undefined): string | undefined =>
    id !== undefined && !claimed(id) ? id : undefined;
  const ready = unused(sameChat?.fileId);
  // Same scaling class, or already the original for a model that doesn't
  // scale: reuse without reading or re-decoding.
  if (
    sameChat !== undefined &&
    ready !== undefined &&
    fitsReady(sameChat, willScale)
  ) {
    const stale = unused(sameChat.retire);
    if (
      stale !== undefined &&
      stale !== ready &&
      (await retireUnused(session, chatId, stale, claimed))
    ) {
      const { retire: _retired, ...kept } = sameChat;
      attached.set(boxId, kept);
    }
    return ready;
  }
  const whole = new Uint8Array(await file.arrayBuffer());
  const bytes = await asRead(whole, model);
  const payload = await payloadMarkOf(whole, bytes);
  // Switching to a scaling model for a file that doesn't shrink (non-JPEG,
  // small photo, or decode fallback): the ready copy already matches.
  if (ready !== undefined && sameChat?.payload === payload) {
    attached.set(boxId, { ...sameChat, scales: willScale });
    return ready;
  }
  // Retire a superseded unused ready copy before uploading its replacement so
  // a chat at the 200-file cap has room. Keep the ID in `retire` only if
  // removal failed transiently, never as a reusable `fileId`.
  const pendingRetire = await tryRetire(
    session,
    chatId,
    ready ?? unused(sameChat?.retire),
    claimed
  );
  // Reuse a pending key only for identical bytes, or core's beginFile
  // refuses the checksum mismatch with agent.invalid_request.
  const key =
    sameChat?.fileId === undefined && sameChat?.payload === payload
      ? sameChat.key
      : crypto.randomUUID();
  const nextRetire = (id?: string) =>
    pendingRetire !== undefined && pendingRetire !== id
      ? { retire: pendingRetire }
      : {};
  attached.set(boxId, {
    chatId,
    key,
    payload,
    scales: willScale,
    ...nextRetire(),
  });
  const attaching = session.chats.attachFile(
    chatId,
    { name: file.name, bytes },
    key,
    start
  );
  going();
  const { id: fileId } = await attaching;
  attached.set(boxId, {
    chatId,
    key,
    payload,
    scales: willScale,
    fileId,
    ...nextRetire(fileId),
  });
  return fileId;
};

/**
 * Attaches the box's files `carried` to `chatId`, one at a time in the
 * order they were added, and answers their IDs there; one core took for
 * that chat already (a send that failed after it) is named again while
 * its payload still fits `model`, not sent twice, and one whose answer
 * was lost with the connection goes again with the same key only for
 * identical bytes, so core attaches it once. Each file is one large
 * message, which a ping waits behind: the heartbeat holds off while they
 * go (`hold`), or a slow upload would read as a dead connection. A photo
 * goes as `model` reads it (chat/picture-size.ts).
 */
const attachAll = async (
  session: Session,
  carried: readonly PendingFile[],
  options: AttachOptions
): Promise<string[]> => {
  const fileIds: string[] = [];
  const letGo = carried.length > 0 ? options.hold() : undefined;
  try {
    for (const pending of carried) {
      // oxlint-disable-next-line no-await-in-loop -- one at a time, in the order they were added
      fileIds.push(await attachOne(session, pending, options));
    }
  } finally {
    letGo?.();
  }
  return fileIds;
};

/**
 * `files` as the box takes them: at most as many as a question carries,
 * the first ones; any over that (`over`) stay out. Those in the words go
 * before those over them, as the words number them.
 */
const fitting = (
  files: readonly PendingFile[]
): { files: readonly PendingFile[]; over: readonly PendingFile[] } => {
  const kept = files.slice(0, chatFilesPerQuestionMax);
  return {
    files: [
      ...kept.filter(({ offset }) => offset !== undefined),
      ...kept.filter(({ offset }) => offset === undefined),
    ],
    over: files.slice(chatFilesPerQuestionMax),
  };
};

/** No model takes an effort, as before core says which do. */
const noModelEfforts: Readonly<Record<string, ModelEfforts>> = {};

/** Where a question goes when there is no chat yet, and what follows it. */
export interface AskOptions {
  /**
   * The new chat a question starts, named by the page, as the question
   * goes on its way: its page opens at once, and shows it. `named` where
   * core then names it from the question's words.
   */
  onChat?: (chatId: string, named: boolean) => void;
  /**
   * What the box's chat is about, in a subject's own slot
   * (chat/chat-subject.ts): said as its first question makes it so
   * (`ChatQuestion.about`), and, in one that stands, as what the person
   * has open (`ChatQuestion.viewing`).
   */
  subject?: ChatSubject;
  /**
   * What the person has open beside their own chat: said with each
   * question (`ChatQuestion.viewing`), and never what the chat is about.
   */
  viewing?: ChatSubject;
  /** What a new chat for this box is making. */
  make?: ChatMake;
  /**
   * Whether a question puts its chat in Plan mode (`ChatQuestion.planMode`):
   * an App's chat only, and none that core has in a mode already
   * (chat/cards/app-plan.ts).
   */
  planMode?: boolean;
  /** Separate Personal and Organization lists when Personal AI is active alongside org models. */
  personalModels?: readonly string[];
  organizationModels?: readonly string[];
  endpointLabels?: Readonly<Record<string, string>>;
}

/** A question the page offers, which starts a chat of its own. */
interface Starter {
  make: ChatMake | undefined;
  restore: boolean;
}

// Only Chat's start waits for core so its own box can take back a
// failed starter. Starters elsewhere open the chat with the question.
// A repair is an action whose turn the page may say is fixing what it
// shows (chat/chat-repairs.ts). One that wasn't sent goes again from the
// thread.
type Source = "box" | "action" | "repair" | "thread" | Starter;

const starterOf = (source: Source): Starter | undefined =>
  typeof source === "object" ? source : undefined;

/** Whether a question from `source` core doesn't take stays in the thread, as not sent; an action says so where it was pressed. */
const staysNotSent = (source: Source): boolean =>
  source === "box" ||
  source === "thread" ||
  starterOf(source)?.restore === false;

/** Keeps that the question with `key` asks for a repair, if `source` says so. */
const keepRepair = (source: Source, key: string): void => {
  if (source === "repair") {
    repairAsked(key);
  }
};

const noOptions: AskOptions = {};

// A workflow starter can be retried from the box. Send the same purpose
// with its question so the retry keeps both the chat and the request key.
const purposeFor = (
  source: Source,
  question: string,
  unsent: Unsent | undefined,
  defaultMake: ChatMake | undefined
): { make?: ChatMake } => {
  const retry =
    source === "box" && unsent?.question === question ? unsent.make : undefined;
  const make =
    typeof source === "object" ? source.make : (retry ?? defaultMake);
  return make === undefined ? {} : { make };
};

/**
 * All a question is asked with, as one text: its words, the chat, the
 * model and effort, its files, what it mentions, what it is about and
 * what the person has open. Two asks with the same are the same question.
 */
export const askedWith = (asked: {
  question: string;
  chatId: string | undefined;
  model: string | undefined;
  credential?: ChatQuestionCredential | undefined;
  effort: string | undefined;
  files: readonly string[];
  mentions: readonly unknown[];
  subject: unknown;
  viewing?: ChatSubject | undefined;
  make?: ChatMake;
  planMode?: true;
}): string => JSON.stringify(asked);

/**
 * What a question says of the page it is asked on. In a subject's own slot
 * (`AskOptions.subject`), its chat's first says what the chat is about, for
 * good: one that starts the chat, or is the first in one core has (`view`);
 * a later one only says what the person looks at. The first in a chat with a
 * teammate says whom it is with. In any other chat, each says what they look
 * at (`AskOptions.viewing`), if anything.
 */
const saidOf = (
  { subject, viewing }: Pick<AskOptions, "subject" | "viewing">,
  { loaded, messages }: Pick<ChatView, "loaded" | "messages">,
  start: ChatStart | undefined
): { about?: ChatAbout; viewing?: ChatSubject } => {
  if (start?.about !== undefined) {
    return { about: start.about };
  }
  if (subject === undefined) {
    return viewing === undefined ? {} : { viewing };
  }
  return start !== undefined || (loaded && messages.length === 0)
    ? { about: subject }
    : { viewing: subject };
};

/**
 * The key a question goes with (`ChatQuestion.key`): the one it failed to
 * send with when it is asked again with all the same (`asked`), so core
 * takes it once however often it is asked again, and answers the chat a
 * first try made, which may have reached core with only its answer lost on
 * the way; else a new one. Anything changed (another file, model, chat)
 * makes it a new question, which core takes as one.
 */
export const questionKeyFor = (
  unsent: Pick<Unsent, "key" | "asked"> | undefined,
  asked: string
): string => (unsent?.asked === asked ? unsent.key : crypto.randomUUID());

/** What `question`, taken back, is asked again with (`questionKeyFor`). */
const unsentOf = ({
  key,
  at,
  text: question,
  asked,
  chatId,
  make,
}: UnsentQuestion): Unsent => ({
  key,
  at,
  question,
  asked,
  chatId,
  ...(make === undefined ? {} : { make }),
});

/**
 * Forgets what failed to send from the draft at `draftKey` once the
 * question with `key` went: that one, or whichever its box held. One asked
 * beside the box leaves the question that failed there to be asked again.
 */
const unsentWent = (draftKey: string, key: string, fromBox: boolean): void => {
  if (fromBox || unsentAt(draftKey)?.key === key) {
    forgetUnsent(draftKey);
  }
};

/**
 * The chat a question with `key` goes to, and the start it goes with: the
 * box's chat, with its start while the tab is still starting it
 * (chat/chat-starts.ts); else a new chat the page names, the one a first try
 * named when it is asked again with the same key, which the question
 * starts under its own key (`ChatStart`).
 */
const chatFor = (
  chatId: string | undefined,
  unsent: Unsent | undefined,
  key: string,
  newChat: Omit<ChatStart, "key">
): { chatId: string; start: ChatStart | undefined } => {
  if (chatId === undefined) {
    return {
      chatId: unsent?.key === key ? unsent.chatId : crypto.randomUUID(),
      start: { key, ...newChat },
    };
  }
  const start = startOf(chatId);
  // One with a teammate was opened before anything was asked in it.
  return {
    chatId,
    start:
      start?.about === undefined ? start : { ...start, title: newChat.title },
  };
};

/**
 * Removes a starter's prompt from `draft` after a retry succeeds, only
 * when a prior failed send of that same starter restored it (`restored`).
 */
export const draftAfterStarter = (
  draft: Draft,
  question: string,
  restored: string | null
): Draft => {
  if (restored !== question) {
    return draft;
  }
  if (draft.text === question) {
    return emptyDraft;
  }
  const prefix = `${question}\n\n`;
  return draft.text.startsWith(prefix)
    ? { ...draft, text: draft.text.slice(prefix.length) }
    : draft;
};

/**
 * Whether the chat a subject's slot shows now was found while
 * its first question was being typed (the draft at `before`), and took it
 * (`giveNewDraft`): the box is the same one still.
 */
const tookNewDraft = (
  userId: string,
  slot: ChatSlot,
  before: string
): boolean => {
  const fresh = draftKeyOf(userId, undefined, slot);
  return slot !== "chat" && before === fresh && isEmptyAt(fresh);
};

/**
 * Whether question `here` is on its way, or core took it and the thread's
 * own copy is a moment away, with the turn it starts. The box is busy until
 * then: Stop would turn to Send and back as the answer starts, and what a
 * page asks for next would go while this one still does, and be let go of.
 */
const waitingForQuestion = (here: PendingQuestion | undefined): boolean =>
  here?.state === "sending" || (here?.state === "sent" && !here.queues);

const optionalOfferedFields = ({
  personalModels,
  organizationModels,
  endpointLabels,
  credential,
}: {
  personalModels: readonly string[] | undefined;
  organizationModels: readonly string[] | undefined;
  endpointLabels: Readonly<Record<string, string>> | undefined;
  credential: ChatQuestionCredential | undefined;
}) => ({
  ...(personalModels === undefined ? {} : { personalModels }),
  ...(organizationModels === undefined ? {} : { organizationModels }),
  ...(endpointLabels === undefined ? {} : { endpointLabels }),
  ...(credential === undefined ? {} : { credential }),
});

const optionalCredential = (credential: ChatQuestionCredential | undefined) =>
  credential === undefined ? {} : { credential };

/**
 * What the box to ask in needs, but what is typed and picked for it
 * (`useBoxDraft`): the model and effort, and asking in `chatId`, or in a new
 * chat named after the question.
 */
export const useAsk = (
  chatId: string | undefined,
  /** The models a question may name, once core has said which. */
  models: readonly string[] | undefined,
  /** The efforts each of `models` takes (`chats.offered()`). */
  efforts: Readonly<Record<string, ModelEfforts>> = noModelEfforts,
  /** Which of the tab's open chats a new chat becomes. */
  slot: ChatSlot = "chat",
  {
    onChat,
    subject,
    viewing,
    make,
    planMode = false,
    personalModels,
    organizationModels,
    endpointLabels,
  }: AskOptions = noOptions
) => {
  const { t } = useLingui();
  const { identity } = useRouteContext({ from: "/_shell" });
  const { busy, failure, run } = useCoreAction();
  const holdHeartbeat = useHoldHeartbeat();
  const holdAlive = useHoldAlive();
  // Why dictating into the text stopped on its own, kept with it: the box
  // it stopped in may have gone (dictation.ts).
  const [stopped, setStopped] = useState<Problem>();
  const stopNote: StopNote = [stopped, setStopped];
  // Each chat's draft has its files (drafts.ts): the personal chat's never
  // go to New app, nor an App's chat's to the personal one.
  const draftKey = draftKeyOf(identity.userId, chatId, slot);
  const changeDraft = (change: (now: Draft) => Draft): void => {
    changeDraftAt(draftKey, change);
  };
  // Two picker or editor changes can arrive before React draws either:
  // each starts from the files as the last left them.
  const changeFiles = (
    update: (now: readonly PendingFile[]) => readonly PendingFile[]
  ) => {
    keepDraftFiles(draftKey, update(draftFilesAt(draftKey)));
  };
  // Why a file the person chose stays out of the box.
  const [fileProblem, setFileProblem] = useState<string>();
  // Why a starter's question didn't go, until the next is sent.
  const [returnedWhy, setReturnedWhy] = useState<string>();
  // The chat what is typed belongs to, and the chat a question asked here
  // made: the box is that one's still once it opens.
  const [draftOf, setDraftOf] = useState(draftKey);
  const [made, setMade] = useState<string>();
  // Which box the draft is in: another once the box shows another chat's
  // draft, the same when a question made the chat it shows from its own.
  const [box, setBox] = useState(0);
  if (draftKey !== draftOf) {
    setDraftOf(draftKey);
    if (
      chatId === undefined ||
      (chatId !== made && !tookNewDraft(identity.userId, slot, draftOf))
    ) {
      setBox(box + 1);
      setFileProblem(undefined);
      setStopped(undefined);
      setReturnedWhy(undefined);
    }
    // Come back to later, the chat made here is a chat as any other.
    setMade(undefined);
  }
  // The starter prompt this box restored after a failed send, so retrying
  // that starter removes only what we restored and never text typed by hand.
  const restoredStarter = useRef<string | null>(null);
  // The question on its way here (pending-question.ts), and the box's own ID.
  const owner = useId();
  const here = usePending(chatId);
  const { view, gone } = useFollowedChat(chatId);
  const { messages, queued, running } = view;
  const reconnecting = useReconnecting(busy || running);
  // Core's copy is in the thread: it is no longer on its way, nor not sent,
  // where a try whose answer was lost had reached core all the same.
  const questions = useQuestions(chatId);
  useEffect(() => {
    for (const each of questions) {
      if (each.state !== "sending" && taken(each, messages, queued)) {
        forgetQuestion(each);
        for (const { id } of each.files) {
          attachedFiles.delete(id);
        }
      }
    }
  }, [questions, messages, queued]);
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
  const shown = resolveChoice(models ?? [], efforts, choice, {
    ...(personalModels === undefined ? {} : { personal: personalModels }),
    ...(organizationModels === undefined
      ? {}
      : { organization: organizationModels }),
  });
  const { model, credential, effort } = shown;
  // What a question names to core: an effort only where the person chose
  // it; at the model's default, none, which core applies itself and
  // lowers for a chat's first question that only greets.
  const asksEffort = chosenEffort(shown, choice);
  const choose = (chosen: ModelChoice): void => {
    setChoice(chosen);
    writeChoice(identity.userId, chosen);
  };
  // One question at a time: a second click on Send or Try again while one
  // is on its way would ask it twice. A ref, as `busy` is only seen on the
  // next render.
  const sending = useRef(false);
  const attach = (
    chosen: readonly File[],
    insert?: (added: readonly PendingFile[]) => void
  ): void => {
    const problems = chosen.flatMap((file) => problemOf(file) ?? []);
    const added = chosen
      .filter((file) => problemOf(file) === undefined)
      .map((file) => ({ id: crypto.randomUUID(), file }));
    const room = chatFilesPerQuestionMax - draftFilesAt(draftKey).length;
    const accepted = added.slice(0, Math.max(0, room));
    // A picture stands over the words, as itself; another file goes at the cursor.
    const inWords =
      insert === undefined
        ? []
        : accepted.filter(({ file }) => pictureType(file) === undefined);
    const over = accepted.filter((each) => !inWords.includes(each));
    if (over.length > 0) {
      changeFiles((now) => [...now, ...over]);
    }
    // Only a committed editor change adds a file to the words. The editor may
    // reject or shorten the insertion at its character limit.
    insert?.(inWords);
    setFileProblem(
      added.length > room
        ? failureText(agentErrors.create("agent.too_many_files"))
        : problems[0]
    );
  };
  const discard = (id: string): void => {
    // Core took it already (a send that failed after it): removed there
    // too, so it holds none of the chat's places for files.
    const known = attached.get(id);
    attached.delete(id);
    setFileProblem(undefined);
    if (known === undefined) {
      return;
    }
    const ids = [known.fileId, known.retire].filter(
      (fileId, index, list): fileId is string =>
        fileId !== undefined &&
        list.indexOf(fileId) === index &&
        !(known.chatId === chatId && isCarried(fileId, messages, queued))
    );
    if (ids.length > 0) {
      void run(async (session) => {
        for (const fileId of ids) {
          // oxlint-disable-next-line no-await-in-loop -- at most two IDs, one chat
          await session.chats.removeFile(known.chatId, fileId);
        }
      });
    }
  };
  /**
   * Sends `asked`, a question just asked or one from the thread that wasn't
   * sent (`source`), as its record says and nothing else: what the box
   * holds, the model chosen and the page open may have changed since.
   */
  const sendOnItsWay = async (
    asked: PendingQuestion,
    source: Source,
    {
      coreNames,
      askedNext,
    }: {
      /** Core names the chat it starts from its words. */
      coreNames: boolean;
      /** All it is asked with where it is asked again, if not from the thread. */
      askedNext: string;
    }
  ): Promise<boolean> => {
    sending.current = true;
    setReturnedWhy(undefined);
    const { chatId: askedIn, key, text: question, files: carried } = asked;
    const start = startOf(askedIn);
    const starter = starterOf(source);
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
      if (!starter) {
        moveNewDraft(identity.userId, slot, askedIn);
      }
      if (activeChat(slot) === undefined) {
        setActiveChat(askedIn, slot);
      }
      onChat?.(askedIn, coreNames);
    };
    const askIn = async (session: Session): Promise<void> => {
      const fileIds = await attachAll(session, carried, {
        chatId: askedIn,
        model: asked.told.model,
        attached,
        hold: holdHeartbeat,
        start,
        going,
        claimed: (fileId) =>
          chatId === askedIn && isCarried(fileId, messages, queued),
      });
      const named = chatMentionsOf(asked.mentions);
      const sent = session.chats.send(askedIn, {
        ...asked.told,
        text: question,
        ...(fileIds.length === 0 ? {} : { files: fileIds }),
        ...(named.length === 0 ? {} : { mentions: named }),
        ...(start === undefined ? {} : { start }),
        key,
      });
      if (starter?.restore !== true) {
        going();
      }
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
    // Why it failed, and whether the same question may go through on
    // another try, kept with the question in the thread.
    let failed: NotSent | undefined;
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
      staysNotSent(source)
        ? (reason, error) => {
            if (starter === undefined || opened) {
              failed = {
                why: whyNotSent(error),
                mayPass: mayPass(error) && mayGoAgain(asked),
              };
            } else {
              // No session to send on. The starter is still on screen.
              setReturnedWhy(reason);
            }
          }
        : undefined,
      { repeatable: true }
    );
    letGo();
    sending.current = false;
    if (sent === undefined) {
      if (failed === undefined) {
        forgetQuestion(asked);
        // Shown where it was pressed.
        const next = starter ? chatId : askedIn;
        keepUnsent(draftKeyOf(identity.userId, next, slot), {
          key,
          at: asked.at,
          question,
          asked: askedNext,
          chatId: askedIn,
          ...(asked.make === undefined ? {} : { make: asked.make }),
        });
      } else {
        settleQuestion(asked, failed);
        const { why } = failed;
        announce(t`Not sent. ${why}`, "assertive");
      }
      if (starter && !opened) {
        // This chat never opened. Keep the retry key here, and keep any
        // words typed before or during the attempt below the starter.
        startRefused(askedIn);
        if (starter.restore) {
          changeDraft((now) => {
            const already =
              now.text === question || now.text.startsWith(`${question}\n\n`);
            if (!already) {
              restoredStarter.current = question;
            }
            if (already) {
              return now;
            }
            return {
              ...now,
              text: now.text === "" ? question : `${question}\n\n${now.text}`,
            };
          });
        }
        return false;
      }
      going();
      if (refused) {
        forgetStart(askedIn);
        startRefused(askedIn);
      } else {
        startTried(askedIn);
      }
      return false;
    }
    unsentWent(draftKey, key, source === "box");
    if (starter?.restore === true) {
      const restored = restoredStarter.current;
      restoredStarter.current = null;
      changeDraft((now) => draftAfterStarter(now, question, restored));
    } else if (source === "box") {
      restoredStarter.current = null;
    }
    going();
    chatMade(askedIn);
    forgetStart(askedIn);
    for (const { id } of carried) {
      attached.delete(id);
    }
    // Taken: drawn until core's copy is in the thread.
    settleQuestion(asked, "sent");
    return true;
  };
  /** `ask`, from the moment the box lets go of the question. */
  const askOnItsWay = async (
    question: string,
    carried: readonly PendingFile[],
    mentioned: readonly BoxMention[],
    source: Source,
    planned: boolean,
    draftText: string
  ): Promise<boolean> => {
    if (sending.current || otherOnItsWay) {
      return false;
    }
    const fromBox = source === "box";
    const starter = starterOf(source);
    const before = unsentAt(draftKey);
    const purpose = purposeFor(source, question, before, make);
    const named = chatMentionsOf(mentioned);
    /** All it is asked with, in chat `at`; none: a new one. */
    const askedAt = (at: string | undefined): string =>
      askedWith({
        question,
        chatId: at,
        model,
        credential,
        effort: asksEffort,
        files: carried.map(({ id }) => id),
        mentions: named,
        subject,
        viewing,
        ...purpose,
        ...(planned ? { planMode: true as const } : {}),
      });
    // The same question goes with the same key (`questionKeyFor`), while
    // core knows it by that.
    const known = before !== undefined && mayGoAgain(before);
    const key = questionKeyFor(known ? before : undefined, askedAt(chatId));
    keepRepair(source, key);
    const { title, named: coreNames } = firstTitleOf(question, carried);
    const { chatId: askedIn, start } = chatFor(chatId, before, key, {
      title,
      ...purpose,
    });
    if (start !== undefined) {
      starting(askedIn, start);
    }
    // The thread shows the question at once, and the box lets go of it.
    const asked: PendingQuestion = {
      chatId: askedIn,
      userId: identity.userId,
      text: question,
      draftText,
      mentions: mentioned,
      files: carried,
      at: before?.key === key ? before.at : new Date().toISOString(),
      queues: running,
      key,
      told: {
        model,
        ...optionalCredential(credential),
        ...(asksEffort === undefined ? {} : { effort: asksEffort }),
        ...saidOf({ subject, viewing }, view, start),
        ...(planned ? { planMode: true } : {}),
      },
      asked: askedAt(askedIn),
      ...purpose,
      ...(start === undefined ? {} : { start }),
      owner,
      state: "sending",
    };
    askQuestion(asked);
    if (fromBox) {
      // Clears the box only of what was sent from it: asking again sends
      // an earlier question, and a draft the person started stays.
      changeDraft((now) => (now.text === draftText ? emptyDraft : now));
      changeFiles((now) => now.filter((each) => !carried.includes(each)));
    }
    return await sendOnItsWay(asked, source, {
      coreNames,
      // A starter is pressed again where it is; anything else is asked
      // again in the chat it went to, which opens with it.
      askedNext: starter ? askedAt(chatId) : asked.asked,
    });
  };
  /**
   * Asks `question`: true once core took it, false when it was not sent.
   * From the box, a question that fails stays in the thread as not sent.
   * Until then the question, its files and why it failed are in this page
   * alone: no navigation loads the page anew meanwhile (core/newer-build.ts),
   * that of its chat's page opening as it failed included, which goes
   * client-side as it starts, so that page shows the question. With
   * `planned`, it puts its chat in Plan mode, as a comment on a plan does.
   */
  const ask = async (
    question: string,
    carried: readonly PendingFile[] = [],
    mentioned: readonly BoxMention[] = [],
    source: Source = "action",
    planned: boolean = planMode,
    /** The box's own words for it (`PendingQuestion.draftText`). */
    draftText: string = question
  ): Promise<boolean> => {
    // Let go of however it ends, a throw included (React Compiler takes
    // no `try` with a `finally` alone).
    const arrived = onItsWay();
    return await askOnItsWay(
      question,
      carried,
      mentioned,
      source,
      planned,
      draftText
    ).finally(arrived);
  };
  /** Sends `question`, not sent, again as the same one. */
  const sendAgain = async (question: UnsentQuestion): Promise<void> => {
    const arrived = onItsWay();
    const asked: PendingQuestion = {
      ...question,
      queues: running,
      owner,
      again: true,
      state: "sending",
    };
    askQuestion(asked);
    await sendOnItsWay(asked, "thread", {
      coreNames: false,
      askedNext: asked.asked,
    }).finally(arrived);
  };
  /** Puts `question`, not sent, back into the box, over what it holds. */
  const intoBox = (question: UnsentQuestion): void => {
    const { userId } = identity;
    const into = gone === true ? undefined : question.chatId;
    const key = draftKeyOf(userId, into, slot);
    if (into !== undefined) {
      // Sent again as it was, it goes with the same key.
      keepUnsent(key, unsentOf(question));
    }
    const back = takenBack(
      question,
      draftFor(userId, into, slot),
      draftFilesAt(key)
    );
    const { files: fit, over } = fitting(back.files);
    keepDraftFiles(key, fit);
    keepDraft(userId, into, slot, back.draft);
    for (const { id } of over) {
      discard(id);
    }
    if (over.length > 0) {
      setFileProblem(failureText(agentErrors.create("agent.too_many_files")));
    }
  };
  /**
   * Takes `question`, not sent, back into its chat's box (`intoBox`);
   * into a new chat's once core has the question's own no more (`gone`),
   * with all that wasn't sent there, as the person leaves that chat.
   * Pressed twice, once.
   */
  const takeBack = (question: UnsentQuestion): void => {
    const all =
      gone === true
        ? questionsIn(question.chatId).filter(isUnsent).toReversed()
        : [question];
    for (const each of all) {
      if (forgetQuestion(each)) {
        intoBox(each);
      }
    }
    if (gone === true && slot !== "chat") {
      // Not an older chat about the same, which would hide what came back.
      startAfresh(slot);
    }
  };
  // What was queued behind the answer stays in the chat, not answered:
  // the box is left as it is.
  const stop = async (id: string): Promise<void> => {
    await run(async (session) => {
      await session.chats.cancel(id);
    });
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
        ...optionalCredential(credential),
        ...(asksEffort === undefined ? {} : { effort: asksEffort }),
      });
    });
    sending.current = false;
  };
  /** Puts chat `id` in `mode`, for every question from now on: whether it is. */
  const setMode = async (id: string, mode: ChatMode): Promise<boolean> =>
    (await run(
      async (session) => {
        await session.chats.setMode(id, mode);
        return true;
      },
      undefined,
      { repeatable: true }
    )) === true;
  /**
   * Approves chat `id`'s plan (`ChatsApi.approvePlan`), which its agent then
   * builds, with the model and effort chosen now, in the person's words
   * (`text`): whether core took it, however often it is pressed.
   */
  const approve = async (
    id: string,
    { callId, revision }: Pick<ChatPlanStanding, "callId" | "revision">,
    said: string
  ): Promise<boolean> => {
    if (model === undefined) {
      return false;
    }
    const took = await run(
      async (session) => {
        await session.chats.approvePlan(id, {
          plan: callId,
          revision,
          text: said,
          model,
          ...optionalCredential(credential),
          ...(asksEffort === undefined ? {} : { effort: asksEffort }),
        });
        return true;
      },
      undefined,
      { repeatable: true }
    );
    return took === true;
  };
  /**
   * Asks chat `id`'s last question again, `asked`. Build it goes on with
   * what it made (`ChatsApi.build`) until the agent has it. From then on,
   * and for any other question, core asks it again itself
   * (`ChatsApi.askAgain`), held to what the turn that took it might change,
   * as core kept it: what was made, what an approval covers, or anything
   * its person may. Never sent as a new question, which would be held to
   * nothing it ran under, as one asked inside Build it's turn was.
   */
  const askAgain = async (
    id: string,
    asked: Extract<ChatMessage, { role: "user" }>
  ): Promise<void> => {
    const { text: said, built } = asked;
    if (model === undefined || sending.current) {
      return;
    }
    sending.current = true;
    const by = {
      model,
      ...optionalCredential(credential),
      ...(asksEffort === undefined ? {} : { effort: asksEffort }),
    };
    await run(async (session) => {
      if (built !== undefined) {
        try {
          await session.chats.build(id, {
            plan: built.plan,
            text: said,
            ...by,
          });
          return;
        } catch (error) {
          // The agent has it: asked again, held to what was made.
          if (agentErrors.codeOf(error) !== "agent.plan_not_found") {
            throw error;
          }
        }
      }
      await session.chats.askAgain(id, by);
    });
    sending.current = false;
  };
  return {
    composer: {
      chatId,
      /** Where what is typed and picked is kept, which the box reads (`useBoxDraft`). */
      draftKey,
      onText: (typed: string) => {
        changeDraft((now) => ({ ...now, text: typed }));
        // Changed since it failed to send: whatever is sent next is a new
        // question, even in the same words.
        if (unsentAt(draftKey)?.question !== typed) {
          forgetUnsent(draftKey);
        }
      },
      stopNote,
      onMentions: (named: readonly BoxMention[]) => {
        changeDraft((now) => ({ ...now, mentions: named }));
      },
      models,
      model,
      ...optionalOfferedFields({
        personalModels,
        organizationModels,
        endpointLabels,
        credential,
      }),
      onModel: (chosen: string, chosenCredential?: ChatQuestionCredential) => {
        choose(switchModel(efforts, shown, chosen, chosenCredential));
      },
      efforts,
      effort,
      onEffort: (
        chosenModel: string,
        chosen: ModelEffort,
        chosenCredential?: ChatQuestionCredential
      ) => {
        choose({
          model: chosenModel,
          ...optionalCredential(chosenCredential),
          effort: chosen,
        });
      },
      busy: busy || waitingForQuestion(here),
      failure: fileProblem ?? failure ?? returnedWhy,
      reconnecting,
      onAttach: attach,
      onInlineFiles: (next: readonly PendingFile[]) => {
        const current = draftFilesAt(draftKey);
        if (next.length === 0 && current.length === 0) {
          return;
        }
        for (const each of current) {
          if (
            each.offset !== undefined &&
            !next.some(({ id }) => id === each.id)
          ) {
            discard(each.id);
          }
        }
        changeFiles((now) => [
          ...next,
          ...now.filter((each) => each.offset === undefined),
        ]);
      },
      onRemoveFile: (id: string) => {
        changeFiles((now) => now.filter((each) => each.id !== id));
        discard(id);
      },
      onSend: (
        question: string,
        { text, mentions, files }: Draft & { files: readonly PendingFile[] }
      ) => {
        setFileProblem(undefined);
        void ask(question, files, mentions, "box", planMode, text);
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
    /** What a question core didn't take can do, in the thread. */
    notSent: {
      /**
       * False while another is on its way, which it would pass. One core may
       * know no more, in a tab left open, is only to be taken back from then on.
       */
      onRetry: (question: UnsentQuestion): boolean => {
        const free = !sending.current && !otherOnItsWay;
        if (free && mayGoAgain(question)) {
          void sendAgain(question);
        } else if (free) {
          settleQuestion(question, { ...question.state, mayPass: false });
        }
        return free;
      },
      onEdit: takeBack,
    },
    opening: made !== undefined,
    /**
     * Changes when the box shows another chat's draft, not when a question
     * made the chat it shows: the box's editor starts afresh with it.
     */
    box,
    sendNow,
    continueTurn,
    setMode,
    approve,
    askAgain,
  };
};

/**
 * `composer` with what the person typed and picked for it. Only what draws
 * the box reads this: it changes with every key, and whatever reads it is
 * drawn again each time, so `useAsk` itself, which the whole shell and the
 * thread stand under (chat/global-chat.tsx), leaves it out.
 */
export const useBoxDraft = <
  C extends Pick<ReturnType<typeof useAsk>["composer"], "draftKey" | "onSend">,
>(
  composer: C
) => {
  const { text, mentions } = useDraft(composer.draftKey);
  const files = useDraftFiles(composer.draftKey);
  return {
    ...composer,
    text,
    mentions,
    files: files
      .filter((each) => each.offset === undefined)
      .map(({ id, file }) => ({
        id,
        name: file.name,
        bytes: file.size,
        file,
      })),
    inlineFiles: files.filter((each) => each.offset !== undefined),
    // What goes, and is cleared, is what the box shows as it is sent: words
    // another tab wrote meanwhile stay.
    onSend: (question: string) => {
      composer.onSend(question, { text, mentions, files });
    },
  };
};
