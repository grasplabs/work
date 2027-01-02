import type { ChatSavedMemory } from "@grasp-os/shared/brain-memories";
import { chatHistoryPage } from "@grasp-os/shared/chat";
import type { ChatMessage, ChatRating } from "@grasp-os/shared/chat";
import type { ShownMention } from "@grasp-os/shared/chat-mentions";
import type { ChatChannel } from "@grasp-os/shared/chat-platforms";
import type { ChatConnectionProposal } from "@grasp-os/shared/connector-catalog";
import { holdsMail } from "@grasp-os/shared/pasted-mail";
import { routineAnswerSchema } from "@grasp-os/shared/routines";
import { chatAboutSchema } from "@grasp-os/shared/subject";
import { hasUnseen } from "@grasp-os/shared/unseen-shown";
import { eq } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { z } from "zod";

import { answers } from "../db/chat/schema.ts";
import { inList } from "../db/d1.ts";
import { firstPagesIn, typedKeysOf } from "./addresses.ts";
import { resultRunId, textOf, withheldResult } from "./assistant/agent.ts";
import { questionText } from "./assistant/chat-agent.ts";
import {
  nothingNewName,
  proposeRoutineName,
  reactName,
} from "./assistant/messages.ts";
import { isCardAnswer, isRoutineKey } from "./entries.ts";
import {
  chatMessageOf,
  connectorProposalOf,
  planNameOf,
  proposedOf,
  replyOf,
  savedOf,
} from "./messages.ts";
import type { CardStates, ShownBody, ShownBuilt } from "./messages.ts";
import { knownRatingSchema, sameRating } from "./reactions.ts";
import type { Reaction, ToldReactions } from "./reactions.ts";
import { saidMax, saidOf } from "./search.ts";

// A chat's transcript as its person reads it: pi's own entries, the one
// record of what was said (harness.ts `shown`), read a page at a time
// and shown as messages, with what pi doesn't keep of them beside it in
// the chat's own object (`answers`: how long a response thought, what the
// person thought of it). No copy of a message is kept anywhere else.
//
// A message's ID is its entry's, times `partsPerEntry`, plus its place
// among the messages that entry shows (a question, then its recall's call
// and result): so IDs only grow, as entries do, and the list, read marks,
// search, files and captures keep naming messages by number.

/** What the chat is, as its object keeps it: whose, and where it came through. */
export const chatFactsSchema = z.strictObject({
  personId: z.string().min(1),
  via: z.string().min(1),
  /** The thread of a chat app it is the person's chat for; null for none. */
  thread: z.string().nullable(),
  /** Whether it handed over something only its person may read (private-reads.ts): for good. */
  privateRead: z.boolean(),
});

export type ChatFacts = z.infer<typeof chatFactsSchema> & {
  via: ChatChannel;
};

/** A question's answer after a point in the transcript (`answersAfter`). */
export interface TranscriptAnswer {
  /** The question's key, as its asker gave it; null for none. */
  key: string | null;
  /** The person's words of the question (`questionText`). */
  question: string;
  /** When the question was kept, in ms. */
  askedAt: number;
  /** The last words said to it; empty for none. */
  text: string;
  /** Whether it has its whole answer: false while the turn still goes on. */
  ended: boolean;
  /** Set for a question sent while a turn ran, which answered it too. */
  queued?: true;
}

/** A message one of pi's entries shows the person (shown.ts `shownOf`). */
export interface ShownMessage {
  /** The entry it shows. */
  entryId: number;
  message: ShownBody;
  /** For a question: the files it carries, by ID. */
  files?: string[];
  mentions?: ShownMention[];
  /** For the person's Build it: the plan it built and what that made. */
  built?: ShownBuilt;
  /** For a question: the key its page sent it with. */
  key?: string;
  /** For a question its person didn't type all of: what of it they did (routines.ts). */
  typed?: string;
  /**
   * For a question another chat of its person's asked: the run its words rest
   * on (ask-soul.ts).
   */
  handed?: string;
  /** For a question that asks another again: the entry of that message, the first where that did too. */
  again?: number;
  /** For a response as it was just shown: how long it thought, as core timed it. */
  thinkingMs?: number;
  /** A question queued into its turn. */
  queued?: true;
  /** A question asked in Plan mode. */
  plan?: true;
  /** For a question: the reactions it told the model of (reactions.ts). */
  reactions?: ToldReactions;
}

/**
 * pi's entries as the chat shows them (harness.ts `ChatHarness.shown`):
 * after entry `after` and before entry `before` (each left out), in
 * `order`, each entry's messages in order, at most `limit` entries that
 * show any.
 */
export interface TranscriptLog {
  shown: (
    range: {
      after?: number;
      before?: number;
      order: "ascending" | "descending";
    },
    limit: number
  ) => Promise<ShownMessage[][]>;
}

/** How many message IDs each entry has room for: a question shows three. */
const partsPerEntry = 4;

/**
 * The ID of message `part` of the messages entry `entryId` shows: throws
 * for a part past the room each entry has, which would take the next
 * entry's IDs.
 */
export const messageIdOf = (entryId: number, part: number): number => {
  if (!Number.isInteger(part) || part < 0 || part >= partsPerEntry) {
    throw new RangeError(
      `An entry shows at most ${partsPerEntry} messages, not ${part + 1}.`
    );
  }
  return entryId * partsPerEntry + part;
};

/** The entry that shows message `id`. */
export const entryOfMessage = (id: number): number =>
  Math.floor(id / partsPerEntry);

/**
 * Where what goes now stops (`ChatTranscript.answersAfter`), its
 * `questions` read after message `after` up to message `upTo`: at `upTo`
 * once the turn is `done`, or its last question has words; while that has
 * none, before what it holds (no further than `after` for one asked
 * before it), so its end, its line included, comes once the turn ended,
 * however it ended.
 */
const stopsAt = (
  questions: readonly { text: string; through: number }[],
  after: number,
  upTo: number,
  done: boolean
): number =>
  done || questions.at(-1)?.text !== ""
    ? upTo
    : (questions.at(-2)?.through ?? after);

/**
 * When a message was said, in whole ms: a response once it ended, as pi
 * times it (`durationMs`, on a monotonic clock, from when its request
 * began); any other as pi keeps it.
 */
export const shownAt = (message: ShownBody): number =>
  message.role === "assistant"
    ? Math.round(message.timestamp + (message.durationMs ?? 0))
    : message.timestamp;

/**
 * A step's result as the chat shows it once what its run read was erased
 * (chat/assistant/conversation.ts `shownWithheld`): the line the model gets in
 * its place (`withheldResult`), which names no cause, its call, run and how it
 * ended kept; any other message as it is.
 */
export const withheldCopy = (message: ShownBody): ShownBody =>
  message.role === "toolResult"
    ? { ...message, content: [{ type: "text", text: withheldResult }] }
    : message;

/** What the chat is (`ChatFacts`), kept with the transcript. */
const factsKey = "chat";
const secretPrefix = "secret-card:";
const cardRecord = z.object({ id: z.int(), accepted: z.boolean() });
const callKey = (callId: string) => `tool-call:${callId}`;

/**
 * What the newest plan shown names the chat, until its person's list was
 * told it (`ChatListed.named`, `namedTold`): a list that couldn't be told
 * before a later answer came is told it still.
 */
const namedKey = "named";

/**
 * How the model knows the person reacted to an answer (`knownRatingSchema`),
 * by the answer's message ID: kept only while their reaction is another now,
 * so these are the reactions to tell it (`untold`).
 */
const untoldPrefix = "untold-reaction:";

/** What the plan `message` proposed (`proposedOf`) names the chat, if it is an answer that proposed one. */
const namedBy = (message: ShownBody): string | undefined => {
  if (message.role !== "assistant") {
    return undefined;
  }
  const plan = proposedOf(message);
  return plan === undefined ? undefined : planNameOf(plan);
};

/**
 * Where a chat stands, as its person's list shows it: its last message
 * and when it came, and its last answer (`Workspace.chatChanged`).
 */
export const chatListedSchema = z.strictObject({
  lastMessageId: z.int().positive(),
  lastAnswerId: z.int().positive().nullable(),
  /** In ms since the epoch. */
  lastAt: z.int(),
  /** Whether that answer asks its person something (`asksPerson`). */
  asks: z.boolean(),
  /** Whether that answer is none, as its routine had nothing to tell (`mayEndQuiet`). */
  quiet: z.boolean(),
  /**
   * What a plan in an answer shown since the list was last told names the
   * chat (messages.ts `planNameOf`), the newest such, until told.
   */
  named: z.string().min(1).optional(),
});
export type ChatListed = z.infer<typeof chatListedSchema>;

/**
 * What a chat's own object tells its person's list of its turn
 * (`Workspace.chatChanged`): whether one runs, whether it waits on its
 * person's decision on a change instead, whether it waits on another
 * answer of theirs (`AskKind`), which no other list of what waits on them
 * holds, whether the last one ended cut off (`ChatState.cutOff`), by what
 * passes by itself (`TurnShown.passes`) or not, and a
 * title for its first question with the seed it replaces; and what the chat
 * is about (null for nothing in particular, left out until that is decided)
 * and whether it is in Plan mode (binding.ts).
 */
export const turnToldSchema = z.strictObject({
  running: z.boolean().optional(),
  waiting: z.boolean().optional(),
  asks: z.boolean().optional(),
  cutOff: z.boolean().optional(),
  passes: z.boolean().optional(),
  title: z
    .strictObject({ seed: z.string(), title: z.string().min(1) })
    .optional(),
  about: chatAboutSchema.nullable().optional(),
  planMode: z.boolean().optional(),
});
export type TurnTold = z.infer<typeof turnToldSchema>;

/** Most messages, and characters said, one call hands the search index. */
const saidPageMessages = 200;
const saidPageChars = 1_000_000;

/** What messages said, by their IDs, for the search index (`saidAfter`). */
export const chatSaidSchema = z
  .array(
    z.strictObject({
      id: z.int().positive(),
      text: z.string().min(1).max(saidMax),
    })
  )
  .max(saidPageMessages);
export type ChatSaid = z.infer<typeof chatSaidSchema>;

/** A page of what a chat's messages said (`ChatTranscript.saidAfter`), and the last message it went through. */
export interface SaidPage {
  said: ChatSaid;
  through: number;
}

/**
 * Most bytes of messages one frame to a page carries: a follow's update,
 * a page of its history. Well inside what a follow holds for a page
 * (rpc.ts `maxQueuedChat`, 8 MiB) and an RPC's 32 MiB, with room
 * for what goes with them. One message is one of pi's entries, a row of
 * the chat's SQLite, at most 2 MB, so a frame always carries the next one.
 */
export const frameBytes = 4 * 1024 * 1024;

/** A message's size in bytes as a frame counts it: its JSON's length. */
const bytesOf = (message: ShownBody): number => JSON.stringify(message).length;

/** The run whose result `message` is, if it is one (`resultRunId`). */
const runOf = (message: ShownBody): string | undefined =>
  message.role === "unanswered" ? undefined : resultRunId(message);

/** The size in bytes of `shown` as a frame counts it (`frameBytes`). */
export const shownBytes = (shown: readonly Shown[]): number => {
  let bytes = 0;
  for (const each of shown) {
    bytes += bytesOf(each.shown.message);
  }
  return bytes;
};

/** How many entries one read of pi's history takes. */
const pageEntries = 50;

/**
 * A message the chat shows, by its ID, as pi's log has it: what a read
 * gives, shown to the person only once rendered (`ChatTranscript.render`).
 */
export interface Shown {
  id: number;
  shown: ShownMessage;
}

/** The person's words of question `asked` (`questionText`), trimmed; empty for none. */
const wordsOf = ({ message }: ShownMessage): string =>
  message.role === "user" ? questionText(message).trim() : "";

/**
 * When answer `messageId` was said, in ms, as `log` shows it: when its
 * response ended (`shownAt`); `undefined` for a message that is no answer.
 */
export const answeredAtIn = async (
  log: TranscriptLog,
  messageId: number
): Promise<number | undefined> => {
  const entryId = entryOfMessage(messageId);
  const [messages] = await log.shown(
    { after: entryId - 1, before: entryId + 1, order: "ascending" },
    1
  );
  const shown = messages?.[messageId - messageIdOf(entryId, 0)];
  return shown?.message.role === "assistant"
    ? shownAt(shown.message)
    : undefined;
};

/** What a person typed of a question, by its message ID, as its files name it. */
export interface Typed {
  question: number;
  /** The entry of the message they wrote it in: the first, for one asked again (`ShownMessage.again`). */
  wrote: number;
  text: string;
  /**
   * The draft its answer made or changed, of a mail pasted in the chat: null
   * for one the person doesn't check, which is on its desk all the same, and
   * none where it made none.
   */
  draftId?: string | null;
}

/**
 * What reads of the whole chat need, kept in memory as the object runs
 * and extended from the last message it folded (`through`): pi's entries
 * up to there never change, so nothing of it is stored again.
 */
interface Folded {
  /** The last message folded; 0 for none. */
  through: number;
  /** What the people wrote, a part each (`said`), typed for a routine's question or not, and whether the last response asked. */
  said: { text: string; isRoutine: boolean }[];
  latest?: string;
  /** What the person typed of each question, in order (`typed`); empty for one whose words aren't theirs. */
  typed: Typed[];
  asked: boolean;
  /** Whether others' words stand in any message (`holdsOthersWords`). */
  others: boolean;
  /** The IDs of each run's shown results (`resultsOf`). */
  results: Map<string, number[]>;
}

/** A question and what was said to it so far (`ChatTranscript.answersAfter`). */
interface AnswerGroup {
  question: Shown | undefined;
  text: string;
  rows: number;
  through: number;
  failed?: boolean;
  /** What it said of it that stands, whatever it says after. */
  stands?: string;
}

/**
 * `group` with `row` folded into it, a memory it saved into `saved`: only
 * what the agent said or ran answers, so a question a stop withdrew
 * leaves it as it is.
 */
const foldAnswer = (
  group: AnswerGroup,
  { id, shown: { message } }: Shown,
  saved: { memory: ChatSavedMemory; id: number }[]
): void => {
  if (message.role !== "assistant" && message.role !== "toolResult") {
    return;
  }
  group.rows += 1;
  group.through = id;
  if (message.role === "assistant") {
    const words = textOf(message).trim();
    if (words !== "") {
      group.text = [group.stands, words].filter(Boolean).join("\n\n");
      // A routine answers whole before it waits on a change (held-steps.ts
      // `answersFirst`): what became of that comes after its answer.
      if (
        message.stopReason === "stop" &&
        isRoutineKey(group.question?.shown.key)
      ) {
        group.stands = group.text;
      }
    }
    group.failed =
      message.stopReason === "error" || message.stopReason === "aborted";
    return;
  }
  const memory = savedOf(message);
  if (memory !== undefined) {
    saved.push({ memory, id });
  }
};

/** Whether card `proposal` signs its person in to app `provider` itself. */
const signsInTo = (
  proposal: ChatConnectionProposal | undefined,
  provider: string
): boolean => {
  const apps = proposal?.kind === "connect_one_of" ? proposal.apps : [proposal];
  return apps.some(
    (app) =>
      app?.kind === "connect_app" && app.signsIn === true && app.id === provider
  );
};

/** Whether an answer of the agent's asks its person something back, which ended its turn. */
export const asksPerson = (
  message: Extract<Shown["shown"]["message"], { role: "assistant" }>
): boolean =>
  // Cut off by the model's limit, its calls never ran.
  message.stopReason !== "length" &&
  message.content.some(
    (part) => part.type === "toolCall" && part.name === "askQuestions"
  );

/**
 * Whether an answer ended its turn by what it gave: its words, or the emoji
 * it put on its person's message and nothing it still had to do beside that
 * (chat/assistant/react.ts), once that stands (`reacted`).
 */
const endsAnswered = (
  message: Extract<Shown["shown"]["message"], { role: "assistant" }>,
  reacted: boolean
): boolean => {
  if (message.stopReason === "stop") {
    return true;
  }
  const calls = message.content.filter((part) => part.type === "toolCall");
  return (
    reacted &&
    message.stopReason === "toolUse" &&
    calls.length > 0 &&
    calls.every(({ name }) => name === reactName)
  );
};

/**
 * The brief a person just said yes to in this turn, or had kept at once as
 * they asked for it (`proposeRoutine`), so its first run may search by it. Of
 * a change only a brief that changed: its card shows no other, so a yes to
 * another hour is none to the brief.
 */
const agreedRoutineTask = (
  message: Extract<Shown["shown"]["message"], { role: "toolResult" }>
): string | undefined => {
  if (message.toolName !== proposeRoutineName || message.isError) {
    return undefined;
  }
  const answer = routineAnswerSchema.safeParse(message.details);
  if (
    !answer.success ||
    !answer.data.yes ||
    (answer.data.act !== "make" && answer.data.act !== "change")
  ) {
    return undefined;
  }
  const { was, routine } = answer.data;
  return routine.task === was?.task ? undefined : routine.task;
};

/**
 * How many addresses of one message count as typed. A mail its person
 * pasted can list one for every answer: which of them the chat visits would
 * tell its sender what the chat read. Any other waits for their yes.
 */
const addressesPerMessage = 3;

/**
 * What its person typed of a question whose words are `text`: none of what
 * answers a card, or another chat's task, which a model wrote and nobody saw.
 * A routine's brief counts whole: its person asked for it, or wrote it.
 */
export const typedOf = (
  {
    key,
    handed,
    typed,
  }: {
    key?: string | undefined;
    handed?: string | undefined;
    typed?: string | undefined;
  },
  text: string
): string => (isCardAnswer(key) || handed !== undefined ? "" : (typed ?? text));

/** Whether `text`, which a person sent, holds what they didn't type: a mail, or a character nobody sees. */
const isPasted = (text: string): boolean => holdsMail(text) || hasUnseen(text);

/** `folded` with message `id`, `shown`, folded into it. */
const fold = (folded: Folded, { id, shown }: Shown): void => {
  const { message } = shown;
  const wrote = shown.again ?? shown.entryId;
  if (isCardAnswer(shown.key)) {
    folded.latest = "";
    folded.typed.push({ question: id, wrote, text: "" });
    folded.through = id;
    return;
  }
  if (message.role === "assistant") {
    folded.asked = asksPerson(message);
  } else if (message.role === "user") {
    folded.others ||=
      shown.handed !== undefined || isPasted(questionText(message));
    if (!folded.asked) {
      folded.said.push({
        text: shown.typed ?? questionText(message),
        isRoutine: shown.typed !== undefined,
      });
    }
    const ignore = folded.asked || shown.handed !== undefined;
    folded.latest = ignore ? "" : questionText(message);
    folded.typed.push({
      question: id,
      wrote,
      text: folded.asked ? "" : typedOf(shown, questionText(message)),
    });
    folded.asked = false;
  } else if (message.role === "toolResult") {
    const task = agreedRoutineTask(message);
    if (task !== undefined) {
      folded.latest =
        folded.latest !== undefined && folded.latest !== ""
          ? `${folded.latest}\n${task}`
          : task;
    }
    const { reply } = replyOf(message, true);
    const question = folded.typed.at(-1);
    if (question !== undefined && reply !== undefined) {
      question.draftId = reply.draftId;
    }
  }
  const run = runOf(message);
  if (run !== undefined) {
    folded.results.set(run, [...(folded.results.get(run) ?? []), id]);
  }
  folded.through = id;
};

/** The transcript of the chat whose object holds `db` and `kv`, read from pi's log. */
export class ChatTranscript {
  readonly #db: DrizzleSqliteDODatabase;
  readonly #kv: DurableObjectStorage["kv"];
  readonly #log: () => Promise<TranscriptLog>;

  /** What reads of the whole chat need (`#folded`), as far as folded. */
  readonly #fold: Folded = {
    through: 0,
    said: [],
    typed: [],
    asked: false,
    others: false,
    results: new Map(),
  };

  constructor(
    db: DrizzleSqliteDODatabase,
    kv: DurableObjectStorage["kv"],
    log: () => Promise<TranscriptLog>
  ) {
    this.#db = db;
    this.#kv = kv;
    this.#log = log;
  }

  /** What the chat is; `undefined` before its person's object said (`keepFacts`). */
  get facts(): ChatFacts | undefined {
    return chatFactsSchema.safeParse(this.#kv.get(factsKey)).data;
  }

  /**
   * Keeps what the chat is, as its person's object said, unless kept
   * already. What it kept in a format this code doesn't read is taken
   * again marked as a private read: whether it was can't be read back, so
   * nothing is let through for want of the mark (private-reads.ts).
   */
  keepFacts(facts: ChatFacts): void {
    if (this.facts === undefined) {
      const unread = this.#kv.get(factsKey) !== undefined;
      this.#kv.put(factsKey, unread ? { ...facts, privateRead: true } : facts);
    }
  }

  /** Changes what the chat is, as `change` says; `undefined` before it is kept. */
  setFacts(change: Partial<ChatFacts>): ChatFacts | undefined {
    const { facts } = this;
    if (facts === undefined) {
      return undefined;
    }
    const next = { ...facts, ...change };
    this.#kv.put(factsKey, next);
    return next;
  }

  /**
   * Visits the messages the chat shows after message `after` and before
   * message `before` (each left out), in `order`, until `visit` answers
   * false: pi's entries read a page at a time, never all at once.
   */
  async #each(
    order: "ascending" | "descending",
    { after, before }: { after?: number; before?: number },
    visit: (each: Shown) => boolean,
    /** How many entries a read takes: fewer for a read of one or two. */
    page = pageEntries
  ): Promise<void> {
    const log = await this.#log();
    const range = {
      // The entries that show them, whole: a bound's own entry too.
      ...(after === undefined ? {} : { after: entryOfMessage(after) - 1 }),
      ...(before === undefined ? {} : { before: entryOfMessage(before) + 1 }),
      order,
    };
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- a page after the other
      const entries = await log.shown(range, page);
      for (const messages of entries) {
        const parts = messages.map((shown, part) => ({
          id: messageIdOf(shown.entryId, part),
          shown,
        }));
        for (const each of order === "ascending" ? parts : parts.toReversed()) {
          if (
            (after === undefined || each.id > after) &&
            (before === undefined || each.id < before) &&
            !visit(each)
          ) {
            return;
          }
        }
      }
      const last = entries.at(-1)?.[0]?.entryId;
      if (entries.length < page || last === undefined) {
        return;
      }
      if (order === "ascending") {
        range.after = last;
      } else {
        range.before = last;
      }
    }
  }

  /** The messages shown after `after` and before `before`, oldest first, for `render` to show. */
  async between(after?: number, before?: number): Promise<Shown[]> {
    const shown: Shown[] = [];
    await this.#each(
      "ascending",
      {
        ...(after === undefined ? {} : { after }),
        ...(before === undefined ? {} : { before }),
      },
      (each) => {
        shown.push(each);
        return true;
      }
    );
    return shown;
  }

  /** Message `id`, as the chat shows it; `undefined` for none. */
  async #one(id: number): Promise<ShownMessage | undefined> {
    let found: ShownMessage | undefined;
    await this.#each(
      "ascending",
      { after: id - 1, before: id + 1 },
      (each) => {
        found = each.shown;
        return false;
      },
      1
    );
    return found;
  }

  /**
   * What reads of the whole chat need (`Folded`), up to the last message
   * the chat shows now: what was folded before, and what it shows since.
   */
  async #folded(): Promise<Folded> {
    // Folded in as each page is read, so a long chat is never held whole.
    // pi's entries up to what was folded never change, so of two reads at
    // once each folds in what the other hasn't, and neither waits on the
    // other (one may be part of pi's open, which the other would wait on).
    await this.#each("ascending", { after: this.#fold.through }, (each) => {
      if (each.id > this.#fold.through) {
        fold(this.#fold, each);
      }
      return true;
    });
    return this.#fold;
  }

  /** Whether the chat shows any message up to `upTo`. */
  async #anyFrom(upTo: number): Promise<boolean> {
    let any = false;
    await this.#each("descending", { before: upTo + 1 }, () => {
      any = true;
      return false;
    });
    return any;
  }

  /** Where the chat stands, as its person's list shows it; none while it shows no message. */
  async listed(): Promise<ChatListed | undefined> {
    let last: { id: number; at: number } | undefined;
    let answer: number | null = null;
    let asks = false;
    let ended = false;
    // Back from the last: stops at the first answer, most often a step
    // or two back.
    await this.#each(
      "descending",
      {},
      ({ id, shown }) => {
        // Hidden from the page (`render`), so never its last shown message.
        if (isCardAnswer(shown.key)) {
          return true;
        }
        last ??= { id, at: shownAt(shown.message) };
        const { message } = shown;
        if (message.role !== "assistant") {
          ended ||=
            message.role === "toolResult" &&
            message.toolName === nothingNewName &&
            !message.isError;
          return true;
        }
        answer = id;
        asks = asksPerson(message);
        return false;
      },
      4
    );
    if (last === undefined) {
      return undefined;
    }
    const named = z.string().min(1).safeParse(this.#kv.get(namedKey)).data;
    return {
      lastMessageId: last.id,
      lastAnswerId: answer,
      lastAt: last.at,
      asks,
      quiet: ended && (await this.mayEndQuiet()),
      ...(named === undefined ? {} : { named }),
    };
  }

  /**
   * Whether the chat's turn may end without an answer (`nothingNew`), and
   * where it did, whether it still stands so: a routine asked it, its person
   * wrote nothing since, its agent not a word in any step, and its last step
   * calls for nothing else, whose answer it would never read.
   */
  async mayEndQuiet(): Promise<boolean> {
    let may = false;
    let last = true;
    await this.#each("descending", {}, ({ shown: { key, message } }) => {
      if (message.role === "user") {
        may = isRoutineKey(key);
        return false;
      }
      if (message.role !== "assistant") {
        return true;
      }
      const alone =
        !last ||
        message.content.every(
          (part) => part.type !== "toolCall" || part.name === nothingNewName
        );
      last = false;
      return alone && textOf(message).trim() === "";
    });
    return may;
  }

  /** Whether the chat rests on an answer its agent finished before message `before`, with nothing said, asked back or stopped since. */
  async restsBefore(before: number): Promise<boolean> {
    let rests = false;
    let reacted = false;
    await this.#each(
      "descending",
      {},
      ({ id, shown: { message } }) => {
        if (message.role === "toolResult" && message.toolName === reactName) {
          reacted = true;
          return !message.isError;
        }
        rests =
          message.role === "assistant" &&
          endsAnswered(message, reacted) &&
          id < before;
        return false;
      },
      1
    );
    return rests;
  }

  /**
   * Whether the agent offered its person, since they last said something, to
   * sign in to app `provider` on a card of the chat's, in the turn whose
   * question is entry `from`, as far as the chat shows it.
   */
  async offersSignIn(provider: string, from: number): Promise<boolean> {
    let offered = false;
    let asked = false;
    await this.#each("descending", {}, ({ shown: { entryId, message } }) => {
      if (message.role === "user") {
        asked = entryId >= from;
        return false;
      }
      offered ||=
        message.role === "toolResult" &&
        signsInTo(connectorProposalOf(message), provider);
      return true;
    });
    return offered && asked;
  }

  /** The ID of the last message the chat shows, 0 for none. */
  async lastId(): Promise<number> {
    let last = 0;
    await this.#each(
      "descending",
      {},
      ({ id }) => {
        last = id;
        return false;
      },
      1
    );
    return last;
  }

  /**
   * What the messages after message `after` up to message `upTo` said
   * (search.ts `saidOf`), oldest first, those that said anything: at
   * most a page ({@link saidPageMessages}, about {@link saidPageChars}
   * characters), and the ID of the last message the page went through.
   */
  async saidAfter(after: number, upTo: number): Promise<SaidPage> {
    const said: ChatSaid = [];
    let through = after;
    let chars = 0;
    let read = 0;
    await this.#each(
      "ascending",
      { after, before: upTo + 1 },
      ({ id, shown }) => {
        if (chars >= saidPageChars || read >= saidPageMessages) {
          return false;
        }
        read += 1;
        const text = isCardAnswer(shown.key) ? "" : saidOf(shown.message);
        if (text !== "") {
          said.push({ id, text });
          chars += text.length;
        }
        through = id;
        return true;
      }
    );
    return { said, through };
  }

  /** Notes that the list was told the chat is named `named` (`listed`), unless a newer plan named it since. */
  namedTold(named: string): void {
    if (this.#kv.get(namedKey) === named) {
      this.#kv.delete(namedKey);
    }
  }

  /**
   * What the chat's agent answered after message `after`, up to message
   * `upTo`, each question apart (`TranscriptAnswer`): its answer is the
   * last words said before the next question, so a question queued into a
   * turn has its own. Words said after `after` before any question there
   * answer the question before it. The last question's answer counts once
   * the turn is `ended`; before that only its words so far, when there are
   * some (a step that waits on its person said them), `through` stopping
   * before what it holds while that has none. `unanswered` when
   * the turn ended with that question given no words, or ended failed or
   * cut off (its last response's `stopReason`), whose words then count for
   * none: a question so ended stops it there, `through` its last message,
   * so its line goes before what was said after it. The memories saved
   * there too, each with its message, and the last question's key and
   * when it was kept.
   */
  async answersAfter(
    after: number,
    upTo: number,
    ended: boolean
  ): Promise<{
    answers: TranscriptAnswer[];
    unanswered: boolean;
    saved: { memory: ChatSavedMemory; id: number }[];
    through: number;
    asking: { key: string | null; at: number } | null;
  }> {
    let opening: Shown | undefined;
    await this.#each("descending", { before: after + 1 }, (each) => {
      if (each.shown.message.role !== "user" || isCardAnswer(each.shown.key)) {
        return true;
      }
      opening = each;
      return false;
    });
    const rows = await this.between(after, upTo + 1);
    const groups: AnswerGroup[] = [
      { question: opening, text: "", rows: 0, through: after },
    ];
    const saved: { memory: ChatSavedMemory; id: number }[] = [];
    for (const row of rows) {
      const { message } = row.shown;
      const group = groups.at(-1);
      if (isCardAnswer(row.shown.key)) {
        continue;
      }
      if (message.role === "user") {
        groups.push({ question: row, text: "", rows: 1, through: row.id });
      } else if (group !== undefined) {
        foldAnswer(group, row, saved);
      }
    }
    // The first question whose turn failed ends what goes now: its line
    // comes before anything said after it.
    const failed = groups.find(
      (group, at) => group.failed === true && (at < groups.length - 1 || ended)
    );
    if (failed !== undefined) {
      failed.text = "";
      groups.splice(groups.indexOf(failed) + 1);
    }
    const done = ended || failed !== undefined;
    const through = failed?.through ?? stopsAt(groups, after, upTo, done);
    const last = groups.length - 1;
    const trailing = groups[last];
    const answered = groups.flatMap((group, at): TranscriptAnswer[] => {
      const over = at < last || done;
      if (group.rows === 0 || (!over && group.text === "")) {
        return [];
      }
      const said = group.question?.shown.message;
      return [
        {
          key: group.question?.shown.key ?? null,
          question: said?.role === "user" ? questionText(said).trim() : "",
          askedAt: said === undefined ? Date.now() : shownAt(said),
          text: group.text,
          ended: over,
          ...(group.question?.shown.queued === true ? { queued: true } : {}),
        },
      ];
    });
    const asked = trailing?.question?.shown;
    return {
      answers: answered,
      unanswered:
        done &&
        trailing !== undefined &&
        trailing.rows > 0 &&
        trailing.text === "",
      saved: saved.filter(({ id }) => id <= through),
      through,
      asking:
        asked === undefined
          ? null
          : { key: asked.key ?? null, at: shownAt(asked.message) },
    };
  }

  /**
   * Keeps what pi doesn't of the messages a sync shows now (harness.ts
   * `#keep`): how long each response thought, and what the newest plan
   * among them names the chat, and that the model knows the reactions a
   * question told it. Synchronous, so the sync keeps it in the transaction
   * that moves how far the chat shows.
   */
  keep(shown: readonly ShownMessage[]): void {
    for (const each of shown) {
      this.#indexCall(each);
      const named = namedBy(each.message);
      if (named !== undefined) {
        this.#kv.put(namedKey, named);
      }
      for (const { messageId, rating } of each.reactions ?? []) {
        this.#known(messageId, rating);
      }
      if (each.thinkingMs !== undefined && each.message.role === "assistant") {
        this.#db
          .insert(answers)
          .values({
            messageId: messageIdOf(each.entryId, 0),
            thinkingMs: each.thinkingMs,
          })
          .onConflictDoUpdate({
            target: answers.messageId,
            set: { thinkingMs: each.thinkingMs },
          })
          .run();
      }
    }
  }

  /**
   * What the people of the chat wrote in it, their messages' text in order,
   * one a line, never the model's: what a chat app's write is traced to
   * (channels/stephen-rules.ts). Of a question a routine asked, the words
   * they typed alone (`ShownMessage.typed`). Left out: the message after the
   * agent asked its questions (`askQuestions`), which the page writes from
   * the model's own questions and options (chat/composer/asked-questions.tsx
   * `answersText`), or the person typed while they waited; holding it out
   * only asks more.
   */
  async said(): Promise<string> {
    const { said } = await this.#folded();
    return said.map(({ text }) => text).join("\n");
  }

  /**
   * Whether a message of the chat's ever held others' words: a mail pasted in
   * it, also in answer to what the agent asked (which `said` leaves out), a
   * character nobody sees, which nobody types, or a task of another chat's.
   */
  async holdsOthersWords(): Promise<boolean> {
    const { others } = await this.#folded();
    return others;
  }

  /**
   * The web addresses in `said` that count as typed, by their keys
   * (addresses.ts): of each message the first few
   * (`addressesPerMessage`), of a routine's question all its person typed.
   */
  async typedAddresses(): Promise<Set<string>> {
    const { said } = await this.#folded();
    const typed = await Promise.all(
      said.map(async ({ text, isRoutine }) => {
        if (isRoutine) {
          return [...typedKeysOf(text)];
        }
        const pages = await firstPagesIn(text, addressesPerMessage);
        // As they wrote it too: a chat passes "müller.de" on as it stands.
        return [...pages].flatMap(([key, page]) => [key, ...typedKeysOf(page)]);
      })
    );
    return new Set(typed.flat());
  }

  /**
   * What a web search may rely on: the latest question alone, excluding
   * generated answers just as `said` does. Of a routine it is the whole
   * brief its person keeps (or that was kept in this turn, as they said yes to
   * it or asked for it), not what they typed of it alone: the names in it are
   * what it is to look up, and its search goes to no address of its own.
   */
  async latestSaid(): Promise<string> {
    const { latest } = await this.#folded();
    return latest ?? "";
  }

  /** What the person themselves typed of the latest question (`opaque` / `identifier` guard). */
  async latestTyped(): Promise<string> {
    const { typed } = await this.#folded();
    return typed.at(-1)?.text ?? "";
  }

  /** What the person themselves typed of each question, the latest last; empty where an agent wrote the words. */
  async typed(): Promise<Typed[]> {
    const { typed } = await this.#folded();
    return [...typed];
  }

  /**
   * The arguments of the model's call `callId` to tool `name`, when it made
   * it, and what the tool kept with its result (`details`); `undefined` for
   * a call the chat doesn't show, or one the tool refused (its result an
   * error). Read back from the newest: a result comes after its call.
   */
  async call(
    name: string,
    callId: string
  ): Promise<
    { args: unknown; at: number; id: number; details?: unknown } | undefined
  > {
    if (name === "requestSecret") {
      const id = this.secretMessageId(callId);
      if (id === undefined) {
        return undefined;
      }
      const shown = await this.#one(id);
      const message = shown?.message;
      if (
        message?.role !== "assistant" ||
        this.secretMessageId(callId) !== id
      ) {
        return undefined;
      }
      const part = message.content.find(
        (each) =>
          each.type === "toolCall" && each.name === name && each.id === callId
      );
      return part?.type === "toolCall"
        ? { id, args: part.arguments, at: message.timestamp }
        : undefined;
    }
    let found:
      | { args: unknown; at: number; id: number; details: unknown }
      | undefined;
    let details: unknown;
    await this.#each("descending", {}, ({ id, shown: { message } }) => {
      if (message.role === "toolResult") {
        if (message.toolCallId !== callId) {
          return true;
        }
        ({ details } = message);
        return !message.isError;
      }
      if (message.role !== "assistant") {
        return true;
      }
      const part = message.content.find(
        (each) =>
          each.type === "toolCall" && each.id === callId && each.name === name
      );
      if (part?.type !== "toolCall") {
        return true;
      }
      found = { id, args: part.arguments, at: message.timestamp, details };
      return false;
    });
    return found;
  }

  /**
   * The newest call to tool `name` that the tool took (a good result right
   * after it), with the message that made it; `undefined` where the chat
   * shows none.
   */
  async latestCall(
    name: string
  ): Promise<{ args: unknown; id: number } | undefined> {
    const accepted = new Set<string>();
    let found: { args: unknown; id: number } | undefined;
    await this.#each("descending", {}, ({ id, shown: { message } }) => {
      if (message.role === "toolResult") {
        if (message.toolName === name && !message.isError) {
          accepted.add(message.toolCallId);
        }
        return true;
      }
      if (message.role !== "assistant") {
        return true;
      }
      const part = message.content.findLast(
        (each) =>
          each.type === "toolCall" &&
          each.name === name &&
          accepted.has(each.id)
      );
      accepted.clear();
      if (part?.type !== "toolCall") {
        return true;
      }
      found = { args: part.arguments, id };
      return false;
    });
    return found;
  }

  // Indexed in the same commit as the shown cursor. A reused model ID
  // invalidates both calls, even in one message or across a restart.
  // Keep the first card's ID so a returning follower can remove it.
  #indexCall({ message, entryId }: ShownMessage): void {
    if (message.role === "assistant") {
      for (const part of message.content) {
        if (part.type !== "toolCall" || part.id.length > 512) {
          continue;
        }
        const key = callKey(part.id);
        const card = secretPrefix + part.id;
        const prior = this.#kv.get(key);
        if (prior === undefined) {
          const secret = part.name === "requestSecret";
          this.#kv.put(key, secret);
          if (secret) {
            this.#kv.put(card, {
              id: messageIdOf(entryId, 0),
              accepted: false,
            });
          }
        } else {
          this.#kv.put(key, false);
          const first = this.#kv.get(card);
          if (first !== undefined) {
            this.#kv.put(card, { ...cardRecord.parse(first), accepted: false });
          }
        }
      }
    } else if (
      message.role === "toolResult" &&
      message.toolName === "requestSecret" &&
      message.toolCallId.length <= 512 &&
      this.#kv.get(callKey(message.toolCallId)) === true
    ) {
      this.#kv.put(callKey(message.toolCallId), false);
      const key = secretPrefix + message.toolCallId;
      this.#kv.put(key, {
        ...cardRecord.parse(this.#kv.get(key)),
        accepted: !message.isError,
      });
    }
  }

  // Tool execution may precede the assistant message's commit. Only an
  // unseen ID or the first request still awaiting its result can pause chat.
  canRequestSecret(callId: string): boolean {
    return this.#kv.get(callKey(callId)) !== false;
  }

  secretMessageId(callId: string): number | undefined {
    if (typeof callId !== "string" || callId.length > 512) {
      return undefined;
    }
    const card = cardRecord.safeParse(this.#kv.get(secretPrefix + callId)).data;
    return card?.accepted === true ? card.id : undefined;
  }

  secretCards(): Map<number, string> {
    // One assistant message can contain both accepted and refused calls.
    // Keep an empty entry too, so followers remove a revoked card.
    const calls = new Map<number, string[]>();
    for (const [key, value] of this.#kv.list({ prefix: secretPrefix })) {
      const { id, accepted } = cardRecord.parse(value);
      const ids = calls.get(id) ?? [];
      if (accepted) {
        ids.push(key.slice(secretPrefix.length));
      }
      calls.set(id, ids);
    }
    return new Map(
      [...calls].map(([id, ids]) => [id, ids.toSorted().join("\n")])
    );
  }

  /** Message `id`: pi's, or a question a stop withdrew; `undefined` for none. */
  async message(id: number): Promise<ShownBody | undefined> {
    const shown = await this.#one(id);
    return isCardAnswer(shown?.key) ? undefined : shown?.message;
  }

  /** When answer `id` was said, in ms; `undefined` for a message that is no answer. */
  async answeredAt(id: number): Promise<number | undefined> {
    return await answeredAtIn(await this.#log(), id);
  }

  /**
   * What the person asked in the turn that ended with answer `answerId`,
   * for their own Brain: their words alone of their last question before
   * it (`questionText`: no note of files, no recall). `deleted` for a
   * message that is no answer; `no_text` for a turn with no words of
   * theirs (files alone).
   */
  async questionBefore(
    answerId: number
  ): Promise<
    | { kind: "question"; question: string }
    | { kind: "skipped"; reason: "deleted" | "no_text" }
  > {
    if ((await this.answeredAt(answerId)) === undefined) {
      return { kind: "skipped", reason: "deleted" };
    }
    const question = await this.#questionBefore(answerId);
    return question === undefined
      ? { kind: "skipped", reason: "no_text" }
      : { kind: "question", question };
  }

  /**
   * The chat's last question, in the person's words (`questionText`), with
   * what of it they typed where they didn't type it all, and what Build it
   * made where it is that, and the run it rests on where another chat asked
   * it: what a turn that continues it, or asks it again, goes on from. And
   * which message that asks again, however often: the one they wrote. None
   * before any, or for one of no words.
   */
  async lastQuestion(): Promise<
    | {
        text: string;
        again: number;
        typed?: string;
        handed?: string;
        built?: ShownBuilt;
      }
    | undefined
  > {
    const asked = await this.#askedBefore();
    const text = asked === undefined ? "" : wordsOf(asked);
    return asked === undefined || text === ""
      ? undefined
      : {
          text,
          again: asked.again ?? asked.entryId,
          ...(asked.typed === undefined ? {} : { typed: asked.typed }),
          ...(asked.handed === undefined ? {} : { handed: asked.handed }),
          ...(asked.built === undefined ? {} : { built: asked.built }),
        };
  }

  /**
   * The person's words of the last question before message `before` (of
   * all, without it), trimmed; none for none, for one of no words, and for
   * one another chat of theirs asked, whose words are none of the person's.
   */
  async #questionBefore(before?: number): Promise<string | undefined> {
    const asked = await this.#askedBefore(before);
    const question =
      asked === undefined || asked.handed !== undefined ? "" : wordsOf(asked);
    return question === "" ? undefined : question;
  }

  /**
   * The last question before message `before` (of all, without it), but a
   * card's answer. Of one that answers the agent's own questions
   * (`asksPerson`), nothing counts as typed, also once it is asked again.
   */
  async #askedBefore(before?: number): Promise<ShownMessage | undefined> {
    let asked: ShownMessage | undefined;
    let toAgent = false;
    await this.#each(
      "descending",
      before === undefined ? {} : { before },
      ({ shown }) => {
        const { message } = shown;
        const isQuestion = message.role === "user" && !isCardAnswer(shown.key);
        if (asked === undefined) {
          asked = isQuestion ? shown : undefined;
          return true;
        }
        toAgent = message.role === "assistant" && asksPerson(message);
        return message.role !== "assistant" && !isQuestion;
      }
    );
    return asked === undefined || !toAgent ? asked : { ...asked, typed: "" };
  }

  /** Whether message `id` is an answer of the chat's. */
  async isAnswer(id: number): Promise<boolean> {
    const message = await this.message(id);
    return message?.role === "assistant";
  }

  /**
   * Keeps how the chat's person reacted to answer `id` (`null`: not), for
   * an answer `isAnswer` found: synchronous, so the caller keeps it in one
   * transaction with its audit. The model is told with their next question
   * (`reactionsToTell`).
   */
  rate(id: number, rating: ChatRating | null): void {
    // Reacted to before with no word to the model since: it still knows what it knew.
    const untold = this.untold().get(id);
    const known = untold === undefined ? this.#ratingOf(id) : untold;
    const set = { rating: rating?.value ?? null };
    this.#db
      .insert(answers)
      .values({ messageId: id, ...set })
      .onConflictDoUpdate({ target: answers.messageId, set })
      .run();
    this.#known(id, known);
  }

  /** How the person reacted to answer `id`, as it stands now; null for not. */
  #ratingOf(id: number): ChatRating | null {
    const row = this.#db
      .select()
      .from(answers)
      .where(eq(answers.messageId, id))
      .get();
    const value = row?.rating ?? null;
    return value === null ? null : { value };
  }

  /** The model knows `rating` of answer `id`: to be told the one that stands where it is another. */
  #known(id: number, rating: ChatRating | null): void {
    const key = `${untoldPrefix}${id}`;
    if (sameRating(rating, this.#ratingOf(id))) {
      this.#kv.delete(key);
    } else {
      this.#kv.put(key, rating);
    }
  }

  /**
   * The answers whose reaction the model isn't told yet, by their message
   * IDs, oldest first, each with the one it knows; null for none.
   */
  untold(): ReadonlyMap<number, ChatRating | null> {
    return new Map(
      [...this.#kv.list({ prefix: untoldPrefix })]
        .map(
          ([key, known]) =>
            [
              Number(key.slice(untoldPrefix.length)),
              knownRatingSchema.parse(known),
            ] as const
        )
        .toSorted(([a], [b]) => a - b)
    );
  }

  /** The reactions the model isn't told yet (`untold`), with the question whose answer each is to. */
  async reactionsToTell(): Promise<Reaction[]> {
    const reactions: Reaction[] = [];
    for (const [messageId, before] of this.untold()) {
      // oxlint-disable-next-line no-await-in-loop -- few: those since the last question
      const question = await this.#questionBefore(messageId);
      const rating = this.#ratingOf(messageId);
      // Unless put back as it was while the question was read.
      if (!sameRating(before, rating)) {
        reactions.push({
          messageId,
          ...(question === undefined ? {} : { question }),
          before,
          rating,
        });
      }
    }
    return reactions;
  }

  /**
   * Where a page before the message with ID `before` begins (after the
   * message with ID `after`), from the question of the turn it would
   * otherwise start inside, and whether there is more before (`older`):
   * the newest page with none. No more than a frame carries, the newest
   * kept: a page of large results starts inside its turn.
   */
  async pageBefore(
    before?: number
  ): Promise<{ after: number; older: boolean }> {
    let count = 0;
    let bytes = 0;
    let oldest: number | undefined;
    let after: number | undefined;
    await this.#each(
      "descending",
      before === undefined ? {} : { before },
      ({ id, shown }) => {
        bytes += bytesOf(shown.message);
        // Past a frame: the page begins after it.
        if (bytes > frameBytes && count > 0) {
          after = id;
          return false;
        }
        count += 1;
        if (count === chatHistoryPage) {
          oldest = id;
        }
        // From the question of the turn the page's oldest is in.
        if (oldest !== undefined && shown.message.role === "user") {
          after = id - 1;
          return false;
        }
        return true;
      }
    );
    const from = after ?? (oldest === undefined ? 0 : oldest - 1);
    return { after: from, older: from > 0 && (await this.#anyFrom(from)) };
  }

  /** The newest page, replacing the messages a follower had. */
  async window(): Promise<
    Awaited<ReturnType<ChatTranscript["frameAfter"]>> & { older: boolean }
  > {
    const { after, older } = await this.pageBefore();
    return { ...(await this.frameAfter(after)), older };
  }

  /**
   * The messages after the one with ID `after` that fit one frame
   * (`frameBytes`), the first always, as pi's log has them, for `render`
   * to show; the last message it went through, and whether more follow,
   * which a follow gets in the frames after.
   */
  async frameAfter(
    after: number
  ): Promise<{ shown: Shown[]; through: number; more: boolean }> {
    const shown: Shown[] = [];
    let bytes = 0;
    let end: number | undefined;
    await this.#each("ascending", { after }, (each) => {
      bytes += bytesOf(each.shown.message);
      if (bytes > frameBytes && shown.length > 0) {
        end = each.id;
        return false;
      }
      shown.push(each);
      return true;
    });
    return {
      shown,
      through: end === undefined ? after : end - 1,
      more: end !== undefined,
    };
  }

  /** Messages `ids`, those the chat shows, oldest first, for `render` to show. */
  async only(ids: readonly number[]): Promise<Shown[]> {
    const shown: Shown[] = [];
    for (const id of new Set(ids)) {
      // oxlint-disable-next-line no-await-in-loop -- few: those an erasure replaced
      const one = await this.#one(id);
      if (one !== undefined) {
        shown.push({ id, shown: one });
      }
    }
    return shown.toSorted((a, b) => a.id - b.id);
  }

  /**
   * `shown` as the person reads it: each result of a run in `withheld`
   * as its replacement reads (`withheldCopy`), each answer with how long
   * it thought and what they thought of it (`answers`); a chat whose
   * answers may ask questions only in Grasp's own app. Synchronous: the
   * caller takes `withheld` and sends what this renders with no await
   * between, so nothing goes out rendered as an older erasure count stood.
   */
  render(
    shown: readonly Shown[],
    withheld: ReadonlySet<string>,
    cards?: CardStates
  ): ChatMessage[] {
    const asking = this.facts?.via === "web";
    const notes = new Map(
      shown.length === 0
        ? []
        : this.#db
            .select()
            .from(answers)
            .where(
              inList(
                answers.messageId,
                shown.flatMap(({ id, shown: { message } }) =>
                  message.role === "assistant" ? [id] : []
                )
              )
            )
            .all()
            .map((row) => [row.messageId, row] as const)
    );
    return shown.flatMap(({ id, shown: each }) => {
      if (isCardAnswer(each.key)) {
        return [];
      }
      const run = runOf(each.message);
      const note = notes.get(id);
      const message = chatMessageOf(
        id,
        run !== undefined && withheld.has(run)
          ? withheldCopy(each.message)
          : each.message,
        new Date(shownAt(each.message)),
        note?.thinkingMs ?? null,
        asking,
        each.built,
        each.key,
        each.plan,
        cards
      );
      if (message === undefined) {
        return [];
      }
      if (message.role === "user" && each.handed !== undefined) {
        return [{ ...message, fromChat: true }];
      }
      if (
        (message.role === "user" || message.role === "unanswered") &&
        each.mentions !== undefined
      ) {
        return [{ ...message, mentions: each.mentions }];
      }
      const rating = note?.rating ?? null;
      return message.role === "assistant" && rating !== null
        ? [{ ...message, rating: { value: rating } }]
        : [message];
    });
  }

  /** The IDs of the shown results of `runs`, of the whole chat, in order. */
  async resultsOf(runs: readonly string[]): Promise<number[]> {
    // Asked of no run each time a page comes back to a chat that withholds
    // nothing: answered without reading the whole chat.
    if (runs.length === 0) {
      return [];
    }
    const { results } = await this.#folded();
    return runs
      .flatMap((run) => results.get(run) ?? [])
      .toSorted((a, b) => a - b);
  }
}
