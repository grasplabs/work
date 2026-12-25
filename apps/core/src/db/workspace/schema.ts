import type { AuditActor } from "@grasp-os/shared/audit";
/**
 * Workspace Durable Object SQLite: chats, agent state, and its person's
 * email preferences. Migrates itself on first wake-up after a release.
 */
import type {
  CompanyToolClass,
  ConnectionPerson,
} from "@grasp-os/shared/connect";
import type { ChatId } from "@grasp-os/shared/ids";
import type { RoutineDays } from "@grasp-os/shared/routines";
import { chatAboutKinds } from "@grasp-os/shared/subject";
import type { Key } from "@grasp-os/shared/teammates";
import { sql } from "drizzle-orm";
import {
  check,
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
     * What the chat was started to make (`ChatMake`): an App or a workflow,
     * or an agent; null for any other chat. Kept for good, so a reload
     * offers what it came for. A kind no longer made from a chat is read as
     * none (`makeOf`).
     */
    makeKind: text("make_kind"),
    /**
     * For a chat started to make an agent: the classes of tools its person
     * switched on for that agent before they started it, as a JSON array
     * (`ChatMake`'s `toolClasses`). Null for any other chat.
     */
    makeToolClasses: text("make_tool_classes", {
      mode: "json",
    }).$type<CompanyToolClass[]>(),
    /**
     * The agent a chat started to make one made (agent-setup.ts), whole, the
     * only one its tools change; null until it is made.
     */
    madeAgentId: text("made_agent_id"),
    /**
     * The agent such a chat is making, kept before that agent exists and
     * until it is whole: one still here when the chat makes one again was
     * cut off, and is deleted first. Null while it makes none.
     */
    makingAgentId: text("making_agent_id"),
    /**
     * When its person archived it: out of their list (`ChatsApi.list`),
     * kept whole, and opened, asked in and brought back as ever; null for
     * a chat in the list.
     */
    archivedAt: integer("archived_at", { mode: "timestamp_ms" }),
    /**
     * The last message its person has seen (`ChatsApi.markRead`): an answer
     * stored after it is unread and shows a dot in the list.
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
    /**
     * Where what the chat's messages said stops being in its person's
     * search index, by message ID in the chat's own object: what came
     * after it isn't, as it came while their storage held its most
     * (`Workspace.chatChanged`), and is read from the chat again once
     * there is room (`#catchUpSearch`). Null while all of it is.
     */
    unindexedAfter: integer("unindexed_after"),
    /**
     * What the chat is about, an App, a workflow or the teammate it is
     * with, and whether it is in Plan mode: a copy for its person's lists
     * (`ChatsApi.listForSubject`), as the chat's own object, which alone
     * decides by it, told them (`Workspace.chatChanged`). Until it told, the
     * teammate its page started it with (`ChatStart.about`), else null, as
     * for a chat about nothing in particular.
     */
    subjectKind: text("subject_kind", { enum: chatAboutKinds }),
    subjectId: text("subject_id"),
    planMode: integer("plan_mode", { mode: "boolean" })
      .notNull()
      .default(false),
  },
  // A person's list in its order, most recently active first, then by ID
  // (`listOrder`): a page of it reads its own rows alone.
  (table) => [
    index("chats_person").on(table.personId, table.lastAt, table.id),
    // How many they archived, read with every change to their list: its
    // archived rows alone.
    index("chats_archived").on(table.personId, table.archivedAt),
    // Whether search covers all they said, read with every change to
    // their list, and what waits to be indexed: those chats alone.
    index("chats_unindexed")
      .on(table.personId, table.unindexedAfter)
      .where(sql`${table.unindexedAfter} IS NOT NULL`),
    // A person's chats about one App or workflow, in the list's order: a
    // page of them reads its own rows alone.
    index("chats_subject")
      .on(
        table.personId,
        table.subjectKind,
        table.subjectId,
        table.lastAt,
        table.id
      )
      .where(sql`${table.subjectKind} IS NOT NULL`),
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
 * What a personal connection of this person's reported that a run of
 * theirs may wait for (workflows/event-waits.ts): the event's data alone,
 * by the ID core's D1 keeps it under (`kept_events`), with what each
 * check needs, until it expires (a day). Core reads it only once a wait
 * of theirs took the event there; a payload missing here is an event
 * gone. Theirs alone: erased with their Workspace.
 */
export const keptEventPayloads = sqliteTable(
  "kept_event_payloads",
  {
    id: text().primaryKey(),
    data: text().notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("kept_event_payloads_expires").on(table.expiresAt)]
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
 * it (`#deleteSteps`), which deletes them itself: no reference to `chats`.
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

/**
 * What the person whose workspace this is chose for their Home
 * (@grasp-os/shared/home-preferences): one row, or none before their
 * first save. Only a personal workspace keeps one (`homePreferences` in
 * workspace.ts). `version` counts the saves: each names the one it
 * replaces, compared in the write itself, so a stale window never
 * overwrites a newer choice. The connections are read again against what
 * the person can use whenever the row is read.
 */
export const homePreferences = sqliteTable(
  "home_preferences",
  {
    /** Always 1: the one row. */
    id: integer().primaryKey(),
    /** JSON: the connections Home may read, by ID. */
    enabledConnectionIds: text("enabled_connection_ids").notNull(),
    /** JSON: what to show ("Show me"). */
    focusRules: text("focus_rules").notNull(),
    /** JSON: what to leave out ("Don't show me"). */
    muteRules: text("mute_rules").notNull(),
    signature: text(),
    version: integer().notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    check("home_preferences_one_row", sql`${table.id} = 1`),
    check("home_preferences_version", sql`${table.version} >= 1`),
  ]
);

/**
 * The Home brief of the person whose workspace this is (home-brief.ts):
 * one row, or none before they first ask for one. Only a personal
 * workspace keeps one, for that person alone. `claim` is the run making
 * the next one, taken with `claimed_at` in the same statement that finds
 * no other run's live claim, so two presses never both run; a run that
 * stopped leaves a claim that lapses (`homeBriefClaimMs`). The brief is
 * published only by the run whose claim it still is.
 */
export const homeBriefs = sqliteTable(
  "home_briefs",
  {
    /** Always 1: the one row. */
    id: integer().primaryKey(),
    /** The run making the next brief, while it does. */
    claim: text(),
    claimedAt: integer("claimed_at", { mode: "timestamp_ms" }),
    /** JSON: the last brief made (@grasp-os/shared/home-preferences `HomeBrief`). */
    brief: text(),
    /** The claim of the run that made `brief`. */
    madeBy: text("made_by"),
    /** When a background auto-refresh last claimed a run, for per-user debouncing. */
    autoRefreshedAt: integer("auto_refreshed_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    check("home_briefs_one_row", sql`${table.id} = 1`),
    check(
      "home_briefs_claim",
      sql`(${table.claim} IS NULL) = (${table.claimedAt} IS NULL)`
    ),
    check(
      "home_briefs_made_by",
      sql`(${table.brief} IS NULL) = (${table.madeBy} IS NULL)`
    ),
  ]
);

/** Exact sync generations behind the current brief and cached decisions.
 * A thread's decision can outlive the brief, so its dependencies have their
 * own lifetime. */
export const homeSources = sqliteTable(
  "home_sources",
  {
    source: text().notNull(),
    item: text().notNull(),
    kind: text({ enum: ["decision", "entry", "connection"] }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.source, table.item, table.kind] }),
    index("home_sources_item_idx").on(table.item, table.kind),
  ]
);

/**
 * Per-thread triage cache for this person's Home brief (home-brief.ts):
 * avoids re-sending unchanged mail threads to the small model on repeated
 * "Look again" or background auto-refresh runs. Each row is keyed by the
 * thread's stable brief key (`mail:...`), stores a fingerprint of its latest
 * message, message count, active Home rules, and prompt version, and keeps
 * the model's verdict (`reply` with its rendered entry, or `ignore`). Pruned
 * by age (`homeBriefMailWindowMs`) when briefs publish, and erased with
 * `home_briefs` (`forgetHome`, `erasePerson`).
 */
export const homeBriefThreads = sqliteTable(
  "home_brief_threads",
  {
    threadKey: text("thread_key").primaryKey(),
    fingerprint: text().notNull(),
    verdict: text({ enum: ["reply", "ignore"] }).notNull(),
    entryJson: text("entry_json"),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("home_brief_threads_updated_at").on(table.updatedAt),
    check(
      "home_brief_threads_verdict_entry",
      sql`(${table.verdict} = 'reply' AND ${table.entryJson} IS NOT NULL) OR (${table.verdict} = 'ignore' AND ${table.entryJson} IS NULL)`
    ),
  ]
);

/**
 * What was prepared for the mail cards of this person's Home brief
 * (home-drafts.ts), by the card's key. `state` says which state of the card
 * it is for (`homeCardStateOf`): once the thread or what it needs changed,
 * it no longer counts. `claim` is the run preparing it, which lapses
 * (`homeCardClaimMs`), so no card is prepared twice at once. `failed_at` is
 * when a run last failed to prepare this state by itself, so the next takes
 * the cards behind it first (home-auto-refresh.ts). Kept while the card is
 * in the brief, and erased with it.
 */
export const homeCards = sqliteTable(
  "home_cards",
  {
    cardKey: text("card_key").primaryKey(),
    state: text().notNull(),
    claim: text(),
    claimedAt: integer("claimed_at", { mode: "timestamp_ms" }),
    failedAt: integer("failed_at", { mode: "timestamp_ms" }),
    /** JSON: `KeptPrepared` (home-brief-cache.ts). */
    prepared: text(),
    /**
     * Counts the sends that surely failed: a send's idempotency key names
     * it, so one that may have gone out is never sent again.
     */
    attempt: integer().notNull().default(0),
  },
  (table) => [
    check(
      "home_cards_claim",
      sql`(${table.claim} IS NULL) = (${table.claimedAt} IS NULL)`
    ),
  ]
);

/**
 * What this person's Home spent on models on one of the company's days, in
 * millionths of a US dollar at list prices (home-spend.ts): one row a day,
 * and one for what their own Souls wrote there (`soulsShareOf`), the days
 * before it deleted as the next is written.
 */
export const homeSpend = sqliteTable("home_spend", {
  /** `YYYY-MM-DD`, in the company's time zone; with ` souls` behind it, that day's of their Souls. */
  day: text().primaryKey(),
  microDollars: integer("micro_dollars").notNull(),
});

/** A due time a routine claimed, to ask in chat `chatId`, new for it alone. */
export interface RoutineClaim {
  at: number;
  chatId: ChatId;
  /** How often asking was tried. */
  tries: number;
  /**
   * It asked, and its answer was cut off at `at` by what passes by itself:
   * the chat's turn is to be picked up there, which counts as a try too.
   */
  goesOn?: true;
}

/** Why a routine couldn't ask when it was due, the last of `inARow` times; 0 where it was tried while off. */
export interface RoutineRefusal {
  code: string;
  /** When it was last tried. */
  at: number;
  inARow: number;
}

/** This person's routines (routines.ts): what each asks which of their Souls, and when. */
export const routines = sqliteTable("routines", {
  id: text().primaryKey(),
  teammateId: text("teammate_id").$type<Key["teammateId"]>().notNull(),
  name: text().notNull(),
  task: text().notNull(),
  /** Of `task`, the words its person typed themselves (routines.ts `typedInTask`). */
  typed: text().notNull().default(""),
  days: text().$type<RoutineDays>().notNull(),
  /** Local time in `time_zone`, `08:00`. */
  time: text().notNull(),
  timeZone: text("time_zone").notNull(),
  /** When it asks next; null while it is switched off. */
  nextAt: integer("next_at", { mode: "timestamp_ms" }),
  /** JSON: the due time it has yet to ask for, or to go on with. */
  claim: text({ mode: "json" }).$type<RoutineClaim>(),
  /** JSON: set while the last due time was refused. */
  refused: text({ mode: "json" }).$type<RoutineRefusal>(),
  /** The chat it last asked in. */
  chatId: text("chat_id").$type<ChatId>(),
  /** The one it asked in before that. */
  beforeChatId: text("before_chat_id").$type<ChatId>(),
});
