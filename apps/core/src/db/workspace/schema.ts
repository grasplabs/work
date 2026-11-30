import type { AuditActor } from "@grasp-os/shared/audit";
/**
 * Workspace Durable Object SQLite: chats, agent state, and its person's
 * email preferences. Migrates itself on first wake-up after a release.
 */
import type { ChatChannel } from "@grasp-os/shared/chat";
import type { ConnectionPerson } from "@grasp-os/shared/connect";
import type { ChatId } from "@grasp-os/shared/ids";
import { sql } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const chats = sqliteTable(
  "chats",
  {
    id: text().$type<ChatId>().primaryKey(),
    title: text().notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    /**
     * When it last had a message, or was made before it had any: what the
     * person's list goes by, so a chat they just continued comes first.
     */
    lastAt: integer("last_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`0`),
    /**
     * RELEASE WINDOW (contract after #2926: drop column chats.restricted). Restricted
     * mode is retired (GRA-1940): nothing reads it, and a chat gets its
     * default. A core a release behind still reads it while a deploy
     * rolls out.
     */
    restricted: integer({ mode: "boolean" }).notNull().default(false),
    /**
     * It handed its model or its code something only its person may read
     * (private-reads.ts): from then on, for good, what its agent writes
     * where others read waits for the person to confirm it.
     */
    privateRead: integer("private_read", { mode: "boolean" })
      .notNull()
      .default(false),
    /**
     * The person the chat belongs to, whom its agent acts for, and the
     * only one who reaches it.
     */
    personId: text("person_id").notNull(),
    /**
     * The agent that answers in the chat, acting for its person: the
     * organization's agent admins grant to, whichever object holds the
     * chat.
     */
    agentId: text("agent_id").notNull(),
    /**
     * Which channel the chat came through: Grasp's own app (`web`), or a
     * chat platform by its Chat SDK adapter's name (`teams`), which its
     * agent's audit events then name (`via`). Chats made before it was
     * kept are `web`: there was no other.
     */
    via: text().$type<ChatChannel>().notNull().default("web"),
    /**
     * For a chat others share on a chat platform (a group chat, or a
     * channel's thread), the Chat SDK's thread id: the person's one chat
     * for it. Null for the person's own chats, a private one on a chat
     * platform included. Its agent reads only what everyone in it may
     * (`chat_audiences` in core's database).
     */
    thread: text(),
    /**
     * Unused, dropped in a later release: the App a chat was bound to.
     * A chat's App or workflow is now the one it worked on, as the
     * draft's checkpoints in its object name it (`chats`).
     */
    appId: text("app_id"),
    /**
     * What "Make something" started the chat to make (`ChatMake`): an App
     * or a workflow; null for any other chat. Kept for good, so a reload
     * offers what it came for. A chat of a release before may hold a kind
     * no longer made from a chat (`agent`), read as none (`makeOf`).
     */
    makeKind: text("make_kind"),
    /**
     * The project Build it makes things in, shared with everyone in it,
     * for a chat "Make something" started in one; null otherwise.
     */
    makeProject: text("make_project"),
    /**
     * When its person archived it: out of their list (`ChatsApi.list`),
     * kept whole, and opened, asked in and brought back as ever; null for
     * a chat in the list.
     */
    archivedAt: integer("archived_at", { mode: "timestamp_ms" }),
    /**
     * The project its person filed it in (`ChatsApi.setProject`), for them
     * alone to find it there; null for a chat in none. Kept here, in the
     * person's own object, so nobody else in the project sees it. A project
     * deleted since leaves it pointing at nothing, which lists nowhere.
     */
    projectId: text("project_id"),
    /**
     * The last message its person has seen (`ChatsApi.markRead`): an answer
     * stored after it is unread, the list's dot and the thread's New line.
     * Only moves forward, so a device showing less never takes it back.
     * 0 for a new chat, nothing seen yet; null for one made before it was
     * kept, which counts as read.
     */
    readUpTo: integer("read_up_to"),
    /**
     * The chat's last message and last answer, by their IDs in the chat's
     * own object, as it told them (`Workspace.chatChanged`): a read is
     * marked up to the last message at most, and the chat is unread while
     * its last answer is past where its person read up to. Null until it
     * first tells.
     */
    lastMessageId: integer("last_message_id"),
    lastAnswerId: integer("last_answer_id"),
  },
  // A person's list, most recently active first.
  (table) => [
    index("chats_person").on(table.personId, table.lastAt),
    index("chats_app").on(table.personId, table.appId),
    index("chats_project").on(table.personId, table.projectId),
  ]
);

/**
 * The ID of every chat deleted here, kept for good: an ID is taken once in
 * this object (workspace.ts, `createChat`), so a page that names a new
 * chat (`ChatStart`) never names one under a deleted chat's ID, and
 * nothing still kept of that chat under its ref (its revoked grants, its
 * draft checkpoints, what its runs read, its turns' records, its audit
 * events) is ever taken for a new chat's. Goes only with the whole object
 * (`erasePerson`).
 */
export const deletedChats = sqliteTable("deleted_chats", {
  id: text().$type<ChatId>().primaryKey(),
});

/**
 * A chat's transcript, in order: the agent's messages as pi shapes them
 * (system, user, assistant and tool results), as JSON. A message is stored
 * when the loop finishes it, so a turn cut short keeps its finished steps.
 */
export const chatMessages = sqliteTable(
  "chat_messages",
  {
    id: integer().primaryKey({ autoIncrement: true }),
    chatId: text("chat_id")
      .$type<ChatId>()
      .notNull()
      .references(() => chats.id),
    message: text().notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    /**
     * How long the model thought before an answer, in milliseconds
     * (`ChatReasoning.ms`); null for any other message, and for an answer
     * kept before it was timed.
     */
    thinkingMs: integer("thinking_ms"),
    /**
     * For the person's Build it (`ChatsApi.build`): the plan it built and
     * what that made, as JSON (`ChatMessage.built`); null for any other
     * message.
     */
    built: text(),
    /**
     * The agent that gave an answer, or asked a step of it (`ChatMessage`'s
     * `agentId`): the chat's agent of its turn. Null for a question, and
     * for what was kept before a chat could have several agents.
     */
    agentId: text("agent_id"),
    /**
     * What the chat's person thought of an answer (`ChatsApi.rate`), and
     * why, in their words, if they said: theirs alone to read, like the
     * chat. Null for a message they didn't rate, and for any other
     * message.
     */
    rating: text({ enum: ["up", "down"] }),
    ratingReason: text("rating_reason"),
    /**
     * The page's key for a question (`ChatQuestion.key`), which the page
     * drew it under the moment it was sent: the page knows its own
     * question by it (`ChatMessage.key`). Null for any other message, and
     * for a question sent without one.
     */
    requestKey: text("request_key"),
  },
  (table) => [index("chat_messages_chat").on(table.chatId, table.id)]
);

/**
 * When this person last used each memory the Brain handed them: one row a
 * memory, by the store it is in and that store's id for it, kept when a
 * recall as them pins it (`brain-memory:`, history-access.ts) and moved
 * on by each later one (workspace.ts `memoriesUsed`). Their own recall
 * ranks memories by it (brain-next.ts `recallAs`), so one they never use
 * fades. Theirs alone: no other person's recall reads it; erased with
 * their Workspace. Outlives the chat that used it.
 */
export const memoryUses = sqliteTable(
  "memory_uses",
  {
    store: text({ enum: ["own", "shared"] }).notNull(),
    memory: text().notNull(),
    usedAt: integer("used_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.store, table.memory] })]
);

/**
 * Audit events of changes to this object's chats (made, renamed, deleted,
 * started to fix a failed run), each stored in the same transaction as its
 * change, until the object has
 * delivered it to the audit log (`drainObjectOutbox` in audit-outbox.ts).
 */
export const auditOutbox = sqliteTable("audit_outbox", {
  id: text().primaryKey(),
  event: text().notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

/**
 * The keys the person's page gave what it asked for once (`ChatsApi.create`,
 * `ChatsApi.send` and `ChatsApi.attachFile`): the chat a `create` made,
 * each question a chat took, and each file it attached (`fileId`). A
 * repeat with the same key, as a page sends when it never heard the
 * answer, finds the row and makes, asks or attaches nothing again. Kept a
 * day (`requestKeyMs`), far longer than a page retries; a chat's go with
 * it (`#deleteChat`). No reference to `chats`: the release before, which
 * an admin can roll back to, deletes a chat without knowing this table.
 */
export const chatRequestKeys = sqliteTable(
  "chat_request_keys",
  {
    kind: text({ enum: ["create", "send", "attach"] }).notNull(),
    key: text().notNull(),
    chatId: text("chat_id").$type<ChatId>().notNull(),
    /** The file an `attach` attached; null for any other kind. */
    fileId: text("file_id"),
    at: integer({ mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.kind, table.key] }),
    index("chat_request_keys_at").on(table.at),
  ]
);

/**
 * A chat being deleted (`deleteChat`): written first, with what the
 * deletion needs to finish (who asked, as connect knows them, and as the
 * record names them), so the chat is hidden at once and takes nothing
 * more, and the object's alarm finishes each step until it is gone
 * (`#finishDelete`), whoever asked waiting or not. Goes with the chat's
 * row, in the same transaction.
 */
export const chatDeletes = sqliteTable("chat_deletes", {
  chatId: text("chat_id").$type<ChatId>().primaryKey(),
  /** The person, as connect takes them (`ConnectionPerson`). */
  person: text({ mode: "json" }).$type<ConnectionPerson>().notNull(),
  /** Who deleted it, as the record names them (`AuditActor`). */
  actor: text({ mode: "json" }).$type<AuditActor>().notNull(),
  /** Whether it is recorded as `chat.deleted`, or by its action once. */
  audited: integer({ mode: "boolean" }).notNull(),
  /** The writes connect rejected for it so far, for the record. */
  declined: integer().notNull().default(0),
  /** Tries that failed so far, for the next one's pause. */
  attempts: integer().notNull().default(0),
  /** When the alarm tries it again. */
  nextAt: integer("next_at", { mode: "timestamp_ms" }).notNull(),
});

/**
 * The name of each row of the person's search index (chat-search-index.ts,
 * the FTS5 table `chat_search`, which holds no text): the chat and the
 * message whose words it indexes, so a chat's rows go with it.
 */
export const chatSearchRows = sqliteTable(
  "chat_search_rows",
  {
    rowid: integer().primaryKey(),
    chatId: text("chat_id").$type<ChatId>().notNull(),
    messageId: integer("message_id").notNull(),
  },
  (table) => [
    uniqueIndex("chat_search_rows_message").on(table.chatId, table.messageId),
  ]
);
