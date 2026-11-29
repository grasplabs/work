import { agentErrors } from "@grasp-os/shared/agent";
import {
  actorOf,
  auditEventSchema,
  createAuditEvent,
} from "@grasp-os/shared/audit";
import type {
  AuditActor,
  AuditDetailValue,
  AuditEntry,
} from "@grasp-os/shared/audit";
import { chatSavedMemorySchema } from "@grasp-os/shared/brain-memories";
import type { ChatSavedMemory } from "@grasp-os/shared/brain-memories";
import {
  chatChannelSchema,
  chatPlatformName,
  chatPlatformSchema,
} from "@grasp-os/shared/chat";
import type {
  ChatChannel,
  ChatMake,
  ChatSearchHit,
  ChatSearchSnippet,
  ChatSummary,
} from "@grasp-os/shared/chat";
import { foldOf, hasEvery, searchWordsOf } from "@grasp-os/shared/chat-search";
import type { ConnectionPerson } from "@grasp-os/shared/connect";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { internalErrors } from "@grasp-os/shared/errors";
import {
  chatIdSchema,
  chatRefSchema,
  workspaceIdSchema,
} from "@grasp-os/shared/ids";
import type { ChatId, ChatRef } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { modelErrors } from "@grasp-os/shared/models";
import {
  bindingNameSchema,
  permissionActionSchema,
  permissionErrors,
} from "@grasp-os/shared/permissions";
import type { Subject } from "@grasp-os/shared/subject";
import { DurableObject } from "cloudflare:workers";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  lte,
  isNotNull,
  isNull,
  ne,
  sql,
} from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { z } from "zod";

import { workspaceAgentIdSchema } from "./agent-scope.ts";
import { drainObjectOutbox, uuidFromHash } from "./audit-outbox.ts";
import { loneNotesPerDrain } from "./brain-hand-overs.ts";
import { chatTurnSource, eraseChat } from "./brain-next-origins.ts";
import { audienceMaxMembers, keepAudience } from "./chat-audiences.ts";
import type { MemoryUsed } from "./chat-code-runs.ts";
import { revokeChatPermissions } from "./chat-connections.ts";
import { erasePersonFiles } from "./chat-file-store.ts";
import type { TurnCapture } from "./chat-harness.ts";
import type { HeldOutcome } from "./chat-held-calls.ts";
import type { ChatList } from "./chat-list-watch.ts";
import type { ChannelReply } from "./chat-replies.ts";
import { ChatSearchIndex } from "./chat-search-index.ts";
import { searchTermsOf } from "./chat-search.ts";
import type { ToolCall } from "./chat-tool-events.ts";
import {
  chatListedSchema,
  turnToldSchema,
  chatSaidSchema,
} from "./chat-transcript.ts";
import type { TurnTold } from "./chat-transcript.ts";
import { answersAlone } from "./chat-turn.ts";
import type { Answer, Question, TurnAsker, TurnListed } from "./chat-turn.ts";
import { migrateOnWake } from "./db/migrate.ts";
import migrations from "./db/workspace/migrations/migrations.js";
import {
  auditOutbox,
  brainCaptureIntents,
  chatBuildJobs,
  chatDeletes,
  chatDocuments,
  chatRequestKeys,
  chats,
  deletedChats,
  memoryUses,
} from "./db/workspace/schema.ts";
import { callObject, chatSession } from "./durable-objects.ts";
import { dropHeldStarts } from "./held-starts.ts";
import { brainMemorySchema } from "./history-access.ts";
import { modelSettings } from "./models.ts";
import {
  acceptPersonSocket,
  endListFollows,
  listFollowed,
  pushList,
  recheckConnections,
} from "./person-connections.ts";
import {
  personalWorkspaceId,
  personOfWorkspace,
} from "./personal-workspace.ts";
import { watcherHandlers } from "./socket-watchers.ts";
import { retireUnseen } from "./unseen-memories.ts";

export type Chat = typeof chats.$inferSelect;

/**
 * How long a request's key is kept (`chatRequestKeys`): a page sends a
 * repeat within seconds, or when its connection is back.
 */
const requestKeyMs = 24 * 60 * 60 * 1000;

/**
 * The ID a page names a chat it starts by (`ChatStart`): a UUID as
 * browsers make one, lower case, of a version (1 to 8) and RFC 9562's
 * variant, so never the nil or the max UUID, nor two spellings of one.
 */
const newChatIdSchema = z
  .string()
  .regex(
    /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/u
  )
  .pipe(chatIdSchema);

/**
 * A chat others share on a chat platform, as its door names it: the Chat
 * SDK's thread, whether it is a group chat or a channel, and who is in it
 * now (`Audience` in chat-audiences.ts).
 */
const sharedChatSchema = z.strictObject({
  thread: z.string().min(1).max(2048),
  kind: z.enum(["group", "channel"]),
  audience: z.strictObject({
    members: z
      .array(z.string().min(1).max(256))
      .max(audienceMaxMembers + 1)
      .readonly(),
    outsiders: z.boolean(),
  }),
});
export type SharedChat = z.infer<typeof sharedChatSchema>;

/**
 * Where a question came in on a chat platform, as its door names it: a
 * direct message, which the platform's own data proves is the person and
 * the bot alone, or a chat others share. Always said, never assumed: a
 * question without one is refused.
 */
const chatPlaceSchema = z.union([
  z.strictObject({ kind: z.literal("direct") }),
  sharedChatSchema,
]);
export type ChatPlace = z.infer<typeof chatPlaceSchema>;

/** The title of a chat others share on `platform`. */
const sharedTitle = (platform: string, kind: SharedChat["kind"]): string =>
  `${chatPlatformName(platform)} ${kind === "group" ? "group chat" : "channel"}`;

/** What "Make something" started `chat` to make, as kept with it; null for any other chat. */
const makeOf = ({
  makeKind,
  makeProject,
}: Pick<Chat, "makeKind" | "makeProject">): ChatMake | null =>
  makeKind === null
    ? null
    : {
        kind: makeKind,
        ...(makeProject === null ? {} : { project: makeProject }),
      };

/** What `chat`'s turn reads of its list row (chat-turn.ts `TurnListed`). */
const listedOf = (chat: Chat): TurnListed => ({
  title: chat.title,
  make: makeOf(chat),
});

/** A memory this person used, by its store and id, and when they last did. */
export interface MemoryUse {
  store: "own" | "shared";
  memory: string;
  at: number;
}

/**
 * Most chats a person's list shows: their newest. Older ones are still
 * there, and open from a link.
 */
export const listedChats = 200;

/**
 * How long the object waits to deliver its audit events again while the
 * log is out of reach: at first, and at most, doubling in between.
 */
const auditRetryMs = { first: 5000, most: 15 * 60 * 1000 };

/**
 * The pauses before a chat's deletion is tried again (`#tryDelete`): the
 * first after `first`, doubling each time, never past `most`.
 */
const deleteRetryMs = { first: 5000, most: 15 * 60 * 1000 };

/** The pause before trying a deletion again after `attempts` failed. */
const deleteRetryAfter = (attempts: number): number =>
  Math.min(deleteRetryMs.first * 2 ** (attempts - 1), deleteRetryMs.most);

/**
 * Tries of a deletion that fail before each further failure is logged as
 * an error, not a warning: about an hour and a half of retries.
 */
const deleteAttemptsBeforeError = 10;

/** Deletions one alarm finishes at most: each takes a few subrequests. */
const deletesPerAlarm = 10;

/** Most chats a person keeps: delete one to make another. */
export const maxChatsPerPerson = 500;

/** Most chats one search finds: the most recently active first. */
export const searchHitsMax = 50;

/**
 * How long a search waits on each chat found by what was said for where
 * it was said (`#saidAround`): one that doesn't answer by then is found
 * by its title alone, as one that can't be asked is, so one slow chat
 * never holds up the search.
 */
const searchCheckMs = 3000;

/**
 * That its person's erasure began (`erasePerson`), as `erasing`: kept in
 * storage, so a restart before the wipe keeps it, and gone with the wipe,
 * which empties the storage.
 */
const erasingKey = "erasing";

/**
 * A chat whose turn runs, as `running:<chat>`: what its own object last
 * told (`chatChanged`), for the chat's list, kept through a restart of
 * this object. Never what decides a turn: that object does.
 */
const runningKeyPrefix = "running:";

/** A held write, as its chat's agent knows it: the ID its call answered with. */
const heldSchema = z.strictObject({
  id: z.uuid(),
  action: permissionActionSchema,
});

/**
 * Whether the chat's last answer came after `readUpTo`, the last message
 * its person saw. None for a chat with no read position, made before
 * chats kept one: read, so they don't all light up at once. Only the
 * agent's answers: the person's own questions and a step's result are
 * never news to them.
 */
const answerUnseen = ({
  lastAnswerId,
  readUpTo,
}: Pick<Chat, "lastAnswerId" | "readUpTo">): boolean =>
  readUpTo !== null && lastAnswerId !== null && lastAnswerId > readUpTo;

/**
 * Whether `chat`'s turns may go to its person's own Brain (GRA-1805): a
 * chat whose turns answer them alone (`answersAlone`). Whether its person
 * asked the turn there and then is the turn's own (its capture's
 * `attended`).
 */
const handsTurnsOver = ({ thread }: Pick<Chat, "thread">): boolean =>
  answersAlone({ thread }, false);

/**
 * A chat not being deleted (`chatDeletes`): one that is is gone for every
 * read of a person's surface and every chat app's thread, at once.
 */
const notDeleting = sql`not exists (select 1 from ${chatDeletes} where ${chatDeletes.chatId} = ${chats.id})`;

/**
 * The one rule for which of `personId`'s chats Grasp's own surfaces show
 * (GRA-1919): only one that came through Grasp's own app. A conversation
 * with the agent in a chat app (Teams, Slack, any other) is never a chat
 * in Grasp: no list, search or address shows or opens it, and asked for
 * by its ID it answers exactly as one that doesn't exist. It is kept here
 * all the same, for its agent and the Brain (`askThrough`,
 * `turnForBrain`), and its person deletes it from Settings
 * (`forgetChatApps`). Nor is one being deleted (`notDeleting`). Every
 * read a person's surface makes has it in its own statement, so a hidden
 * chat takes no slot and leaves no trace.
 */
const shownInGrasp = (personId: string) =>
  and(eq(chats.personId, personId), eq(chats.via, "web"), notDeleting);

/** A person's or team's workspace: chats and the Code Mode agent on Pi. */
export class Workspace extends DurableObject<Env> {
  readonly #db = drizzle(this.ctx.storage);

  /** The person's search across their chats (chat-search-index.ts). */
  readonly #search = new ChatSearchIndex(
    this.ctx.storage.sql,
    this.ctx.id.name
  );

  /**
   * The chats whose own object this object is handing a question to now,
   * each with how many (`#whileTaken`): taken, so not deleted under it.
   * Only in memory: a restart ends the calls.
   */
  readonly #taking = new Map<ChatId, number>();
  /**
   * The memories each chat app's ask here (`askThrough`) was handed while
   * it waits on its turn, by the turn's ID (`memorySaved`). In memory: a
   * restart ends the asks.
   */
  readonly #remembering = new Map<string, ChatSavedMemory[]>();
  /** The questions sent with a key whose turn is still starting, by key (`send`). */
  readonly #starting = new Map<
    string,
    { chatId: ChatId; started: Promise<void> }
  >();

  /**
   * Whether its person's erasure began (`erasePerson`): from then on
   * nothing more is told in their chats (`#note`) or handed over of them
   * (`chatFacts`, `turnForBrain`), so nothing lands after the erasure. Read
   * from storage (`erasingKey`), so a restart before the wipe never opens
   * them again.
   */
  get #erasing(): boolean {
    return this.ctx.storage.kv.get(erasingKey) === true;
  }

  /** The deletions under way in this instance (`#finishDelete`), by chat. */
  readonly #finishing = new Map<ChatId, Promise<void>>();

  /** How long the alarm waits before delivering audit events again. */
  #auditRetryMs = auditRetryMs.first;

  /**
   * Where each chat stood before the questions sent in it still being
   * taken moved it up (`#askedIn`), when those are, and every time such a
   * question moved it to.
   */
  readonly #asking = new Map<
    ChatId,
    { stood: Date; taking: Set<number>; moves: Set<number> }
  >();

  /** Whether the list's followers are told already this tick (`#listChanged`). */
  #listTold = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    migrateOnWake(ctx, migrations);
    // A deletion marked before a restart that cut its wake-up short.
    void ctx.blockConcurrencyWhile(async () => {
      await this.#armDeletes();
    });
  }

  /**
   * Where a search was said in chat `chatId`: around its first term said
   * anywhere in it (`terms`: the chats each is said in, with the first
   * message that says it), in that message, as the chat's own object
   * reads it (chat-session.ts `saidAround`); `said: null` when none was.
   * `undefined` when that object can't be asked now: the chat is found by
   * its title alone then.
   */
  async #saidAround(
    chatId: ChatId,
    terms: readonly Map<string, number>[],
    query: string
  ): Promise<{ said: ChatSearchSnippet | null } | undefined> {
    const messageId =
      terms.map((term) => term.get(chatId)).find((id) => id !== undefined) ??
      null;
    const late = Promise.withResolvers<never>();
    let passed = false;
    const timer = setTimeout(() => {
      passed = true;
      late.reject(new Error("The chat didn't answer in time."));
    }, searchCheckMs);
    try {
      return {
        said: await Promise.race([
          // Asked again after a break on the way only before the deadline.
          this.#toSession(chatId, async (session) => {
            if (passed) {
              throw new Error("The chat didn't answer in time.");
            }
            return await session.saidAround(messageId, query);
          }),
          late.promise,
        ]),
      };
    } catch (error) {
      log.warn("chat.search_snippet_unread", { chatId, ...errorFields(error) });
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * `personId`'s own chats that hold every word of `query` in their
   * title or what was said in them, the most recently active first: at most
   * {@link searchHitsMax}. What was said is found by the index
   * (chat-search-index.ts), a word of three characters or more; a shorter
   * one only in a title. One found only with what was said carries where
   * it was said, as the chat's own object reads it (`#saidAround`).
   * Refused (`agent.search_unavailable`) where the index can't be made.
   */
  async searchChats(personId: string, query: string): Promise<ChatSearchHit[]> {
    const words = searchWordsOf(query);
    if (words.length === 0) {
      return [];
    }
    if (!this.#search.available) {
      throw agentErrors.create("agent.search_unavailable");
    }
    const rows = this.#db
      .select({
        id: chats.id,
        title: chats.title,
        createdAt: chats.createdAt,
        lastAt: chats.lastAt,
        makeKind: chats.makeKind,
        makeProject: chats.makeProject,
        archivedAt: chats.archivedAt,
        agentId: chats.agentId,
        readUpTo: chats.readUpTo,
        lastAnswerId: chats.lastAnswerId,
      })
      .from(chats)
      .where(shownInGrasp(personId))
      .orderBy(desc(chats.lastAt))
      .all();
    const saying = words.map((word) => this.#search.saying(word));
    const matching = rows
      .filter((row) => {
        const named = foldOf(row.title);
        return words.every(
          (word, index) =>
            saying[index]?.has(row.id) === true || named.includes(word)
        );
      })
      .slice(0, searchHitsMax);
    // Each term in turn: the whole search, then each word.
    const terms = searchTermsOf(query).map((term) => this.#search.saying(term));
    const said = new Map(
      await Promise.all(
        matching
          .filter((row) => !hasEvery(query, row.title))
          .map(
            async (row) =>
              [row.id, await this.#saidAround(row.id, terms, query)] as const
          )
      )
    );
    return matching.flatMap((row) => {
      if (hasEvery(query, row.title)) {
        return [{ chat: this.#summaryOf(row), said: null }];
      }
      const around = said.get(row.id);
      return around === undefined
        ? []
        : [{ chat: this.#summaryOf(row), said: around.said }];
    });
  }

  /**
   * Refuses `personId` a new chat once they keep {@link maxChatsPerPerson}
   * in Grasp (`shownInGrasp`). A chat app's conversations count toward no
   * cap: the person deletes them (`forgetChatApps`), and a chat app's
   * message is never refused for them.
   */
  requireRoomForChat(personId: string): void {
    const [kept] = this.#db
      .select({ count: count() })
      .from(chats)
      .where(shownInGrasp(personId))
      .all();
    if ((kept?.count ?? 0) >= maxChatsPerPerson) {
      throw agentErrors.create("agent.too_many_chats");
    }
  }

  /**
   * A new chat, which belongs to `personId`: agent `agentId` answers in it,
   * acting for them. Refused past {@link maxChatsPerPerson} in Grasp; a
   * chat app's conversation never is (`requireRoomForChat`). Made `by`
   * someone (the person, through the chat API), it is audited with it, in
   * the same transaction; core's own chats (tests) pass nobody.
   *
   * Made to fix a failed run (`fix`), it starts with the run's report
   * attached (`attachments`), audited as `workflow.run.fix_asked`, and
   * with what the report may hold data from as its sources; restricted
   * from the start, audited so, when the run's App is. All in the same
   * transaction: no turn can read the report before the chat carries it.
   *
   * Made through a chat platform (`via`, its adapter's name), it is that
   * platform's chat for good, and its agent's audit events name it; Grasp's
   * own app (`web`) otherwise. Started by "Make something" (`make`), it
   * keeps what it came to make, and the project Build it makes it in.
   *
   * Its ID is taken once in this object: a random one, or the one the
   * person's page named (`named`, with the start's key, `startChat`),
   * refused as if there were no such chat when a chat here has it or had
   * it (`deleted_chats`), and answered with the chat that start made
   * before. Only here: whatever is kept of a chat elsewhere is keyed by
   * its ref (`ChatRef`), this workspace's and its ID, so another person's
   * chat with the same ID is another chat.
   *
   * Synchronous, on this object's own storage alone, so nothing else here
   * runs in between: two messages of a chat app's conversation at once
   * make one chat (`askThrough`), and two starts of one chat at once make
   * it once.
   */
  createChat(
    title: string,
    personId: string,
    agentId: string,
    by?: AuditActor,
    via: ChatChannel = "web",
    thread?: string,
    make?: ChatMake,
    named?: { id: ChatId; key: string }
  ): Chat {
    // Only this object's own person's: every chat of theirs is here, and
    // whatever is kept of it elsewhere takes this object's name as its
    // workspace.
    if (this.ctx.id.name !== personalWorkspaceId(personId)) {
      throw agentErrors.create("agent.chat_not_found");
    }
    const agent = workspaceAgentIdSchema.safeParse(agentId);
    if (!agent.success) {
      // No agent core names: nowhere an agent can work.
      throw permissionErrors.create("permission.context_invalid");
    }
    const channel = chatChannelSchema.parse(via);
    const id = named?.id ?? chatIdSchema.parse(crypto.randomUUID());
    const repeated =
      named === undefined
        ? undefined
        : this.#startedChat(id, personId, named.key);
    if (repeated !== undefined) {
      return repeated;
    }
    const chat = this.ctx.storage.transactionSync(() => {
      // Never one of the person's own chats made over, nor one under a
      // deleted chat's ID, nor one past their most.
      const taken =
        this.#db
          .select({ id: chats.id })
          .from(chats)
          .where(eq(chats.id, id))
          .get() ??
        this.#db
          .select({ id: deletedChats.id })
          .from(deletedChats)
          .where(eq(deletedChats.id, id))
          .get();
      if (taken !== undefined) {
        throw agentErrors.create("agent.chat_not_found");
      }
      if (channel === "web") {
        this.requireRoomForChat(personId);
      }
      if (by !== undefined) {
        this.#outboxed(by, "chat.created", id, {});
      }
      const now = new Date();
      const made = this.#db
        .insert(chats)
        .values({
          id,
          title,
          createdAt: now,
          lastAt: now,
          personId,
          agentId: agent.data,
          via: channel,
          thread: thread ?? null,
          makeKind: make?.kind ?? null,
          makeProject: make?.project ?? null,
          // Nothing seen yet: every answer is news until its person looks.
          readUpTo: 0,
        })
        .returning()
        .get();
      if (named !== undefined) {
        this.#keepRequest("create", named.key, id);
      }
      return made;
    });
    this.#deliverAudit();
    this.#listChanged();
    return chat;
  }

  /**
   * Makes the chat `start` names, `personId`'s with ID `chatId`, as the
   * question that starts it goes (`send`, `attachFile`), unless that start
   * made it already: a repeat of it, from a page that never heard, or a
   * second tab, finds it, and two at once make it once. Anything else is
   * refused as if there were no such chat (`agent.chat_not_found`): an ID
   * that isn't a UUID, a chat there already (the person's own too, which
   * a start never takes over or makes over), a deleted one, or a start key
   * that made another chat. Another person's chat is never here.
   */
  startChat(
    chatId: unknown,
    personId: string,
    start: {
      key: string;
      title: string;
      agentId: string;
      make?: ChatMake | undefined;
      by: AuditActor;
    }
  ): void {
    const named = newChatIdSchema.safeParse(chatId);
    if (!named.success) {
      throw agentErrors.create("agent.chat_not_found");
    }
    this.createChat(
      start.title,
      personId,
      start.agentId,
      start.by,
      "web",
      undefined,
      start.make,
      { id: named.data, key: start.key }
    );
  }

  /**
   * The chat the start with `key` made, `personId`'s chat `chatId`, within
   * a day; none when it made none. Refused as no such chat once that chat
   * is gone, or for a key that made another.
   */
  #startedChat(
    chatId: ChatId,
    personId: string,
    key: string
  ): Chat | undefined {
    const made = this.#requested("create", key);
    if (made === undefined) {
      return undefined;
    }
    if (made.chatId !== chatId) {
      throw agentErrors.create("agent.chat_not_found");
    }
    return this.#graspChat(made.chatId, personId);
  }

  /**
   * Whether the start with `key` made `personId`'s chat `chatId` within a
   * day, as a repeat of it asks (`startChat`, chats-rpc.ts): refused as
   * no such chat once that chat is gone, or for a key that made another.
   */
  chatStartedWith(chatId: unknown, personId: string, key: string): boolean {
    const id = newChatIdSchema.safeParse(chatId);
    if (!id.success) {
      throw agentErrors.create("agent.chat_not_found");
    }
    return this.#startedChat(id.data, personId, key) !== undefined;
  }

  /**
   * The chat a request with `key` was kept for, and when, if one was
   * within a day.
   */
  #requested(
    kind: "create" | "send",
    key: string
  ): { chatId: ChatId; at: Date } | undefined {
    return this.#db
      .select({ chatId: chatRequestKeys.chatId, at: chatRequestKeys.at })
      .from(chatRequestKeys)
      .where(
        and(
          eq(chatRequestKeys.kind, kind),
          eq(chatRequestKeys.key, key),
          gt(chatRequestKeys.at, new Date(Date.now() - requestKeyMs))
        )
      )
      .get();
  }

  /** Keeps `key` for what `chatId` just took, and drops the keys past their day. */
  #keepRequest(kind: "create" | "send", key: string, chatId: ChatId): void {
    const now = Date.now();
    this.#db
      .delete(chatRequestKeys)
      .where(lte(chatRequestKeys.at, new Date(now - requestKeyMs)))
      .run();
    this.#db
      .insert(chatRequestKeys)
      .values({ kind, key, chatId, at: new Date(now) })
      // A question asked again after a restart lost it (`#questionStands`).
      .onConflictDoUpdate({
        target: [chatRequestKeys.kind, chatRequestKeys.key],
        set: { chatId, at: new Date(now) },
      })
      .run();
  }

  /**
   * Stores the audit event of a change to chat `chatId` in this object's
   * outbox: call it in the change's transaction, so both are kept or
   * neither, then `#deliverAudit`. Names the chat and this object, never
   * the chat's title, which may quote a question.
   */
  #outboxed(
    by: AuditActor,
    action:
      | "chat.created"
      | "chat.renamed"
      | "chat.archived"
      | "chat.unarchived"
      | "chat.filed"
      | "chat.unfiled"
      | "chat.answer_rated"
      | "chat.deleted"
      | "chat.moved"
      | "chat.draft_restored"
      | "chat.draft_defined"
      | "chat.file_attached"
      | "chat.file_removed"
      | "chat.draft_discarded",
    chatId: ChatId,
    detail: Record<string, AuditDetailValue> = {}
  ): void {
    this.#outboxEntry({
      actor: by,
      action,
      target: { type: "chat", id: chatId },
      detail: { workspace: this.ctx.id.name ?? null, ...detail },
    });
  }

  /** Stores `entry`'s event in the outbox, as `#outboxed` does. */
  #outboxEntry(entry: AuditEntry): void {
    const event = createAuditEvent(entry, "core");
    this.#db
      .insert(auditOutbox)
      .values({
        id: event.id,
        event: JSON.stringify(event),
        createdAt: new Date(),
      })
      .run();
  }

  /**
   * Delivers the outbox's events to the audit log now, in the background;
   * while any are left (the log out of reach), the alarm tries again,
   * waiting longer each time.
   */
  #deliverAudit(): void {
    // Beside every other change of the request: no note tried alone.
    this.ctx.waitUntil(this.#drainAudit(0));
  }

  /**
   * Drains the outbox, trying at most `loneNotes` notes alone
   * (brain-hand-overs.ts `handOverNotes`): none after a change, which may
   * be one of many in a request; a drain's share from the alarm, which
   * runs alone.
   */
  async #drainAudit(loneNotes: number): Promise<void> {
    const left = await drainObjectOutbox(
      this.env,
      this.ctx.storage.sql,
      loneNotes
    );
    if (left === 0) {
      this.#auditRetryMs = auditRetryMs.first;
      return;
    }
    const retryMs = this.#auditRetryMs;
    this.#auditRetryMs = Math.min(retryMs * 2, auditRetryMs.most);
    await this.#alarmBy(Date.now() + retryMs);
  }

  /**
   * Notes a turn of the chat its ChatSession settled (chat-harness.ts) for
   * its person's own Brain (GRA-1805), by its event (`chat.turn_noted`: a
   * note; whether it is kept is the hand-over's to record,
   * `brain.source.*`): an answered turn they asked there and then, in a
   * chat whose turns go there. None in a chat gone or being deleted.
   * Whose turn it was is the chat's, never the caller's; the hand-over
   * reads the chat again as it runs.
   *
   * Delivered at least once (a call retried, a capture whose retire
   * failed), and noted once: the event's ID comes from the turn's source
   * and its time from the answer as stored, so every delivery makes the
   * same event, which the outbox keeps once by its ID and the log keeps
   * once by its ID, also after a drain took the first. The answer is the
   * chat's own object's message, kept at `answeredAt`.
   */
  async captureTurn(
    chatId: ChatId,
    capture: TurnCapture & {
      /** When the chat's own object kept the answer, in ms. */
      answeredAt: number;
    }
  ): Promise<void> {
    const { answerId } = capture;
    if (
      !capture.attended ||
      capture.outcome !== "answered" ||
      answerId === null
    ) {
      return;
    }
    const personId = this.#db
      .select({ personId: chats.personId })
      .from(chats)
      .where(eq(chats.id, chatId))
      .get()?.personId;
    if (personId === undefined) {
      return;
    }
    const source = chatTurnSource(personId, chatId, answerId).id;
    const id = uuidFromHash(await sha256Hex(`chat.turn_noted:${source}`));
    // Read again after the hash: the chat may have gone or changed since.
    const chat = this.#db
      .select({
        personId: chats.personId,
        via: chats.via,
        thread: chats.thread,
      })
      .from(chats)
      .where(eq(chats.id, chatId))
      .get();
    if (
      chat?.personId !== personId ||
      this.#isDeleting(chatId) ||
      !handsTurnsOver(chat)
    ) {
      return;
    }
    const event = auditEventSchema.parse({
      actor: { type: "system" },
      action: "chat.turn_noted",
      target: { type: "chat_turn", id: source },
      detail: { workspace: this.ctx.id.name ?? null },
      id,
      at: new Date(capture.answeredAt).toISOString(),
      source: "core",
    });
    this.#db
      .insert(auditOutbox)
      .values({ id, event: JSON.stringify(event), createdAt: new Date() })
      .onConflictDoNothing({ target: auditOutbox.id })
      .run();
    this.#deliverAudit();
  }

  /**
   * What `personId` asked in the turn of their chat `chatId` that ended
   * with message `answerId`, for their own Brain (brain-sources.ts): the
   * last question of theirs before that answer, their words alone, as the
   * chat's own object reads it (`ChatSession.turnForBrain`). Never the
   * answer: it can quote anything the turn's prompt held (a step's result,
   * this turn's or an earlier one's; the recall; instruction files,
   * memories, skills), and a copy of it in their store would outlive that
   * being erased or their losing it (GRA-1855 gives an answer a record of
   * what it used).
   *
   * `deleting` while a deletion of the chat or its person's erasure is
   * under way: the hand-over is tried again later, as that may yet fail,
   * and finds the chat gone once it is done. Skipped, with why,
   * otherwise: `deleted` once the chat is gone or someone else's, or the
   * message isn't one of its answers; `no_text` for a turn with no words
   * of theirs before its answer (files alone). Only a turn of a chat
   * whose turns go to the Brain was noted (`handsTurnsOver`), and what
   * decides that never changes.
   */
  async turnForBrain(
    chatId: string,
    personId: string,
    answerId: number
  ): Promise<
    | { kind: "question"; question: string }
    | { kind: "deleting" }
    | { kind: "skipped"; reason: "deleted" | "no_text" }
  > {
    const deleted = { kind: "skipped", reason: "deleted" } as const;
    const id = chatIdSchema.safeParse(chatId);
    if (!id.success) {
      return deleted;
    }
    // Being deleted, which may yet fail: not gone, so not `deleted`.
    if (this.#erasing || this.#isDeleting(id.data)) {
      return { kind: "deleting" };
    }
    const chat = this.#db
      .select()
      .from(chats)
      .where(eq(chats.id, id.data))
      .get();
    if (chat === undefined || chat.personId !== personId) {
      return deleted;
    }
    return await this.#toSession(
      id.data,
      async (session) => await session.turnForBrain(personId, answerId)
    );
  }

  /** Sets the alarm to go at `time` at the latest, never later than it was. */
  async #alarmBy(time: number): Promise<void> {
    const set = await this.ctx.storage.getAlarm();
    if (set === null || set > time) {
      await this.ctx.storage.setAlarm(time);
    }
  }

  /**
   * RELEASE WINDOW (contract #2926: delete). For up to 15 minutes after a
   * deploy, a core a release behind still puts a chat in the retired
   * restricted mode here, as that release did; this release never calls
   * it, and reads nothing it set. `false`: no such chat.
   */
  restrictChat(chatId: ChatId): boolean {
    const changed = this.#db
      .update(chats)
      .set({ restricted: true })
      .where(eq(chats.id, chatId))
      .returning({ id: chats.id })
      .all();
    return changed.length > 0;
  }

  /**
   * Asks `text` in `personId`'s own chat on chat platform `via`, and waits
   * for the answer, telling `onText`, if given, the answer's text so far as
   * the model writes it, at most every `textEveryMs` (chat-turn.ts): the
   * chat is the person's one chat there, found by its channel, or made on
   * their first message, audited as theirs. Asked with the deployment's
   * default model, the first it allows, as Grasp's own app starts with.
   * Like `ask`, it takes its caller's word for who asks: only the door of a
   * chat platform calls it, once the platform's verified sender id named
   * the person (channels/door.ts).
   *
   * The door says where it was asked (`place`). In a direct message it is
   * that one chat, theirs alone (`answersAlone`). Asked where others read
   * the answer (a group chat, a channel), it is the person's one chat for
   * that thread instead, and who is in it is kept first: its agent reads
   * only what all of them may.
   */
  async askThrough(
    personId: string,
    agentId: string,
    via: string,
    text: string,
    onText: ((text: string) => unknown) | undefined,
    place: ChatPlace,
    /**
     * Where to post what the turn ends in, should its code step wait on
     * the person's decision (`ChatSession.ask`): their conversation there.
     */
    replyTo?: ChannelReply
  ): Promise<{
    chatId: ChatId;
    answer: Answer;
    calls: ToolCall[];
    remembered: ChatSavedMemory[];
  }> {
    const platform = chatPlatformSchema.parse(via);
    const parsedPlace = permissionErrors.parse(
      "permission.context_invalid",
      chatPlaceSchema,
      place
    );
    const where = parsedPlace.kind === "direct" ? undefined : parsedPlace;
    const [found] = this.#db
      .select()
      .from(chats)
      .where(
        and(
          eq(chats.personId, personId),
          eq(chats.via, platform),
          // A conversation being deleted is gone: the next message there
          // starts one anew.
          notDeleting,
          where === undefined
            ? isNull(chats.thread)
            : eq(chats.thread, where.thread)
        )
      )
      .orderBy(desc(chats.createdAt))
      .limit(1)
      .all();
    const chat =
      found ??
      this.createChat(
        where === undefined
          ? chatPlatformName(platform)
          : sharedTitle(platform, where.kind),
        personId,
        agentId,
        actorOf({ userId: personId, staff: false }, platform),
        platform,
        where?.thread
      );
    const {
      models: [model],
    } = await modelSettings(this.env);
    if (model === undefined) {
      throw modelErrors.create("model.no_provider");
    }
    if (where !== undefined) {
      await keepAudience(
        this.env,
        this.#refOf(chat.id),
        personId,
        where.audience
      );
    }
    // The turn is the chat's own object's, which hands this asker each
    // memory its agent saved as it is kept (`memorySaved`), while it waits
    // here on the turn: one that comes once it no longer does (this object
    // restarted, its call broken) that object retires, as nobody here
    // will post it.
    const turnId = crypto.randomUUID();
    const remembered: ChatSavedMemory[] = [];
    this.#remembering.set(turnId, remembered);
    try {
      const { answer, calls } = await this.#handedOver(
        chat,
        { text, model },
        {
          unattended: false,
          remembers: true,
          ...(onText === undefined ? {} : { onText }),
          ...(replyTo === undefined ? {} : { replyTo }),
        },
        turnId
      );
      return { chatId: chat.id, answer, calls, remembered };
    } catch (error) {
      this.#remembering.delete(turnId);
      // What the turn saved before it threw reaches no notice: retired.
      await retireUnseen(
        this.env,
        personId,
        "turn_threw",
        remembered.map(({ memory }) => memory)
      );
      throw error;
    } finally {
      this.#remembering.delete(turnId);
    }
  }

  /**
   * Takes `saved`, a memory the agent of turn `turnId` saved, for the ask
   * here that waits on that turn (`askThrough`), which posts its notice:
   * whether one does. A turn's own object tells it (chat-session.ts
   * `#saved`), and retires the memory when none does.
   */
  memorySaved(turnId: string, saved: unknown): boolean {
    const remembered = this.#remembering.get(turnId);
    if (remembered === undefined) {
      return false;
    }
    remembered.push(chatSavedMemorySchema.parse(saved));
    return true;
  }

  /**
   * Asks the chat's agent a question and waits for its answer, in the
   * chat's own object (`ChatSession.ask`): the agent loop runs there, its
   * code runs in isolates of its own, and every model request goes
   * through the model gateway, and its rules, as the chat's agent acting
   * for the chat's person. One turn at a time per chat. It takes its
   * caller's word for who asks: a person's questions come through `send`,
   * which checks the chat is theirs.
   */
  async ask(chatId: unknown, question: Question): Promise<Answer> {
    return await this.#asked(this.#chat(chatId), question, false);
  }

  /**
   * A turn of the chat's agent that nobody asked for there and then: what
   * wakes an agent (a schedule, an event) asks through here, with its own
   * opening line as the question. As `ask`, but the turn only reads: a
   * change through a connection is held for the chat's person until they
   * confirm it, ending with the company's day, and every other write or
   * side effect of its code is refused (`AgentScope.unattended`). It takes
   * its caller's word for the chat, as `ask` does; nothing over `/rpc`
   * reaches it.
   */
  async askUnattended(chatId: unknown, question: Question): Promise<Answer> {
    return await this.#asked(this.#chat(chatId), question, true);
  }

  /**
   * Hands `chat`'s turn to its own object and waits for its answer. Never
   * asked again when the call breaks: the turn goes on there, and a second
   * call would be a second question.
   */
  async #asked(
    chat: Chat,
    question: Question,
    unattended: boolean
  ): Promise<Answer> {
    const { answer } = await this.#handedOver(chat, question, { unattended });
    return answer;
  }

  /**
   * Hands `chat`'s turn to its own object (`ChatSession.ask`) and waits
   * for its answer and the calls its code made, refused for a chat being
   * deleted. Asked again by its turn's ID when the call broke on its way,
   * a restart of that object included: the turn goes on there, and is
   * waited for, never asked twice. Taken meanwhile (`#taking`).
   */
  async #handedOver(
    chat: Chat,
    question: Question,
    asker: TurnAsker & { unattended: boolean; replyTo?: ChannelReply },
    turnId: string = crypto.randomUUID()
  ): Promise<{ answer: Answer; calls: ToolCall[] }> {
    this.#requireUndeleted(chat.id);
    return await this.#whileTaken(
      chat.id,
      async () =>
        await this.#toSession(
          chat.id,
          async (session) =>
            await session.ask(chat.personId, listedOf(chat), question, {
              ...asker,
              turnId,
            })
        )
    );
  }

  /**
   * Runs `handing`, a question of chat `chatId` handed to its own object,
   * with the chat taken (`#taking`) until it settles.
   */
  async #whileTaken<T>(chatId: ChatId, handing: () => Promise<T>): Promise<T> {
    this.#taking.set(chatId, (this.#taking.get(chatId) ?? 0) + 1);
    try {
      return await handing();
    } finally {
      const left = (this.#taking.get(chatId) ?? 1) - 1;
      if (left === 0) {
        this.#taking.delete(chatId);
      } else {
        this.#taking.set(chatId, left);
      }
    }
  }

  /** Being deleted: its writes are being rejected, and it takes no more. */
  #requireUndeleted(chatId: ChatId): void {
    if (this.#isDeleting(chatId)) {
      throw agentErrors.create("agent.chat_not_found");
    }
  }

  /**
   * Makes `call` to the chat's own object (chat-session.ts), again when it
   * broke on its way (`callObject`), on a stub of its own each time.
   */
  async #toSession<T>(
    chatId: ChatId,
    call: (session: ReturnType<typeof chatSession>) => Promise<T>
  ): Promise<T> {
    return await callObject(async () => await call(this.#session(chatId)));
  }

  /** A stub of the chat's own object (chat-session.ts), here by its name. */
  #session(chatId: ChatId) {
    return chatSession(this.env, this.#refOf(chatId));
  }

  /** Chat `chatId` of this object's, as everything outside it names it. */
  #refOf(chatId: ChatId): ChatRef {
    return { workspaceId: workspaceIdSchema.parse(this.ctx.id.name), chatId };
  }

  /**
   * Asks `personId`'s own chat's agent a question (`ChatSession.send`),
   * and resolves once the turn is under way; refused as `ask` refuses one
   * that can't start. The turn goes on in the chat's own object with
   * nobody waiting: its messages go to the chat's followers as they come,
   * and why it stopped, if it stopped short of an answer, with the chat's
   * state (`ChatUpdate.stopped`).
   */
  async send(
    chatId: unknown,
    personId: string,
    question: Question,
    /**
     * The page's key for this question (`ChatQuestion.key`): a repeat is
     * the same question, taken once. One that comes while the first is
     * still starting waits on that start and resolves or is refused with
     * it; one after resolves at once. A question refused before it
     * started keeps no key, so the page may send it again.
     */
    key?: string
  ): Promise<void> {
    const chat = this.#graspChat(chatId, personId);
    if (key !== undefined && (await this.sentBefore(chatId, personId, key))) {
      return;
    }
    // Never asked again when the call breaks: a repeat with the page's key
    // is the page's to send (`sentBefore`).
    const started = this.#whileTaken(chat.id, async () => {
      await this.#session(chat.id).send(
        personId,
        listedOf(chat),
        question,
        key
      );
    });
    if (key !== undefined) {
      this.#starting.set(key, { chatId: chat.id, started });
    }
    // Asked: first in its person's list now, as Send was pressed, not once
    // the question is shown, which waits on the chat's object and may take
    // seconds; back where it was if it is refused.
    const asked = this.#askedIn(chat.id);
    try {
      await started;
      if (key !== undefined) {
        this.#keepRequest("send", key, chat.id);
      }
      this.#settledAsk(chat.id, asked, true);
    } catch (error) {
      this.#settledAsk(chat.id, asked, false);
      throw error;
    } finally {
      if (key !== undefined) {
        this.#starting.delete(key);
      }
    }
  }

  /**
   * Moves chat `chatId` up its person's list as a question is sent in it
   * (`send`), keeping where it stood before the first of those still
   * being taken: what a refused one puts it back to. Answers when.
   */
  #askedIn(chatId: ChatId): Date {
    const asked = new Date();
    const asking = this.#asking.get(chatId) ?? {
      stood: this.#chat(chatId).lastAt,
      taking: new Set<number>(),
      moves: new Set<number>(),
    };
    asking.taking.add(asked.getTime());
    asking.moves.add(asked.getTime());
    this.#asking.set(chatId, asking);
    this.#movedTo(chatId, asked);
    return asked;
  }

  /**
   * The question sent in chat `chatId` at `asked` was taken, or refused.
   * Taken, the chat was asked in then: where it stands from now on. Once
   * none is still being taken, a chat no question since moved (its last
   * activity still one of theirs) goes back to where it stood.
   */
  #settledAsk(chatId: ChatId, asked: Date, taken: boolean): void {
    const asking = this.#asking.get(chatId);
    if (asking === undefined) {
      return;
    }
    asking.taking.delete(asked.getTime());
    if (taken) {
      asking.stood = asked;
    }
    if (asking.taking.size > 0) {
      return;
    }
    this.#asking.delete(chatId);
    const { lastAt } = this.#chat(chatId);
    // Last moved by a refused question: back where it stood. One a
    // message or a note moved since stays where that put it.
    if (
      asking.moves.has(lastAt.getTime()) &&
      lastAt.getTime() !== asking.stood.getTime()
    ) {
      this.#movedTo(chatId, asking.stood, lastAt);
    }
  }

  /**
   * Moves the chat in its person's list to `lastAt`, as active then;
   * given `from`, only while nothing moved it since.
   */
  #movedTo(chatId: ChatId, lastAt: Date, from?: Date): void {
    this.#db
      .update(chats)
      .set({ lastAt })
      .where(
        and(
          eq(chats.id, chatId),
          from === undefined ? undefined : eq(chats.lastAt, from)
        )
      )
      .run();
    this.#listChanged();
  }

  /**
   * Whether `personId`'s chat took the question with `key` already
   * (`send`): resolves once it has, as the first call did, or is refused
   * with it; false for a key not taken, or one whose question a restart
   * lost (`ChatSession.questionStands`). What `send`'s caller asks first,
   * so a repeat is checked for nothing a new question would be
   * (chats-rpc.ts).
   */
  async sentBefore(
    chatId: unknown,
    personId: string,
    key: string
  ): Promise<boolean> {
    const chat = this.#graspChat(chatId, personId);
    const taken = this.#requested("send", key);
    // Another chat's key says nothing of this question.
    if (
      (taken ?? this.#starting.get(key) ?? { chatId: chat.id }).chatId !==
      chat.id
    ) {
      throw agentErrors.create("agent.invalid_question");
    }
    if (
      taken !== undefined &&
      (await this.#toSession(
        chat.id,
        async (session) =>
          await session.questionStands(personId, taken.at.getTime())
      ))
    ) {
      return true;
    }
    // After the last await, so of two repeats only one starts a turn.
    const starting = this.#starting.get(key);
    if (starting === undefined) {
      return false;
    }
    await starting.started;
    return true;
  }

  /**
   * As `askUnattended`, but resolves once the turn is under way, as `send`
   * does: what wakes an agent doesn't wait for its answer. Refused as
   * `ask` refuses a turn that can't start.
   */
  async sendUnattended(chatId: unknown, question: Question): Promise<void> {
    const chat = this.#chat(chatId);
    this.#requireUndeleted(chat.id);
    await this.#whileTaken(chat.id, async () => {
      await this.#session(chat.id).sendUnattended(
        chat.personId,
        listedOf(chat),
        question
      );
    });
  }

  /**
   * Finishes the chats being deleted, then delivers the audit events the
   * log didn't take yet. A chat's turn is its own object's,
   * which stays up for it (chat-session.ts).
   */
  override async alarm(): Promise<void> {
    await this.#finishDeletes();
    // Audit events the log didn't take yet go first: a turn may run long.
    await this.#drainAudit(loneNotesPerDrain);
  }

  /**
   * Whether the chat shows its turn running: a question this object is
   * handing to the chat's own object (`#taking`), or a turn that object
   * last told runs (`chatChanged`), from under way to its end there. What
   * the list shows, and what a deletion waits for.
   */
  #isRunning(chatId: ChatId): boolean {
    return (
      this.#taking.has(chatId) ||
      this.ctx.storage.kv.get(`${runningKeyPrefix}${chatId}`) !== undefined
    );
  }

  /** Whether any chat here shows its turn running (`#isRunning`). */
  #anyRunning(): boolean {
    const [first] = this.ctx.storage.kv.list({ prefix: runningKeyPrefix });
    return this.#taking.size > 0 || first !== undefined;
  }

  /**
   * The chat's `ChatSession` gave its turn up, as it couldn't open the
   * chat for a while (chat-session.ts `#giveUp`): its list shows it no
   * longer running; the chat shows why, with a Try again.
   */
  turnLost(chatId: ChatId): void {
    const key = `${runningKeyPrefix}${chatId}`;
    if (this.ctx.storage.kv.get(key) !== undefined) {
      this.ctx.storage.kv.delete(key);
      this.#listChanged();
    }
  }

  /**
   * Keeps when this person last used each memory in `used`, now: what a
   * recall as them handed over in one of their chats' runs, told by the
   * chat's own object (chat-session.ts), which keeps the run's sources
   * (`memory_uses`): one statement however many, as each a bound value
   * would pass the object's bound on a statement's variables (100).
   */
  noteMemoryUses(used: readonly MemoryUsed[]): void {
    if (used.length === 0) {
      return;
    }
    this.ctx.storage.sql.exec(
      `INSERT INTO memory_uses (store, memory, used_at)
      SELECT value ->> 0, value ->> 1, ?2 FROM json_each(?1) WHERE true
      ON CONFLICT (store, memory)
      DO UPDATE SET used_at = max(used_at, excluded.used_at)`,
      JSON.stringify(used.map(({ store, memory }) => [store, memory])),
      Date.now()
    );
  }

  /**
   * When this person last used each memory they used, at or before
   * `until` (milliseconds): a memory a recall as them last handed over
   * then (`memory_uses`), which their own recall ranks memories by
   * (brain-next.ts `recallAs`). Theirs alone, so one person's use never
   * reaches another's recall. One scan of their uses, a row a memory; a
   * row that isn't a memory's place is passed over, never failing recall.
   */
  memoriesUsed(until: number): MemoryUse[] {
    return this.#db
      .select()
      .from(memoryUses)
      .where(lte(memoryUses.usedAt, new Date(until)))
      .all()
      .flatMap(({ store, memory, usedAt }) => {
        // A row is a pin's place: read back by the same rule
        // (history-access.ts `brainMemorySchema`).
        const place = brainMemorySchema.safeParse([store, memory]);
        return place.success
          ? [
              {
                store: place.data[0],
                memory: place.data[1],
                at: usedAt.getTime(),
              },
            ]
          : [];
      });
  }

  /**
   * `personId`'s chats in Grasp (`shownInGrasp`), the most recently active
   * first: at most {@link listedChats}. Those they archived only with
   * `archived`, and then only those; with `project`, only those they filed in
   * it.
   */
  chats(personId: string, archived = false, project?: string): ChatSummary[] {
    return this.#db
      .select({
        id: chats.id,
        title: chats.title,
        agentId: chats.agentId,
        createdAt: chats.createdAt,
        lastAt: chats.lastAt,
        makeKind: chats.makeKind,
        makeProject: chats.makeProject,
        archivedAt: chats.archivedAt,
        readUpTo: chats.readUpTo,
        lastAnswerId: chats.lastAnswerId,
      })
      .from(chats)
      .where(
        and(
          shownInGrasp(personId),
          archived ? isNotNull(chats.archivedAt) : isNull(chats.archivedAt),
          project === undefined ? undefined : eq(chats.projectId, project)
        )
      )
      .orderBy(desc(chats.lastAt))
      .limit(listedChats)
      .all()
      .map((chat) => this.#summaryOf(chat));
  }

  /**
   * Keeps where chat `ref` stands, as its own object tells it after it
   * kept anything (chat-session.ts `#tellList`): its last message and
   * answer, and when it was last active, never earlier than it was, only
   * when newer than what is kept; and what its messages said (`said`),
   * in the search index, each once. So a late or repeated call changes
   * nothing. With its turn (`turn`): whether one runs, from under way to
   * its end, and the agent it runs as, both as of the call; and a title
   * for its first question, kept only while the chat is still called
   * after that question (`TurnTold.title`). `listed` is null while the
   * chat holds no message. `false` for a chat not here (gone, being
   * deleted, or another Workspace's): it has no list row to keep it on.
   */
  chatChanged(
    ref: ChatRef,
    listed: unknown,
    said: unknown,
    turn?: unknown
  ): boolean {
    const now = chatListedSchema.nullable().parse(listed);
    const saying = chatSaidSchema.parse(said);
    const told = turnToldSchema.optional().parse(turn);
    const chat = this.#heldChat(ref);
    if (chat === undefined) {
      return false;
    }
    const changed = this.ctx.storage.transactionSync(() => {
      // Each message once, by its ID in the chat's own object.
      for (const { id, text } of saying) {
        this.#search.add(chat.id, id, foldOf(text));
      }
      // A plan in an answer new to the list names the chat after it
      // (`ChatListed.named`), once, whatever it was called.
      const named =
        now?.named !== undefined &&
        (now.lastAnswerId ?? 0) > (chat.lastAnswerId ?? 0)
          ? { title: now.named }
          : {};
      const moved =
        now !== null &&
        now.lastMessageId > (chat.lastMessageId ?? 0) &&
        this.#db
          .update(chats)
          .set({
            lastMessageId: now.lastMessageId,
            lastAnswerId: now.lastAnswerId,
            lastAt: new Date(Math.max(now.lastAt, chat.lastAt.getTime())),
            ...named,
          })
          .where(eq(chats.id, chat.id))
          .returning({ id: chats.id })
          .all().length > 0;
      const turned = told !== undefined && this.#keepTurnTold(chat.id, told);
      return { moved, turned };
    });
    // Its followers are told only of what changed.
    if (changed.moved || changed.turned) {
      this.#listChanged();
    }
    return true;
  }

  /**
   * Keeps what chat `chatId`'s own object told of its turn (`chatChanged`):
   * the agent it answers as, a title for its first question while it is
   * still called after that question, and whether a turn runs. Whether
   * any of it changed.
   */
  #keepTurnTold(
    chatId: ChatId,
    { agentId, title, running }: TurnTold
  ): boolean {
    const agent =
      agentId === undefined
        ? []
        : this.#db
            .update(chats)
            .set({ agentId })
            .where(and(eq(chats.id, chatId), ne(chats.agentId, agentId)))
            .returning({ id: chats.id })
            .all();
    const titled =
      title === undefined
        ? []
        : this.#db
            .update(chats)
            .set({ title: title.title })
            .where(and(eq(chats.id, chatId), eq(chats.title, title.seed)))
            .returning({ id: chats.id })
            .all();
    const key = `${runningKeyPrefix}${chatId}`;
    const ran = this.ctx.storage.kv.get(key) !== undefined;
    if (running === true) {
      this.ctx.storage.kv.put(key, true);
    } else if (running === false) {
      this.ctx.storage.kv.delete(key);
    }
    return (
      agent.length > 0 ||
      titled.length > 0 ||
      (running !== undefined && running !== ran)
    );
  }

  /** A chat as its person's list shows it. */
  #summaryOf(
    chat: Pick<
      typeof chats.$inferSelect,
      | "id"
      | "title"
      | "agentId"
      | "createdAt"
      | "lastAt"
      | "makeKind"
      | "makeProject"
      | "archivedAt"
      | "readUpTo"
      | "lastAnswerId"
    >
  ): ChatSummary {
    const running = this.#isRunning(chat.id);
    return {
      id: chat.id,
      title: chat.title,
      agentId: chat.agentId,
      createdAt: chat.createdAt.toISOString(),
      lastAt: chat.lastAt.toISOString(),
      running,
      // While its agent works the list shows that instead: unread once done.
      unread: !running && answerUnseen(chat),
      make: makeOf(chat),
      archived: chat.archivedAt !== null,
    };
  }

  /**
   * The last message `personId` saw of their own chat `chatId`
   * (`markChatRead`): where a page that follows it from the start opens
   * (chats-rpc.ts `watch`). `null` for a chat made before chats kept it.
   */
  readUpTo(chatId: unknown, personId: string): number | null {
    return this.#graspChat(chatId, personId).readUpTo;
  }

  /**
   * Marks `personId`'s chat `chatId` seen up to its latest message, or
   * to `upTo`, the newest the page shows, where that is older
   * (`ChatsApi.markRead`), never back: a page that shows less, on another
   * device, leaves it where a newer one put it. The last message they had
   * seen before: 0 for none, null for a chat made before chats kept it,
   * which counts as read. Only their own chat in Grasp
   * (`#graspChat`): anyone else's is refused as if there were none.
   */
  markChatRead(
    chatId: unknown,
    personId: string,
    upTo?: number
  ): number | null {
    const chat = this.#graspChat(chatId, personId);
    // As the chat's own object last told it (`chatChanged`).
    const latest = chat.lastMessageId;
    const seen =
      typeof latest === "number" && upTo !== undefined
        ? Math.min(latest, upTo)
        : latest;
    if (typeof seen === "number" && seen > (chat.readUpTo ?? 0)) {
      this.#db
        .update(chats)
        .set({ readUpTo: seen })
        .where(eq(chats.id, chat.id))
        .run();
      this.#listChanged();
    }
    return chat.readUpTo;
  }

  /**
   * `personId`'s chat for `subject`, an App or a workflow: of `drafted`,
   * the chats that worked on it (`chatsWorkedOn`: whose agent wrote its
   * draft, or whose Build it made it), the one active last, as their list
   * shows it, so its page carries on where they left it, with all it
   * knows; `null` while they have none, when the next question there
   * starts one. Only a chat Grasp shows them (`shownInGrasp`): never a
   * chat app's conversation, theirs alone or shared.
   */
  subjectChat(
    personId: string,
    subject: Subject,
    drafted: readonly string[]
  ): ChatSummary | null {
    const chat = this.#db
      .select()
      .from(chats)
      .where(
        and(
          shownInGrasp(personId),
          sql`${chats.id} IN (SELECT value FROM json_each(${JSON.stringify(drafted)}))`
        )
      )
      .orderBy(desc(chats.lastAt))
      .get();
    return chat === undefined ? null : this.#summaryOf(chat);
  }

  /** `personId`'s chat `chatId`, as their list shows it, listed or not. */
  chatSummary(chatId: unknown, personId: string): ChatSummary {
    return this.#summaryOf(this.#graspChat(chatId, personId));
  }

  /** Renames `personId`'s own chat, audited as `by`'s. */
  renameChat(
    chatId: unknown,
    personId: string,
    title: string,
    by: AuditActor
  ): void {
    const { id } = this.#graspChat(chatId, personId);
    this.ctx.storage.transactionSync(() => {
      this.#db.update(chats).set({ title }).where(eq(chats.id, id)).run();
      this.#outboxed(by, "chat.renamed", id);
    });
    this.#deliverAudit();
    this.#listChanged();
  }

  /**
   * Files `personId`'s own chat in project `project`, or takes it out of
   * the one it is in (`null`), audited as `by`'s; nothing, and no event,
   * where it is so already. A chat moved from one project straight to
   * another records the one it came `from` too. Whether they may put it
   * in that project is the caller's to check (`ChatsRpc.setProject`).
   */
  setChatProject(
    chatId: unknown,
    personId: string,
    project: string | null,
    by: AuditActor
  ): void {
    const chat = this.#graspChat(chatId, personId);
    if (chat.projectId === project) {
      return;
    }
    this.ctx.storage.transactionSync(() => {
      this.#db
        .update(chats)
        .set({ projectId: project })
        .where(eq(chats.id, chat.id))
        .run();
      if (project === null) {
        this.#outboxed(by, "chat.unfiled", chat.id, {
          project: chat.projectId,
        });
      } else {
        this.#outboxed(by, "chat.filed", chat.id, {
          project,
          ...(chat.projectId === null ? {} : { from: chat.projectId }),
        });
      }
    });
    this.#deliverAudit();
  }

  /**
   * Archives `personId`'s own chat, out of their list, or brings it back
   * (`archived` false), audited as `by`'s; nothing, and no event, where it
   * is so already. Nothing else about the chat changes: it opens and takes
   * questions as ever.
   */
  archiveChat(
    chatId: unknown,
    personId: string,
    archived: boolean,
    by: AuditActor
  ): void {
    const chat = this.#graspChat(chatId, personId);
    if ((chat.archivedAt !== null) === archived) {
      return;
    }
    this.ctx.storage.transactionSync(() => {
      this.#db
        .update(chats)
        .set({ archivedAt: archived ? new Date() : null })
        .where(eq(chats.id, chat.id))
        .run();
      // With the project it is filed in then, null for none: the record
      // shows it after the chat is moved or taken out.
      this.#outboxed(
        by,
        archived ? "chat.archived" : "chat.unarchived",
        chat.id,
        { project: chat.projectId }
      );
    });
    this.#deliverAudit();
    this.#listChanged();
  }

  /**
   * Deletes `personId`'s own chat once its agent isn't working on it
   * (`agent.busy` while it is), audited as `by`'s. Marked first
   * (`chatDeletes`), in one transaction: from then on the chat is gone
   * from every surface, takes nothing more, and its watchers get nothing
   * more. Then each step of the deletion runs (`#finishDelete`), now and,
   * until all are through, again from the object's alarm, so it finishes
   * by itself whatever fails meanwhile and whoever waits. Asked again for
   * a chat being deleted, it does nothing more.
   */
  async deleteChat(
    chatId: unknown,
    personId: string,
    person: ConnectionPerson,
    by: AuditActor
  ): Promise<void> {
    if (person.userId !== personId) {
      throw agentErrors.create("agent.chat_not_found");
    }
    const id = chatIdSchema.safeParse(chatId);
    if (
      id.success &&
      this.#isDeleting(id.data) &&
      this.#chat(id.data).personId === personId
    ) {
      return;
    }
    const chat = this.#graspChat(chatId, personId);
    const marked = this.#markedRunning([chat.id]);
    if (marked.length > 0) {
      await this.#healRunning(marked);
    }
    await this.#markDeleting([chat.id], person, by, true);
    await this.#armDeletes();
    await this.#tryDelete(chat.id);
  }

  /**
   * Deletes every conversation `personId` had with an agent in a chat app
   * (Teams, Slack), which Grasp never shows them as a chat
   * (`shownInGrasp`), each as `deleteChat` deletes a chat: what their
   * Brain kept of it, the writes held in it, the connections granted in
   * it, the transcript its agent replays, its rows. Their next message
   * there starts a conversation anew. What the chat app itself keeps of
   * it is the chat app's. One its agent is working in stays
   * (`agent.conversation_answering`, once the others are marked); every
   * other is marked at once and finishes by itself, as `deleteChat`'s
   * does. Asked again while some are being deleted, refused
   * (`agent.delete_under_way`): that call answers for them. Audited once
   * for the action, as `by`'s, with how many went and how many didn't:
   * never one event per conversation, nor anything they said. How many it
   * deleted.
   */
  async forgetChatApps(
    personId: string,
    person: ConnectionPerson,
    by: AuditActor
  ): Promise<number> {
    if (person.userId !== personId) {
      throw agentErrors.create("agent.chat_not_found");
    }
    const ofChatApps = () =>
      this.#db
        .select({ id: chats.id })
        .from(chats)
        .where(and(eq(chats.personId, personId), ne(chats.via, "web")))
        .all();
    const marked = this.#markedRunning(ofChatApps().map(({ id }) => id));
    if (marked.length > 0) {
      await this.#healRunning(marked);
    }
    const conversations = ofChatApps();
    if (conversations.some(({ id }) => this.#isDeleting(id))) {
      throw agentErrors.create("agent.delete_under_way");
    }
    const answering = conversations.filter(({ id }) => this.#isRunning(id));
    const going = conversations.flatMap(({ id }) =>
      this.#isRunning(id) ? [] : [id]
    );
    await this.#markDeleting(going, person, by, {
      actor: by,
      action: "chat.apps_deleted",
      target: { type: "person", id: personId },
      detail: {
        workspace: this.ctx.id.name ?? null,
        deleted: going.length,
        failed: answering.length,
      },
    });
    this.#deliverAudit();
    if (going.length > 0) {
      await this.#armDeletes();
      await Promise.all(
        going.map(async (id) => {
          await this.#tryDelete(id);
        })
      );
    }
    if (answering.length > 0) {
      throw agentErrors.create("agent.conversation_answering");
    }
    return going.length;
  }

  /**
   * Marks chats `ids` deleted by `by` for `person` (`chatDeletes`), in one
   * transaction, each tried first by the caller and then by the alarm
   * (`#finishDeletes`); recorded each as `chat.deleted` (`true`), or by
   * the one event of an action that records itself once
   * (`forgetChatApps`), written with the marks, before any chat's object
   * is told, so a reset meanwhile never deletes unrecorded.
   * Refused (`agent.busy`) while the agent of any works in it, as the
   * caller found after `#healRunning`, with nothing awaited between. Each
   * chat's own object is told, so it refuses everything from then on, as
   * it does once erased (chat-session.ts `markDeleting`): one it can't be
   * told is erased all the same by the steps that follow.
   */
  async #markDeleting(
    ids: readonly ChatId[],
    person: ConnectionPerson,
    by: AuditActor,
    audited: true | AuditEntry
  ): Promise<void> {
    if (ids.some((id) => this.#isRunning(id))) {
      throw agentErrors.create("agent.busy");
    }
    const nextAt = new Date(Date.now() + deleteRetryMs.first);
    this.ctx.storage.transactionSync(() => {
      if (audited !== true) {
        this.#outboxEntry(audited);
      }
      for (const chatId of ids) {
        this.#db
          .insert(chatDeletes)
          .values({
            chatId,
            person,
            actor: by,
            audited: audited === true,
            nextAt,
          })
          .onConflictDoNothing()
          .run();
      }
    });
    this.#listChanged();
    await Promise.all(
      ids.map(async (id) => {
        try {
          await this.#toSession(id, async (session) => {
            await session.markDeleting();
          });
        } catch (error) {
          log.warn("chat.deleting_untold", {
            chatId: id,
            ...errorFields(error),
          });
        }
      })
    );
  }

  /**
   * Of chats `ids`, those this object keeps running (`runningKeyPrefix`)
   * while it hands none of them a question (`#taking`): what
   * `#healRunning` asks their own objects of. Read with nothing awaited,
   * so a caller with none of them goes on in the same step.
   */
  #markedRunning(ids: readonly ChatId[]): ChatId[] {
    return ids.filter(
      (id) =>
        !this.#taking.has(id) &&
        this.ctx.storage.kv.get(`${runningKeyPrefix}${id}`) !== undefined
    );
  }

  /**
   * Clears what this object keeps running of each of chats `marked`
   * (`#markedRunning`) whose own object has no turn working
   * (chat-session.ts `turnUnderWay`): a restart there as a turn began
   * leaves it told so for good, and a turn that only waits on its person
   * may wait a day; either would refuse its deletion and its person's
   * erasure (`#isRunning`), which stop a turn that waits. Kept for one it
   * can't ask, and for one this object hands a question meanwhile
   * (`#taking`); the chat's object tells its list again.
   */
  async #healRunning(marked: readonly ChatId[]): Promise<void> {
    await Promise.all(
      marked.map(async (id) => {
        let underWay: boolean;
        try {
          underWay = await this.#toSession(
            id,
            async (session) => await session.turnUnderWay()
          );
        } catch (error) {
          log.warn("chat.running_unchecked", {
            chatId: id,
            ...errorFields(error),
          });
          return;
        }
        if (!underWay && !this.#taking.has(id)) {
          this.ctx.storage.kv.delete(`${runningKeyPrefix}${id}`);
          this.#listChanged();
        }
      })
    );
  }

  /** Chat `ref`, when this object holds it and neither it nor its person is being deleted. */
  #heldChat(ref: ChatRef): Chat | undefined {
    const { workspaceId, chatId } = chatRefSchema.parse(ref);
    if (
      workspaceId !== this.ctx.id.name ||
      this.#erasing ||
      this.#isDeleting(chatId)
    ) {
      return undefined;
    }
    return this.#db.select().from(chats).where(eq(chats.id, chatId)).get();
  }

  /**
   * What chat `ref` is, for its own object, which asks once and keeps it
   * (chat-session.ts `#factsOrNone`): whose it is, where it came through,
   * its agent and its thread. `undefined` for a chat this object isn't,
   * doesn't hold or is deleting, and while its person is being erased.
   */
  chatFacts(
    ref: ChatRef
  ): Pick<Chat, "personId" | "via" | "agentId" | "thread"> | undefined {
    const chat = this.#heldChat(ref);
    if (chat === undefined) {
      return undefined;
    }
    const { personId, via, agentId, thread } = chat;
    return { personId, via, agentId, thread };
  }

  /** Whether chat `chatId` is being deleted (`chatDeletes`). */
  #isDeleting(chatId: ChatId): boolean {
    return (
      this.#db
        .select({ chatId: chatDeletes.chatId })
        .from(chatDeletes)
        .where(eq(chatDeletes.chatId, chatId))
        .get() !== undefined
    );
  }

  /**
   * Wakes the object when the next deletion under way is due
   * (`chatDeletes`). Called once deletions are marked, and as the object
   * starts, so a mark kept is never left without a wake-up: a restart
   * between the two arms it as the object starts again, and an alarm that
   * can't be written resets the object, which does the same.
   */
  async #armDeletes(): Promise<void> {
    const next = this.#db
      .select({ nextAt: chatDeletes.nextAt })
      .from(chatDeletes)
      .orderBy(asc(chatDeletes.nextAt))
      .limit(1)
      .get();
    if (next === undefined) {
      return;
    }
    try {
      await this.#alarmBy(Math.max(next.nextAt.getTime(), Date.now()));
    } catch {
      this.ctx.abort(
        "The alarm that finishes a chat's deletion could not be set."
      );
    }
  }

  /**
   * Finishes every deletion due (`chatDeletes`), at most
   * {@link deletesPerAlarm} at a time, and wakes the object again for
   * what is left: at once for more due, else when the next is.
   */
  async #finishDeletes(): Promise<void> {
    if (this.#erasing) {
      return;
    }
    const now = Date.now();
    const due = this.#db
      .select({ chatId: chatDeletes.chatId })
      .from(chatDeletes)
      .where(lte(chatDeletes.nextAt, new Date(now)))
      .orderBy(asc(chatDeletes.nextAt))
      .limit(deletesPerAlarm)
      .all();
    for (const { chatId } of due) {
      // oxlint-disable-next-line no-await-in-loop -- one at a time, few subrequests each
      await this.#tryDelete(chatId);
    }
    await this.#armDeletes();
  }

  /**
   * Tries chat `id`'s deletion once (`#finishDelete`); one that fails is
   * logged, and tried again by the alarm after a pause that doubles each
   * time, at most {@link deleteRetryMs}`.most`.
   */
  async #tryDelete(id: ChatId): Promise<void> {
    try {
      await this.#finishDelete(id);
    } catch (error) {
      const row = this.#db
        .select({ attempts: chatDeletes.attempts })
        .from(chatDeletes)
        .where(eq(chatDeletes.chatId, id))
        .get();
      if (row === undefined) {
        return;
      }
      const attempts = row.attempts + 1;
      const nextAt = Date.now() + deleteRetryAfter(attempts);
      this.#db
        .update(chatDeletes)
        .set({ attempts, nextAt: new Date(nextAt) })
        .where(eq(chatDeletes.chatId, id))
        .run();
      // Logged as an error once it keeps failing, for alerting; tried
      // again all the same.
      (attempts >= deleteAttemptsBeforeError ? log.error : log.warn)(
        "chat.delete_failed",
        {
          workspace: this.ctx.id.name,
          chatId: id,
          attempts,
          ...errorFields(error),
        }
      );
      await this.#armDeletes();
    }
  }

  /**
   * Each step of deleting chat `id` (`chatDeletes`), every one safe to
   * repeat: erases its turns from its person's own Brain (`eraseChat`,
   * which also closes the chat there, so no turn is handed over after),
   * rejects every write its agent holds (connect's `declineChatActions`,
   * each recorded there), revokes every connection granted or asked for
   * in it and every workflow start its agent asked to have confirmed,
   * keeps its ID taken, erases what its agent kept, and then deletes its
   * rows with its mark, in one transaction. One at a time for a chat.
   */
  async #finishDelete(id: ChatId): Promise<void> {
    const under = this.#finishing.get(id);
    if (under !== undefined) {
      await under;
      return;
    }
    const finishing = this.#deleteSteps(id);
    this.#finishing.set(id, finishing);
    try {
      await finishing;
    } finally {
      this.#finishing.delete(id);
    }
  }

  async #deleteSteps(id: ChatId): Promise<void> {
    const marked = this.#db
      .select()
      .from(chatDeletes)
      .where(eq(chatDeletes.chatId, id))
      .get();
    if (marked === undefined) {
      return;
    }
    const { person, actor: by, audited } = marked;
    await eraseChat(this.env, person.userId, id);
    const ref = this.#refOf(id);
    const declined = await this.env.CONNECT.declineChatActions({
      person,
      ...ref,
    });
    // Counted as it goes: a repeat rejects only what is left.
    this.#db
      .update(chatDeletes)
      .set({ declined: sql`${chatDeletes.declined} + ${declined}` })
      .where(eq(chatDeletes.chatId, id))
      .run();
    // No connection granted in the chat outlives it (chat-connections.ts).
    await revokeChatPermissions(
      this.env,
      { chat: ref },
      { userId: person.userId, actor: by },
      "chat_deleted"
    );
    // Nor any workflow start its agent asked its person to confirm.
    await dropHeldStarts(this.env, { chat: ref });
    // And what its agent kept, the transcript the model reads with it:
    // erased for good, so nothing told it meanwhile is kept.
    await this.#toSession(id, async (session) => {
      await session.erase();
    });
    // Their rows go with it below.
    const finished = this.ctx.storage.transactionSync(() => {
      // Nothing more once the mark is gone: its person's erasure wiped the
      // object meanwhile, and nothing of the chat may come back into it.
      const { declined: total } = this.#db
        .delete(chatDeletes)
        .where(eq(chatDeletes.chatId, id))
        .returning({ declined: chatDeletes.declined })
        .get() ?? { declined: undefined };
      if (total === undefined) {
        return false;
      }
      this.#db
        .delete(brainCaptureIntents)
        .where(eq(brainCaptureIntents.evidenceId, id))
        .run();
      this.#search.dropChat(id);
      this.#db.delete(chatDocuments).where(eq(chatDocuments.chatId, id)).run();
      // An earlier release's build jobs of the chat (schema.ts).
      this.#db.delete(chatBuildJobs).where(eq(chatBuildJobs.chatId, id)).run();
      this.#db
        .delete(chatRequestKeys)
        .where(eq(chatRequestKeys.chatId, id))
        .run();
      this.#db.delete(chats).where(eq(chats.id, id)).run();
      // Its ID stays taken here for good (`createChat`).
      this.#db.insert(deletedChats).values({ id }).onConflictDoNothing().run();
      this.ctx.storage.kv.delete(`${runningKeyPrefix}${id}`);
      if (audited) {
        this.#outboxed(by, "chat.deleted", id, { declined: total });
      }
      return true;
    });
    if (!finished) {
      return;
    }
    this.#deliverAudit();
  }

  /**
   * Erases everything this object holds, as core asks once an admin erased
   * the person it is for (GRA-903, GRA-1181; core's person-erasure.ts):
   * it is theirs alone (`personalWorkspaceId`), and nobody else's data is
   * ever in it. Actions held for them in connect are connect's erasure
   * step's (`erasePersonal` drops every one made for them), not this. First what lives outside it: any connection granted in
   * their chats, and the stores their drafts' previews wrote to. Then its own storage, all of
   * it, once its audit outbox is delivered (an event never goes with it),
   * and the object restarts empty. Refused (`agent.busy`) while a turn
   * works, never for one that only waits on its person, which the erase
   * stops (`#healRunning`); asking again finishes what a failure left. Answers how many
   * chats it held.
   */
  async erasePerson(personId: string): Promise<{ chats: number }> {
    if (this.ctx.id.name !== `person:${personId}`) {
      throw agentErrors.create("agent.chat_not_found");
    }
    const marked = this.#markedRunning(
      [...this.ctx.storage.kv.list({ prefix: runningKeyPrefix })].map(([key]) =>
        chatIdSchema.parse(key.slice(runningKeyPrefix.length))
      )
    );
    if (marked.length > 0) {
      await this.#healRunning(marked);
    }
    if (this.#anyRunning()) {
      throw agentErrors.create("agent.busy");
    }
    // Nothing more is told in their chats from now on, also after a
    // restart before the wipe (`#erasing`), and the capture intents kept
    // for today's Brain go: nothing delivers them any more.
    this.ctx.storage.kv.put(erasingKey, true);
    this.#db
      .delete(brainCaptureIntents)
      .where(eq(brainCaptureIntents.state, "pending"))
      .run();
    const held = this.#db.select({ id: chats.id }).from(chats).all();
    const ids = held.map(({ id }) => id);
    for (const id of ids) {
      // oxlint-disable-next-line no-await-in-loop -- one chat at a time
      await this.#toSession(id, async (session) => {
        await session.erase();
      });
    }
    // Any file a chat's object left in the bucket goes too: their whole prefix.
    await erasePersonFiles(this.env, workspaceIdSchema.parse(this.ctx.id.name));
    for (const id of ids) {
      // oxlint-disable-next-line no-await-in-loop -- one chat at a time
      await revokeChatPermissions(
        this.env,
        { chat: this.#refOf(id) },
        { userId: null, actor: { type: "system" } },
        "person_removed"
      );
    }
    // Every event of what it did is in the log before its outbox goes.
    if (
      (await drainObjectOutbox(
        this.env,
        this.ctx.storage.sql,
        loneNotesPerDrain
      )) > 0
    ) {
      throw internalErrors.create("internal.unexpected");
    }
    endListFollows(this.ctx);
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    // Its tables went with its storage: they are made again, empty, as for
    // a new object.
    migrateOnWake(this.ctx, migrations);
    this.#search.ensure();
    return { chats: ids.length };
  }

  /**
   * Tells whoever follows a list of chats that it may have changed: a
   * chat made, renamed, archived or deleted, asked in, answered, running
   * or not, read. Once a tick, however many changes it made: each
   * follower then gets only what of its list did change
   * (person-connections.ts `pushList`).
   */
  #listChanged(): void {
    if (this.#listTold || !listFollowed(this.ctx)) {
      return;
    }
    this.#listTold = true;
    queueMicrotask(() => {
      this.#listTold = false;
      pushList(this.ctx, (personId) => this.#listOf(personId));
    });
  }

  /** `personId`'s list as its watchers follow it: what `chats` gives, and how many they archived. */
  #listOf(personId: string): ChatList {
    return {
      chats: this.chats(personId),
      archived: this.#archivedCount(personId),
    };
  }

  /** How many chats `personId` archived. */
  #archivedCount(personId: string): number {
    return (
      this.#db
        .select({ archived: count() })
        .from(chats)
        .where(and(shownInGrasp(personId), isNotNull(chats.archivedAt)))
        .get()?.archived ?? 0
    );
  }

  /**
   * Tells `personId`'s own chat that connect decided a call it had held
   * for them (pending-actions.ts), so the code step that waits on it reads
   * how it ended and goes on (`ChatSession.heldDecided`): from connect,
   * but for a call that ended with its day, which connect keeps as
   * declined. Told twice, the step reads it once. No turn starts here.
   */
  async heldDecided(
    chatId: unknown,
    personId: string,
    held: { id: string; action: string },
    outcome: HeldOutcome
  ): Promise<void> {
    const chat = this.#ownChat(chatId, personId);
    const { id } = heldSchema.parse(held);
    if (this.#isDeleting(chat.id) || this.#erasing) {
      throw agentErrors.create("agent.chat_not_found");
    }
    await this.#toSession(chat.id, async (session) => {
      await session.heldDecided(personId, id, outcome === "expired");
    });
  }

  /**
   * Tells the chat's agent `text` (`ChatSession.note`), and moves the chat
   * up its person's list: often decided elsewhere, it is where the agent
   * can now go on. Refused while the chat is deleted or its person
   * erased: what is told then would outlive the erasure. Its callers keep
   * the decision all the same. Told once by `requestId`: a caller whose
   * own call may be sent again names the notice, else each call is its own.
   */
  async #note(
    chatId: ChatId,
    text: string,
    requestId: string = crypto.randomUUID()
  ): Promise<void> {
    if (this.#isDeleting(chatId) || this.#erasing) {
      throw agentErrors.create("agent.chat_not_found");
    }
    // Again on a stub of its own should the chat's object reset under the
    // call, as one that opens cold under load can: a decision's notice is
    // never dropped for a restart (`#toSession`), and not told twice for one
    // that came after it was kept: each retry sends the same `requestId`.
    await this.#toSession(chatId, async (session) => {
      await session.note(text, requestId);
    });
    this.#db
      .update(chats)
      .set({ lastAt: new Date() })
      .where(eq(chats.id, chatId))
      .run();
    this.#listChanged();
  }

  /**
   * Tells the agent of `personId`'s own chat how a connection it asked for
   * there was decided (chat-connections.ts), as `heldDecided` does a
   * write: a notice for its turn under way or its next. No turn starts:
   * the person says what to do next.
   */
  async connectionDecided(
    chatId: unknown,
    personId: string,
    { binding, decision }: { binding: string; decision: "granted" | "denied" }
  ): Promise<void> {
    const chat = this.#ownChat(chatId, personId);
    const name = bindingNameSchema.parse(binding);
    await this.#note(
      chat.id,
      decision === "granted"
        ? `The connection you asked for as "${name}" was granted, in this chat only: \`env.connections.call("${name}", …)\` works now.`
        : `The connection you asked for as "${name}" was denied: this chat can't use it. Don't ask for it again unless the person says so.`
    );
  }

  /**
   * Tells the agent of `personId`'s own chat how the packages it asked for
   * there were decided (packages/requests.ts), as `connectionDecided` does
   * a connection: a notice for its turn under way or its next. No turn
   * starts.
   */
  async packagesDecided(
    chatId: unknown,
    personId: string,
    decision: "approved" | "denied"
  ): Promise<void> {
    const chat = this.#ownChat(chatId, personId);
    await this.#note(
      chat.id,
      decision === "approved"
        ? "The npm packages you asked for were approved: code that imports them builds now."
        : "The npm packages you asked for were denied. Don't ask for them again unless the person says so."
    );
  }

  /**
   * Refuses a chat that isn't `personId`'s own, as if there were none: for
   * what core keeps of a chat elsewhere (its connection and package
   * requests).
   */
  requireChat(chatId: unknown, personId: string): ChatId {
    return this.#graspChat(chatId, personId).id;
  }

  // What a chat's agent writes of Apps' drafts (agent-builds.ts), which
  // live in core's database (drafts.ts): only what the chat's thread
  // shows of it. Only core calls these, for the chat's agent.

  /**
   * The chat, if it is `personId`'s and one Grasp shows them
   * (`shownInGrasp`): what every by-ID read of a person's surface goes
   * through. Anything else, anyone else's or a chat app's conversation,
   * is refused in the same statement, as if there were none.
   */
  #graspChat(chatId: unknown, personId: string): Chat {
    const id = chatIdSchema.safeParse(chatId);
    const chat = id.success
      ? this.#db
          .select()
          .from(chats)
          .where(and(eq(chats.id, id.data), shownInGrasp(personId)))
          .get()
      : undefined;
    if (chat === undefined) {
      throw agentErrors.create("agent.chat_not_found");
    }
    return chat;
  }

  /**
   * The chat, if it is `personId`'s, whichever channel it came through:
   * for core's own calls on a decision made for it (`heldDecided`,
   * `connectionDecided`, `packagesDecided`), a chat app's included, never
   * for what a person's surface reads (`#graspChat`). Anyone else's is
   * refused as if there were none.
   */
  #ownChat(chatId: unknown, personId: string): Chat {
    const chat = this.#chat(chatId);
    if (chat.personId !== personId) {
      throw agentErrors.create("agent.chat_not_found");
    }
    return chat;
  }

  #chat(chatId: unknown): Chat {
    const id = chatIdSchema.safeParse(chatId);
    const chat = id.success
      ? this.#db.select().from(chats).where(eq(chats.id, id.data)).get()
      : undefined;
    if (chat === undefined) {
      throw agentErrors.create("agent.chat_not_found");
    }
    return chat;
  }

  /**
   * A connection of the person's opens its socket to their object, or a
   * page follows their list of chats (person-connections.ts).
   */
  override fetch(request: Request): Response {
    return acceptPersonSocket(
      this.ctx,
      request,
      personOfWorkspace(this.ctx.id.name) ?? "",
      (personId) => this.#listOf(personId)
    );
  }

  /**
   * The person's session or who they are may have changed (signed out,
   * removed, a new role or team; identity-changes.ts): every connection of
   * theirs reads its session again now.
   */
  identityChanged(): void {
    recheckConnections(this.ctx);
  }

  // oxlint-disable-next-line class-methods-use-this -- the Hibernation API's handler
  override webSocketMessage(socket: WebSocket): void {
    watcherHandlers.message(socket);
  }

  // oxlint-disable-next-line class-methods-use-this -- the Hibernation API's handler
  override webSocketClose(socket: WebSocket, code: number): void {
    watcherHandlers.close(socket, code);
  }

  // oxlint-disable-next-line class-methods-use-this -- the Hibernation API's handler
  override webSocketError(socket: WebSocket): void {
    watcherHandlers.error(socket);
  }
}
