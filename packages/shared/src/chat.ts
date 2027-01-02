import { z } from "zod";

import type { ChatSavedMemory } from "./brain-memories.ts";
import type { WebSearchRequest } from "./capability.ts";
import type { ChatAsked, ChatSecretRequest } from "./chat-asks.ts";
import type { ChatFile, ChatFileInput } from "./chat-files.ts";
import type {
  ChatHeldStep,
  HeldAppCall,
  ChatHeldDecision,
  ChatHeldAnswer,
} from "./chat-held.ts";
import type {
  ShownMention,
  ChatMention,
  MentionablePerson,
  MentionableConnector,
} from "./chat-mentions.ts";
import { chatMakeSchema } from "./chat-plans.ts";
import type {
  KeptChatMake,
  ChatBuilt,
  ChatPlanNeed,
  ChatPlanned,
  ChatAppPlanned,
  ChatSoul,
  ChatPlanApproval,
  ChatBuild,
} from "./chat-plans.ts";
import type {
  ChatDocumentWritten,
  ChatSheetFormat,
  ChatSteps,
  ChatTextFormat,
  ChatWorkWritten,
} from "./chat-task.ts";
import type { ChatCode, ChatToolCall, ChatToolEvent } from "./chat-tools.ts";
import type { ChatConnectionProposal } from "./connector-catalog.ts";
import type { DependencyRequest } from "./dependencies.ts";
import type { PendingAction } from "./held-actions.ts";
import type { HeldStart } from "./held-starts.ts";
import type {
  ModelErrorCode,
  ModelWait,
  ChatQuestionCredential,
  ModelEffort,
  OfferedModels,
} from "./models.ts";
import type { RoutineAnswer, RoutineAsk } from "./routines.ts";
import { chatTeammateSchema } from "./subject.ts";
import type { ChatAbout, ChatSubjectKind, ChatSubject } from "./subject.ts";
import type {
  NameProposal,
  NoteProposal,
  SoulYes,
  SoulMade,
} from "./teammates.ts";
import type { ThinkingStep } from "./thinking.ts";
import type { WebSource } from "./web-sources.ts";

// A person's chats with the organization's agent, as the frontend sees them
// (core's chat/rpc.ts). Each chat belongs to the person who made it: only
// they list, rename, delete, ask in or follow it.

/** The longest a chat's title may be. */
export const chatTitleMaxLength = 200;

/** A chat's title: what the person, or their first question, named it. */
export const chatTitleSchema = z.string().trim().min(1).max(chatTitleMaxLength);

/** The longest seed (`seedTitleOf`), in UTF-16 units, its ellipsis included. */
const seedMaxLength = 80;

/**
 * A new chat's first title, its seed: the start of its first question
 * without its references to files (`withoutFileReferences`), which the page
 * names the chat with as it makes it; of files alone, the first one's name,
 * which core leaves as it is. Core names it anew
 * from that question in the background, only while it is still this
 * (core's chat/titles.ts), so the page and core must make the same seed,
 * and it must be the title the chat keeps of it:
 * - its first line trimmed, as `chatTitleSchema` keeps it (a space before
 *   the next line, the `\r` of a `\r\n`), without a leading quote mark
 *   (`> `);
 * - well-formed: SQLite keeps a lone half of a two-unit character as
 *   bytes it reads back as three replacement characters;
 * - past {@link seedMaxLength} units, its first 79 with "…", or 78 when
 *   the 79th is the first half of a pair: cut between code points, the
 *   same on every engine, as a cut between graphemes (Unicode's version
 *   of each engine's ICU) is not. A flag or a family at the cut shows in
 *   part until the title replaces it.
 */
export const seedTitleOf = (question: string): string => {
  const line = (question.trim().split("\n")[0] ?? "")
    .trim()
    .replace(/^>\s+/u, "")
    .toWellFormed();
  if (line.length <= seedMaxLength) {
    return line;
  }
  const last = seedMaxLength - 2;
  const end = (line.codePointAt(last) ?? 0) > 0xff_ff ? last : last + 1;
  return `${line.slice(0, end)}…`;
};

/** A chat in the person's list. */
export interface ChatSummary {
  id: string;
  title: string;
  /** When it was made (ISO 8601). */
  createdAt: string;
  /**
   * When it last had a message, or when it was made before it had any
   * (ISO 8601): what `ChatsApi.list` orders by, the most recent first.
   */
  lastAt: string;
  /** Whether its agent is working on a question now. */
  running: boolean;
  /**
   * Whether its answer waits on its person's OK of a change instead: never
   * while `running`.
   */
  waiting: boolean;
  /**
   * Whether an answer came that its person hasn't seen (`markRead`), now
   * that its agent is done working on it: never while `running` or
   * `waiting`.
   */
  unread: boolean;
  /** What it was started to make, for good; null for any other chat. */
  make: KeptChatMake | null;
  /** The agent ID recorded by a past setup chat, if any. */
  madeAgentId: string | null;
  /**
   * Whether its person archived it: out of `list`, unless asked for
   * (`ChatListOptions`), and otherwise a chat as any other.
   */
  archived: boolean;
  /**
   * The App or workflow it is about, or the teammate it is with, for good
   * (`ChatBinding.about`); null for a chat about nothing in particular. A
   * copy for lists: what the chat's own record said last, and before its
   * first question the teammate it was started with (`ChatStart.about`).
   */
  about: ChatAbout | null;
  /** Whether it is in Plan mode (`ChatBinding.mode`), as that copy says. */
  planMode: boolean;
}

/**
 * The most chats a page of the person's list holds (`ChatsApi.list`, and
 * `ChatsApi.watchList`'s first update): a shorter page is the last.
 */
export const chatListPage = 50;

/**
 * Where a chat stands in the person's list (`ChatSummary`'s `lastAt` and
 * `id`): the list goes by when each was last active, the most recent
 * first, and by ID, the higher first, between two active in the same
 * millisecond, so every chat has a place of its own.
 */
export const chatListPlaceSchema = z.strictObject({
  lastAt: z.iso.datetime(),
  id: z.string(),
});

export type ChatListPlace = z.infer<typeof chatListPlaceSchema>;

/**
 * Whether `a` comes before `b` in the person's list (`ChatListPlace`):
 * below 0 if it does, above if it comes after, as `toSorted` takes it.
 * ISO 8601 times of one form order as their text does.
 */
export const listOrder = (a: ChatListPlace, b: ChatListPlace): number => {
  if (a.lastAt !== b.lastAt) {
    return a.lastAt > b.lastAt ? -1 : 1;
  }
  if (a.id === b.id) {
    return 0;
  }
  return a.id > b.id ? -1 : 1;
};

/** Which of the person's chats `ChatsApi.list` gives. */
export const chatListOptionsSchema = z
  .object({
    /** Only those the person archived (`ChatsApi.archive`); else only the rest. */
    archived: z.boolean().optional(),
    /**
     * Only those after this place in the list (`ChatListPlace`): the next
     * page after a chat the page has. A chat that became active since
     * moved up, out of what comes after, so none comes twice.
     */
    before: chatListPlaceSchema.optional(),
  })
  .strict();

export type ChatListOptions = z.infer<typeof chatListOptionsSchema>;

/** Which of the person's chats `ChatsApi.listForSubject` gives. */
export const subjectChatsOptionsSchema = chatListOptionsSchema.extend({
  /**
   * Of their chats with a teammate, only those they asked something in
   * themselves, or went on with (Continue, Try again): never one that only
   * their routine or another chat of theirs asked in. Allow alone doesn't
   * make such a chat theirs: a daily routine may ask for it every time.
   */
  asked: z.boolean().optional(),
});

export type SubjectChatsOptions = z.infer<typeof subjectChatsOptionsSchema>;

/**
 * How a chat's questions are answered: `plan`, where its agent only reads
 * and plans until its person approves the plan or leaves Plan mode, or
 * `default`, where it changes what its person asks.
 */
export const chatModes = ["default", "plan"] as const;

export type ChatMode = (typeof chatModes)[number];

/**
 * Where the chat's latest plan of a change to its App stands
 * (`ChatAppPlanned`): `pending` while it waits for its person to approve
 * it; `approved` from then on, built by the turn its approval started; and
 * `cancelled` once Plan mode was left without approving it.
 */
export interface ChatPlanStanding {
  /** The call that wrote the plan. */
  callId: string;
  state: "pending" | "approved" | "cancelled";
  /** The revision of the App's draft an approval counts for: what approving names. */
  revision: number;
  /**
   * What changed in the draft since the plan was written or last approved,
   * by path (`definition` for the data model), oldest name first: for its
   * person to see before they approve it at `revision`. Empty for none.
   */
  changed: string[];
}

/**
 * What a chat is about, how its questions are answered, and where its
 * latest plan stands: the chat's own record, which core goes by whatever
 * page asks.
 */
export interface ChatBinding {
  /**
   * The App or workflow it is about, the only one its agent changes
   * besides what the chat itself made; or the teammate it is with, who
   * answers in it. Set once, never changed. Null for a chat about nothing
   * in particular.
   */
  about: ChatAbout | null;
  mode: ChatMode;
  /** None before its agent wrote one. */
  plan: ChatPlanStanding | null;
  /**
   * The Soul it is with had no set work yet as the chat began, and asked its
   * own person what to help with. Set once: that stands over the chat also
   * once the Soul has work.
   */
  askedFirst?: true;
}

/**
 * Where a search was found in what was said in a chat: the words just
 * before it, what matched as it was said, and the words after it; cut
 * ends carry an ellipsis.
 */
export interface ChatSearchSnippet {
  before: string;
  found: string;
  after: string;
}

/** A chat a search found (`ChatsApi.search`). */
export interface ChatSearchHit {
  chat: ChatSummary;
  /**
   * Where it was said, for a chat whose title doesn't hold every word
   * searched for; null for one it does.
   */
  said: ChatSearchSnippet | null;
}

/**
 * What a chat worked on (`ChatUpdate.worked`): an App or workflow whose
 * draft its agent wrote, or which its Build it made, when it last did,
 * and in which code step or tool call (`ChatCode.callId`,
 * `ChatToolCall.callId`), or by which plan (`ChatPlanned.callId`), where
 * the chat's thread shows it.
 */
export interface ChatWork {
  kind: ChatSubjectKind;
  id: string;
  /** When the chat's agent last wrote it (ISO 8601). */
  updatedAt: string;
  callId: string | null;
}

/** How one of the agent's responses ended. */
export type ChatReplyEnd =
  /** It answered, or asked for code to run. */
  | "done"
  /** It hit the model's output limit. */
  | "cut_off"
  | "cancelled"
  | "failed";

/**
 * What one of the agent's replies used, as the model gateway counted it:
 * counts only, never content. The prompt it was sent is `input` and the
 * cache's (`cacheRead`, `cacheWrite`) together: how full the model's
 * window was, against `contextWindow`.
 */
export interface ChatReplyUsage {
  /** Prompt tokens neither read from nor written to the provider's cache. */
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** US dollars, at the prices the gateway charges budgets by. */
  cost: number;
  /** The model's context window, in tokens; null when core doesn't know it. */
  contextWindow: number | null;
}

/**
 * A chat the page starts (`ChatQuestion.start`): the page names it, by a
 * UUID of its own as its ID, and the question that starts it makes it,
 * as T3 Code and the AI SDK's chat template name a new thread in the
 * browser. Its page opens, and shows the question, before core answered.
 * `key`, a UUID the page makes for starting it, makes it once: a repeat
 * (sent again on a new connection, from a second tab) finds the chat it
 * made. An ID core has already, anyone's (a chat's, or a deleted one's),
 * or a key another start made a chat with, is `agent.chat_not_found`:
 * a start never takes over a chat. From "Make something", with what to
 * make (`make`), which it keeps. One with a teammate names it (`about`), so
 * the chat is out of the person's ordinary list (`ChatsApi.list`) from the
 * start, also one a file starts: only its first question
 * (`ChatQuestion.about`) settles whom the chat is with. Like all a start
 * says, kept as the chat is made: a repeat changes none of it.
 */
export const chatStartSchema = z.strictObject({
  key: z.uuid(),
  title: chatTitleSchema,
  make: chatMakeSchema.optional(),
  about: chatTeammateSchema.optional(),
});

export type ChatStart = z.infer<typeof chatStartSchema>;

/**
 * What the model thought before it answered, as its provider let it be
 * shown: its own words, or a summary of them (OpenAI's). A redacted part
 * (Anthropic's safety filters) shows nothing, but its time counts.
 */
export interface ChatReasoning {
  /** Its parts, joined; empty when the provider showed none of it. */
  text: string;
  /**
   * How long it thought, in milliseconds, from its first word to its last
   * (core's clock, as the answer streamed in); null for a reply core kept
   * before it timed it.
   */
  ms: number | null;
}

/** The reactions at hand under an answer; any other emoji comes from the full grid. */
export const chatReactions = ["👍", "❤️", "😂", "😮", "🙏", "👀"] as const;

/** How a person reacted to an answer in their own chat. */
export interface ChatRating {
  /** One emoji (`isOneEmoji`). */
  value: string;
}

/** The reply a Soul put on its desk: to whom, and its draft, or null where the person doesn't check its drafts. */
export const chatReplySchema = z.object({
  draftId: z.string().nullable(),
  subject: z.string(),
  to: z.string().nullable(),
});

export type ChatReply = z.infer<typeof chatReplySchema>;

/**
 * One stored message of a chat, oldest first by `id`. The agent's
 * instructions and the APIs it was shown aren't among them.
 */
export type ChatMessage =
  | {
      id: number;
      role: "user";
      text: string;
      mentions?: ShownMention[];
      /** The files the question carried, in the order they were attached. */
      files?: ChatFile[];
      /**
       * For the person's Build it (`ChatsApi.build`): the plan it built,
       * by its call, and what that made, which the thread shows being
       * built from here on.
       */
      built?: ChatBuilt & { plan: string };
      /**
       * Asked in Plan mode (`ChatQuestion.planMode`): its turn only read
       * and planned.
       */
      planMode?: true;
      /**
       * Another chat of the person's asked it, for a part of its work: none
       * of its words are theirs, which the thread says over it.
       */
      fromChat?: true;
      /**
       * The key the page sent it with (`ChatQuestion.key`): the page drew
       * it under that key the moment it was sent, and knows it by it.
       */
      key?: string;
      at: string;
    }
  | {
      id: number;
      /**
       * The person's question sent while the agent worked, withdrawn
       * before it was asked as that turn was stopped, by the person or by
       * the chat: the agent never read it. Part of that stop, never a question of a
       * turn: shown under the stop, not answered.
       */
      role: "unanswered";
      text: string;
      mentions?: ShownMention[];
      /** The files it carried, in the order they were attached. */
      files?: ChatFile[];
      /** The key the page sent it with (`ChatQuestion.key`), as a question's. */
      key?: string;
      at: string;
    }
  | {
      id: number;
      role: "assistant";
      /** Its answer, in Markdown. */
      text: string;
      /** The code it asked to run, each run in a code step. */
      code: ChatCode[];
      /** The calls of its other tools, each shown as one line. */
      tools: ChatToolCall[];
      /** What the model thought before it, when it thought. */
      reasoning?: ChatReasoning;
      /** How the person reacted to it, if they did (`ChatsApi.rate`). */
      rating?: ChatRating;
      /**
       * The questions it asked the person, with choices, if it ended its
       * response asking them (`askQuestions`): shown in place of the
       * composer until they answer.
       */
      asked?: ChatAsked;
      secretRequest?: ChatSecretRequest;
      /**
       * The plan it proposed, if it ended its response proposing one
       * (`proposePlan`): shown as a card with Build it.
       */
      planned?: ChatPlanned;
      /**
       * The plan of a change to the App it wrote, if it ended its response
       * writing one in Plan mode (`writeAppPlan`): shown as a card with
       * Review and Approve.
       */
      appPlan?: ChatAppPlanned;
      /**
       * The documents and spreadsheets it wrote whole (`writeDocument`,
       * `writeSheet`), each once its call's result says it was: shown as a
       * card that opens it and saves it as a file. What a change left
       * (`changeDocument`) is on its result (`wrote`).
       */
      documents?: ChatDocumentWritten[];
      /** What it changes (`changeDocument`), to stand on its line until that result is there. */
      changes?: { callId: string; title: string }[];
      /**
       * The Soul it proposed, if it ended its response proposing one
       * (`proposeSoul`): shown as a card with a yes.
       */
      soul?: ChatSoul;
      end: ChatReplyEnd;
      /** It stopped to call something: the turn goes on with what comes of it. */
      calls?: true;
      /** It showed its steps or wrote a document (`showSteps`, `writeDocument` and its kin): words beside the call are a progress note. */
      taskCall?: true;
      /**
       * Why it failed, as one of the model gateway's error codes: the page
       * says it in people's words, never the gateway's or a provider's.
       */
      failure?: ModelErrorCode;
      /**
       * What the reply used, as the model gateway counted it; none for one
       * no model wrote (core's own words, after a restart).
       */
      usage?: ChatReplyUsage;
      /**
       * How long the model took to write it, in ms, as pi times a
       * response: from its request to its end (`at`). None for one no model
       * wrote.
       */
      durationMs?: number;
      at: string;
    }
  | {
      id: number;
      role: "result";
      /**
       * The code step or tool call this is the result of (`ChatCode.callId`,
       * `ChatToolCall.callId`).
       */
      callId: string;
      /** What the code or tool returned, logged or threw, as the agent read it. */
      text: string;
      failed: boolean;
      at: string;
      /**
       * A step of thinking the brain showed (`show_thinking`, see
       * `ThinkingStep`), for the result of a call that showed one; none
       * for any other.
       */
      thinking?: ThinkingStep;
      /** The steps of its work as it showed them (`showSteps`); none for any other call. */
      steps?: ChatSteps;
      /**
       * Which version of a document its call wrote, and what a change of
       * one left (`changeDocument`); none for any other call.
       */
      wrote?: ChatWorkWritten;
      /**
       * A memory the agent saved for the person (`remember`, see
       * `ChatSavedMemory`), for the result of a call that saved one; none
       * for any other.
       */
      saved?: ChatSavedMemory;
      /**
       * A connection or custom MCP server the agent proposed to add or
       * connect (`proposeAddMcp` / `proposeConnectApp`, see
       * `ChatConnectionProposal`), verified against the catalog; none for
       * any other.
       */
      connectorProposal?: ChatConnectionProposal;
      /**
       * The apps the plan it proposed needs connected (`proposePlan`), as
       * core found them in the catalog; none for any other call, nor for a
       * plan that needs none.
       */
      planNeeds?: ChatPlanNeed[];
      /** What the person said to a routine a Soul proposed (`proposeRoutine`); none for any other. */
      routine?: RoutineAnswer;
      /** What a Soul proposed to keep for its replies (`proposeNote`); none for any other. */
      note?: NoteProposal;
      /** Another name a Soul proposed for itself (`proposeName`); none for any other. */
      rename?: NameProposal;
      /** The reply a Soul wrote to a mail pasted in its chat (`teammateWrite`); none for any other. */
      reply?: ChatReply;
      /**
       * The emoji a Soul put on the question before it (`react`), the last
       * of a question's the one that stands; none for any other.
       */
      reacted?: string;
      webSources?: WebSource[];
      /** The queries of a web search that went out: Grasp keeps back one that names what it read. */
      webQueries?: string[];
    };

/** How far a call that reads many files is (`readAlone`), once it has read one. */
export interface ChatReading {
  callId: string;
  read: number;
  of: number;
}

/** What the agent is writing now, before it is stored. */
export interface ChatPartial {
  text: string;
  code: ChatCode[];
  /** Its calls of other tools so far, their texts cut short. */
  tools: ChatToolCall[];
  /** What the model thought so far (`ChatReasoning.text`); empty for nothing. */
  reasoning: string;
  /** How long it thought so far (`ChatReasoning.ms`); none for one that hasn't. */
  thinkingMs?: number;
  /** It called a tool of `taskCall`'s so far: words beside it are a progress note. */
  taskCall?: true;
  /** The documents, spreadsheets, plans and Souls it writes, as far as each came; none for one that writes none. */
  documents?: ChatWriting[];
}

/**
 * A document or slides being written, or a spreadsheet, a plan, a Soul or a
 * change of a document or spreadsheet (`kind`), to read along: no version, and nothing to open, save or approve, until its
 * call is done.
 */
export interface ChatWriting {
  callId: string;
  kind?: "sheet" | "plan" | "soul" | "change";
  /** None while it hasn't come: a model may write the words first. */
  title?: string;
  /** None while it hasn't come. */
  format?: ChatSheetFormat | ChatTextFormat;
  /** Of a spreadsheet, its newest rows alone (sheet-coming.ts); of a Soul, how it works, as plain text; of a change, the words it puts in, none for a spreadsheet. */
  markdown: string;
}

/**
 * What a chat's answers may hold: every source the chat has read from
 * (collections and connections, by ID, and the failed run it was started
 * to fix, with its App's sources).
 */
export interface ChatProvenance {
  sources: string[];
}

/**
 * What the response being written gained since the watcher's last update:
 * each text as the length of what the watcher has that stays (`from`; 0
 * starts it afresh) and what follows it. `applyPartial` puts it together.
 */
export interface ChatPartialUpdate {
  from: number;
  text: string;
  /**
   * Every code step of the response, each as its own text is, and its
   * description, sent whole: it is short.
   */
  code: { callId: string; from: number; code: string; description: string }[];
  /** Every other tool call of the response, whole: their texts are cut short. */
  tools: ChatToolCall[];
  /** What the model thought, as `from` and `text` are for its answer. */
  reasoning: { from: number; text: string };
  /** How long it thought so far (`ChatPartial.thinkingMs`). */
  thinkingMs?: number;
  /** It called a tool of `taskCall`'s so far (`ChatPartial.taskCall`). */
  taskCall?: true;
  /** Every document it writes, each as its code steps are (`ChatPartial.documents`). */
  documents?: (ChatWriting & { from: number })[];
}

/** A text the watcher has, with what an update adds from `from` on. */
const extended = (shown: string, from: number, added: string): string =>
  `${shown.slice(0, from)}${added}`;

/**
 * The response being written, as the watcher had it (`shown`), with an
 * update's change applied; `null` between responses.
 */
export const applyPartial = (
  shown: ChatPartial | null,
  update: ChatPartialUpdate | null
): ChatPartial | null => {
  if (update === null) {
    return null;
  }
  return {
    text: extended(shown?.text ?? "", update.from, update.text),
    code: update.code.map(({ callId, from, code, description }) => ({
      callId,
      code: extended(
        shown?.code.find((step) => step.callId === callId)?.code ?? "",
        from,
        code
      ),
      description,
    })),
    tools: update.tools,
    reasoning: extended(
      shown?.reasoning ?? "",
      update.reasoning.from,
      update.reasoning.text
    ),
    ...(update.thinkingMs === undefined
      ? {}
      : { thinkingMs: update.thinkingMs }),
    ...(update.taskCall === true ? { taskCall: true } : {}),
    ...(update.documents === undefined
      ? {}
      : {
          documents: update.documents.map(
            ({ from, markdown, ...document }) => ({
              ...document,
              markdown: extended(
                shown?.documents?.find(
                  ({ callId }) => callId === document.callId
                )?.markdown ?? "",
                from,
                markdown
              ),
            })
          ),
        }),
  };
};

/**
 * A question the person sent while the agent worked, waiting for it: the
 * agent takes it once its current step ends, in the order sent, and it is
 * then stored as a question like any other (`ChatsApi.send`).
 */
export interface ChatQueued {
  mentions?: ShownMention[];
  /** Stable while it waits. */
  id: string;
  /** The key the page sent it with (`ChatQuestion.key`), as a question's. */
  key?: string;
  /** The person's own words. */
  text: string;
  /** The same file cards the question will show once taken. */
  files?: ChatFile[];
}

/**
 * The most messages a page of a chat's history holds (`ChatsApi.watch`'s
 * first update, `ChatsApi.history`), give or take the rest of a turn: a
 * page starts at a question, never in the middle of its answer. A short
 * chat is one page.
 */
export const chatHistoryPage = 40;

/**
 * Why a turn stopped short of an answer, as a refusal is sent: its code
 * (the page says it in its own words), core's English for it, and, for an
 * unplanned failure, the request ID of its log line to quote.
 */
export interface ChatStop {
  code: string;
  message: string;
  details?: { requestId: string };
}

/**
 * What of a chat waits for its person, by kind. A new kind is one more
 * here, a reader in core (chat/session.ts `#waitsRead`) and a card on the
 * page (chat/approvals/waiting-for-you.tsx).
 */
export interface ChatWaitingKinds {
  webSearch: Pick<WebSearchRequest, "queries" | "freshness"> & { id: string };
  routine: RoutineAsk;
  connection: ChatConnectionRequest;
  packages: DependencyRequest;
  step: ChatHeldStep;
  action: PendingAction;
  appWrite: HeldAppCall;
  start: HeldStart;
}

export type ChatWaitingKind = keyof ChatWaitingKinds;

/** One thing of `kind` that waits for a chat's person (`ChatWaitingKinds`). */
export interface ChatWaitingOf<K extends ChatWaitingKind> {
  kind: K;
  item: ChatWaitingKinds[K];
}

export type ChatWaiting = {
  [K in ChatWaitingKind]: ChatWaitingOf<K>;
}[ChatWaitingKind];

/**
 * What waits for a chat's person (`ChatUpdate.waits`), each kind read on its
 * own, but a step always with what connect holds of it (`action`).
 */
export interface ChatWaits {
  /** The change of what waits its step was read after, as `decide` answers: 0 before one is read. */
  at: number;
  /** What waits, each kind oldest first: whole, but the first page of a kind with no bound. */
  waiting: ChatWaiting[];
  /** How many more of a kind with no bound wait than `waiting` carries. */
  more: Partial<Record<ChatWaitingKind, number>>;
  /**
   * The kinds that couldn't be read, with why, or none (`null`) while one is
   * still being read, of which the page keeps what it has: nothing of theirs
   * is in `waiting`.
   */
  refused: { kind: ChatWaitingKind; stop: ChatStop | null }[];
}

/** One kind of what waits: as found, or why it couldn't be read (`null`: not read yet). */
export type ChatWaitsPart<T> = { found: T } | { refused: ChatStop | null };

/** What of `kind` waits in `waits` (`ChatWaits`), or why it couldn't be read. */
export const waitingOf = <K extends ChatWaitingKind>(
  waits: ChatWaits,
  kind: K
): ChatWaitsPart<ChatWaitingKinds[K][]> => {
  const refused = waits.refused.find((each) => each.kind === kind);
  if (refused !== undefined) {
    return { refused: refused.stop };
  }
  const ofKind = (
    waiting: ChatWaiting | ChatWaitingOf<K>
  ): waiting is ChatWaitingOf<K> => waiting.kind === kind;
  const found: ChatWaitingKinds[K][] = [];
  for (const waiting of waits.waiting) {
    if (ofKind(waiting)) {
      found.push(waiting.item);
    }
  }
  return { found };
};

/**
 * What changed in a chat since the last update: the messages stored since,
 * those the page has that read otherwise now, and the chat as it is now.
 * The first update of a `watch` catches up: the messages after the one it
 * named, what the agent is writing then, and the chat's provenance. When
 * those don't fit one update (a long absence), and for a watch from the
 * start (`after` null), it is a window instead (`older` set): the newest
 * page of the chat (`chatHistoryPage`) in place of every message the page
 * had. `history` reads what is before it a page at a time.
 */
export interface ChatUpdate {
  /** More of this snapshot follows. Wait for it before opening or marking the chat read. */
  more?: boolean;
  /**
   * The messages after the last the page has, oldest first; in a window
   * (`older` set), the window's, in place of every message it had.
   */
  messages: ChatMessage[];
  /**
   * Messages the page has that read otherwise now, as they read: a result
   * an erasure withheld since it was sent, or one shown withheld that is
   * readable again. The page shows each in place of the one it has. Left
   * out when there are none.
   */
  replaced?: ChatMessage[];
  /**
   * In a window only (which it marks): whether the chat has messages
   * before the first one it carries.
   */
  older?: boolean;
  /**
   * What the response being written gained (`applyPartial`); `null`
   * between responses.
   */
  partial: ChatPartialUpdate | null;
  /**
   * The calls the chat's code made since the last update, oldest first;
   * in a watch's first update, every one the chat keeps (the latest
   * `chatToolEventsKept`), which a page merges by ID. Left out when
   * there are none.
   */
  tools?: ChatToolEvent[];
  /** How far the call that reads many files now is; left out while there is none. */
  reading?: ChatReading;
  /** Whether the agent is working on a question. */
  running: boolean;
  /**
   * The questions sent while the agent worked that it hasn't taken yet,
   * oldest first: whole in each update, left out while there are none.
   */
  queued?: ChatQueued[];
  /**
   * The last message seen before opening the chat, sent with the first
   * window so the page can open at the latest unread turn. Zero means
   * nothing seen yet, null counts as read.
   */
  seenUpTo?: number | null;
  /** The chat's provenance: in the first update, and whenever it changes. */
  provenance?: ChatProvenance;
  /**
   * Why the last question stopped before the agent answered, when it
   * wasn't the model (the person left): its code, for the page's words
   * for it, with core's English, and the request ID of an unplanned
   * failure to quote. Kept until the next question starts (then `null`),
   * over a restart too.
   */
  stopped: ChatStop | null;
  /**
   * Whether the chat's last turn ended short of an answer, failed or cut
   * off, and not by its person's stop: `continueTurn` picks it up from
   * what it did. False while a turn runs.
   */
  cutOff: boolean;
  /** What waits for the person (`ChatWaits`): whole once read, then only when it changes. */
  waits?: ChatWaits;
  /**
   * What the chat's agent worked on, the most recently first (`ChatWork`):
   * whole in a follow's first update, and whenever it changes (an App's
   * draft it wrote landed, a Build it made something); left out otherwise.
   */
  worked?: ChatWork[];
  /**
   * What the chat is about, its mode and its latest plan: whole in a
   * follow's first update, and whenever any of it changes.
   */
  binding?: ChatBinding;
  /**
   * Whether the turn checks the drafts it wrote now, past its answer
   * (core's chat/assistant/builds.ts, `turnCheck`): a question sent meanwhile
   * joins the turn (`ChatsApi.send`).
   */
  checking: boolean;
  /**
   * What the turn's model request waits on now, if anything: its AI
   * provider's rate limit, or another model answering instead (the model
   * gateway's `ModelWait`).
   */
  waiting: ModelWait | null;
}

/**
 * A connection the chat's agent asked to use in this chat alone, waiting
 * for a decision: the person's own personal connection, which they grant
 * or deny themselves. Everything but
 * the connection's name is the request as stored: granting it grants
 * exactly this.
 */
export interface ChatConnectionRequest {
  /** The permission it would be. */
  id: string;
  connectionId: string;
  /**
   * What the connection reaches, as people know it
   * (`ConnectionSummary.name`), and its account, while connect lists it.
   */
  name: string | null;
  accountName: string | null;
  resource: string | null;
  actions: string[];
  /** The name the agent's code would call it by. */
  binding: string;
  /** Why the agent asked, in its words. */
  reason: string | null;
  /** ISO 8601. */
  requestedAt: string;
}

/** A question for the chat's agent, and the model to answer it with. */
export interface ChatQuestion {
  /**
   * A UUID the page makes for this question, so it may send it again
   * when it never heard that core took it: the same key is the same
   * question, asked once. Good for a day.
   */
  key?: string;
  text: string;
  /** One of `ChatsApi.offered()`'s models. */
  model: string;
  /**
   * Explicit payer when a person with Personal AI enabled picks a model
   * of their own or the company's in chat. Omitted defaults to Personal AI
   * when active, otherwise the company's AI. Never falls back across payers.
   */
  credential?: ChatQuestionCredential;
  /**
   * How hard the model thinks before it answers: one of the levels
   * `ChatsApi.offered()` lists for `model`; without one, its default
   * there. A level the model doesn't take becomes the next one up that it
   * does, or its highest when it has none above; a model that doesn't
   * think ignores it.
   */
  effort?: ModelEffort;
  /**
   * The chat's files the question carries (`ChatsApi.attachFile`), at
   * most `chatFilesPerQuestionMax`: each one attached and not yet
   * carried by another question.
   */
  files?: string[];
  /**
   * The App or workflow the chat is about (`ChatBinding.about`), only one
   * the person may change. A chat's first question settles it for good:
   * asked without, the chat is about nothing in particular. Later ones
   * need not name it, and one that names another is refused
   * (`agent.chat_about_other`). Core tells the agent of it by name with
   * every question, so "this" and "it" mean that.
   *
   * Or the teammate the chat is with, by its ID alone: any member may have
   * chats of their own with one they can see. Core looks it up at every
   * question and has it answer as itself: with its playbook for its owner,
   * by its name and role alone for anyone else, for whom one that is
   * paused takes no questions (`teammate.paused`). One that isn't there, or
   * not for them, is `teammate.not_found`. A first question refused so
   * makes no chat.
   */
  about?: ChatAbout;
  /**
   * The App or workflow open beside the chat as the person asks, where the
   * chat isn't about it: told to the agent with this question alone, kept
   * nowhere once it is answered, and no leave to change anything. Left out
   * where the person may not open it.
   */
  viewing?: ChatSubject;
  /**
   * What the person picked with `/` or `@` as they wrote it, at most
   * `chatMentionsMax`, each once: core tells the agent each by name
   * and ID with the question, so it knows which one they mean rather than
   * guessing from a name. Core resolves each with the same access as the list.
   */
  mentions?: ChatMention[];
  /**
   * The chat it starts, which the page named (`ChatStart`): made as the
   * question goes, in the same call, never one there already.
   */
  start?: ChatStart;
  /**
   * Puts the chat in Plan mode (`ChatMode`), only one about an App: its
   * turns only read and plan. Core offers them no tool that changes
   * anything, refuses every change they try all the same, and has them
   * write the plan (`writeAppPlan`) for the person to review and approve.
   * The chat stays in it whatever its next questions say: only
   * `ChatsApi.setMode` and `ChatsApi.approvePlan` leave it.
   */
  planMode?: true;
}

/** A page of a chat's history, before a message the page has (`ChatsApi.history`). */
export interface ChatHistoryPage {
  /** Oldest first: at most a page (`chatHistoryPage`), from a question on. */
  messages: ChatMessage[];
  /** Whether the chat has messages before the first of these. */
  older: boolean;
}

/**
 * What the person's list of chats (`ChatsApi.watchList`) sends. First its
 * first page (`first`, at most `chatListPage`), which replaces whatever
 * the page had: older chats come a page at a time from `ChatsApi.list`.
 * Then each change (`changed`): each chat whose row changed, whole (made,
 * renamed, asked in, answered, working or done, read, back from the
 * archive), however far down the list it is, and the IDs of those that
 * left it (deleted, archived, or a teammate's from now on; one with a
 * teammate, never in it, once it is deleted). Both carry how many chats the person
 * archived, and whether search covers all they said. The list goes in
 * `listOrder`.
 */
export type ChatListUpdate = (
  | { kind: "first"; chats: ChatSummary[] }
  | { kind: "changed"; chats: ChatSummary[]; removed: string[] }
) & {
  /** How many chats the person archived. */
  archived: number;
  /**
   * Whether search covers all they said: not while what was said as
   * their storage held its most waits to be indexed, until deleting
   * chats makes room.
   */
  searchComplete: boolean;
};

/**
 * A hold on a chat's updates (`watch`), until it's released: then core
 * sends no more, and the slot it took is free again.
 */
export interface ChatSubscriptionApi {
  release: () => Promise<void>;
  /** Why core let go of it by itself, once it did (pages.ts `SubscriptionApi.endedBy`). */
  endedBy: () => Promise<"displaced" | null>;
}

/** The signed-in person's chats with the organization's agent. */
export interface ChatsApi {
  /**
   * The models a question may name, the default first, with the efforts
   * it may name with each and the one it gets naming none: no levels for
   * a model that doesn't think, so none is offered for it. Ask for the
   * organization's list when configuring automation outside the chat.
   */
  offered: (scope?: "organization") => Promise<OfferedModels>;
  /**
   * A page of the person's chats (`chatListPage`), in `listOrder`: those
   * in their list, or with `{ archived: true }` those they archived; from
   * the start, or after a chat the page has (`before`). A shorter page is
   * the last. Never a chat with a teammate, which `listForSubject` lists.
   */
  list: (options?: ChatListOptions) => Promise<ChatSummary[]>;
  /**
   * The person's own chats that hold every word of `query` in their title
   * or what was said in them, the most recently active first: at most a
   * page's worth. Never anyone else's. Archived chats are found too, each
   * marked `archived`: archiving only takes a chat out of `list`, and
   * search is how the person finds one to bring back. So are those with a
   * teammate (`ChatSummary.about`).
   */
  search: (query: string) => Promise<ChatSearchHit[]>;
  /**
   * One of the person's chats, as `list` gives it, however long ago it was
   * active: for a chat past the end of the list. Not theirs, or not there,
   * is `agent.chat_not_found`.
   */
  summary: (chatId: string) => Promise<ChatSummary>;
  /**
   * A page of the person's own chats about an App or a workflow
   * (`ChatBinding.about`), as `list` gives one, none that nothing was asked
   * in. Only for someone who may change it: not an archived App. Or of
   * their own chats with a teammate, the latest first, on whatever device
   * each was started: theirs to read also once the teammate is paused or
   * gone.
   */
  listForSubject: (
    subject: ChatAbout,
    options?: SubjectChatsOptions
  ) => Promise<ChatSummary[]>;
  /**
   * The organization's members, by name, that a question can mention
   * (`ChatQuestion.mentions`): whoever asks needn't be an admin.
   */
  people: () => Promise<MentionablePerson[]>;
  /** Visible connector names only, without any account details. */
  connectors: () => Promise<MentionableConnector[]>;
  /** Renames one of the person's chats. */
  rename: (chatId: string, title: string) => Promise<void>;
  /**
   * Marks one of the person's chats seen up to its latest message, or up
   * to message `upTo`, the newest the page shows, where that is older:
   * what came since, the page hasn't shown yet (it is following the chat
   * again after a dropped connection). While it is open in front of them:
   * no answer it showed is `unread` then. Answers the last message they
   * had seen before: 0 when they had seen none, null for a chat made
   * before chats kept it, which counts as read. It only moves forward, so
   * a device that shows less never takes it back. Not audited: it changes
   * nothing but where the person has read to.
   */
  markRead: (chatId: string, upTo?: number) => Promise<number | null>;
  /**
   * Archives one of the person's chats: out of `list`, kept whole, opened
   * and asked in as ever. Nothing where it is archived already.
   */
  archive: (chatId: string) => Promise<void>;
  /** Brings an archived chat of the person's back into `list`. */
  unarchive: (chatId: string) => Promise<void>;
  /**
   * Deletes the chat and its messages, rejecting every write its agent
   * holds; refused while its agent works.
   */
  delete: (chatId: string) => Promise<void>;
  /**
   * Attaches a file to the chat, for its next question to carry: a file
   * of one of `chatFileTypes` of at most `chatFileMaxBytes`,
   * or a picture of one of `chatPictureTypes`, by its bytes, of at
   * most `chatPictureMaxBytes` and `chatPictureMaxPixels` a
   * side, up to `chatFilesMax` a chat. Resolves once its text is
   * read, or the picture kept, and is refused with why when it can't be.
   * Audited. With `key`, a UUID the page makes for this file in this
   * chat, a repeat within a day, as a page sends when its connection
   * broke before it heard the answer, answers the file the first call
   * attached and attaches none. With `start`, for a question that starts
   * its chat (`ChatQuestion.start`), the same start makes the chat first.
   */
  attachFile: (
    chatId: string,
    file: ChatFileInput,
    key?: string,
    start?: ChatStart
  ) => Promise<ChatFile>;
  /**
   * Removes a file attached to the chat that no question carries yet,
   * freeing its place among the chat's `chatFilesMax`. A file a
   * question carried stays: refused as `agent.file_not_found`. Refused as
   * `agent.busy` while the chat's agent works, as a starting question may
   * carry it. Audited.
   */
  removeFile: (chatId: string, fileId: string) => Promise<void>;
  /**
   * Asks the chat's agent a question. Resolves once the agent has taken
   * it; the answer streams to `watch`, and goes on without anyone
   * watching. One sent while the agent works on another is queued
   * (`ChatUpdate.queued`): the agent takes it once its current step ends,
   * in the same turn and with the same model, and answers both in order.
   * An agent mention only references its record. One
   * that starts its chat (`start`) makes it first; a read of that chat on
   * the same connection sent after it (`watch`, `summary`) waits until it
   * is made, so the page follows it at once.
   */
  send: (chatId: string, question: ChatQuestion) => Promise<void>;
  submitSecret: (
    chatId: string,
    callId: string,
    target: string,
    values: Record<string, string>
  ) => Promise<Record<string, string>>;
  declineSecret: (
    chatId: string,
    callId: string,
    target: string
  ) => Promise<void>;
  /**
   * Turns the chat's Plan mode on or off, only in a chat about an App.
   * Leaving it cancels a plan that waits for approval; a turn under way
   * goes on in the mode it was asked in. Nothing where it is so already.
   */
  setMode: (chatId: string, mode: ChatMode) => Promise<void>;
  /**
   * Approves the chat's latest plan of a change to its App, at the draft's
   * revision the person saw (`ChatPlanStanding`): the chat leaves Plan mode
   * and its agent builds the plan, asked once in the person's words
   * (`approval.text`). Resolves once the agent has it; the same approval
   * sent again builds nothing twice. Refused while the agent works
   * (`agent.busy`); for a plan revised, approved or cancelled since, or
   * once the chat left Plan mode (`agent.plan_outdated`); and when the
   * draft changed since (`agent.plan_draft_moved`), when the chat shows
   * what did, to approve again. Every change of the build must be over the
   * last one it made: should someone else change the draft meanwhile, it
   * stops, and the plan waits to be approved again. Audited.
   */
  approvePlan: (chatId: string, approval: ChatPlanApproval) => Promise<void>;
  /**
   * Picks up the chat's last turn where it was cut off (`ChatUpdate.cutOff`),
   * with `model` at `effort`, in the chat's mode: the agent goes on from what it did, asked
   * nothing new, and the answer streams to `watch` as a question's does.
   * Resolves once the agent has taken it. Refused while it works
   * (`agent.busy`), and when the last turn wasn't cut off
   * (`agent.nothing_to_continue`).
   */
  continueTurn: (
    chatId: string,
    model: Pick<ChatQuestion, "model" | "effort" | "credential">
  ) => Promise<void>;
  /**
   * Asks the chat's last question again, with `model` at `effort`, where a
   * new question would change what it may: the new turn may change only
   * what the first might, what Build it made or what the plan its person
   * approved covers. Resolves once the agent has taken it. Refused while it
   * works (`agent.busy`), and once that approval covers nothing more
   * (`agent.plan_outdated`): its person approves the plan again.
   */
  askAgain: (
    chatId: string,
    model: Pick<ChatQuestion, "model" | "effort" | "credential">
  ) => Promise<void>;
  /**
   * Stops the answer being written and has the agent take the questions
   * queued meanwhile at once (`ChatUpdate.queued`); nothing when none is.
   */
  sendNow: (chatId: string) => Promise<void>;
  /** Decide the exact batch held in this chat. No query text comes from the client. */
  decideWebSearch: (
    chatId: string,
    id: string,
    approve: boolean
  ) => Promise<void>;
  /**
   * Answers the routine a Soul proposes in this chat (`ChatWaits.routine`).
   * A yes keeps it as the card showed it, a new one at the time of
   * `timeZone`, the page's; what refuses that leaves it waiting.
   */
  decideRoutine: (
    chatId: string,
    id: string,
    approve: boolean,
    timeZone: string
  ) => Promise<void>;
  /**
   * Decides the write the chat waits on (`ChatWaits.step`), as the Inbox
   * decides one: with connect, which takes it once whoever decides it,
   * runs one approved with the input the person was shown (`inputHash`),
   * and the chat then tells its agent, whose run waited on it in the turn
   * that held it and goes on there. Only a write
   * held in that very chat, the person's own: another chat's or an App's
   * is refused, and so is any through a chat that isn't theirs (or is
   * being deleted), as no such chat. Each answers once connect did:
   * `decided`, `duplicate` for one decided already (another press, another
   * tab, the Inbox: not an error, the decision that stands holds),
   * `refused` with why, before anything was taken (its permission gone,
   * its input changed: it still waits); or, once connect took it,
   * `unknown` when it was sent with no word of whether it took effect, and
   * `failed` with why. `at`: the change of what waits whose read first
   * shows it (`ChatWaits.at`), 0 should the chat not say.
   */
  decide: (
    chatId: string,
    decisions: ChatHeldDecision[]
  ) => Promise<ChatHeldAnswer>;
  /**
   * Reacts to an answer of the person's own chat, by its message's `id`,
   * with one emoji, which replaces the one before, or takes it back
   * (`null`). Kept with the chat, where only its person reads it: nobody
   * else sees a reaction. The chat's agent is told with the person's next
   * question, once, as the emoji they gave, changed or took back: a small
   * sign, never an instruction or an approval; no turn starts for it.
   * Audited without the emoji. Any other message, and anything but one
   * emoji, is `agent.invalid_request`.
   */
  rate: (
    chatId: string,
    messageId: number,
    rating: ChatRating | null
  ) => Promise<void>;
  /**
   * Build it: makes what the chat's plan `build.plan` lists (an App, a
   * workflow, or both), owned by the person, each once; then asks the
   * chat's agent, in the person's words (`build.text`), to build them. One
   * that stopped partway, sent again, goes on with what it made and makes
   * the rest. A chat started to make an App or a workflow is about the one
   * it made from then on; any other stays as it was. Only for a builder; a
   * plan the chat doesn't hold, or built already, is refused (`agent.plan_not_found`),
   * and one whose connections aren't all there yet (`unmetNeeds`) is
   * refused (`agent.plan_needs_connection`), with nothing made.
   */
  build: (chatId: string, build: ChatBuild) => Promise<ChatBuilt>;
  /**
   * Yes to the Soul the chat's agent proposed last, named by the message
   * whose card shows it, with the look that card gave it: makes it theirs,
   * exactly as the card shows it, as `teammates.create` does, and tells the
   * agent, which starts no turn. One proposal makes one Soul, however often
   * it is said yes to and in however many tabs: the first look stands, and
   * every yes is answered with what was made. Refused as that is
   * (`teammate.forbidden`), with nothing made; and for a proposal the chat
   * doesn't hold, or that a later one took the place of
   * (`teammate.conflict`).
   */
  makeSoul: (chatId: string, yes: SoulYes) => Promise<SoulMade>;
  /**
   * Stops the agent's work on the chat; `false` when there was none. The
   * questions queued meanwhile (`ChatUpdate.queued`) stay in the chat, not
   * answered (`ChatMessage` of role `unanswered`), never asked. Not one
   * the agent took just before the stop.
   */
  cancel: (chatId: string) => Promise<boolean>;
  /**
   * Grants the chat's request `id` as it was asked for, in this chat
   * alone: only for the person's own personal connection, while it is
   * connected and offered. Audited; the agent is told, and goes on by
   * itself once nothing it asked for waits any more.
   */
  grantConnection: (chatId: string, id: string) => Promise<void>;
  /**
   * Declines (or, for a shared connection, withdraws) the chat's request
   * `id`. Audited; the agent is told.
   */
  declineConnection: (chatId: string, id: string) => Promise<void>;
  /**
   * Confirms the chat's held App call `id` for exactly the request whose
   * SHA-256 is `requestHash`, and runs it once, as the agent acting for
   * the person. Audited; the agent is told how it ended.
   */
  confirmHeldCall: (
    chatId: string,
    id: string,
    requestHash: string
  ) => Promise<void>;
  /** Declines the chat's held App call `id`: it never runs. Audited; the agent is told. */
  declineHeldCall: (chatId: string, id: string) => Promise<void>;
  /**
   * Follows the chat: `onUpdate` gets the messages after the one with ID
   * `after` (for `null`, the newest page, `ChatUpdate.older`) and what the
   * agent is writing, then every change. Watching again with the last
   * message seen resumes after a lost connection, sending only what came
   * since; with `null`, after a reload.
   */
  watch: (
    chatId: string,
    after: number | null,
    onUpdate: (update: ChatUpdate) => void
  ) => Promise<ChatSubscriptionApi>;
  /**
   * The page of the chat's messages before the one with ID `before`, as
   * `watch` sends them: what the page reads as the person scrolls back.
   */
  history: (chatId: string, before: number) => Promise<ChatHistoryPage>;
  /**
   * Follows the person's list of chats, as `list` gives it: `onUpdate`
   * gets its first page, then each change in it, as it changes, from this
   * tab, another one or another device (`ChatListUpdate`). Watching again
   * after a lost connection starts with the first page again.
   */
  watchList: (
    onUpdate: (update: ChatListUpdate) => void
  ) => Promise<ChatSubscriptionApi>;
}
