import type { Message } from "@earendil-works/pi-ai";
import type { ChatSavedMemory } from "@grasp-os/shared/brain-memories";
import { chatHistoryPage, chatPlanSchema } from "@grasp-os/shared/chat";
import type {
  ChatChannel,
  ChatMade,
  ChatMessage,
  ChatRating,
} from "@grasp-os/shared/chat";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  lt,
  lte,
  max,
  sql,
} from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { z } from "zod";

import { isMessage } from "./agent-messages.ts";
import { resultRunId, textOf, withheldResult } from "./agent.ts";
import { questionText } from "./chat-agent.ts";
import {
  chatMessageOf,
  planNameOf,
  savedOf,
  shownBuiltSchema,
} from "./chat-messages.ts";
import type { ShownBuilt } from "./chat-messages.ts";
import { saidMax, saidOf } from "./chat-search.ts";
import { messages } from "./db/chat/schema.ts";
import { inList } from "./db/d1.ts";

// A chat's transcript as its person reads it, kept in the chat's own
// object (chat-session.ts) beside pi's entries it is copied from: each
// message a turn finished, once, in order (`keep`, in the same
// transaction as the copy's cursor), read back a page at a time
// (`pageBefore`, `shownAfter`).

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
}

/** A stored message, kept by this module only, checked as far as its role. */
const storedMessageSchema = z.custom<Message>(
  (value) => typeof value === "object" && value !== null && isMessage(value)
);

/**
 * A step's result as the chat shows it once what its run read was erased
 * (chat-session.ts `#replaceErased`): the line the model gets in its
 * place (`withheldResult`), which names no cause, its call, run and how it
 * ended kept; any other message as it is.
 */
export const withheldCopy = (message: Message): Message =>
  message.role === "toolResult"
    ? { ...message, content: [{ type: "text", text: withheldResult }] }
    : message;

/** A message a turn finished, as its copy keeps it (chat-harness.ts). */
export interface KeptMessage {
  /** The pi entry it shows. */
  entryId: number;
  message: Message;
  thinkingMs?: number;
  built?: ShownBuilt;
  /** The page's key for a question. */
  key?: string;
}

/** Where the copy stands: the last pi entry kept, `null` for none. */
const shownThroughKey = "shownThrough";

/** What the chat is (`ChatFacts`), kept with the transcript. */
const factsKey = "chat";

/**
 * What the newest plan kept names the chat, until its person's list was
 * told it (`ChatListed.named`, `namedTold`): a list that couldn't be told
 * before a later answer came is told it still.
 */
const namedKey = "named";

/** What the first plan `message` proposed (`proposePlan`) names the chat, if it is an answer that proposed one. */
const namedBy = (message: Message): string | undefined => {
  if (message.role !== "assistant") {
    return undefined;
  }
  for (const part of message.content) {
    if (part.type === "toolCall" && part.name === "proposePlan") {
      const plan = chatPlanSchema.safeParse(part.arguments);
      return plan.success ? planNameOf(plan.data) : undefined;
    }
  }
  return undefined;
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
  /**
   * What a plan in an answer kept since the list was last told names the
   * chat (chat-messages.ts `planNameOf`), the newest such, until told.
   */
  named: z.string().min(1).optional(),
});
export type ChatListed = z.infer<typeof chatListedSchema>;

/**
 * What a chat's own object tells its person's list of its turn
 * (`Workspace.chatChanged`): whether one runs, and a title for its first
 * question with the seed it replaces.
 */
export const turnToldSchema = z.strictObject({
  running: z.boolean().optional(),
  title: z
    .strictObject({ seed: z.string(), title: z.string().min(1) })
    .optional(),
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

/** A stored Build it, as its message shows it; none for any other. */
const builtOf = (stored: string | null): ShownBuilt | undefined => {
  if (stored === null) {
    return undefined;
  }
  const parsed = shownBuiltSchema.safeParse(JSON.parse(stored));
  return parsed.success ? parsed.data : undefined;
};

/**
 * Most bytes of stored messages one frame to a page carries: a follow's
 * update, a page of its history. Well inside what a follow holds for a
 * page (chats-rpc.ts `maxQueuedChat`, 8 MiB) and an RPC's 32 MiB, with
 * room for what goes with them. One message is one row of the chat's
 * SQLite, at most 2 MB, so a frame always carries the next one.
 */
export const frameBytes = 4 * 1024 * 1024;

/** A stored message's size in bytes, as SQLite keeps it. */
const messageBytes = sql<number>`length(CAST(${messages.message} AS BLOB))`;

/** The transcript of the chat whose object holds `storage`. */
export class ChatTranscript {
  readonly #db: DrizzleSqliteDODatabase;
  readonly #kv: DurableObjectStorage["kv"];

  constructor(db: DrizzleSqliteDODatabase, kv: DurableObjectStorage["kv"]) {
    this.#db = db;
    this.#kv = kv;
  }

  /** What the chat is; `undefined` before its person's object said (`keepFacts`). */
  get facts(): ChatFacts | undefined {
    const kept = chatFactsSchema.safeParse(this.#kv.get(factsKey));
    return kept.success ? kept.data : undefined;
  }

  /** Where the chat stands, as its person's list shows it; none while it holds no message. */
  listed(): ChatListed | undefined {
    const last = this.#db
      .select({ id: messages.id, createdAt: messages.createdAt })
      .from(messages)
      .orderBy(desc(messages.id))
      .limit(1)
      .get();
    if (last === undefined) {
      return undefined;
    }
    // Back from the last, by its key: stops at the first answer.
    const answer = this.#db
      .select({ id: messages.id })
      .from(messages)
      .where(eq(messages.role, "assistant"))
      .orderBy(desc(messages.id))
      .limit(1)
      .get();
    const named = z.string().min(1).safeParse(this.#kv.get(namedKey)).data;
    return {
      lastMessageId: last.id,
      lastAnswerId: answer?.id ?? null,
      lastAt: last.createdAt.getTime(),
      ...(named === undefined ? {} : { named }),
    };
  }

  /**
   * What the messages after message `after` said (chat-search.ts
   * `saidOf`), oldest first, those that said anything: at most a page
   * ({@link saidPageMessages}, about {@link saidPageChars} characters),
   * and the ID of the last message the page went through.
   */
  saidAfter(after: number): { said: ChatSaid; through: number } {
    const rows = this.#db
      .select({ id: messages.id, message: messages.message })
      .from(messages)
      .where(gt(messages.id, after))
      .orderBy(asc(messages.id))
      .limit(saidPageMessages)
      .all();
    const said: ChatSaid = [];
    let through = after;
    let chars = 0;
    for (const row of rows) {
      if (chars >= saidPageChars) {
        break;
      }
      const text = saidOf(storedMessageSchema.parse(JSON.parse(row.message)));
      if (text !== "") {
        said.push({ id: row.id, text });
        chars += text.length;
      }
      through = row.id;
    }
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
   * some (a step that waits on its person said them). `unanswered` when
   * the turn ended with that question given no words, or ended failed or
   * cut off (its last response's `stopReason`), whose words then count for
   * none: a question so ended stops it there, `through` its last message,
   * so its line goes before what was said after it. The memories saved
   * there too, each with its message, and the last question's key and
   * when it was kept.
   */
  answersAfter(
    after: number,
    upTo: number,
    ended: boolean
  ): {
    answers: TranscriptAnswer[];
    unanswered: boolean;
    saved: { memory: ChatSavedMemory; id: number }[];
    through: number;
    asking: { key: string | null; at: number } | null;
  } {
    const asked = {
      id: messages.id,
      role: messages.role,
      message: messages.message,
      requestKey: messages.requestKey,
      createdAt: messages.createdAt,
    };
    const opening = this.#db
      .select(asked)
      .from(messages)
      .where(and(eq(messages.role, "user"), lte(messages.id, after)))
      .orderBy(desc(messages.id))
      .get();
    const rows = this.#db
      .select(asked)
      .from(messages)
      .where(and(gt(messages.id, after), lte(messages.id, upTo)))
      .orderBy(asc(messages.id))
      .all();
    type Row = (typeof rows)[number];
    const groups: {
      question: Row | undefined;
      text: string;
      rows: number;
      through: number;
      failed?: boolean;
    }[] = [{ question: opening, text: "", rows: 0, through: after }];
    const saved: { memory: ChatSavedMemory; id: number }[] = [];
    for (const row of rows) {
      const message = storedMessageSchema.parse(JSON.parse(row.message));
      if (message.role === "user") {
        groups.push({ question: row, text: "", rows: 1, through: row.id });
        continue;
      }
      const group = groups.at(-1);
      if (group === undefined) {
        continue;
      }
      group.rows += 1;
      group.through = row.id;
      if (message.role === "assistant") {
        group.text = textOf(message).trim() || group.text;
        group.failed =
          message.stopReason === "error" || message.stopReason === "aborted";
      } else if (message.role === "toolResult") {
        const memory = savedOf(message);
        if (memory !== undefined) {
          saved.push({ memory, id: row.id });
        }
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
    const through = failed?.through ?? upTo;
    const last = groups.length - 1;
    const trailing = groups[last];
    const answers = groups.flatMap((group, at): TranscriptAnswer[] => {
      const over = at < last || done;
      if (group.rows === 0 || (!over && group.text === "")) {
        return [];
      }
      const said =
        group.question === undefined
          ? undefined
          : storedMessageSchema.parse(JSON.parse(group.question.message));
      return [
        {
          key: group.question?.requestKey ?? null,
          question: said?.role === "user" ? questionText(said).trim() : "",
          askedAt: group.question?.createdAt.getTime() ?? Date.now(),
          text: group.text,
          ended: over,
        },
      ];
    });
    return {
      answers,
      unanswered:
        done &&
        trailing !== undefined &&
        trailing.rows > 0 &&
        trailing.text === "",
      saved: saved.filter(({ id }) => id <= through),
      through,
      asking:
        trailing?.question === undefined
          ? null
          : {
              key: trailing.question.requestKey,
              at: trailing.question.createdAt.getTime(),
            },
    };
  }

  /** The ID of the last message the transcript holds, 0 for none. */
  get lastId(): number {
    return (
      this.#db
        .select({ id: max(messages.id) })
        .from(messages)
        .get()?.id ?? 0
    );
  }

  /** The last pi entry the transcript holds, `null` for none. */
  get shownThrough(): number | null {
    const kept = z.int().safeParse(this.#kv.get(shownThroughKey));
    return kept.success ? kept.data : null;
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
   * Keeps what a turn finished, each pi entry once (`shownThrough`), and
   * moves the cursor to `through`: synchronous, so the copy keeps both in
   * the transaction that commits its own cursor. The ID of the first
   * message kept now of each entry, by the entry: a question's, before
   * the step that shows what it recalled. Each kept at `now`.
   */
  keep(
    kept: readonly KeptMessage[],
    through: number | null,
    now: Date
  ): Map<number, number> {
    const shown = this.shownThrough;
    const ids = new Map<number, number>();
    let next = this.lastId + 1;
    for (const each of kept) {
      if (shown !== null && each.entryId <= shown) {
        continue;
      }
      this.#insert(next, each, now);
      const named = namedBy(each.message);
      if (named !== undefined) {
        this.#kv.put(namedKey, named);
      }
      if (!ids.has(each.entryId)) {
        ids.set(each.entryId, next);
      }
      next += 1;
    }
    if (through !== null && (shown === null || through > shown)) {
      this.#kv.put(shownThroughKey, through);
    }
    return ids;
  }

  /**
   * Keeps the person's words of a Build it whose turn couldn't start
   * (`ChatSession.keepBuilt`), with what it made: shown as a question is,
   * with no entry of pi's behind it, so the copy never meets it.
   */
  keepAlone(message: Message, built: ShownBuilt): void {
    this.#insert(this.lastId + 1, { message, built }, new Date());
  }

  /** Inserts `each` as message `id`. */
  #insert(
    id: number,
    each: Omit<KeptMessage, "entryId"> & { entryId?: number },
    now: Date
  ): void {
    this.#db
      .insert(messages)
      .values({
        id,
        role: each.message.role,
        message: JSON.stringify(each.message),
        createdAt: now,
        thinkingMs: each.thinkingMs ?? null,
        built: each.built === undefined ? null : JSON.stringify(each.built),
        requestKey: each.key ?? null,
      })
      .run();
  }

  /**
   * What the people of the chat wrote in it, their messages' text in order,
   * one a line, never the model's: what a chat app's write is traced to
   * (channels/stephen-rules.ts) and the web addresses they typed
   * (chat-addresses.ts). Left out: the message after the agent asked its
   * questions (`askQuestions`), which the page writes from the model's own
   * questions and options (asked-questions.tsx `answersText`), or the
   * person typed while they waited; holding it out only asks more. Read
   * by role, the model's messages only as whether they asked, never the
   * whole transcript.
   */
  said(): string {
    const rows = this.#db
      .select({
        message: sql<
          string | null
        >`CASE WHEN ${messages.role} = 'user' THEN ${messages.message} END`,
        asked: sql<number>`${messages.role} = 'assistant' AND EXISTS (SELECT 1 FROM json_each(${messages.message}, '$.content') WHERE json_extract(value, '$.type') = 'toolCall' AND json_extract(value, '$.name') = 'askQuestions')`,
      })
      .from(messages)
      .where(inArray(messages.role, ["user", "assistant"]))
      .orderBy(asc(messages.id))
      .all();
    const said: string[] = [];
    let asked = false;
    for (const row of rows) {
      if (row.message === null) {
        asked = row.asked === 1;
        continue;
      }
      const stored = storedMessageSchema.parse(JSON.parse(row.message));
      if (!asked && stored.role === "user") {
        said.push(
          ...(typeof stored.content === "string"
            ? [stored.content]
            : stored.content.flatMap((part) =>
                part.type === "text" ? [part.text] : []
              ))
        );
      }
      asked = false;
    }
    return said.join("\n");
  }

  /**
   * The arguments of the model's call `callId` to tool `name`, and when it
   * made it; `undefined` for a call the chat doesn't hold, or one the tool
   * refused (its result an error). Read by the call alone, never the whole
   * transcript.
   */
  call(
    name: string,
    callId: string
  ): { args: unknown; at: number } | undefined {
    const refused = this.#db
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.role, "toolResult"),
          sql`json_extract(${messages.message}, '$.toolCallId') = ${callId}`,
          sql`json_extract(${messages.message}, '$.isError') = 1`
        )
      )
      .get();
    if (refused !== undefined) {
      return undefined;
    }
    const row = this.#db
      .select({ message: messages.message })
      .from(messages)
      .where(
        and(
          eq(messages.role, "assistant"),
          sql`EXISTS (SELECT 1 FROM json_each(${messages.message}, '$.content') WHERE json_extract(value, '$.type') = 'toolCall' AND json_extract(value, '$.id') = ${callId} AND json_extract(value, '$.name') = ${name})`
        )
      )
      .orderBy(asc(messages.id))
      .get();
    const stored =
      row === undefined
        ? undefined
        : storedMessageSchema.parse(JSON.parse(row.message));
    if (stored?.role !== "assistant") {
      return undefined;
    }
    const part = stored.content.find(
      (each) => each.type === "toolCall" && each.id === callId
    );
    return part?.type === "toolCall"
      ? { args: part.arguments, at: stored.timestamp }
      : undefined;
  }

  /**
   * What each Build it of the chat made whose turn its agent answered: the
   * last Build it of each thing made, read from the whole chat.
   */
  answeredBuilds(): ChatMade[] {
    const builds = this.#db
      .select({ id: messages.id, built: messages.built })
      .from(messages)
      .where(isNotNull(messages.built))
      .orderBy(asc(messages.id))
      .all();
    if (builds.length === 0) {
      return [];
    }
    const answered =
      this.#db
        .select({ id: messages.id })
        .from(messages)
        .where(eq(messages.role, "assistant"))
        .orderBy(desc(messages.id))
        .limit(1)
        .get()?.id ?? 0;
    const last = new Map<string, { made: ChatMade; at: number }>();
    for (const { id, built } of builds) {
      const shown = builtOf(built);
      for (const kind of ["app", "workflow"] as const) {
        const made = shown?.[kind];
        if (made !== undefined) {
          last.set(`${kind}:${made.id}`, {
            made: { kind, id: made.id },
            at: id,
          });
        }
      }
    }
    return [...last.values()].flatMap(({ made, at }) =>
      answered > at ? [made] : []
    );
  }

  /** Message `id` as pi shapes it; `undefined` for none. */
  message(id: number): Message | undefined {
    const row = this.#db
      .select({ message: messages.message })
      .from(messages)
      .where(eq(messages.id, id))
      .get();
    return row === undefined
      ? undefined
      : storedMessageSchema.parse(JSON.parse(row.message));
  }

  /** When answer `id` was kept; `undefined` for a message that is no answer. */
  answeredAt(id: number): Date | undefined {
    return this.#db
      .select({ createdAt: messages.createdAt })
      .from(messages)
      .where(and(eq(messages.id, id), eq(messages.role, "assistant")))
      .get()?.createdAt;
  }

  /**
   * What the person asked in the turn that ended with answer `answerId`,
   * for their own Brain: their words alone of their last question before
   * it (`questionText`: no note of files, no recall), read by role.
   * `deleted` for a message that is no answer; `no_text` for a turn with
   * no words of theirs (files alone).
   */
  questionBefore(
    answerId: number
  ):
    | { kind: "question"; question: string }
    | { kind: "skipped"; reason: "deleted" | "no_text" } {
    if (this.answeredAt(answerId) === undefined) {
      return { kind: "skipped", reason: "deleted" };
    }
    const question = this.#questionBefore(answerId);
    return question === undefined
      ? { kind: "skipped", reason: "no_text" }
      : { kind: "question", question };
  }

  /**
   * The person's words of the chat's last question (`questionText`): what
   * a turn that continues it goes on from. None before any, or for one
   * of no words.
   */
  lastQuestion(): string | undefined {
    return this.#questionBefore();
  }

  /**
   * The person's words of the last question before message `before` (of
   * all, without it), trimmed; none for none, or one of no words.
   */
  #questionBefore(before?: number): string | undefined {
    const row = this.#db
      .select({ message: messages.message })
      .from(messages)
      .where(
        and(
          eq(messages.role, "user"),
          before === undefined ? undefined : lt(messages.id, before)
        )
      )
      .orderBy(desc(messages.id))
      .get();
    const asked =
      row === undefined
        ? undefined
        : storedMessageSchema.parse(JSON.parse(row.message));
    const question = asked?.role === "user" ? questionText(asked).trim() : "";
    return question === "" ? undefined : question;
  }

  /**
   * Keeps what the chat's person thought of answer `id` (`null`: none),
   * and why if they said: `false`, and nothing kept, for a message that
   * is no answer of the chat.
   */
  rate(id: number, rating: ChatRating | null): boolean {
    const shown = this.message(id);
    if (shown?.role !== "assistant") {
      return false;
    }
    this.#db
      .update(messages)
      .set({
        rating: rating?.value ?? null,
        ratingReason: rating?.reason ?? null,
      })
      .where(eq(messages.id, id))
      .run();
    return true;
  }

  /**
   * Where a page before the message with ID `before` begins (after the
   * message with ID `after`), from the question of the turn it would
   * otherwise start inside, and whether there is more before (`older`):
   * the newest page with none.
   */
  pageBefore(before?: number): { after: number; older: boolean } {
    const oldest = this.#db
      .select({ id: messages.id })
      .from(messages)
      .where(before === undefined ? undefined : lt(messages.id, before))
      .orderBy(desc(messages.id))
      .limit(1)
      .offset(chatHistoryPage - 1)
      .get();
    const turn = oldest === undefined ? 0 : this.#turnOf(oldest.id) - 1;
    // No more than a frame carries, the newest kept: a page of large
    // results starts inside its turn.
    const after = Math.max(turn, this.#frameStart(before));
    return { after, older: this.#anyFrom(after) };
  }

  /**
   * Where the newest messages before `before` (all of them without) that
   * fit one frame (`frameBytes`) begin: after the ID this answers, at
   * least the last message kept; 0 when all of them fit.
   */
  #frameStart(before?: number): number {
    const rows = this.#db
      .select({ id: messages.id, bytes: messageBytes })
      .from(messages)
      .where(before === undefined ? undefined : lt(messages.id, before))
      .orderBy(desc(messages.id))
      .all();
    let total = 0;
    for (const [at, { id, bytes }] of rows.entries()) {
      total += bytes;
      if (total > frameBytes && at > 0) {
        return id;
      }
    }
    return 0;
  }

  /**
   * Where the messages after `after` that fit one frame (`frameBytes`)
   * end, oldest first: the ID before which they all do, the first one
   * always; `undefined` when every one does. A follow that gets the rest
   * gets it in the frames after (chat-session.ts `#frameAfter`).
   */
  frameEnd(after: number): number | undefined {
    const rows = this.#db
      .select({ id: messages.id, bytes: messageBytes })
      .from(messages)
      .where(gt(messages.id, after))
      .orderBy(asc(messages.id))
      .all();
    let total = 0;
    for (const [at, { id, bytes }] of rows.entries()) {
      total += bytes;
      if (total > frameBytes && at > 0) {
        return id;
      }
    }
    return undefined;
  }

  /**
   * Where a watch from the start begins: the newest page, or, when the
   * person hadn't seen as far back (`readUpTo`), everything they hadn't,
   * so the chat opens at its New line. `null` counts as read.
   */
  firstPage(readUpTo: number | null): { after: number; older: boolean } {
    const page = this.pageBefore();
    if (readUpTo === null || readUpTo >= page.after) {
      return page;
    }
    const after = this.#turnOf(readUpTo + 1) - 1;
    return { after, older: this.#anyFrom(after) };
  }

  /**
   * The messages after the one with ID `after` (and before `before`), as
   * shown; `asking` for a chat whose answers may ask questions (Grasp's
   * own app).
   */
  shownAfter(
    after: number,
    before?: number,
    /** Runs whose results show as their replacement would read (`replaceResults`). */
    masked: ReadonlySet<string> = new Set(),
    /** Of them, only these, by ID. */
    only?: readonly number[]
  ): ChatMessage[] {
    const asking = this.facts?.via === "web";
    return this.#db
      .select()
      .from(messages)
      .where(
        and(
          gt(messages.id, after),
          before === undefined ? undefined : lt(messages.id, before),
          only === undefined ? undefined : inList(messages.id, only)
        )
      )
      .orderBy(asc(messages.id))
      .all()
      .flatMap((row) => {
        const stored = storedMessageSchema.parse(JSON.parse(row.message));
        const run = resultRunId(stored);
        const shown = chatMessageOf(
          row.id,
          run !== undefined && masked.has(run) ? withheldCopy(stored) : stored,
          row.createdAt,
          row.thinkingMs,
          asking,
          builtOf(row.built),
          row.requestKey ?? undefined
        );
        if (shown === undefined) {
          return [];
        }
        return shown.role === "assistant" && row.rating !== null
          ? [
              {
                ...shown,
                rating: {
                  value: row.rating,
                  ...(row.ratingReason === null
                    ? {}
                    : { reason: row.ratingReason }),
                },
              },
            ]
          : [shown];
      });
  }

  /** The IDs of the stored results of `runs`. */
  resultsOf(runs: readonly string[]): number[] {
    return this.#db
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.role, "toolResult"),
          sql`json_extract(${messages.message}, '$.details.runId') IN (SELECT value FROM json_each(${JSON.stringify(runs)}))`
        )
      )
      .all()
      .map(({ id }) => id);
  }

  /**
   * Replaces the stored result of each run in `runs` by `withheldCopy`:
   * one replaced already is left as it is. Synchronous, so the caller
   * keeps it in one transaction with what it read. The IDs of those it
   * replaced now.
   */
  replaceResults(runs: readonly string[]): number[] {
    const rows = this.#db
      .select({ id: messages.id, message: messages.message })
      .from(messages)
      .where(
        and(
          eq(messages.role, "toolResult"),
          sql`json_extract(${messages.message}, '$.details.runId') IN (SELECT value FROM json_each(${JSON.stringify(runs)}))`
        )
      )
      .all();
    const replacedNow: number[] = [];
    for (const row of rows) {
      const replaced = JSON.stringify(
        withheldCopy(storedMessageSchema.parse(JSON.parse(row.message)))
      );
      if (replaced !== row.message) {
        this.#db
          .update(messages)
          .set({ message: replaced })
          .where(eq(messages.id, row.id))
          .run();
        replacedNow.push(row.id);
      }
    }
    return replacedNow;
  }

  /** The ID of the question of the turn holding message `id`, or `id` with none. */
  #turnOf(id: number): number {
    const question = this.#db
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.role, "user"), lte(messages.id, id)))
      .orderBy(desc(messages.id))
      .limit(1)
      .get();
    return question?.id ?? id;
  }

  /** Whether any message has an ID up to `upTo`. */
  #anyFrom(upTo: number): boolean {
    return (
      this.#db
        .select({ id: messages.id })
        .from(messages)
        .where(lte(messages.id, upTo))
        .limit(1)
        .get() !== undefined
    );
  }
}
