import type { AgentFace } from "@grasp-os/shared/agents";
import type { AppAddressKind } from "@grasp-os/shared/app-addresses";
import { appWebhookEvents } from "@grasp-os/shared/app-webhooks";
import type { AppWebhookEvent } from "@grasp-os/shared/app-webhooks";
import type { AgentProposer } from "@grasp-os/shared/apps";
import { auditRejectReasons } from "@grasp-os/shared/audit";
import type { AuditActor } from "@grasp-os/shared/audit";
import type { ChatFileType } from "@grasp-os/shared/chat";
import { soulSchemaUrl } from "@grasp-os/shared/definition-formats";
import { modelRoles } from "@grasp-os/shared/deployment-config";
import type {
  DirectoryDeletedFailure,
  DirectoryProvider,
  DirectoryReadFailure,
} from "@grasp-os/shared/directory";
import {
  directoryGroupHelds,
  directoryGroupKinds,
  directoryGroupMembersFrom,
} from "@grasp-os/shared/directory";
import type { ChatId, WorkspaceId } from "@grasp-os/shared/ids";
import type { Json } from "@grasp-os/shared/json";
import { eventsStopReasons } from "@grasp-os/shared/notifications";
import type {
  OpportunityBaseline,
  OpportunityDismissal,
} from "@grasp-os/shared/opportunities";
import type { PackageTypesLock } from "@grasp-os/shared/packages";
import type {
  BlueprintWorkflow,
  DeclaredPermission,
} from "@grasp-os/shared/permissions";
import { arrivalRefusals } from "@grasp-os/shared/workflow-triggers";
/**
 * Core D1 database: identity (Better Auth), permissions and the App registry.
 *
 * The identity tables are the ones Better Auth and its organization and SSO
 * plugins expect (`src/auth/auth.ts` maps them by these export names), with
 * plural table names and snake_case columns. Better Auth fills ids and
 * timestamps itself.
 */
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

const timestamp = (name: string) => integer(name, { mode: "timestamp_ms" });

// A chat is unique only within its workspace (each person's own Workspace
// object names its chats, and a page may name a new one), so every table
// that names a chat names it by its `ChatRef`: both columns, in every key
// and index that holds the chat, workspace first (chat-ref.test.ts).

/** The chat a row is of: its workspace and its ID there. */
const chatColumns = () => ({
  workspaceId: text("workspace_id").$type<WorkspaceId>().notNull(),
  chatId: text("chat_id").$type<ChatId>().notNull(),
});

/** As `chatColumns`, for a row that may be of no chat: both or neither. */
const optionalChatColumns = () => ({
  workspaceId: text("workspace_id").$type<WorkspaceId>(),
  chatId: text("chat_id").$type<ChatId>(),
});

/** Holds `optionalChatColumns` to both or neither. */
const wholeChat = (table: string) =>
  check(`${table}_whole_chat`, sql`(workspace_id IS NULL) = (chat_id IS NULL)`);

/** A person. Found by their IdP account, never by email alone. */
export const users = sqliteTable(
  "users",
  {
    id: text().primaryKey(),
    name: text().notNull(),
    email: text().notNull().unique(),
    emailVerified: integer("email_verified", { mode: "boolean" }).notNull(),
    image: text(),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
    /**
     * Better Auth's admin plugin's own role for every user, which it stamps
     * `user` as it makes one. Grasp reads none: a person's role is their
     * membership's (`members.role`).
     */
    role: text(),
    /**
     * Whether they are banned (Better Auth's admin plugin): no session is
     * made for them, and they may not act or be read as
     * (membership-sql.ts `mayAct`). Written by core alone, with the end
     * of their sessions and its record (auth/bans.ts).
     */
    banned: integer({ mode: "boolean" }).notNull().default(false),
    /**
     * Why, while they are banned: `removed`, by an admin, for good; or
     * `directory`, by the directory's daily read, which alone lifts it
     * (auth/bans.ts `BanReason`).
     */
    banReason: text("ban_reason"),
    /** When the admin plugin lifts the ban by itself: never here (null). */
    banExpires: timestamp("ban_expires"),
    /**
     * When they were banned (auth/bans.ts), core's own beside the admin
     * plugin's; null while they aren't.
     */
    bannedAt: timestamp("banned_at"),
    /**
     * When connect completed disconnecting the personal connections of
     * someone removed, core's own; until then the clock retries it
     * (members.ts `retryDisconnects`).
     */
    disconnectedAt: timestamp("disconnected_at"),
    /**
     * What stands behind their Chat's start, as they chose it in Settings ›
     * Appearance (own-backdrop.ts), as its one word
     * (@grasp-os/shared/backdrop); null until they choose.
     */
    backdrop: text(),
  },
  // The removed people, newest first (person-erasure.ts), and those whose
  // disconnect the clock retries (members.ts), without reading everyone.
  (table) => [
    index("users_ban_idx").on(table.banReason, table.bannedAt),
    // Who has an address, whatever its case: asked of every teammate's
    // reply and each contact erased (teammate-input.ts, teammate-access.ts).
    index("users_lower_email_idx").on(sql`lower(email)`),
  ]
);

/** A signed-in browser. The cookie holds the token; revoking deletes the row. */
export const sessions = sqliteTable(
  "sessions",
  {
    id: text().primaryKey(),
    token: text().notNull().unique(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    activeOrganizationId: text("active_organization_id"),
    activeTeamId: text("active_team_id"),
    /** A Grasp staff session: time-bound, and not a member of the organization. */
    staff: integer({ mode: "boolean" }).notNull().default(false),
    /**
     * A session for someone's own interview alone, made while the gate is
     * closed (onboarding/gate.ts, GRA-1790): it opens their interview and
     * nothing else of Grasp, and the gate's opening ends it.
     */
    interview: integer({ mode: "boolean" }).notNull().default(false),
    /**
     * A guest's session (roles.ts `guestRole`), made by a code mailed to
     * them (auth/guest-codes.ts): it tells their browser they are one.
     * What they reach is decided by their membership, never by this.
     */
    guest: integer({ mode: "boolean" }).notNull().default(false),
    /** Better Auth's admin plugin's impersonation, which Grasp never starts: always null. */
    impersonatedBy: text("impersonated_by"),
  },
  (table) => [index("sessions_user_id_idx").on(table.userId)]
);

/**
 * A person's identity at an IdP: the provider and its stable subject. Sign-in
 * tokens are never stored here (see `src/auth/auth.ts`); the columns exist
 * because Better Auth's model has them.
 */
export const accounts = sqliteTable(
  "accounts",
  {
    id: text().primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at"),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
    scope: text(),
    password: text(),
    /**
     * The Entra object id (`oid`) from the ID token of the latest sign-in,
     * so staff sessions can be checked against the current staff list.
     */
    oid: text(),
    /**
     * The address the ID token of the latest sign-in gave and marked
     * verified (`email_verified`, Google's): what an item's reader list
     * may name this account by (source-readers.ts). Null for Entra, whose
     * `email` claim is not verified.
     */
    verifiedEmail: text("verified_email"),
    /**
     * When the latest sign-in confirmed `verified_email`: the address
     * counts only within a day of it (source-readers.ts,
     * `readerProofMaxAgeMs`), as every proof of an address does.
     */
    verifiedEmailAt: timestamp("verified_email_at"),
    /**
     * The tenant the ID token of the latest sign-in was checked against
     * (Entra's `tid`, Google's `hd`): this account counts as a reader in a
     * copied list only while the sign-in config names that tenant
     * (source-readers.ts).
     */
    verifiedTenant: text("verified_tenant"),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (table) => [
    index("accounts_user_id_idx").on(table.userId),
    // Who writes in Teams, by the object id its messages carry
    // (channels/who.ts).
    index("accounts_oid_idx").on(table.oid),
    // The directory's people by the object id a sign-in of a provider
    // kept, compared lower case as the daily read keeps it
    // (directory-ties.ts), with no other comparison of the id changed.
    index("accounts_provider_oid_lower_idx").on(
      table.providerId,
      sql`lower(${table.oid})`
    ),
    // Google's directory people by the sign-in's own ID (its `sub`), as
    // directory-ties.ts compares it: through `lower()`, like Entra's.
    index("accounts_provider_account_lower_idx").on(
      table.providerId,
      sql`lower(${table.accountId})`
    ),
    uniqueIndex("accounts_provider_account_idx").on(
      table.providerId,
      table.accountId
    ),
  ]
);

/** Short-lived values, such as the state of a sign-in in progress. */
export const verifications = sqliteTable(
  "verifications",
  {
    id: text().primaryKey(),
    identifier: text().notNull(),
    value: text().notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (table) => [index("verifications_identifier_idx").on(table.identifier)]
);

/** The deployment's one organization. */
export const organizations = sqliteTable("organizations", {
  id: text().primaryKey(),
  name: text().notNull(),
  slug: text().notNull().unique(),
  logo: text(),
  metadata: text(),
  createdAt: timestamp("created_at").notNull(),
  /** The IANA time zone an admin set (organization.ts); `UTC` until then. */
  timeZone: text("time_zone"),
});

/**
 * The organization's settings an admin keeps beside its name and time zone
 * (org-settings.ts): one row per kind (`billing`, `member_teammates`,
 * `staff_access`), its value as JSON, checked again as it is read. None
 * until an admin saves one.
 */
export const orgSettings = sqliteTable("org_settings", {
  kind: text().primaryKey(),
  value: text().notNull(),
  updatedAt: timestamp("updated_at").notNull(),
});

/** A person's place in the organization, with their role. */
export const members = sqliteTable(
  "members",
  {
    id: text().primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text().notNull(),
    createdAt: timestamp("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("members_organization_user_idx").on(
      table.organizationId,
      table.userId
    ),
    index("members_user_id_idx").on(table.userId),
  ]
);

/**
 * People an admin erased (GRA-903): someone removed, whose email, sign-ins
 * and personal content went, their name and ID kept on the company's
 * records (`users` keeps both, and nothing else). `name` is the name the
 * admin confirmed, frozen. `emailHash` is a keyed hash of the email they
 * had (erased-people.ts), never the email: what keeps them out when they
 * sign in or are invited again under it, until an admin releases it.
 * Each area of the erasure is a row of `personErasureAreas`; it is done
 * once every one of them is (`completedAt`).
 */
export const personErasures = sqliteTable("person_erasures", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id),
  name: text().notNull(),
  /** Null once an admin released the address (`releaseAddress`). */
  emailHash: text("email_hash").unique(),
  /** The version of the key `emailHash` was made with (erased-people.ts). */
  emailKeyVersion: integer("email_key_version").notNull(),
  requestedBy: text("requested_by").notNull(),
  requestedAt: timestamp("requested_at").notNull(),
  completedAt: timestamp("completed_at"),
});

/**
 * The sign-in identities of people an admin erased (GRA-903), each a keyed
 * hash of the subject an IdP or the directory named them by
 * (erased-people.ts), never the subject: what keeps them from coming back
 * through Teams, the directory or a sign-in once their accounts are gone.
 */
export const erasedSubjects = sqliteTable("erased_subjects", {
  subjectHash: text("subject_hash").primaryKey(),
  /** The version of the key `subjectHash` was made with (erased-people.ts). */
  keyVersion: integer("key_version").notNull(),
  userId: text("user_id")
    .notNull()
    .references(() => personErasures.userId),
});

/**
 * Where one area of a person's erasure stands: `pending` until its step
 * erased everything of theirs in it, retried by the clock until then
 * (person-erasure.ts), then `complete`.
 */
export const personErasureAreas = sqliteTable(
  "person_erasure_areas",
  {
    userId: text("user_id")
      .notNull()
      .references(() => personErasures.userId),
    area: text().notNull(),
    state: text({ enum: ["pending", "complete", "skipped"] }).notNull(),
    attempts: integer().notNull().default(0),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.area] })]
);

/**
 * A person's account on a chat platform that carries no Entra object id
 * (Slack), linked to them (`channels/accounts.ts`):
 * one person per platform account, by the platform's own verified sender
 * id. Its id names it to the person and in the audit log, which never
 * holds the platform id itself.
 */
export const channelAccounts = sqliteTable(
  "channel_accounts",
  {
    id: text().primaryKey(),
    platform: text().notNull(),
    platformUserId: text("platform_user_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** What the platform called them when they linked it; never who they are. */
    name: text(),
    linkedAt: timestamp("linked_at").notNull(),
    /** How it was linked: a sign-in link the chat sent, so far the only way. */
    linkedHow: text("linked_how", { enum: ["sign_in_link"] }).notNull(),
  },
  (table) => [
    uniqueIndex("channel_accounts_platform_user_idx").on(
      table.platform,
      table.platformUserId
    ),
    index("channel_accounts_user_id_idx").on(table.userId),
  ]
);

/**
 * One-use links a chat sent someone it doesn't know, each bound to the
 * platform account it was sent to (`channels/accounts.ts`). Only the
 * secret's hash is kept. Used or not, a link is gone soon after it
 * expires.
 */
export const channelLinks = sqliteTable(
  "channel_links",
  {
    secretHash: text("secret_hash").primaryKey(),
    platform: text().notNull(),
    platformUserId: text("platform_user_id").notNull(),
    /** Whose account it is, as the platform names it: shown before linking. */
    name: text().notNull(),
    /**
     * A keyed hash of the address the platform confirmed for the account
     * (channels/accounts.ts), never the address: only the person signed in
     * with it opens and takes the link.
     */
    emailHash: text("email_hash").notNull(),
    createdAt: timestamp("created_at").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    /** Set once, by the sign-in it linked, with whose. */
    usedAt: timestamp("used_at"),
    usedBy: text("used_by"),
    /** Set when the chat sent the same account a newer link. */
    replacedAt: timestamp("replaced_at"),
  },
  (table) => [
    index("channel_links_platform_user_idx").on(
      table.platform,
      table.platformUserId
    ),
    index("channel_links_expires_at_idx").on(table.expiresAt),
  ]
);

/**
 * Each person's conversation with the platform's assistant in a chat app
 * thread (channel-conversation.ts): the object that holds it, by its chat
 * ID under `channel:<person>`, found by who wrote and where. A direct
 * message is one thread, and so is each group chat or channel thread; two
 * people in one thread each have their own, as nothing is keyed by the
 * thread alone. Kept until the person forgets their chat app
 * conversations or is erased; the next message after that starts anew.
 */
export const channelThreads = sqliteTable(
  "channel_threads",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    platform: text().notNull(),
    /** The Chat SDK's thread ID: where the platform takes the answers. */
    threadId: text("thread_id").notNull(),
    /** Its object's chat ID, under `channel:<user_id>`. */
    chatId: text("chat_id").$type<ChatId>().notNull(),
    /** Whether the platform named it the person's direct message with the bot. */
    direct: integer({ mode: "boolean" }).notNull(),
    createdAt: timestamp("created_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.platform, table.threadId] }),
    uniqueIndex("channel_threads_chat_idx").on(table.userId, table.chatId),
  ]
);

/**
 * The chat conversations people write to the agent in, each the person's
 * own private chat with the client's bot on its platform (`channels/door.ts`),
 * so a later message, or the agent's answer, finds it again. `threadId` is
 * the Chat SDK's thread id, which names the conversation and where the
 * platform takes its replies.
 */
export const channelConversations = sqliteTable(
  "channel_conversations",
  {
    platform: text().notNull(),
    threadId: text("thread_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").notNull(),
    lastMessageAt: timestamp("last_message_at").notNull(),
    /**
     * The language the person's app was set to when they last wrote
     * (`en`, `nl`, `de`, `fr`, `es`), which Stephen tells them in when
     * he writes first (channels/reach.ts); null before it was kept.
     */
    locale: text(),
  },
  (table) => [
    primaryKey({ columns: [table.platform, table.threadId] }),
    index("channel_conversations_user_id_idx").on(table.userId),
  ]
);
/**
 * A workflow Stephen offered to start, on a card in a person's chat app:
 * the workflow and the input the card shows, and, once the
 * person pressed Start, where they pressed it and the start it made, so
 * the run's end is told there once (`toldAt`). Good for a day unpressed
 * (`expiresAt`). Kept by channels/workflow-offers.ts.
 */
export const chatWorkflowOffers = sqliteTable(
  "chat_workflow_offers",
  {
    id: text().primaryKey(),
    /** The person it is offered to, whom the start acts for. */
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The chat whose turn offered it. */
    ...chatColumns(),
    workflowId: text("workflow_id").notNull(),
    /** Its name when offered, as the card shows it. */
    workflowName: text("workflow_name").notNull(),
    /**
     * Its input, as the live version's contract took it as it was
     * offered: canonical JSON, checked again by the start.
     */
    input: text().notNull(),
    createdAt: timestamp("created_at").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    /** When its card was posted: each is posted once. */
    postedAt: timestamp("posted_at"),
    /** Where the person pressed Start, by the Chat SDK's names. */
    platform: text(),
    threadId: text("thread_id"),
    locale: text(),
    pressedAt: timestamp("pressed_at"),
    /** The start's receipt and its run, once it started. */
    startId: text("start_id"),
    runId: text("run_id"),
    /** When the run's end was told where it was pressed. */
    toldAt: timestamp("told_at"),
  },
  (table) => [
    index("chat_workflow_offers_chat_ref_idx").on(
      table.workspaceId,
      table.chatId
    ),
    index("chat_workflow_offers_run_idx").on(table.runId),
    index("chat_workflow_offers_user_idx").on(table.userId),
  ]
);

/**
 * How Stephen fared in the chat apps, counted by the hour
 * (src/channels/signals.ts): requests refused at the door, turns by how
 * they ended, answer times by bucket, sends that failed. Counts only,
 * never who or what; kept a week, for Grasp's admin to watch.
 */
export const channelSignals = sqliteTable(
  "channel_signals",
  {
    /** The hour it counts, as its first millisecond. */
    hour: timestamp("hour").notNull(),
    platform: text().notNull(),
    /** Such as `refused`, `answered` or `answered_within_8000`. */
    signal: text().notNull(),
    count: integer().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.hour, table.platform, table.signal] }),
  ]
);

/**
 * Who is in a chat that others share, a group chat or channel on a chat
 * platform, as its agent reads for it (chat-audiences.ts): kept by the
 * Workspace object that holds the chat, before each turn, from the
 * platform's roster then. The agent reads only what every member may
 * read, and nothing at all with `outsiders` in it: anyone Grasp can't name
 * as one of the organization's active members (a guest, another company,
 * someone the roster couldn't say).
 */
export const chatAudiences = sqliteTable(
  "chat_audiences",
  {
    /** The Workspace object that holds the chat. */
    workspaceId: text("workspace_id").$type<WorkspaceId>().notNull(),
    chatId: text("chat_id").$type<ChatId>().notNull(),
    /** The members Grasp knows, by user id. */
    members: text({ mode: "json" }).$type<string[]>().notNull(),
    outsiders: integer({ mode: "boolean" }).notNull(),
    updatedAt: timestamp("updated_at").notNull(),
  },
  // Keyed by the chat's ref (chat-ref.ts).
  (table) => [primaryKey({ columns: [table.workspaceId, table.chatId] })]
);

/**
 * Part of the organization plugin's model. Invitations aren't offered: people
 * join by signing in with the deployment's IdP.
 */
export const invitations = sqliteTable(
  "invitations",
  {
    id: text().primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    email: text().notNull(),
    role: text(),
    teamId: text("team_id"),
    status: text().notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").notNull(),
    inviterId: text("inviter_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (table) => [
    index("invitations_organization_id_idx").on(table.organizationId),
    index("invitations_email_idx").on(table.email),
  ]
);

export const teams = sqliteTable(
  "teams",
  {
    id: text().primaryKey(),
    name: text().notNull(),
    memberCount: integer("member_count").notNull().default(0),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at"),
  },
  (table) => [index("teams_organization_id_idx").on(table.organizationId)]
);

export const teamMembers = sqliteTable(
  "team_members",
  {
    id: text().primaryKey(),
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    membershipKey: text("membership_key").unique(),
    createdAt: timestamp("created_at"),
  },
  (table) => [
    index("team_members_team_id_idx").on(table.teamId),
    index("team_members_user_id_idx").on(table.userId),
  ]
);

/**
 * The confirmed staff list whose teams were last made in Settings ›
 * Members (GRA-2055), by the onboarding store's version of them: one row
 * for the company. Each sync claims its version here, only when it is
 * newer, in the same batch as its writes, and each write holds only while
 * the row names that version (staff-list-teams.ts `syncTeams`): an older
 * confirm never makes a team after a newer one.
 */
export const staffListSynced = sqliteTable("staff_list_synced", {
  organizationId: text("organization_id").primaryKey(),
  version: integer().notNull(),
});

/**
 * The ids of every team deleted (GRA-2055), kept for good: written by the
 * trigger `teams_delete_retires` (migration 0278, staff_list_teams) in the
 * statement that deletes the row, so no code deletes a team without it. The
 * staff list makes a members' team only under an id not here, checked in
 * the statement that makes it (staff-list-teams.ts `syncTeams`), so a
 * deleted team's id never comes back with what was shared with it, whatever
 * the onboarding's store holds.
 */
export const retiredTeamIds = sqliteTable("retired_team_ids", {
  id: text().primaryKey(),
});

/**
 * Everyone the organization's directory listed at its last daily read
 * that was applied whole (GRA-2056, directory-people.ts): the provider's
 * ID of each, in the tenant read, with what later reads act on, and the
 * member they are tied to. Written by that read alone, which replaces
 * every row of its provider in one batch, and by the tie at sign-in
 * (`userId` alone). No name, address, title or manager: nothing reads
 * them here. A person's erasure deletes their rows.
 */
export const directoryPeople = sqliteTable(
  "directory_people",
  {
    /** The directory read (`microsoft-directory`). */
    provider: text().notNull(),
    /** The provider's tenant the read came from (Entra's tenant ID). */
    tenant: text().notNull(),
    /** The provider's ID of the person (Entra's object ID), lower case. */
    accountId: text("account_id").notNull(),
    /** Their department, as connect cleaned it; empty for none. */
    department: text().notNull(),
    /** Whether their account is turned on; nothing acts on it yet. */
    enabled: integer({ mode: "boolean" }).notNull(),
    /**
     * Whether their account is turned off because it was deleted (Entra
     * keeps a deleted account 30 days), as the read found it.
     */
    deleted: integer({ mode: "boolean" }).notNull().default(false),
    /**
     * The member whose sign-in account names the same ID in the same
     * tenant, while they are a member (`tieDirectoryPeople`); null for
     * nobody.
     */
    userId: text("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
  },
  (table) => [
    primaryKey({ columns: [table.provider, table.tenant, table.accountId] }),
    index("directory_people_user_id_idx").on(table.userId),
  ]
);

/**
 * Which members' team each department of the directory fills (GRA-2056,
 * directory-teams.ts): by the team's id, linked by name once, when the
 * read first met the department and exactly one team had its name
 * (`teamNameKey`); held by id after, so a rename of either never breaks
 * it. Goes with the team. Names a department and a team, no person.
 */
export const directoryDepartments = sqliteTable(
  "directory_departments",
  {
    provider: text().notNull(),
    /** The department as the read keeps it (`directory_people.department`). */
    department: text().notNull(),
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.provider, table.department] }),
    index("directory_departments_team_id_idx").on(table.teamId),
  ]
);

/**
 * The team memberships the directory's daily read made (GRA-2056,
 * directory-teams.ts), by the membership's own key: the only ones it ever
 * takes away. Goes with the membership however it goes (by hand, with
 * the team, a removal or an erasure). Better Auth's `team_members` takes
 * no field of ours, so this is the mark beside it.
 */
export const directoryMemberships = sqliteTable("directory_memberships", {
  membershipKey: text("membership_key")
    .primaryKey()
    .references(() => teamMembers.membershipKey, { onDelete: "cascade" }),
});

/**
 * A member an admin put in a team, or took out of it, by hand (GRA-2056):
 * the directory's read never changes that pair until an admin lets it
 * (`releaseTeamPin`, members.ts). Written in Better Auth's before hooks
 * of the two routes that change a membership by hand (auth.ts).
 */
export const teamPins = sqliteTable(
  "team_pins",
  {
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /**
     * Kept in the team (true) or out of it (false): the read never takes
     * them out of it, or never puts them in it (directory-teams.ts).
     */
    kept: integer({ mode: "boolean" }).notNull(),
    pinnedAt: timestamp("pinned_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.teamId] }),
    index("team_pins_team_id_idx").on(table.teamId),
  ]
);

/**
 * The directory's groups an admin mapped to a members' team (GRA-2056,
 * directory-groups.ts): the daily read places each group's members in its
 * team. One team per group, by the group's Entra object ID, so a rename
 * changes only the name kept here. Goes with the team. Holds no person:
 * who mapped it is in the audit log.
 */
export const directoryGroupTeams = sqliteTable(
  "directory_group_teams",
  {
    /** The directory read (`microsoft-directory`). */
    provider: text().notNull(),
    /** The group's Entra object ID, lower case. */
    groupId: text("group_id").notNull(),
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    /** The group's name, kind and who decides its members, as Microsoft last answered. */
    name: text().notNull(),
    kind: text({ enum: directoryGroupKinds }).notNull(),
    membersFrom: text("members_from", {
      enum: directoryGroupMembersFrom,
    }).notNull(),
    mappedAt: timestamp("mapped_at").notNull(),
    /**
     * When the daily read last read the group whole: until it has, since
     * the group was mapped to this team, the mapping places nobody.
     */
    readAt: timestamp("read_at"),
    /**
     * Why the last read left the group as it was, null when it didn't:
     * `gone` (Microsoft has no such group), `refused` (Microsoft refused
     * to read it), `not_mappable` (it can't be a team's now) or `empty`.
     */
    held: text({ enum: directoryGroupHelds }),
  },
  (table) => [
    primaryKey({ columns: [table.provider, table.groupId] }),
    index("directory_group_teams_team_id_idx").on(table.teamId),
  ]
);

/**
 * The members of each group mapped to a team (GRA-2056,
 * directory-group-reads.ts) or named by a copied reader list (GRA-2146,
 * directory-reader-groups.ts), nested groups' included, as the last read
 * that read the group whole listed them: one row per group and person the
 * read keeps (`directory_people`), by the provider's ID. Goes with the
 * person's row, so with them leaving the directory or being erased; and
 * once the group is neither mapped nor named (`unneededGroupRows`).
 */
export const directoryGroupMembers = sqliteTable(
  "directory_group_members",
  {
    provider: text().notNull(),
    tenant: text().notNull(),
    groupId: text("group_id").notNull(),
    accountId: text("account_id").notNull(),
    /**
     * When the read that last listed them in the group started: a proof
     * of the group for a reader list counts a day from it
     * (source-readers.ts `provedGroupsOf`). 0 proves nothing.
     */
    readAt: timestamp("read_at")
      .notNull()
      .default(sql`0`),
  },
  (table) => [
    primaryKey({
      columns: [table.provider, table.groupId, table.tenant, table.accountId],
    }),
    index("directory_group_members_person_idx").on(
      table.provider,
      table.tenant,
      table.accountId
    ),
    foreignKey({
      columns: [table.provider, table.tenant, table.accountId],
      foreignColumns: [
        directoryPeople.provider,
        directoryPeople.tenant,
        directoryPeople.accountId,
      ],
    }).onDelete("cascade"),
  ]
);

/**
 * Where each provider's daily read of the directory stands (GRA-2056,
 * directory-people.ts), for the admin: the read last applied, what it
 * counted, and the last failure since. `run` and `startedAt` are the
 * claim of the newest read, taken in the batch that applies it, which
 * holds only while no later-started read claimed it: an older read never
 * lands after a newer one.
 */
export const directoryReads = sqliteTable("directory_reads", {
  provider: text().$type<DirectoryProvider>().primaryKey(),
  /** The directory connection last read or tried. */
  connectionId: text("connection_id").notNull(),
  tenant: text().notNull(),
  run: text(),
  startedAt: timestamp("started_at"),
  /** When the last read was applied; null before one was. */
  readAt: timestamp("read_at"),
  /** How many people that read listed, and how many of them were turned off. */
  people: integer(),
  disabled: integer(),
  /** The last read's failure since `readAt`, as a directory error code. */
  failure: text().$type<DirectoryReadFailure>(),
  failedAt: timestamp("failed_at"),
  /**
   * Why the last applied read went on without the deleted accounts, as a
   * directory error code (`directory.deleted_refused` or
   * `directory.deleted_unsupported`): nobody was suspended for having
   * left. Null when it read them.
   */
  deletedFailure: text("deleted_failure").$type<DirectoryDeletedFailure>(),
});

/**
 * Part of the SSO plugin's model, and stays empty: sign-in providers come
 * only from deployment config, and registering one in-product is refused.
 */
export const ssoProviders = sqliteTable("sso_providers", {
  id: text().primaryKey(),
  issuer: text().notNull(),
  oidcConfig: text("oidc_config"),
  samlConfig: text("saml_config"),
  userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
  providerId: text("provider_id").notNull().unique(),
  organizationId: text("organization_id"),
  domain: text().notNull(),
});

/**
 * Audit events of changes to this database that haven't reached the audit
 * log yet. Each is written in the same batch as its change, so a change is
 * never kept without its event; `src/audit-outbox.ts` appends them to the
 * log and removes them. `event` is the event as JSON.
 */
export const auditOutbox = sqliteTable("audit_outbox", {
  id: text().primaryKey(),
  event: text().notNull(),
  createdAt: timestamp("created_at").notNull(),
});

/**
 * Outbox rows a drain moved out because the audit log can't take them:
 * `refused` (not an event to the release that drained it, or over the size
 * cap) or `conflict` (the log holds its ID with other content, a bug or a
 * forgery). Kept as they were, for someone to look at; the chain records
 * each with an `audit.gap` naming its ID and reason (src/audit-outbox.ts in
 * core). A store retrying its handover checks the ID and bytes here
 * so a row already set aside stays out of the outbox.
 */
export const auditOutboxRejected = sqliteTable(
  "audit_outbox_rejected",
  {
    // Its own key, so a second row with the same event ID is kept too.
    seq: integer().primaryKey(),
    id: text().notNull(),
    event: text().notNull(),
    reason: text({ enum: auditRejectReasons }).notNull(),
    /**
     * When the row was stored in the outbox; for one another store handed
     * over (an App's store's, file-host.ts), when that store kept it.
     */
    createdAt: timestamp("created_at").notNull(),
    rejectedAt: timestamp("rejected_at").notNull(),
  },
  (table) => [index("audit_outbox_rejected_id").on(table.id)]
);

/**
 * What each App, agent, independent workflow and trigger may use: one row
 * per permission, never deleted, so who asked, who granted and who revoked
 * stays readable. Only its status and the grant
 * and revoke columns ever change.
 *
 * The object is stored by type: a connection is `object_id`, with
 * `resource` naming one resource in it or null for all of it; a workflow
 * is its workflow resource's ID in `object_id`; an App is its ID in
 * `object_id`: an agent's, to call its functions, with `resource` null; a
 * workflow's, to call one of them, with that function's stable ID in
 * `resource`. `actions` is a JSON array of action names.
 */
export const permissions = sqliteTable(
  "permissions",
  {
    id: text().primaryKey(),
    subjectType: text("subject_type", {
      enum: ["app", "agent", "workflow", "trigger", "teammate"],
    }).notNull(),
    subjectId: text("subject_id").notNull(),
    objectType: text("object_type", {
      enum: ["connection", "workflow", "app", "platform"],
    }).notNull(),
    objectId: text("object_id").notNull(),
    resource: text(),
    actions: text().notNull(),
    binding: text().notNull(),
    status: text({ enum: ["requested", "active", "revoked"] }).notNull(),
    requestedBy: text("requested_by").notNull(),
    requestedAt: timestamp("requested_at").notNull(),
    grantedBy: text("granted_by"),
    grantedAt: timestamp("granted_at"),
    revokedBy: text("revoked_by"),
    revokedAt: timestamp("revoked_at"),
    /**
     * The chat's agent that asked for it, for `requested_by` (JSON,
     * `AgentProposer`); null when the person asked themselves. A row the
     * previous release writes gets none.
     */
    requestedVia: text("requested_via", {
      mode: "json",
    }).$type<AgentProposer>(),
    /**
     * The one chat an agent's permission holds in (chat-connections.ts),
     * its `requested_by`'s. Null for a permission that holds wherever its
     * subject works.
     */
    ...optionalChatColumns(),
    /** Why the chat's agent asked for it, in its words; null otherwise. */
    reason: text(),
    /**
     * A chat's request for its person's own personal connection: only
     * they see and decide it, never an admin. A connection's owner never
     * changes, so this is read from connect once, as it is asked for.
     */
    personal: integer({ mode: "boolean" }).notNull().default(false),
    /**
     * The teams an App's `brain` permission reaches, by ID: a JSON array
     * as text (`PermissionObject`'s `teams`), read with `storedTeamsOf`
     * (brain-grant-teams.ts) so a malformed row breaks no one else's read;
     * null for every other permission, and for a `brain` one that reaches
     * the company alone. Set as it is asked for, never changed after.
     */
    teams: text(),
  },
  (table) => [
    index("permissions_subject_idx").on(
      table.subjectType,
      table.subjectId,
      table.status
    ),
    // Revocations of a subject's permissions since a moment: what ends a
    // chat's code runs (`revokedSince` in agent-scope.ts).
    index("permissions_revoked_idx").on(
      table.subjectType,
      table.subjectId,
      table.status,
      table.revokedAt
    ),
    // The permissions on one object, found from it: by object, not
    // subject.
    index("permissions_object_idx").on(table.objectType, table.objectId),
    // The permissions in one status, in the order they were asked for: the
    // requests waiting on a decision (the Inbox) and the active grants
    // (`listPermissions`), without reading every permission ever asked
    // for, or sorting them.
    index("permissions_status_idx").on(
      table.status,
      table.requestedAt,
      table.id
    ),
    // Grants to read the Brain that name teams, including revoked ones.
    index("permissions_team_grant_idx")
      .on(table.objectType)
      .where(sql`teams IS NOT NULL AND granted_at IS NOT NULL`),
    // A binding name is one stub in the subject's env, so it is unique
    // among the permissions that aren't revoked: those that hold anywhere,
    // and within each chat, those that hold in it alone.
    uniqueIndex("permissions_live_binding_idx")
      .on(table.subjectType, table.subjectId, table.binding)
      .where(sql`status <> 'revoked' AND chat_id IS NULL`),
    uniqueIndex("permissions_live_chat_ref_binding_idx")
      .on(
        table.workspaceId,
        table.chatId,
        table.subjectType,
        table.subjectId,
        table.binding
      )
      .where(sql`status <> 'revoked' AND chat_id IS NOT NULL`),
    wholeChat("permissions"),
  ]
);

/**
 * The App registry. Each App's code is a series of versions
 * (`app_versions`); `current_version` is the live one, the one that runs,
 * and only ever names a version the App has.
 */
export const apps = sqliteTable(
  "apps",
  {
    id: text().primaryKey(),
    name: text().notNull(),
    description: text().notNull(),
    /** The user who created it, whom its triggered runs act for. */
    ownerId: text("owner_id").notNull(),
    /**
     * Who answers for it (apps.ts `updateApp`), when a builder named someone
     * other than its owner; null for its owner. Grants nothing.
     */
    responsibleId: text("responsible_id"),
    /**
     * Whom it is made for, a person or a team, when a builder said; both
     * null otherwise. Grants nothing.
     */
    audienceType: text("audience_type", { enum: ["person", "team"] }),
    audienceId: text("audience_id"),
    /**
     * The business process it serves (@grasp-os/shared/business-processes),
     * when a builder said; null otherwise. Grants nothing.
     */
    process: text(),
    blueprint: text(),
    /**
     * The live version; null until its first publish, while the App is
     * open to its builders alone (app-access.ts).
     */
    currentVersion: integer("current_version"),
    /**
     * When it was archived (app-status.ts), and who archived it; null
     * while it isn't. An archived App is open to nobody and runs nothing.
     */
    archivedAt: timestamp("archived_at"),
    archivedBy: text("archived_by", { mode: "json" }).$type<{
      userId: string;
      staff: boolean;
    }>(),
    createdAt: timestamp("created_at").notNull(),
    /**
     * The last part of its own address under the workspace's (app-own-links.ts),
     * one App's at most; null while its builders gave it none. It opens the
     * App only while it is live.
     */
    link: text(),
    /**
     * When it was removed (app-removal.ts), and by whom: a removed App is a
     * tombstone, kept so what names it stays history, and answers nothing.
     * Null while it is an App.
     */
    removedAt: timestamp("removed_at"),
    removedBy: text("removed_by"),
    /**
     * Moves on whenever what its draft is over may have changed: its live
     * version, archiving, unarchiving and removal (a trigger, migration
     * 0304), so its draft's object follows at its next call
     * (draft-store.ts, the fence), whichever release made the change.
     */
    draftGeneration: integer("draft_generation").notNull().default(0),
    /**
     * Who made its live version live, and from which draft revision, as
     * its draft's object follows it (draft-store.ts, the fence): set in
     * the batch that makes a version live, after the trigger that clears
     * both whenever `current_version` changes, so a release that sets
     * neither leaves them null.
     */
    draftFromRevision: integer("draft_from_revision"),
    draftMadeLiveBy: text("draft_made_live_by", { mode: "json" }).$type<{
      personId: string;
      actor: AuditActor;
    }>(),
    /**
     * When its draft's object was erased after its removal
     * (draft-erasures.ts); null while that is owed, or for an App not
     * removed.
     */
    draftErasedAt: timestamp("draft_erased_at"),
    /** When the clock last tried and failed to erase it: the others go first. */
    draftEraseTriedAt: timestamp("draft_erase_tried_at"),
    /**
     * When it was first shared with a guest (app-members.ts `addMember`),
     * in the share's own batch; never cleared. What a guest wrote stays in
     * its store after the share ends, so it counts for good as data from
     * outside the company (app-provenance.ts `guestsIn`).
     */
    guestSharedAt: timestamp("guest_shared_at"),
  },
  (table) => [
    uniqueIndex("apps_link").on(table.link),
    // The newest live Apps, whose bindings wait on an admin's approval in
    // the Inbox (binding-requests.ts): read in order a page at a time,
    // removed and unpublished ones never.
    index("apps_live_idx")
      .on(table.createdAt, table.id)
      .where(sql`removed_at IS NULL AND current_version IS NOT NULL`),
  ]
);

/**
 * The integrations a builder added to an App by hand (app-integrations.ts):
 * catalog entries by source and ID, for what it needs besides those it
 * holds permissions on. One row each; taking one off deletes it, and who
 * did which is in the audit log. Grants and connects nothing.
 */
export const appIntegrations = sqliteTable(
  "app_integrations",
  {
    appId: text("app_id")
      .notNull()
      .references(() => apps.id),
    source: text({ enum: ["native", "composio", "connector"] }).notNull(),
    connectorId: text("connector_id").notNull(),
    addedBy: text("added_by").notNull(),
    addedAt: timestamp("added_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.appId, table.source, table.connectorId] }),
  ]
);

/**
 * A company's webhooks for an App (src/app-webhooks.ts): the https URL
 * Grasp POSTs the App's `events` to. Its secret is derived from its ID,
 * never kept. `approved_by` and `approved_at` say which admin let the
 * App's data go to the URL, and when; null until one did. A URL never
 * changes, so an approval is always of the URL it was given for.
 * `dropped` counts the deliveries it missed because too many were
 * waiting.
 */
export const appWebhooks = sqliteTable(
  "app_webhooks",
  {
    id: text().primaryKey(),
    appId: text("app_id")
      .notNull()
      .references(() => apps.id, { onDelete: "cascade" }),
    url: text().notNull(),
    events: text({ mode: "json" }).notNull().$type<AppWebhookEvent[]>(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at").notNull(),
    approvedBy: text("approved_by"),
    approvedAt: timestamp("approved_at"),
    dropped: integer().notNull().default(0),
  },
  (table) => [index("app_webhooks_app").on(table.appId)]
);

/**
 * The deliveries waiting for, or made to, a webhook (src/app-webhooks.ts):
 * core's outbox, drained every minute through connect. Each is one event,
 * once per webhook (`dedupe`); its ID is its idempotency key. `values`
 * holds what a form sent only when the webhook was approved as it was
 * sent, and is cleared once the delivery settles. `delivery_at` is when
 * it is next due, or the lease of the drain sending it. `person_id` is
 * who sent a `form_sent`'s form (null for any other event), so erasing
 * them takes their forms' deliveries out (person-erasure.ts).
 */
export const appWebhookDeliveries = sqliteTable(
  "app_webhook_deliveries",
  {
    id: text().primaryKey(),
    webhookId: text("webhook_id")
      .notNull()
      .references(() => appWebhooks.id, { onDelete: "cascade" }),
    appId: text("app_id").notNull(),
    event: text({ enum: appWebhookEvents }).notNull(),
    dedupe: text().notNull(),
    occurredAt: timestamp("occurred_at").notNull(),
    version: integer(),
    submission: text(),
    function: text(),
    values: text({ mode: "json" }).$type<Json>(),
    valuesLeftOut: integer("values_left_out", { mode: "boolean" })
      .notNull()
      .default(false),
    attempts: integer().notNull().default(0),
    deliveryAt: timestamp("delivery_at"),
    deliveredAt: timestamp("delivered_at"),
    /** `delivered`, or why it was given up on: a refusal or the last failure. */
    outcome: text(),
    personId: text("person_id"),
  },
  (table) => [
    index("app_webhook_deliveries_person").on(table.personId),
    uniqueIndex("app_webhook_deliveries_dedupe").on(
      table.webhookId,
      table.dedupe
    ),
    index("app_webhook_deliveries_due")
      .on(table.deliveryAt)
      .where(sql`delivered_at IS NULL`),
    index("app_webhook_deliveries_settled")
      .on(table.deliveredAt)
      .where(sql`delivered_at IS NOT NULL`),
  ]
);

/**
 * The forms an App's pages sent that its webhooks were told of
 * (src/app-webhook-queue.ts): one per submission, whoever sent it to
 * whichever function under whichever key, in whichever run (`id`, a hash
 * of all of it), so each run is told once. `told_at` is when; `claim`
 * is the batch's that told it, which alone counts what it told.
 */
export const appFormSubmissions = sqliteTable(
  "app_form_submissions",
  {
    id: text().primaryKey(),
    appId: text("app_id")
      .notNull()
      .references(() => apps.id, { onDelete: "cascade" }),
    toldAt: timestamp("told_at").notNull(),
    claim: text().notNull(),
  },
  (table) => [index("app_form_submissions_told").on(table.toldAt)]
);

/**
 * Revocations an App's host couldn't be told of (src/access-revocations.ts):
 * told again by the clock until it takes them, so a host away for
 * longer than its retries still clears the pages of whoever lost a
 * role. `user_ids` is null for everyone the host knows of. A null
 * `app_id` is a revocation for every App (an admin's role lost), kept as
 * one row so the change's batch stays one row however many Apps there
 * are; it is expanded into one row per App a page at a time, in App ID
 * order, `after_app_id` the last App it has expanded to (GRA-650).
 */
export const accessRevocations = sqliteTable(
  "access_revocations",
  {
    id: text().primaryKey(),
    appId: text("app_id").references(() => apps.id, { onDelete: "cascade" }),
    userIds: text("user_ids", { mode: "json" }).$type<string[] | null>(),
    attempts: integer().notNull().default(0),
    createdAt: timestamp("created_at").notNull(),
    afterAppId: text("after_app_id"),
  },
  // The clock tells the least tried first, oldest first among them,
  // once it dropped those a day old.
  (table) => [
    index("access_revocations_due").on(table.attempts, table.createdAt),
    index("access_revocations_age").on(table.createdAt),
  ]
);

/**
 * Whom each App is shared with (src/app-access.ts): a person
 * (`member_type` `person`, `member_id` their user ID) or a team, with
 * their role in it.
 * Sharing again changes the role; unsharing deletes the row.
 * Who did which is in the audit log. The App's owner has no row: they are
 * always one of its builders.
 */
export const appMembers = sqliteTable(
  "app_members",
  {
    appId: text("app_id")
      .notNull()
      .references(() => apps.id),
    memberType: text("member_type", { enum: ["person", "team"] }).notNull(),
    memberId: text("member_id").notNull(),
    role: text({ enum: ["user", "builder"] }).notNull(),
    addedBy: text("added_by").notNull(),
    addedAt: timestamp("added_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.appId, table.memberType, table.memberId] }),
    // Which Apps are shared with someone, for listing theirs.
    index("app_members_member_idx").on(table.memberType, table.memberId),
  ]
);

/**
 * An App's data policy (src/data-policy.ts), one row per App once
 * anything set it (none yet is `sensitive`, generation 0): what its data
 * is to code Grasp didn't serve (`output`), and a
 * generation that goes up, in the batch that makes the change, with every
 * change of `output` and every grant widening the App's reach. A
 * classification lands only under the generation its admin read.
 */
// Still the table the previous release named for screens: a data
// policy is the one thing here a release serving next to this one may
// still write while both run (the admin migrates before it uploads), and
// two tables could disagree on it. Renamed once no release reads it.
export const pagePolicies = sqliteTable("screen_policies", {
  appId: text("app_id")
    .primaryKey()
    .references(() => apps.id),
  output: text({ enum: ["sensitive", "ordinary"] }).notNull(),
  generation: integer().notNull(),
});

export const teammates = sqliteTable(
  "teammates",
  {
    id: text("id").primaryKey(),
    createKey: text("create_key").notNull().unique(),
    createHash: text("create_hash").notNull(),
    state: text("state").notNull(),
    generation: integer("generation").notNull(),
    ownerId: text("owner_id"),
    backupId: text("backup_id"),
    name: text("name"),
    role: text("role"),
    hue: text("hue"),
    shape: text("shape"),
    variant: integer("variant"),
    starter: text("starter"),
    outsideMail: text("outside_mail"),
    erasureFloor: integer("erasure_floor").notNull().default(0),
    handoverAt: integer("handover_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    index("teammates_owner_id_state_id_idx").on(t.ownerId, t.state, t.id),
    index("teammates_backup_id_state_id_idx").on(t.backupId, t.state, t.id),
    index("teammates_state_name_id_idx").on(t.state, t.name, t.id),
    check(
      "teammates_valid_0",
      sql`state in ('active','paused','erased') and generation>0 and erasure_floor>=0`
    ),
    check("teammates_valid_1", sql`state!='active' or owner_id is not null`),
    check(
      "teammates_valid_2",
      sql`backup_id is null or (owner_id is not null and backup_id!=owner_id)`
    ),
    check(
      "teammates_valid_3",
      sql`(state='erased' and owner_id is null and backup_id is null and name is null and role is null and starter is null and shape is null and variant is null and hue is null and outside_mail is null) or (state!='erased' and name is not null and role is not null and starter is not null and shape is not null and hue is not null and outside_mail is not null)`
    ),
    check(
      "teammates_valid_4",
      sql`starter in ('answers','quotes','demos') and shape in ('orb','oval','squircle','pill','triangle','hex','cloud','drop','mountain','egg','square') and hue in ('espresso','coral','tangerine','amber','leaf','mint','cobalt','violet','rose','slate') and outside_mail in ('review','off') and (variant is null or variant between 0 and 4294967295)`
    ),
  ]
);

/**
 * An App blueprint (src/app-blueprints.ts) holds code (`tree`,
 * a marked one's its version's, a built-in's stored as a version's files
 * are), and what each App created
 * from it asks for. One is a version of an App a builder marked (`app_id`
 * and `version`, at most one per version), or one the release ships
 * (`blueprints/` in core), which has neither and is changed only by the
 * install, which deletes it once a release no longer ships it. Unmarking
 * deletes the row; who marked, unmarked, installed or removed which is in
 * the audit log. A teammate's owner publishes one snapshot at a time,
 * with an explicitly shared playbook, independent of the private desk.
 */
export const blueprints = sqliteTable(
  "blueprints",
  {
    /** Random for each publication; a built-in's folder name. */
    id: text().primaryKey(),
    /** App metadata. A Soul carries these once, in its definition. */
    name: text(),
    description: text(),
    tree: text(),
    /** A canonical document with its own $schema. */
    definition: text().notNull(),
    definitionHash: text("definition_hash"),
    appId: text("app_id").references(() => apps.id),
    version: integer(),
    /**
     * What each App created from it asks for (JSON, `DeclaredPermission[]`),
     * each waiting for an admin there.
     */
    permissions: text({ mode: "json" }).$type<DeclaredPermission[]>(),
    /**
     * The independent workflows each App created from it gets (JSON,
     * `BlueprintWorkflow[]`): a built-in's, from the release; a marked
     * version ships none.
     */
    workflows: text({ mode: "json" }).$type<BlueprintWorkflow[]>(),
    teammateId: text("teammate_id").references(() => teammates.id),
    /** Who marked it; null for a built-in. */
    markedBy: text("marked_by"),
    /** When it was marked, or last installed changed. */
    markedAt: timestamp("marked_at").notNull(),
  },
  (table) => [
    uniqueIndex("blueprints_app_version_idx").on(table.appId, table.version),
    uniqueIndex("blueprints_teammate_idx").on(table.teammateId),
    index("blueprints_teammate_marked_at_id_idx")
      .on(table.markedAt, table.id)
      .where(sql`teammate_id IS NOT NULL`),
    check(
      "blueprints_kind",
      sql`(teammate_id is null and definition_hash is null and name is not null and description is not null
        and tree is not null and permissions is not null and workflows is not null)
        or (teammate_id is not null and definition_hash is not null and marked_by is not null
        and json_extract(definition, '$.$schema') is ${soulSchemaUrl}
        and name is null and description is null and app_id is null and version is null
        and tree is null and permissions is null and workflows is null)`.inlineParams()
    ),
  ]
);

/**
 * Every committed version of an App, never deleted, and never changed but
 * what its publish marks (`published_manifest_hash`) and its picture. `tree` is
 * the SHA-256 of the version's files, its code, which are stored under it
 * in R2 (`src/apps.ts`); `definition` is what the App is, as data, held
 * here beside it. Versions count up from 1 per App, and the primary key
 * makes two commits of the same version conflict instead of both landing.
 */
/**
 * The addresses an App answers at (app-addresses.ts), each its own origin
 * apart from Grasp's, by its whole host: every request on one is answered
 * by looking its host up here, never by reading the App from its name.
 * An App's own two, its published pages' and its draft's preview's
 * (`draft`), are recorded as it is first opened under the deployment's
 * `APPS_ORIGIN`; a custom domain would be one more row.
 */
export const appAddresses = sqliteTable("app_addresses", {
  /** The host as a request names it, lower case, its port when not the default. */
  host: text().primaryKey(),
  appId: text("app_id")
    .notNull()
    .references(() => apps.id, { onDelete: "cascade" }),
  /**
   * What it runs: the App's published pages (`published`), its draft's
   * preview (`draft`), or its card picture (`picture`), each an origin of
   * its own (@grasp-os/shared/app-addresses).
   */
  kind: text().$type<AppAddressKind>().notNull(),
});

/**
 * The one-time codes, keys and seals a frame opens and enters an App's
 * address with (app-hosts.ts), by their hash, each taken once (`DELETE …
 * RETURNING`) and gone a minute after it was made.
 */
export const appFrameCodes = sqliteTable(
  "app_frame_codes",
  {
    hash: text().primaryKey(),
    /**
     * What it does: opens the document (`open`), begins the entry
     * (`enter`), finishes it (`seal`), or gives a frame that entered the
     * cookie of its person's session now (`renew`).
     */
    use: text().$type<"open" | "enter" | "seal" | "renew">().notNull(),
    appId: text("app_id")
      .notNull()
      .references(() => apps.id, { onDelete: "cascade" }),
    /** Whose it is: the person its grant opens for, so erasing them takes it (person-erasure.ts). */
    userId: text("user_id").notNull(),
    /** What it opens, as JSON: whose, on which host, which build. */
    grant: text().notNull(),
    /** An open's: the hash of the key it goes with. */
    key: text(),
    /**
     * A key's and a seal's: the hash of the value its own document's
     * start-up script holds, set as that document's open takes its code.
     * Unset, nothing enters with it.
     */
    binding: text(),
    expiresAt: integer("expires_at").notNull(),
  },
  (table) => [
    index("app_frame_codes_expires_at").on(table.expiresAt),
    index("app_frame_codes_user_id").on(table.userId),
  ]
);

export const appVersions = sqliteTable(
  "app_versions",
  {
    appId: text("app_id")
      .notNull()
      .references(() => apps.id),
    version: integer().notNull(),
    parent: integer(),
    tree: text().notNull(),
    /**
     * The version's App definition (@grasp-os/runtime's definition-types.ts), as its
     * text (`definitionText`): its tables with their stable IDs, access and
     * bindings, from which its `grasp.config.ts` and `server/schema.ts`
     * were generated as it was committed. Written once, never changed (a
     * trigger refuses it).
     */
    definition: text().notNull(),
    /** The SHA-256 of `definition`, which its sealed release names. */
    definitionHash: text("definition_hash").notNull(),
    files: integer().notNull(),
    authorId: text("author_id").notNull(),
    createdAt: timestamp("created_at").notNull(),
    /**
     * Whether the version has pages (`hasPages`), written when it is
     * committed: so listing every App someone can open is one query and
     * reads no files (`listAppOverviews`).
     */
    pages: integer({ mode: "boolean" }).notNull().default(false),
    /**
     * What people call it, `YY.MM.N` as the platform's releases are
     * (@grasp-os/shared/release-id): given in the statement that first
     * makes it live (apps.ts, `activateVersion`), so only a version that went
     * live has one and the count has no gaps. Null for a version never
     * live. The integer `version`
     * stays its ID.
     */
    label: text(),
    /**
     * The hash of the sealed manifest its publish tested, set once it was
     * built, sealed and its tests passed (src/app-publish.ts): the version
     * counts as published only while a release with this hash is stored
     * (src/apps.ts, `publishedSql`), so one deleted, by whatever release of
     * core, or sealed again, is published again. Null until it is, and
     * cleared when its publish is refused. With `picture`, the only column
     * of a version that changes.
     */
    publishedManifestHash: text("published_manifest_hash"),
    /**
     * The ID of the version's picture (src/app-pictures.ts): each set
     * keeps its own object in the files bucket under the App (src/apps.ts,
     * `pictureKey`), with the type its bytes told, and names it here once
     * its write commits. Null while it has none.
     */
    picture: text(),
  },
  (table) => [
    primaryKey({ columns: [table.appId, table.version] }),
    uniqueIndex("app_versions_label").on(table.appId, table.label),
  ]
);

/**
 * The sealed release of an App version of spec 8's layout (spec 16;
 * src/app-releases.ts): its manifest's canonical text, which pins the
 * version's source tree, schema, contracts, runtime and artifacts, and the
 * SHA-256 of that text. Written once, by the seal, and never changed: a
 * seal of the same version with another manifest is refused. Its trust
 * isn't here: the manifest always says `unreviewed`.
 */
export const sdkReleaseManifests = sqliteTable(
  "sdk_release_manifests",
  {
    appId: text("app_id")
      .notNull()
      .references(() => apps.id),
    version: integer().notNull(),
    manifestHash: text("manifest_hash").notNull(),
    manifest: text().notNull(),
    sealedAt: timestamp("sealed_at").notNull(),
    /**
     * When an admin revoked it: it runs no more (`version.revoked`), but
     * its bytes stay for audit and recovery, under the same retention.
     */
    revokedAt: timestamp("revoked_at"),
    /**
     * The seal whose references (`sdk_artifact_refs`) keep its artifacts
     * (src/sealed-artifacts.ts). Null for a release sealed before seals,
     * which this release refuses as of another format.
     */
    sealId: text("seal_id"),
    /**
     * The hashes of the approved package graphs the release bundles, in
     * its server modules and its pages alike: what it loads only while
     * every one is in force, and what keeps a replaced approval in force
     * (packages/approvals.ts). Null for a release sealed before it was
     * recorded, which bundles none: it loads whatever is revoked, and is
     * taken as keeping every graph of its App, so none is withdrawn under
     * it.
     */
    packageGraphs: text("package_graphs", { mode: "json" }).$type<string[]>(),
  },
  (table) => [primaryKey({ columns: [table.appId, table.version] })]
);

/**
 * The artifacts seals name (src/sealed-artifacts.ts): one live row per
 * SHA-256, with the random generation made as the row was, its bytes at
 * `artifacts/<sha256>/<generation>`. Deleted only in the statement that
 * finds no reference to it; a row made again gets a new generation.
 */
export const sdkArtifacts = sqliteTable("sdk_artifacts", {
  sha256: text().primaryKey(),
  generation: text().notNull(),
  createdAt: timestamp("created_at").notNull(),
});

/**
 * Which seal references which artifact (src/sealed-artifacts.ts): `seal`
 * is the random ID the row naming the seal keeps (a release's or a
 * workflow version's `seal_id`, a test run's `reservation`).
 */
export const sdkArtifactRefs = sqliteTable(
  "sdk_artifact_refs",
  {
    seal: text().notNull(),
    sha256: text().notNull(),
    createdAt: timestamp("created_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.seal, table.sha256] }),
    index("sdk_artifact_refs_sha256").on(table.sha256),
  ]
);

/**
 * Each approved graph's types-only part (`PackageTypesLock`), resolved
 * once after its approval and pinned by the graph's hash, so every check
 * of the graph reads the same types, a draft's write as its publish. The
 * graph's code, its request and its approval never have it. It names
 * public packages, nothing personal.
 */
export const packageTypes = sqliteTable("package_types", {
  graphHash: text("graph_hash").primaryKey(),
  types: text({ mode: "json" }).notNull().$type<PackageTypesLock>(),
  createdAt: timestamp("created_at").notNull(),
});

/**
 * An admin's legal hold on a sealed release (spec 16.3), which keeps it
 * past its retention until the hold is released (release-retention.ts).
 */
export const sdkReleasePins = sqliteTable(
  "sdk_release_pins",
  {
    appId: text("app_id").notNull(),
    version: integer().notNull(),
    holderKind: text("holder_kind", { enum: ["hold"] }).notNull(),
    holderId: text("holder_id").notNull(),
    pinnedAt: timestamp("pinned_at").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.appId, table.version, table.holderKind, table.holderId],
    }),
  ]
);

/**
 * The bindings each version declares that an admin approves (spec 24),
 * by alias: an App release's (`resource_id` the App's, recorded as it is
 * sealed, app-releases.ts) and a workflow version's (`resource_id` the
 * workflow resource's, recorded as it is published, workflow-resources.ts),
 * each by the contract it asks for (`contract_id`) and its declaration's
 * hash (`schema_hash`: an App's declaration's SHA-256, a workflow's
 * catalog contract fingerprint). What an approval of the subject serves
 * (`binding_approvals`), and what a query finds the bindings that wait
 * by (binding-requests.ts). Retention deletes an App release's rows with
 * it.
 */
export const sdkResourceBindings = sqliteTable(
  "sdk_resource_bindings",
  {
    resourceId: text("resource_id").notNull(),
    resourceVersion: integer("resource_version").notNull(),
    alias: text().notNull(),
    kind: text({
      enum: ["connector", "model", "decision", "event", "brain", "files"],
    }).notNull(),
    targetId: text("target_id").notNull(),
    schemaHash: text("schema_hash").notNull(),
    manifestHash: text("manifest_hash").notNull(),
    /**
     * The contract the binding asks for: a workflow's host catalog key, or
     * an App's contract (`grasp.model@1`).
     */
    contractId: text("contract_id"),
  },
  (table) => [
    primaryKey({
      columns: [table.resourceId, table.resourceVersion, table.alias],
    }),
  ]
);

/**
 * The store each sealed App release reads and writes, which only the host
 * chose as it sealed the release (app-releases.ts), by the definition it
 * binds (`store_version`, `business_store_versions.version`; null for a
 * release sealed before definitions were numbered). Routing, not a grant:
 * whoever calls is authorized on every call. Also how a store finds the
 * releases that still rely on it: it can't be deleted while one does
 * (data-stores.ts), and retention deletes a release's row here with it.
 */
export const appReleaseStores = sqliteTable(
  "app_release_stores",
  {
    appId: text("app_id").notNull(),
    version: integer().notNull(),
    storeId: text("store_id").notNull(),
    storeVersion: integer("store_version"),
    schemaHash: text("schema_hash").notNull(),
    manifestHash: text("manifest_hash").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.appId, table.version] }),
    // The releases that rely on a store (data-stores.ts `boundSql`).
    index("app_release_stores_store_idx").on(table.storeId),
  ]
);

/**
 * The definitions an App's store serves, in core's inventory (spec 24):
 * each distinct schema and function manifest a sealed release bound the
 * store with, numbered per store as it first appears, with the source
 * tree of the release that first bound it. Written in the seal's batch
 * (app-releases.ts), never changed. The store's object holds the schemas
 * themselves, its receipts and its outbox, and stays their authority.
 */
export const businessStoreVersions = sqliteTable(
  "business_store_versions",
  {
    storeId: text("store_id").notNull(),
    version: integer().notNull(),
    schemaHash: text("schema_hash").notNull(),
    functionManifestHash: text("function_manifest_hash").notNull(),
    sourceTreeHash: text("source_tree_hash").notNull(),
    createdAt: timestamp("created_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.storeId, table.version] }),
    uniqueIndex("business_store_versions_definition").on(
      table.storeId,
      table.schemaHash,
      table.functionManifestHash
    ),
  ]
);

/**
 * The one store of each App of spec 8's layout, keyed by the App: created
 * by the host when it first seals a version of the App that needs one
 * (data-stores.ts, `appStoreFor`), in the batch that lists it in the
 * inventory, and bound to every later version, so the App's data outlives
 * its versions. A store ID enters here only as it is minted, so no store
 * ever serves a second App. Never chosen by a request.
 */
export const appDefaultStores = sqliteTable("app_default_stores", {
  appId: text("app_id").primaryKey(),
  storeId: text("store_id").notNull().unique(),
  createdAt: timestamp("created_at").notNull(),
});

/**
 * The fixture stores an App's tests run on (app-tests.ts), each recorded
 * before its object is first touched and deleted once the object is
 * discarded: a row left behind is a test run that died between the two,
 * whose store the sweep discards. A fixture store is never in the store
 * inventory (`business_stores`), so nothing opens or binds it as a store.
 */
export const appTestFixtures = sqliteTable(
  "app_test_fixtures",
  {
    storeId: text("store_id").primaryKey(),
    appId: text("app_id").notNull(),
    version: integer().notNull(),
    createdAt: timestamp("created_at").notNull(),
  },
  (table) => [index("app_test_fixtures_created_at").on(table.createdAt)]
);

/**
 * The inventory of action invocations' objects (action-invocation.ts),
 * one row per object that may hold an invocation: written before the
 * object records its run and deleted after the object empties itself, so
 * every object holding a run, a receipt or a tombstone has a row (a row
 * left behind names an empty object). Where the invocation stands is the
 * object's own; the row only names it and whose it is.
 */
export const actionInvocations = sqliteTable("action_invocations", {
  /** The object's name (`invocationName`). */
  name: text().primaryKey(),
  personId: text("person_id").notNull(),
  appId: text("app_id").notNull(),
  /** Whether it is a streaming action's (spec 10.7.6) or a plain one's. */
  streaming: integer({ mode: "boolean" }).notNull(),
  /** When it was listed, as its first run started. */
  createdAt: timestamp("created_at").notNull(),
});

/**
 * The workflow runs an App's tests started (workflows/fixture-runs.ts),
 * each recorded before the engine is asked for it and deleted once the
 * engine removed it: a row left behind is a test run that died between
 * the two, whose run the sweep removes past its deadline. What a run is
 * and runs with is here, never in the organization's runs and receipts:
 * its pinned version and build, the fixture principal it acts for, its
 * input and the parameter values its fixture gave it (or their defaults:
 * never the organization's).
 */
export const appTestRuns = sqliteTable(
  "app_test_runs",
  {
    runId: text("run_id").primaryKey(),
    /** The App whose tests started it, and the version under test. */
    appId: text("app_id").notNull(),
    appVersion: integer("app_version").notNull(),
    workflowResourceId: text("workflow_resource_id").notNull(),
    version: integer().notNull(),
    manifestHash: text("manifest_hash").notNull(),
    buildHash: text("build_hash").notNull(),
    /** The fixture's principal it acts for (`fixture-<name>`). */
    principal: text().notNull(),
    input: text().notNull(),
    params: text().notNull(),
    createdAt: timestamp("created_at").notNull(),
    /**
     * When its test's time is up: no activation runs it after, and the
     * sweep removes it once it is past.
     */
    deadline: timestamp("deadline").notNull(),
    /**
     * Who each decision binding covers in its test, by the binding's
     * alias: its fixture's principals, by name, as JSON
     * (workflows/fixture-decisions.ts).
     */
    deciders: text().notNull().default("{}"),
    /**
     * What each model binding answers in its test, by the binding's alias,
     * as JSON: no model is ever asked (workflows/fixture-calls.ts).
     */
    models: text().notNull().default("{}"),
    /**
     * A fault its test gave it (`restartAfterStep`): the task after whose
     * step's first journaled outcome its activation is restarted, once.
     */
    restartAfterStep: text("restart_after_step"),
    /** When that fault restarted it: it restarts the run once. */
    restartedAt: timestamp("restarted_at"),
    /**
     * How many model requests each of its tasks made, by task, as JSON:
     * counted as the test's provider answers each (fixture-calls.ts), apart
     * from the engine's journal.
     */
    modelRequests: text("model_requests").notNull().default("{}"),
  },
  (table) => [index("app_test_runs_deadline").on(table.deadline)]
);

/**
 * The decisions a run an App's test started waits for
 * (workflows/fixture-decisions.ts): its test's own, answered only by the
 * fixture principal it asks, and removed with the run's record.
 */
export const appTestDecisions = sqliteTable(
  "app_test_decisions",
  {
    id: text().primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => appTestRuns.runId, { onDelete: "cascade" }),
    /** The task that asks it, and its step in the task's scope. */
    task: text().notNull(),
    step: text().notNull(),
    /** The fixture principals it asks, by name: any one of them answers. */
    recipients: text({ mode: "json" }).$type<string[]>().notNull(),
    description: text().notNull(),
    input: text({ mode: "json" }).$type<Json>().notNull(),
    /** The descriptor text of what an answer's payload must be. */
    response: text().notNull(),
    status: text({
      enum: ["open", "approved", "rejected", "timed_out"],
    }).notNull(),
    openedAt: timestamp("opened_at").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    decidedBy: text("decided_by"),
    decidedAt: timestamp("decided_at"),
    payload: text({ mode: "json" }).$type<Json>(),
  },
  (table) => [
    uniqueIndex("app_test_decisions_run_step_idx").on(table.runId, table.step),
    index("app_test_decisions_run_task_idx").on(
      table.runId,
      table.task,
      table.status
    ),
  ]
);

/**
 * Which concrete resource serves each binding an App or a workflow
 * declares (binding-approvals.ts): approved by an admin of the
 * organization for one declaration of its subject (`subject_type`,
 * `subject_id`), as a version of it records it (`sdk_resource_bindings`):
 * its alias, kind, the contract it asks for (`contract_id`) and the
 * declaration's hash (`declaration_hash`, that row's `schema_hash`), in
 * the version they reviewed it in (`reviewed_version`). `target` is the
 * resource (JSON, `BindingTarget`). One active approval per declaration,
 * per version for workflow connectors so earlier runs keep their own.
 * Revoked rows stay for the audit log's references.
 */
export const bindingApprovals = sqliteTable(
  "binding_approvals",
  {
    id: text().primaryKey(),
    subjectType: text("subject_type", { enum: ["app", "workflow"] }).notNull(),
    subjectId: text("subject_id").notNull(),
    alias: text().notNull(),
    kind: text({
      enum: ["connector", "model", "decision", "event", "brain", "files"],
    }).notNull(),
    contractId: text("contract_id").notNull(),
    declarationHash: text("declaration_hash").notNull(),
    /**
     * For an App's approval: the fingerprint of the contract its target
     * served as it was approved (resource-adapter.ts `ServedContract`):
     * a target serving another since serves nothing. Null for a
     * workflow's, whose catalog contract never changes under its key.
     */
    fingerprint: text(),
    target: text().notNull(),
    reviewedVersion: integer("reviewed_version").notNull(),
    status: text({ enum: ["active", "revoked"] }).notNull(),
    approvedBy: text("approved_by").notNull(),
    approvedAt: timestamp("approved_at").notNull(),
    revokedBy: text("revoked_by"),
    revokedAt: timestamp("revoked_at"),
    /**
     * For an event binding whose target names a connection's grant
     * (workflows/event-waits.ts): what connect said of the connection as
     * it was approved, which it listens by (`EventListen`): its owner,
     * for a personal one, and the read action of each of the contract's
     * types it reports. Null for every other approval.
     */
    eventListen: text("event_listen"),
    /**
     * For an event binding on a personal connection's grant: the
     * connection's owner, once they consented to this approval's use of
     * their connection's events, and when. Their consent is to this
     * approval alone: a new one has none. Only it lets connect listen
     * there and core keep what it hears (workflows/event-waits.ts
     * `consentedSql`); set today only when the owner approves it themself
     * (binding-approvals.ts `approveBinding`). Null for every other
     * approval.
     */
    ownerConsentedBy: text("owner_consented_by"),
    ownerConsentedAt: timestamp("owner_consented_at"),
  },
  (table) => [
    // A waiting run keeps the connector approval of its own version.
    uniqueIndex("binding_approvals_declaration_idx")
      .on(
        table.subjectType,
        table.subjectId,
        table.alias,
        table.kind,
        table.contractId,
        table.declarationHash,
        sql`CASE WHEN subject_type = 'workflow' AND kind = 'connector' THEN reviewed_version ELSE 0 END`
      )
      .where(sql`${table.status} = 'active'`),
    // A subject's approvals, revoked ones too: its list, its activity, and
    // the walk of what an App holds (`outsideIn`) on each read of an App.
    index("binding_approvals_subject_idx").on(
      table.subjectType,
      table.subjectId
    ),
  ]
);

/**
 * Each run lineage's durable counters (src/workflows/quotas.ts): a root
 * run and every run started under it, at any depth, keyed by the root.
 * Created with the root's row, or with the lineage's first admission
 * after it, from the root's row. Every admission of the lineage's work
 * checks these against the quota limits, in one statement
 * that changes them only if the work fits, so admissions racing each
 * other never pass a limit, and nothing a retry, a restart, a child or a
 * branch does starts them afresh: they only grow (but for `active_held_ms`,
 * which moves into `active_used_ms` as attempts settle, and `host_calls`,
 * of which an attempt gives back what it reserved and didn't make).
 *
 * - `created_at`: the root's start, which the lineage's age counts from.
 *   A wait doesn't move it, nor does a child.
 * - `descendants`: runs admitted under the root, whether or not their
 *   start then succeeded: a slot taken is never given back.
 * - `active_used_ms`: wall time its steps' attempts used, settled.
 * - `active_held_ms`: what attempts under way hold, each its whole
 *   allowance until it settles (`run_lineage_attempts`).
 * - `host_calls`: host calls its attempts reserved, in blocks; once an
 *   attempt settles, only those it made.
 */
export const runLineages = sqliteTable("run_lineages", {
  /**
   * The root run's ID: an independent workflow's run
   * (`workflow_resource_runs`) or a candidate's (`workflow_candidate_runs`).
   * No foreign key can name both, so a trigger refuses a root neither has
   * (migration 0310).
   */
  rootRunId: text("root_run_id").primaryKey(),
  createdAt: timestamp("created_at").notNull(),
  descendants: integer().notNull().default(0),
  activeUsedMs: integer("active_used_ms").notNull().default(0),
  activeHeldMs: integer("active_held_ms").notNull().default(0),
  hostCalls: integer("host_calls").notNull().default(0),
});

/**
 * The reservation receipt of each step attempt a run lineage admitted
 * (src/workflows/quotas.ts): one per attempt, as the engine names it (its
 * run, its step's key, its number and the generation of the activation
 * that claimed it), so the same attempt admitted twice holds once, and an
 * attempt of another activation is admitted afresh: it runs again. It
 * holds `reserved_ms` (its allowance up to its deadline, at most an
 * attempt's default active wall time) until it settles with what it used
 * (`used_ms`, `settled_at`), up to its `deadline`; one that never settles
 * (its activation died) is settled as having used what it ran once the
 * engine fenced it (its run paused, ended or cancelled, its activation
 * taken over), or all it could, once its deadline has passed.
 */
export const runLineageAttempts = sqliteTable(
  "run_lineage_attempts",
  {
    /**
     * The attempt's run, of either table, as `run_lineages.root_run_id`:
     * a trigger refuses one neither has (migration 0093).
     */
    runId: text("run_id").notNull(),
    stepKey: text("step_key").notNull(),
    attempt: integer().notNull(),
    generation: integer().notNull(),
    rootRunId: text("root_run_id")
      .notNull()
      .references(() => runLineages.rootRunId),
    reservedMs: integer("reserved_ms").notNull(),
    /** When the engine gives up on the attempt: the most it can use ends here. */
    deadline: timestamp("deadline").notNull(),
    usedMs: integer("used_ms"),
    admittedAt: timestamp("admitted_at").notNull(),
    settledAt: timestamp("settled_at"),
    /**
     * Host calls the attempt reserved of its lineage while it runs, then,
     * once it settled, those it made; all it reserved if it never did.
     */
    hostCalls: integer("host_calls").notNull().default(0),
    /**
     * Whose slots of the attempts running at once the attempt takes while
     * it holds (src/workflows/admission.ts): its workflow's
     * (`workflowOwnerOf`, src/workflows/resource-runs.ts).
     */
    resource: text().notNull().default(""),
    /**
     * Whether the attempt's own settle gave back the host calls it
     * reserved and didn't make (src/workflows/quotas.ts): once only, also
     * after the engine fenced it and its receipt settled sooner.
     */
    callsSettled: integer("calls_settled", { mode: "boolean" })
      .notNull()
      .default(false),
  },
  (table) => [
    primaryKey({
      columns: [table.runId, table.stepKey, table.attempt, table.generation],
    }),
    // A lineage's attempts still holding, by when they were admitted: what
    // an admission settles once their allowance has passed, and how long a
    // refusal for a busy lineage says to wait. The settled ones too, for a
    // test run's removal with its lineage (candidate-runs.ts).
    index("run_lineage_attempts_held_idx").on(
      table.rootRunId,
      table.settledAt,
      table.admittedAt
    ),
    // The attempts running at once, in all and of an App: what admission
    // counts (src/workflows/admission.ts), each until its hold ends, an
    // attempt's wall time at most after its admission.
    index("run_lineage_attempts_running_idx")
      .on(table.admittedAt)
      .where(sql`settled_at IS NULL`),
    index("run_lineage_attempts_resource_idx")
      .on(table.resource, table.admittedAt)
      .where(sql`settled_at IS NULL`),
  ]
);

/**
 * The steps of workflow runs (`workflow_resource_runs`) held because the
 * organization's AI provider refused its key, isn't answering, or is
 * limiting requests
 * (src/workflows/ai-waits.ts): one row per step from its first failed call
 * until it runs again, so the run's summary says what it waits for, and
 * replacing a key wakes it.
 */
export const workflowAiWaits = sqliteTable(
  "workflow_ai_waits",
  {
    runId: text("run_id").notNull(),
    stepHash: text("step_hash").notNull(),
    /** The provider its call went to (`AiProviderId`). */
    provider: text().notNull(),
    /** What its last call showed (`ProviderTrouble`). */
    trouble: text().notNull(),
    /** When its step's call first failed so. */
    since: timestamp("since").notNull(),
  },
  (table) => [primaryKey({ columns: [table.runId, table.stepHash] })]
);

/**
 * The messages that claimed each stamp at each source of connector events
 * (src/workflows/mail-stamps.ts): a source is a connection and the
 * mailbox it reads (`[connection, resource]`), and a message is what an
 * event there that names the stamp is about (`eventKey`, the SHA-256 of
 * its connection and ID). At most a few per stamp and source
 * (`maxClaimsPerSource`): each starts runs under the stamp's run there,
 * the same event delivered again included, and any message past them is
 * a root. Removed with its run's details (src/workflows/retention.ts).
 */
export const runMailStampClaims = sqliteTable(
  "run_mail_stamp_claims",
  {
    stamp: text().notNull(),
    source: text().notNull(),
    eventKey: text("event_key").notNull(),
    createdAt: timestamp("created_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.stamp, table.source, table.eventKey] }),
  ]
);

/**
 * A workflow's account in a run lineage (src/workflows/quotas.ts,
 * `triggeredAccountClaimed`): the first run its triggers started in the
 * lineage of `root_run_id`, claimed once, so every run charged to it is
 * charged to the one account, whose `run_lineages` row counts its
 * attempts and host calls. Never changed or deleted (migration 0112's
 * triggers).
 */
export const runLineageAccounts = sqliteTable(
  "run_lineage_accounts",
  {
    rootRunId: text("root_run_id")
      .notNull()
      .references(() => runLineages.rootRunId),
    /** The independent workflow whose runs it is charged. */
    workflowId: text("workflow_id").notNull(),
    accountRunId: text("account_run_id").notNull(),
    createdAt: timestamp("created_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.rootRunId, table.workflowId] })]
);

/**
 * The children each run lineage admitted by a trigger's key
 * (src/workflows/quotas.ts, `admitInLineage`): a delivery of the same message
 * admitted again, at once or later, is the same child, in the same place,
 * and takes no other slot of its lineage. Kept with its lineage, as
 * retention keeps the lineage's row; a trigger's key names no person.
 */
export const runLineageChildren = sqliteTable(
  "run_lineage_children",
  {
    triggerKey: text("trigger_key").primaryKey(),
    rootRunId: text("root_run_id")
      .notNull()
      .references(() => runLineages.rootRunId),
    depth: integer().notNull(),
    createdAt: timestamp("created_at").notNull(),
  },
  // Its foreign key's check as a lineage goes (candidate-runs.ts).
  (table) => [index("run_lineage_children_root_idx").on(table.rootRunId)]
);

/**
 * Each App that read the Brain by default, declaring no permission to
 * (resource-brain.ts, GRA-2218), from the first such read on: written
 * before what it read is handed over, never removed, as what it read may
 * stay in its data. Counted as a grant to read the Brain is
 * (app-provenance.ts `heldBy`): such an App takes no guests.
 * `subject_type` leaves room for a workflow's.
 */
export const brainDefaultReads = sqliteTable(
  "brain_default_reads",
  {
    subjectType: text("subject_type", { enum: ["app", "workflow"] }).notNull(),
    subjectId: text("subject_id").notNull(),
    firstReadAt: timestamp("first_read_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.subjectType, table.subjectId] })]
);

/**
 * Each App or workflow the Brain handed what it kept of a connection
 * (source-connections.ts `connectionOfSource`: a passage of a
 * connection's record, a memory drawn from one), granted or by default,
 * from the first such read on (resource-brain.ts, workflows/
 * brain-calls.ts): written before what it read is handed over, never
 * removed, as what it read may stay in its data. What a reader of it
 * then takes may carry what a third party wrote (app-provenance.ts
 * `outsideHeld`). One that only ever read what the company wrote
 * (uploads, interviews, its own notes) has no row.
 */
export const brainOutsideReads = sqliteTable(
  "brain_outside_reads",
  {
    subjectType: text("subject_type", { enum: ["app", "workflow"] }).notNull(),
    subjectId: text("subject_id").notNull(),
    firstReadAt: timestamp("first_read_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.subjectType, table.subjectId] })]
);

/**
 * Every version of the Brain a run's recalls handed it (workflows/
 * run-evidence.ts), by its source as its producer names it and its
 * number, with the permission to read the Brain it came through:
 * identifiers only. A version never changes, so a row means the same text
 * for as long as it is kept. It only grows while the run lives, and
 * before the run's next model, connection or App call, decision or
 * output, the host checks the run may still read them all: each grant
 * still the run's, and each version still one its person may read. A run
 * that may no longer is refused from then on. Goes with the run's details,
 * unless a key of its workflow's state names the run (`keptRunEvidence`).
 */
export const runBrainVersions = sqliteTable(
  "run_brain_versions",
  {
    runId: text("run_id").notNull(),
    producer: text().notNull(),
    sourceId: text("source_id").notNull(),
    version: integer().notNull(),
    permissionId: text("permission_id").notNull(),
    recordedAt: timestamp("recorded_at").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.runId,
        table.producer,
        table.sourceId,
        table.version,
        table.permissionId,
      ],
    }),
  ]
);

/**
 * Every memory of the Brain's shared store a run's entity reads rested on
 * (workflows/run-evidence.ts, GRA-1985): the memories of a card or a page
 * of entities, the ones that named them and made them seen, by id, with
 * the permission to read the Brain it came through: identifiers only, no
 * person's. An id is never used again, so a row means the same memory for
 * as long as it is kept. It only grows while the run lives, and before
 * the run's next model, connection or App call, decision or output, the
 * host checks the company may still read them all and their writers
 * haven't retired them: one a person's erasure took, retired or taken
 * back, or whose source was erased or narrowed, refuses the run from then
 * on. Goes with the run's details, unless a key of its workflow's state
 * names the run (`keptRunEvidence`).
 */
export const runBrainMemories = sqliteTable(
  "run_brain_memories",
  {
    runId: text("run_id").notNull(),
    memoryId: text("memory_id").notNull(),
    permissionId: text("permission_id").notNull(),
    recordedAt: timestamp("recorded_at").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.runId, table.memoryId, table.permissionId],
    }),
  ]
);

/**
 * The runs whose evidence (`runBrainVersions`, `runBrainMemories`,
 * `runChatSources`) retention kept past their details, as a key of their
 * workflow's state named them then (workflows/retention.ts, GRA-1996):
 * that key is read only while what they read holds (workflow-state.ts).
 * Once no key names one any more, its evidence and its row here go.
 * Identifiers only.
 */
export const keptRunEvidence = sqliteTable("kept_run_evidence", {
  runId: text("run_id").primaryKey(),
  keptAt: timestamp("kept_at").notNull(),
});

/**
 * The runs that wrote the keys of the state a run started from
 * (workflow-state.ts `readableStateOf`, GRA-1996), written as it is
 * admitted (workflow-starts.ts): every check of the run covers their own
 * evidence too (workflows/resource-reads.ts), one hop, so a copy it
 * carries from that state follows what they read. Identifiers only. Goes
 * with the run's details, unless a key of its workflow's state names the
 * run itself; then with the run's release, once no key does
 * (workflows/retention.ts). A run kept only as another run's writer keeps
 * none of its own.
 */
export const runStateWriters = sqliteTable(
  "run_state_writers",
  {
    runId: text("run_id").notNull(),
    writerRunId: text("writer_run_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.writerRunId] }),
    index("run_state_writers_writer_idx").on(table.writerRunId),
  ]
);

/**
 * What the chat whose agent had a run started had read (GRA-1093;
 * workflow-starts.ts): each of its sources still unwithheld then, with the
 * chat's scope, copied once as the start is admitted. Before anything
 * leaves the run, the host checks the chat's agent may still read them all
 * for its person (history-access.ts, `readableSources`): a run is held to
 * what its input may carry. Goes with the run's details, unless a key of
 * its workflow's state names the run (`keptRunEvidence`).
 */
export const runChatSources = sqliteTable(
  "run_chat_sources",
  {
    runId: text("run_id").notNull(),
    sourceId: text("source_id").notNull(),
    ...chatColumns(),
    agentId: text("agent_id").notNull(),
    personId: text("person_id").notNull(),
  },
  (table) => [primaryKey({ columns: [table.runId, table.sourceId] })]
);

/**
 * A run's inboxes (src/workflows/run-inboxes.ts): one for each event
 * binding its start froze whose pinned contract takes replies to the
 * run's mail (`ingress`), written as the start is admitted. `token_hash`
 * is the SHA-256 of its token, which is derived (never stored) from
 * core's key, the run and `binding`. It takes nothing once the run ended,
 * and goes with the run's details (src/workflows/retention.ts).
 */
export const runInboxes = sqliteTable(
  "run_inboxes",
  {
    tokenHash: text("token_hash").primaryKey(),
    runId: text("run_id").notNull(),
    workflowId: text("workflow_id").notNull(),
    binding: text().notNull(),
    createdAt: timestamp("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("run_inboxes_run_binding_idx").on(table.runId, table.binding),
  ]
);

/**
 * Wakes core owes waiting runs (src/workflows/wakes.ts): one row per
 * outstanding wake, written in the same batch as what it wakes the run
 * for (a decision's answer), or before it (a held side effect's
 * decision, which connect keeps), and deleted once the engine took the
 * event. `id` is the delivery's key, which the engine takes once, and
 * `type` the event type the run's wait waits for, and `resource_run_id`
 * the run, as the engine knows it.
 */
export const workflowRunWakes = sqliteTable(
  "workflow_run_wakes",
  {
    id: text().primaryKey(),
    resourceRunId: text("resource_run_id")
      .notNull()
      .references(
        // oxlint-disable-next-line no-use-before-define -- declared with the independent runs, below
        () => workflowResourceRuns.id
      ),
    type: text().notNull(),
    createdAt: timestamp("created_at").notNull(),
    /**
     * When the repair next sends it, moved on further each time it does,
     * so a wake the engine keeps refusing doesn't keep newer ones waiting.
     */
    retryAt: timestamp("retry_at").notNull(),
    /** How often the repair sent it. */
    retries: integer().notNull().default(0),
  },
  (table) => [
    // The repair (src/workflows/wakes.ts): next due first.
    index("workflow_run_wakes_due_idx").on(table.retryAt, table.id),
  ]
);

/**
 * Every decision a workflow run waits for (`ctx.decisions.<alias>.ask`, src/decisions/),
 * one per run and step: who answers it (`deciders`: `person:<id>`,
 * `role:<role>` or `team:<id>`), until when (`expires_at`), and how it
 * ended. A refused preparation stays private. A published decision
 * is open until answered, timed out or withdrawn. Refusals and withdrawals
 * keep the reason so a replay takes the same catch as the original ask.
 * The first answer keeps who gave it, when, and the payload they
 * sent (JSON), which the run gets. The run is `resource_run_id`'s (a JSON
 * workflow's `grasp.decision` call), and its decision keeps what it is
 * about (`input`), which its reviewer sees.
 */
export const workflowDecisions = sqliteTable(
  "workflow_decisions",
  {
    id: text().primaryKey(),
    resourceRunId: text("resource_run_id")
      .notNull()
      .references(
        // oxlint-disable-next-line no-use-before-define -- declared with the independent runs, below
        () => workflowResourceRuns.id
      ),
    step: text().notNull(),
    deciders: text().notNull(),
    /**
     * Whether the run's starter never answers it, even when it names
     * exactly them (`person:<their id>`): set when the step takes its
     * reviewer only at run time, so the starter may have chosen it (R8).
     */
    starterExcluded: integer("starter_excluded", { mode: "boolean" })
      .notNull()
      .default(false),
    description: text().notNull(),
    status: text({
      enum: [
        "prepared",
        "binding_refused",
        "evidence_refused",
        "open",
        "approved",
        "rejected",
        "timed_out",
        "binding_withdrawn",
        "evidence_withdrawn",
      ],
    }).notNull(),
    openedAt: timestamp("opened_at").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    decidedBy: text("decided_by"),
    decidedAt: timestamp("decided_at"),
    payload: text({ mode: "json" }).$type<Json>(),
    input: text({ mode: "json" }).$type<Json>(),
    /**
     * What an answer's payload must be, as the descriptor text of an
     * independent run's decision contract's response schema: an answer
     * it doesn't take is refused, never recorded. None takes any payload.
     */
    response: text(),
  },
  (table) => [
    uniqueIndex("workflow_decisions_resource_run_step_idx").on(
      table.resourceRunId,
      table.step
    ),
    // Runs waiting for a decision, listed from open decisions (workflows/overview.ts).
    index("workflow_decisions_status_opened_idx").on(
      table.status,
      table.openedAt,
      table.id
    ),
  ]
);

/**
 * The recipients of a decision asked of more than one (a JSON workflow's
 * `grasp.decision` naming several, src/decisions/decisions.ts): each
 * `person:<id>`, `team:<id>` or `role:<role>`, any of whom may answer it,
 * the first answer the only one. Written once, with the decision; a
 * decision of one recipient has none here, its `deciders` alone saying
 * who answers.
 */
export const workflowDecisionRecipients = sqliteTable(
  "workflow_decision_recipients",
  {
    decisionId: text("decision_id")
      .notNull()
      .references(() => workflowDecisions.id),
    deciders: text().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.decisionId, table.deciders] }),
    // The decisions asked of someone (`waitingDecisions`).
    index("workflow_decision_recipients_deciders_idx").on(
      table.deciders,
      table.decisionId
    ),
  ]
);

/**
 * One-use confirmations of a person's answer to a decision
 * (src/decisions/confirmations.ts), minted by the trusted host decision UI
 * once the person confirmed exactly what they answer, and taken by the
 * answer that uses it, in the same batch. Only the token's SHA-256 is
 * kept. Each binds the person, the decision, the review context they saw
 * (`context_fingerprint`) and the normalized response they confirmed
 * (`response_fingerprint`), until `expires_at`.
 */
export const workflowDecisionConfirmations = sqliteTable(
  "workflow_decision_confirmations",
  {
    tokenHash: text("token_hash").primaryKey(),
    decisionId: text("decision_id")
      .notNull()
      .references(() => workflowDecisions.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    contextFingerprint: text("context_fingerprint").notNull(),
    responseFingerprint: text("response_fingerprint").notNull(),
    createdAt: timestamp("created_at").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
  },
  (table) => [
    // Minting again replaces the person's earlier one for the decision.
    index("workflow_decision_confirmations_decision_user_idx").on(
      table.decisionId,
      table.userId
    ),
    // Minting drops the expired ones.
    index("workflow_decision_confirmations_expires_idx").on(table.expiresAt),
  ]
);

/**
 * npm packages asked for an App (src/packages/requests.ts), one row per
 * request. What was asked never changes: the subject, the
 * graph's hash, and the review (`snapshot`: the lock and its findings, as
 * JSON). `status` moves from `pending` once, in one conditional update,
 * to a builder's decision (`approved`, `denied`), which keeps who made it,
 * when and why. A subject has one current approval: approving another
 * retires it (`retired`), still in force for what was built on it; the
 * clock's rescan revokes every row of a graph reported as malware, and an
 * App's removal withdraws its own (`revoked`,
 * `ended_at`, `ended_reason`). A decided row is never
 * deleted; a pending one is deleted when another request for the subject
 * takes its place, and its audit event keeps its ID and hash.
 */
export const dependencyRequests = sqliteTable(
  "dependency_requests",
  {
    id: text().primaryKey(),
    /**
     * Whose it is: an App (`app`, its ID). Workflows had packages of
     * their own until GRA-1662 (`workflow`, a workflow resource's ID);
     * nothing writes one now. No foreign key names the App, so a trigger
     * refuses a subject `apps` (or `workflow_resources`) lacks (migration
     * 0097).
     */
    subjectType: text("subject_type", { enum: ["app"] }).notNull(),
    subjectId: text("subject_id").notNull(),
    graphHash: text("graph_hash").notNull(),
    purpose: text().notNull(),
    snapshot: text().notNull(),
    /** How many packages it brings in all. */
    packages: integer().notNull(),
    findings: integer().notNull(),
    status: text({
      enum: ["pending", "approved", "denied", "retired", "revoked"],
    }).notNull(),
    requestedBy: text("requested_by").notNull(),
    /**
     * Written as null and read by nothing: the chats that asked are
     * `requested_in`'s. A migration of its own drops it once #3973's
     * migration of this database has merged.
     */
    requestedVia: text("requested_via", {
      mode: "json",
    }).$type<AgentProposer>(),
    /**
     * Every chat whose agent asked for it, the first included: each shows
     * its card and is told the decision. Null while no agent has asked.
     */
    requestedIn: text("requested_in", {
      mode: "json",
    }).$type<AgentProposer[]>(),
    requestedAt: timestamp("requested_at").notNull(),
    decidedBy: text("decided_by"),
    decidedAt: timestamp("decided_at"),
    reason: text(),
    /** When the approval was retired or revoked: null until then. */
    endedAt: timestamp("ended_at"),
    endedReason: text("ended_reason"),
    /**
     * When an approval was last scanned for malware and advisories by the
     * clock (src/packages/rescan.ts): null until it was.
     */
    malwareCheckedAt: timestamp("malware_checked_at"),
    /**
     * When the clock last tried to scan it, whatever came of it: one whose
     * scan keeps failing goes behind the others (src/packages/rescan.ts).
     * Null until it tried.
     */
    malwareAttemptedAt: timestamp("malware_attempted_at"),
    /**
     * The IDs of the advisories known of an approval's packages: those its
     * review showed as it was approved, and each a rescan told its
     * builders of since. Null while it isn't approved.
     */
    advisories: text({ mode: "json" }).$type<string[]>(),
  },
  (table) => [
    // One request waits per subject: a second pending row is refused.
    uniqueIndex("dependency_requests_pending_idx")
      .on(table.subjectType, table.subjectId)
      .where(sql`status = 'pending'`),
    // The approval a subject got last (its status, and what a new request
    // is compared with).
    index("dependency_requests_subject_idx").on(
      table.subjectType,
      table.subjectId,
      table.status,
      table.decidedAt
    ),
    // Whether a graph is in force: for anyone, as each App call's
    // admission asks of its release's graphs (release-in-force.ts),
    // or for a subject, as a proposal asks. Led by the graph, so neither
    // reads the requests of every App.
    index("dependency_requests_graph_idx").on(
      table.graphHash,
      table.status,
      table.subjectType,
      table.subjectId
    ),
    // The approvals the malware re-check is due to read: by when each was
    // last found clean, never checked first. Led by that time, not the
    // status, so the approvers' list of what is in force keeps reading the
    // subject index in its order.
    index("dependency_requests_malware_idx").on(
      table.malwareCheckedAt,
      table.status
    ),
  ]
);

/**
 * Whether the deployment is open to the company, in its one row (`id` is
 * `gate`; none yet is open). Grasp's staff close it while the company is
 * onboarding, and open it with their go: until then only the admins named
 * in `SIGN_IN` and staff sign in (src/onboarding/gate.ts). `threshold` is
 * how much of what Grasp needs to know (percent) makes it ready to open.
 */
export const onboardingGate = sqliteTable("onboarding_gate", {
  id: text().primaryKey(),
  closedAt: timestamp("closed_at"),
  threshold: integer().notNull(),
  /** When Grasp's go last opened it. */
  openedAt: timestamp("opened_at"),
  // `staff_ended_at`, when an admin ended the staff window that is gone
  // (staff-access.ts), is still in the table but no longer declared here,
  // so no statement of this release names it (Drizzle's select and insert
  // name every declared column): the release before reads it during the
  // rollout. Follow-up: drop onboarding_gate.staff_ended_at and
  // clients.staff_window once every organisation runs the
  // staff-access-switch release, in a hand-written migration: the
  // snapshots already lack both, so `db:generate` won't produce the drop.
  // Until then, no migration may rebuild this table (or `clients`): a
  // generated rebuild copies only the declared columns and would drop the
  // column silently, under the release that still reads it.
});

/**
 * Every command from Grasp's admin this core took, by its id
 * (`@grasp-os/shared/admin-command`): a command delivered again applies
 * once. Claimed before it applies and marked once it did; one that failed
 * is let go, so delivering it again applies it, and one claimed by a run
 * that died can be claimed again after a while.
 */
export const adminCommands = sqliteTable("admin_commands", {
  id: text().primaryKey(),
  type: text().notNull(),
  claimedAt: timestamp("claimed_at").notNull(),
  /** When it applied; null while it is being applied. */
  appliedAt: timestamp("applied_at"),
});

/**
 * The catalog entries an admin stopped offering (connections.ts): one row
 * each, by its source (`native` or `composio`) and its ID there. Nobody
 * starts connecting a hidden entry or uses a connection to it, admins
 * included, until an admin offers it again, which deletes its row.
 * Everything else is offered. Connections made before are kept.
 */
export const hiddenConnectors = sqliteTable(
  "hidden_connectors",
  {
    source: text({ enum: ["native", "composio", "connector"] }).notNull(),
    connectorId: text("connector_id").notNull(),
    hiddenBy: text("hidden_by").notNull(),
    hiddenAt: timestamp("hidden_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.source, table.connectorId] })]
);

/**
 * The classes of tools an admin changed (tool-classes.ts): one row each,
 * for whom it is on now (`who`: `nobody`, `everyone` or `teams`, then the
 * team IDs in `teams` as a JSON array). A class without a row is as
 * `defaultToolClassAudiences` has it.
 */
export const toolClassSettings = sqliteTable("tool_class_settings", {
  toolClass: text("tool_class").primaryKey(),
  who: text({ enum: ["nobody", "everyone", "teams"] }).notNull(),
  teams: text().notNull().default("[]"),
  changedBy: text("changed_by").notNull(),
  changedAt: timestamp("changed_at").notNull(),
});

/**
 * The company apps an admin pointed Stephen at (app-pointers.ts), by their
 * connection in connect: the resources his reads there may name, as a
 * JSON array (none is the whole app), and for whom it is on now (`who`,
 * then the team IDs in `teams` as a JSON array).
 */
export const appPointers = sqliteTable("app_pointers", {
  connectionId: text("connection_id").primaryKey(),
  resources: text().notNull().default("[]"),
  who: text({ enum: ["nobody", "everyone", "teams"] }).notNull(),
  teams: text().notNull().default("[]"),
  changedBy: text("changed_by").notNull(),
  changedAt: timestamp("changed_at").notNull(),
});

/**
 * The shared mailboxes an admin pointed Stephen at (shared-mailboxes.ts),
 * by address in lower case: for whom it is on now (`who`: `nobody`,
 * `everyone` or `teams`, then the team IDs in `teams` as a JSON array).
 */
export const sharedMailboxPointers = sqliteTable("shared_mailbox_pointers", {
  mailbox: text().primaryKey(),
  who: text({ enum: ["nobody", "everyone", "teams"] }).notNull(),
  teams: text().notNull().default("[]"),
  changedBy: text("changed_by").notNull(),
  changedAt: timestamp("changed_at").notNull(),
});

/**
 * A shared connection's one audience (connection-audiences.ts, GRA-1831,
 * GRA-2322): who may use it in chat, reach an App that read it (a
 * workflow shared on its own isn't checked yet, GRA-2333), and read in the Brain what agents read through it. One row per
 * shared connection an admin chose an audience for, by connect's
 * connection ID. `team_id` is the one team; null is everyone in the
 * company. No row is nobody. The table keeps the name it had when it
 * decided the Brain alone: renaming it would gain nothing for a copy.
 */
export const connectionAudiences = sqliteTable("connection_brain_audiences", {
  connectionId: text("connection_id").primaryKey(),
  teamId: text("team_id"),
  changedBy: text("changed_by").notNull(),
  changedAt: timestamp("changed_at").notNull(),
});

/**
 * Each record kept in the Brain from what agents read through a shared
 * connection (shared-reads.ts, GRA-1831), by its source's id under the
 * `connected` kind: written before the Brain is given the key, so every key
 * the Brain holds of a connection is named here, for its erasure to find.
 * `generation` is the connection's erasure generation it was kept in
 * (`connection_brain_erasures`); `read_at` when it was last read.
 */
export const connectionBrainReads = sqliteTable(
  "connection_brain_reads",
  {
    sourceId: text("source_id").primaryKey(),
    connectionId: text("connection_id").notNull(),
    generation: integer().notNull(),
    readAt: timestamp("read_at").notNull(),
  },
  (table) => [
    index("connection_brain_reads_connection_idx").on(
      table.connectionId,
      table.generation
    ),
  ]
);

/**
 * A capture its person forgot (capture-forgetting.ts), by its first key
 * (`source_id`, connection-capture-key.ts `captureIdOf`,
 * `<connection>/<hash>`): the generation its item's reads are keyed under
 * now (each one up names a key never used, as every older one was
 * forgotten and erased for good), whether that generation was forgotten
 * too (`forgotten`: nothing of the item is kept until its person chooses
 * otherwise), and, for one no person forgot but a choice to keep the item
 * again retired as it found a choice core's database lost
 * (`retired_from`), the generation that choice was made from, the last its
 * person forgot: so that choice, cut off, is finished when it is made
 * again, and nothing else ever moves on from it. Whether its erasure is
 * still owed (`erasing`: from the record until both of the Brain's stores
 * returned; nothing of the key is served meanwhile, and the clock finishes
 * it), and the connection's consent revision its generation opened at
 * (`revision`, `capture_consents`, 0 until a choice to keep it again). When
 * the clock last tried an erasure owed (`tried_at`), so it tries the one
 * tried longest ago first. Written before the Brain erases anything, with
 * its audit event, so a forget is recorded once and a retry knows it.
 * Hashes and IDs alone, never what was read. Kept through the
 * connection's disconnect, which closes every key of the connection
 * anyway, so a retried forget still answers as the first did; gone with
 * the person's erasure, once every erasure owed is finished.
 */
export const captureGenerations = sqliteTable(
  "capture_generations",
  {
    sourceId: text("source_id").primaryKey(),
    personId: text("person_id").notNull(),
    connectionId: text("connection_id").notNull(),
    generation: integer().notNull(),
    forgotten: integer({ mode: "boolean" }).notNull(),
    retiredFrom: integer("retired_from"),
    erasing: integer({ mode: "boolean" }).notNull(),
    revision: integer().notNull(),
    triedAt: timestamp("tried_at"),
  },
  (table) => [
    index("capture_generations_person_idx").on(table.personId),
    // Only the erasures owed: what a read of a person's captures withholds,
    // and what the clock finishes, never every forget there was.
    index("capture_generations_erasing_idx")
      .on(table.personId, table.connectionId)
      .where(sql`erasing = 1`),
    // The erasures owed, in the clock's order (the one tried longest ago
    // first, then by key), so a run reads its share with no sort.
    index("capture_generations_owed_idx")
      .on(table.triedAt, table.sourceId)
      .where(sql`erasing = 1`),
  ]
);

/**
 * Every choice on a person's own connection to keep a forgotten capture's
 * item again (capture-forgetting.ts `allowCapture`), one row per consent
 * revision of the connection, written with the choice and never changed:
 * the random token it drew (`consent`). A read is kept only if the
 * revision its call saw still holds the token it saw
 * (capture-generations.ts `captureIdAt`): so a later choice, on any item,
 * never costs a read under way of another item, while a revision a restore
 * of core's database lost, and a choice then took again, never matches.
 * IDs and tokens alone; gone with the person's erasure.
 */
export const captureConsents = sqliteTable(
  "capture_consents",
  {
    connectionId: text("connection_id").notNull(),
    revision: integer().notNull(),
    consent: text().notNull(),
    personId: text("person_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.connectionId, table.revision] }),
    index("capture_consents_person_idx").on(table.personId),
  ]
);

/**
 * The erasures of what the Brain kept from a shared connection
 * (shared-reads.ts, GRA-1831), one row per connection ever erased: the
 * generation the keys it keeps from now on are under (every older one is
 * erased or being erased), whether an erasure is under way (`erasing`,
 * which the clock completes), the request it serves (an audit event's
 * id), who asked and when (`actor`, an audit actor as JSON), how many
 * records it has erased so far, and whether a disconnect closed the
 * connection for good (`closed`: no audience is opened on it again).
 */
export const connectionBrainErasures = sqliteTable(
  "connection_brain_erasures",
  {
    connectionId: text("connection_id").primaryKey(),
    generation: integer().notNull(),
    erasing: integer({ mode: "boolean" }).notNull(),
    request: text().notNull(),
    actor: text().notNull(),
    requestedAt: timestamp("requested_at").notNull(),
    erased: integer().notNull(),
    closed: integer({ mode: "boolean" }).notNull().default(false),
  },
  (table) => [index("connection_brain_erasures_erasing_idx").on(table.erasing)]
);

/**
 * One row per connection, feed and place the Brain reads. Connect owns
 * the cursor, polls and retries. Core leases a page while applying it,
 * keeps counts for its audit event across retries and finishes pending
 * erasures before committing it. A dropped place is hidden immediately.
 *
 * A new Connect source opens a listing. Only a confirmed complete
 * listing closes it and sweeps older items. The sequence and source ID
 * live in brainSyncSequences. Core tracks the last delivered listing
 * for staff health (relistAt, relisting and relistSince).
 *
 * The older cursor, scheduling and catch-up fields are still part of
 * the stored schema. SDK sources have no kind and are never polled by Core.
 */
export const brainSyncSources = sqliteTable(
  "brain_sync_sources",
  {
    connectionId: text("connection_id").notNull(),
    feed: text().notNull(),
    place: text().notNull(),
    personId: text("person_id"),
    provider: text().notNull(),
    tenant: text(),
    account: text(),
    cursor: text(),
    listing: integer().notNull(),
    listingOpen: integer("listing_open", { mode: "boolean" }).notNull(),
    dueAt: timestamp("due_at").notNull(),
    leaseId: text("lease_id"),
    leaseUntil: timestamp("lease_until"),
    lastSuccessAt: timestamp("last_success_at"),
    lastError: text("last_error"),
    added: integer().notNull(),
    changed: integer().notNull(),
    removed: integer().notNull(),
    relistCursor: text("relist_cursor"),
    relisting: integer({ mode: "boolean" }).notNull(),
    relistAt: timestamp("relist_at").notNull(),
    relistSince: timestamp("relist_since"),
    leavesOwed: integer("leaves_owed", { mode: "boolean" }).notNull(),
    kind: text({ enum: ["mail", "file", "event"] }),
    dropped: integer({ mode: "boolean" }).notNull(),
    relistCatchUp: integer("relist_catch_up", { mode: "boolean" }).notNull(),
    seenIn: integer("seen_in"),
    lastErrorAt: timestamp("last_error_at"),
    picksVersion: integer("picks_version"),
    throttled: integer().notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.connectionId, table.feed, table.place] }),
    index("brain_sync_sources_due_idx").on(table.dueAt),
    // The live places of shared connections, read with every read of the
    // Brain (connection-audiences.ts `sharedPlacesRead`).
    index("brain_sync_sources_person_idx").on(table.personId, table.dropped),
  ]
);

/**
 * Each item Brain sync handed the Brain (brain-sync.ts), by connection,
 * sync and the provider's ID of it (unique within the connection), the
 * place whose source added it (`place`): its source's key under `sync:`
 * (`key`, its `generation` the key's middle part, one up each time the
 * item leaves the Brain, so a key erased is never added to again), the
 * store it is in now (`own`, `shared`, or null when it is in neither),
 * the change last added (null while an add is under way), the Brain's
 * version of it as last answered, a hash of the provider's change marker
 * it was added at (`marker`), the item it is part of (an attachment's
 * message), the listing that last named it, and the key it is leaving
 * (`leaving`, in the store `leavingStore`): named here before the Brain
 * erases it, so an erase a stopped run left is finished on its next read,
 * and a disconnect's erasure finds it. Never its readers: each
 * page gives them to the Brain again, so nothing here names a person.
 * Core names a key here before the Brain is given it, so a disconnect's
 * erasure finds every key it gave.
 */
export const brainSyncItems = sqliteTable(
  "brain_sync_items",
  {
    connectionId: text("connection_id").notNull(),
    feed: text().notNull(),
    itemId: text("item_id").notNull(),
    place: text().notNull(),
    key: text().notNull(),
    generation: integer().notNull(),
    store: text({ enum: ["own", "shared"] }),
    change: text(),
    version: integer(),
    marker: text(),
    partOf: text("part_of"),
    listing: integer().notNull(),
    leaving: text(),
    leavingStore: text("leaving_store", { enum: ["own", "shared"] }),
    savedAt: timestamp("saved_at"),
  },
  (table) => [
    primaryKey({ columns: [table.connectionId, table.feed, table.itemId] }),
    index("brain_sync_items_store_idx").on(table.connectionId, table.store),
    index("brain_sync_items_leaving_idx").on(
      table.connectionId,
      table.feed,
      table.leaving
    ),
    index("brain_sync_items_place_idx").on(
      table.connectionId,
      table.feed,
      table.place
    ),
    index("brain_sync_items_part_of_idx").on(
      table.connectionId,
      table.feed,
      table.partOf
    ),
  ]
);

/**
 * What a source's names-only relist (brain-sync.ts) found unknown, held
 * without content, or at another version than held, by the provider's ID:
 * fetched once in full after that listing, then forgotten. Emptied when a
 * relist starts, so a relist catches up at most once.
 */
export const brainSyncCatchUps = sqliteTable(
  "brain_sync_catch_ups",
  {
    connectionId: text("connection_id").notNull(),
    feed: text().notNull(),
    place: text().notNull(),
    itemId: text("item_id").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.connectionId, table.feed, table.place, table.itemId],
    }),
  ]
);

/**
 * The places of a shared connection's sync an admin last picked, or of a
 * person's own connection's sync the places its account lists (a
 * mailbox's folders, as connect's last whole listing found them), as core
 * hid what they no longer name (brain-sync.ts `hideUnpickedPlaces`): the
 * version (connect's, one up with each save or listing; one that lands
 * late, after a newer one, changes nothing) and the places, as a JSON
 * array. Whose they are (`personId`): the connection's person for a
 * listing of their own, null for an admin's picks, so neither stands in
 * for the other, and a person's go with their erasure. What starts a
 * source of a declared sync at a place: core keeps a place's row only
 * while this names it, checked in the statement that adds the row, so a
 * page read before an un-pick never makes the place readable again.
 */
export const brainSyncPicks = sqliteTable(
  "brain_sync_picks",
  {
    connectionId: text("connection_id").notNull(),
    feed: text().notNull(),
    version: integer().notNull(),
    places: text().notNull(),
    personId: text("person_id"),
  },
  (table) => [primaryKey({ columns: [table.connectionId, table.feed] })]
);

/**
 * The last page core applied of each place of a declared sync
 * (brain-sync.ts `applyBrainPage`), by its place's row in
 * `brainSyncSources`, written in the batch that ends the page and gone
 * with that row: its sequence, which connect's index of the place only
 * moves on, a page of that sequence or older changing nothing; the source
 * at connect that read it (`source`, connect's ID, compared for equality
 * alone), a page of another opening a listing of the place, its index
 * new. None before the first page is applied.
 */
export const brainSyncSequences = sqliteTable(
  "brain_sync_sequences",
  {
    connectionId: text("connection_id").notNull(),
    feed: text().notNull(),
    place: text().notNull(),
    sequence: integer().notNull(),
    source: text().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.connectionId, table.feed, table.place] }),
  ]
);

/**
 * The connections a disconnect closed for Brain sync (brain-sync.ts),
 * one row each, kept for good: nothing is synced or named under one again.
 * The disconnect it serves (connect's event's id), who disconnected and
 * when (`actor`, an audit actor as JSON, cleared once the erasure it owed
 * ended and its event was written), whether erasing what it synced
 * into the shared store is under way (`erasing`, which the clock
 * completes), and how many sources it erased.
 */
export const brainSyncDisconnects = sqliteTable(
  "brain_sync_disconnects",
  {
    connectionId: text("connection_id").primaryKey(),
    request: text().notNull(),
    actor: text(),
    requestedAt: timestamp("requested_at").notNull(),
    erasing: integer({ mode: "boolean" }).notNull(),
    erased: integer().notNull(),
    /** The run that holds the erase, until when: its token (brain-sync.ts `takeErasure`). */
    leaseId: text("lease_id"),
    leaseUntil: timestamp("lease_until"),
  },
  (table) => [index("brain_sync_disconnects_erasing_idx").on(table.erasing)]
);

/**
 * The company's agents an admin made or changed (agents.ts): one row per
 * agent, by the ID its permissions, audit events and instruction file name.
 * `face` is its look, `orb-<palette>`; `job` one line on what it is
 * for (what an agent is told is its instruction file in the Brain,
 * instruction-files.ts); `modelRole` the role it asks the gateway for, or
 * null for the model a chat would use anyway; `state` whether it answers.
 * No row for the first agent, the organization's: as Grasp ships it.
 */
export const agents = sqliteTable(
  "agents",
  {
    id: text().primaryKey(),
    name: text().notNull(),
    /**
     * The name as two agents may not share it (`agentNameKey`): folded
     * by core, since SQLite's `lower` folds ASCII letters alone. Written
     * with every name.
     */
    nameKey: text("name_key"),
    // Only ever `orb-<palette>`: every write is checked against
    // `agentInputSchema`, and migration 0353 gave each older look one.
    face: text().$type<AgentFace>().notNull(),
    job: text().notNull(),
    modelRole: text("model_role", { enum: modelRoles }),
    /** The model its turns use, `<provider>/<model>`; null: the asker's own. */
    model: text(),
    /**
     * `deleted`: an admin deleted it. Its row stays, so a chat that still
     * names it is refused its turn and never read as an agent nobody
     * made, which takes one; its name's key is cleared, free for another.
     */
    state: text({ enum: ["on", "paused", "deleted"] }).notNull(),
    /**
     * The person whose own agent it is (agents.ts): only they see, ask
     * and change it, and it goes when they are erased. Null: one of the
     * company's. Its name's key is null, as two people may each call
     * theirs the same.
     */
    ownerId: text("owner_id"),
    /**
     * When its owner offered a person's own agent to the company, for its
     * admins to take on (agent-builder.ts, `adoptAgent`); null for none.
     */
    offeredAt: timestamp("offered_at"),
    madeBy: text("made_by").notNull(),
    madeAt: timestamp("made_at").notNull(),
    changedBy: text("changed_by").notNull(),
    changedAt: timestamp("changed_at").notNull(),
  },
  (table) => [
    // No two agents answer to one name, however it is capitalised: people
    // say which agent they mean by it.
    uniqueIndex("agents_name_key_idx").on(table.nameKey),
    // A person's own agents, and dropping them when they are erased.
    index("agents_owner_idx")
      .on(table.ownerId)
      .where(sql`${table.ownerId} IS NOT NULL`),
  ]
);

/**
 * Whether one of the company's agents answers at all, and for whom
 * (agent-reach.ts): one row per agent an admin set it for, by the agent's
 * ID. `who` is `nobody`, `everyone`, `teams` (the team IDs in `teams`),
 * or `maker`: the person the agent's `made_by` names, alone. The
 * organization's own agent keeps `stephen_reach`. No row: on, for
 * everyone, as the organization's agent is until an admin changes it.
 */
export const agentReach = sqliteTable("agent_reach", {
  agentId: text("agent_id").primaryKey(),
  on: integer({ mode: "boolean" }).notNull(),
  who: text({ enum: ["nobody", "everyone", "teams", "maker"] }).notNull(),
  teams: text().notNull().default("[]"),
  changedBy: text("changed_by").notNull(),
  changedAt: timestamp("changed_at").notNull(),
});

/**
 * An agent's wake-ups (agent-wakes.ts): when it takes a turn nobody asked
 * for, at the times `cron` names in `time_zone`, for the person
 * `person_id`, with the opening line an admin wrote as its question. Such
 * a turn only read; nothing fires them now. `next_at` is the next time
 * it fires, moved on as it fires, so one time fires once. `last_at` and
 * `last_outcome` say how its last fire went: `started`, or the code of
 * why it didn't.
 */
export const agentWakes = sqliteTable(
  "agent_wakes",
  {
    id: text().primaryKey(),
    agentId: text("agent_id").notNull(),
    cron: text().notNull(),
    timeZone: text("time_zone").notNull(),
    personId: text("person_id").notNull(),
    opening: text().notNull(),
    state: text({ enum: ["on", "paused"] }).notNull(),
    nextAt: timestamp("next_at"),
    lastAt: timestamp("last_at"),
    lastOutcome: text("last_outcome"),
    madeBy: text("made_by").notNull(),
    madeAt: timestamp("made_at").notNull(),
    changedBy: text("changed_by").notNull(),
    changedAt: timestamp("changed_at").notNull(),
  },
  (table) => [
    index("agent_wakes_agent_idx").on(table.agentId),
    // Dropping a person's when they are erased.
    index("agent_wakes_person_idx").on(table.personId),
    // The clock's read of what is due.
    index("agent_wakes_next_idx")
      .on(table.nextAt)
      .where(sql`${table.nextAt} IS NOT NULL`),
  ]
);

/**
 * The documents an admin gave an agent to answer from
 * (agent-documents.ts): the text core read from each file, never the file
 * itself, which nothing keeps. The agent reads the text in any chat it
 * answers, as its code read it. Gone with the agent.
 */
export const agentDocuments = sqliteTable(
  "agent_documents",
  {
    id: text().primaryKey(),
    agentId: text("agent_id").notNull(),
    name: text().notNull(),
    type: text().$type<ChatFileType>().notNull(),
    /** The file's size, in bytes. */
    bytes: integer().notNull(),
    text: text().notNull(),
    addedBy: text("added_by").notNull(),
    addedAt: timestamp("added_at").notNull(),
  },
  (table) => [
    // No two of an agent's documents share a name: the agent is told
    // them by name.
    uniqueIndex("agent_documents_name_idx").on(table.agentId, table.name),
  ]
);

/**
 * The apps an agent may use (agent-apps.ts), by catalog entry
 * (`<source>:<id>`). An agent with no row uses any app its classes allow,
 * as before agents had apps; one with rows, only those `on`. A `removed`
 * row keeps an app someone took off from coming back when its apps are
 * worked out again. Gone with the agent.
 */
export const agentApps = sqliteTable(
  "agent_apps",
  {
    agentId: text("agent_id").notNull(),
    app: text().notNull(),
    name: text().notNull(),
    state: text({ enum: ["on", "removed"] }).notNull(),
    source: text({ enum: ["instructions", "person"] }).notNull(),
    changedBy: text("changed_by").notNull(),
    changedAt: timestamp("changed_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.agentId, table.app] })]
);

/**
 * How an agent narrows a class of tools the company turned on
 * (agent-reach.ts): one row per agent and class an admin changed.
 * `asClass`: as the company has the class. It only narrows: the class
 * gate checks the company's setting and the app's first. No row: as the
 * class is.
 */
export const agentToolClasses = sqliteTable(
  "agent_tool_classes",
  {
    agentId: text("agent_id").notNull(),
    toolClass: text("tool_class").notNull(),
    who: text({ enum: ["asClass", "nobody", "everyone", "teams"] }).notNull(),
    teams: text().notNull().default("[]"),
    changedBy: text("changed_by").notNull(),
    changedAt: timestamp("changed_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.agentId, table.toolClass] })]
);

/**
 * Settings › Chat apps, as a whole (stephen-reach.ts): one row, `stephen`,
 * once an admin changed it: whether he answers in chat apps at all, and
 * for whom (`who` and `teams`, as in `tool_class_settings`). No row: on,
 * for everyone.
 */
export const stephenReach = sqliteTable("stephen_reach", {
  id: text().primaryKey(),
  on: integer({ mode: "boolean" }).notNull(),
  who: text({ enum: ["nobody", "everyone", "teams"] }).notNull(),
  teams: text().notNull().default("[]"),
  changedBy: text("changed_by").notNull(),
  changedAt: timestamp("changed_at").notNull(),
});

/**
 * The places Stephen works in that an admin changed (stephen-reach.ts):
 * one row per chat platform, by its adapter's name. `who` narrows who
 * reaches him there (`asStephen`: as for him as a whole); `acts` says
 * whether he does things there or only answers. No row: as Stephen, and
 * he acts.
 */
export const stephenPlaces = sqliteTable("stephen_places", {
  place: text().primaryKey(),
  who: text({ enum: ["asStephen", "nobody", "everyone", "teams"] }).notNull(),
  teams: text().notNull().default("[]"),
  acts: integer({ mode: "boolean" }).notNull(),
  changedBy: text("changed_by").notNull(),
  changedAt: timestamp("changed_at").notNull(),
});

/**
 * Apps people asked Grasp to add, as the catalog doesn't have them
 * (app-requests.ts): one row each, by its name in lower case, so the
 * same app asked for twice is one request.
 */
export const appRequests = sqliteTable(
  "app_requests",
  {
    id: text().primaryKey(),
    name: text().notNull(),
    nameKey: text("name_key").notNull(),
    why: text(),
    url: text(),
    requestedBy: text("requested_by").notNull(),
    requestedAt: timestamp("requested_at").notNull(),
  },
  (table) => [
    uniqueIndex("app_requests_name_key_idx").on(table.nameKey),
    index("app_requests_requested_at_idx").on(table.requestedAt),
  ]
);

/**
 * Everyone who asked for an app after the first to ask for it
 * (catalog-requests.ts), once each: the first is on the request itself
 * (`requested_by`).
 */
export const appRequestAskers = sqliteTable(
  "app_request_askers",
  {
    requestId: text("request_id").notNull(),
    userId: text("user_id").notNull(),
    askedAt: timestamp("asked_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.requestId, table.userId] })]
);

/**
 * A person's ask to share one of their own skills with the company or one
 * of their teams (skill-shares.ts, GRA-1754, GRA-1844). `text` is the exact
 * `SKILL.md` they asked to share, kept only while it waits: an admin
 * decides that text and no other (`skillDecisions` takes it on).
 * `audience` is whom for: `company`, or `team:<teamId>` (brain.ts
 * `audienceKeyOf`); nullable only as the column was added, and a row
 * without one is never decided or listed, never read as the company's. At
 * most one waits per person, name and audience; asking again, deleting the
 * skill or being removed takes the waiting one away, so a decision on it
 * is refused, and one for a team is decided only while its person is in
 * that team.
 */
export const skillShares = sqliteTable(
  "skill_shares",
  {
    id: text().primaryKey(),
    name: text().notNull(),
    text: text(),
    requestedBy: text("requested_by").notNull(),
    requestedAt: timestamp("requested_at").notNull(),
    status: text({ enum: ["pending", "approved", "declined"] }).notNull(),
    decidedBy: text("decided_by"),
    decidedAt: timestamp("decided_at"),
    audience: text(),
  },
  (table) => [
    uniqueIndex("skill_shares_waiting_idx")
      .on(table.requestedBy, table.name, table.audience)
      .where(sql`status = 'pending'`),
    index("skill_shares_status_idx").on(table.status, table.requestedAt),
  ]
);

/**
 * The admins' decisions on the shared skills, the one record of what
 * should be live (skill-shares.ts): numbered per audience and name
 * (`seq`), the latest is what the Brain follows, an approved share's text
 * (`share_id`) or a retirement (none). `audience` as `skillShares`'s: a
 * row without one is never reconciled, never read as the company's. `text` is what the decision writes, kept with it so
 * an erasure of the asker never takes a decision's text away. `outcome` is
 * what became of it in the Brain, recorded once by the reconciler:
 * `landed` at `version`, or `superseded` by a later decision before it
 * did; null while it is on its way.
 */
export const skillDecisions = sqliteTable(
  "skill_decisions",
  {
    id: text().primaryKey(),
    name: text().notNull(),
    seq: integer().notNull(),
    shareId: text("share_id"),
    text: text().notNull(),
    decidedBy: text("decided_by"),
    decidedAt: timestamp("decided_at").notNull(),
    outcome: text({ enum: ["landed", "superseded"] }),
    version: integer(),
    audience: text(),
  },
  (table) => [
    uniqueIndex("skill_decisions_sequence_idx").on(
      table.audience,
      table.name,
      table.seq
    ),
    index("skill_decisions_share_idx").on(table.shareId),
    index("skill_decisions_open_idx")
      .on(table.audience, table.name)
      .where(sql`outcome IS NULL`),
  ]
);

/**
 * The names of their own skills people deleted for good: no ask of one is
 * written from then on (skill-shares.ts). The name can't be used again
 * (the Brain closes its key), so the row is never taken back; it goes with
 * its person's erasure.
 */
export const skillDeletions = sqliteTable(
  "skill_deletions",
  {
    personId: text("person_id").notNull(),
    name: text().notNull(),
  },
  (table) => [primaryKey({ columns: [table.personId, table.name] })]
);

/**
 * Every version of core an isolate has seen running (src/platform-updates.ts),
 * each recorded once: the insert of a version not here is audited as
 * `platform.updated` in the same batch.
 */
export const platformVersions = sqliteTable("platform_versions", {
  versionId: text("version_id").primaryKey(),
  recordedAt: timestamp("recorded_at").notNull(),
});

/**
 * What core tells a person in the product (src/notifications.ts): that an
 * admin asked them one of the brain's open questions (`gap_asked`,
 * src/brain-gaps.ts), that a schedule trigger of theirs stopped
 * (`trigger_stopped`), that someone else made another version of a
 * workflow their triggers start live (`trigger_workflow_changed`), that
 * connect stopped hearing a source their
 * triggers listen to (`events_stopped`) or began leaving out its records
 * that don't fit (`events_dropped`), or stopped reading a source the Brain
 * syncs on a connection they own (`brain_sync_stopped`) or a company one
 * they administer (`company_brain_sync_stopped`), that packages of an App they
 * build were revoked as malware
 * (`package_revoked`), or what an App told them (`app_message`). A
 * `gap_asked` row has its gap alone, one per person and gap, unread again
 * each time the gap is asked. The person's rows read over 30 days ago go
 * when they next read, and all of them when they are removed from the
 * organization.
 */
export const notifications = sqliteTable(
  "notifications",
  {
    id: text().primaryKey(),
    personId: text("person_id").notNull(),
    type: text({
      enum: [
        "gap_asked",
        "trigger_stopped",
        "trigger_workflow_changed",
        "package_revoked",
        "package_advisory",
        "events_stopped",
        "events_dropped",
        "app_message",
        "brain_sync_stopped",
        "company_brain_sync_stopped",
      ],
    }).notNull(),
    appId: text("app_id"),
    workflowId: text("workflow_id"),
    /** The gap a `gap_asked` row asks about: its brain record id. */
    gapId: text("gap_id"),
    createdAt: timestamp("created_at").notNull(),
    /** When it last changed. */
    updatedAt: timestamp("updated_at").notNull(),
    readAt: timestamp("read_at"),
    /**
     * The schedule trigger a `trigger_stopped` row says stopped
     * (workflows/schedule-triggers.ts), or a trigger of the person's whose
     * workflow a `trigger_workflow_changed` row says changed; its
     * `workflow_id` is the workflow resource the trigger starts.
     */
    triggerId: text("trigger_id"),
    /**
     * The package version a `package_revoked` row says was reported as
     * malware, and the advisory that reported it
     * (packages/rescan.ts); its `app_id` is the App whose packages were
     * revoked.
     */
    packageName: text("package_name"),
    packageVersion: text("package_version"),
    advisory: text(),
    /**
     * Where a row of a stopped source (`events_stopped`,
     * `brain_sync_stopped`, `company_brain_sync_stopped`) says connect
     * stopped hearing events, or an `events_dropped` row that it began
     * leaving out records that don't fit (notifications.ts): the connection, the event type, the
     * part of it (a mailbox, a drive; null for the account's own), and,
     * for a stop, why (`EventsStopReason`: the provider refused access,
     * or its reads kept failing, and for what cause).
     */
    connectionId: text("connection_id"),
    eventType: text("event_type"),
    eventResource: text("event_resource"),
    stopReason: text("stop_reason", { enum: eventsStopReasons }),
    /**
     * What an `app_message` row's App told the person
     * (app-notifications.ts): its title and its body (null for none); its
     * `app_id` is the App, which it opens.
     */
    title: text(),
    body: text(),
  },
  (table) => [
    // A person's list, latest first.
    index("notifications_person_idx").on(
      table.personId,
      table.updatedAt,
      table.id
    ),
    // One unread row per person, kind, App and workflow, and the unread count.
    uniqueIndex("notifications_unread_idx")
      .on(table.personId, table.type, table.appId, table.workflowId)
      .where(sql`read_at IS NULL`),
    // What an App sent in the last hour: its hourly limit.
    index("notifications_app_sent_idx")
      .on(table.appId, table.createdAt)
      .where(sql`type = 'app_message'`),
    // A person's one notice of a gap, however often it is asked.
    uniqueIndex("notifications_gap_idx")
      .on(table.personId, table.gapId)
      .where(sql`gap_id IS NOT NULL`),
  ]
);

/**
 * What a person set aside of what waits on them (waiting-rpc.ts): an item
 * of their feed, by its ID there, snoozed, dismissed or answered. Only
 * theirs, never read for anyone else. Expired snoozes are pruned on read
 * or write. Dismissals stay until the person reopens the notice or it
 * is deleted. A fresh announcement of dropped events starts open.
 */
export const homeItemState = sqliteTable(
  "home_item_state",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    itemId: text("item_id").notNull(),
    status: text("status", {
      enum: ["snoozed", "dismissed", "sent"],
    }).notNull(),
    /** Until when a snoozed item stays aside; null once dismissed or answered. */
    snoozeUntil: timestamp("snooze_until"),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.itemId] }),
    index("idx_home_item_state_user_status").on(
      table.userId,
      table.status,
      table.snoozeUntil
    ),
    check(
      "home_item_state_status_check",
      sql`status IN ('snoozed', 'dismissed', 'sent')`
    ),
  ]
);

/**
 * People whose personal mail or calendar received new/changed items during
 * `brain.sync` and are queued for a debounced background Home brief refresh
 * by the dedicated `home.auto_refresh` clock task (`home-auto-refresh.ts`). Holds
 * only the user's ID, when their next refresh may run (`due_at`, preserving
 * FIFO order unless rescheduled for cooldown/busy), and when their latest
 * sync mark landed (`marked_at`, so mail arriving mid-refresh is never
 * deleted on completion). Deleted once processed or when the person is
 * removed or erased.
 */
export const homeBriefDue = sqliteTable(
  "home_brief_due",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    dueAt: timestamp("due_at").notNull(),
    markedAt: timestamp("marked_at").notNull(),
  },
  (table) => [index("idx_home_brief_due_at").on(table.dueAt)]
);

/**
 * The deployment's stores, one per App (`app_default_stores`,
 * src/data-stores.ts): an inventory, never a copy of their records. Each
 * store's records, receipts and outbox live in its own Durable Object
 * (src/data-store.ts), named by this ID, which the host mints and which no
 * App, workflow or run ID becomes. `physical_namespace_role` says which
 * namespace of objects holds it. A deleted store
 * keeps its row, with `deleted_at` set, and is never served again.
 */
export const businessStores = sqliteTable("business_stores", {
  id: text().primaryKey(),
  /**
   * The builder whose seal created it. It gives them nothing: the App's
   * roles decide who reaches the store. Who owns each record is the
   * record's own `_ownerId`, never this.
   */
  ownerId: text("owner_id").notNull(),
  physicalNamespaceRole: text("physical_namespace_role", {
    enum: ["data_store"],
  }).notNull(),
  createdAt: timestamp("created_at").notNull(),
  deletedAt: timestamp("deleted_at"),
  /**
   * When a deletion of the store began, if one is in flight: set before
   * its object is closed, only while no sealed release binds the store,
   * and while set (for `storeClosingMs`) no seal binds it and no version
   * bound to it is made current (data-stores.ts, app-releases.ts,
   * apps.ts). Cleared, by its owner alone, if the close is refused; a
   * deletion finished sets `deletedAt`.
   */
  closingAt: timestamp("closing_at"),
  /** The deletion that set `closingAt`: only it closes the store, or clears the mark. */
  closingOwner: text("closing_owner"),
});

/**
 * The deployment's independent workflows (spec 3, 13.2, 24;
 * src/workflow-resources.ts): each a resource of its own, owned by the
 * person who created it, never by an App, so nothing done to an App
 * (sharing, grouping, deleting) reaches it. Its ID is minted at random by
 * the host; its name is fixed at creation and unique among every workflow
 * there has been, deleted ones included, until an admin releases a deleted
 * one's name (`name_released_at`, GRA-562): then a new workflow may take
 * it. `current_version` is the version published last. A deleted workflow
 * keeps its row, with `deleted_at` set, and is never served again.
 */
export const workflowResources = sqliteTable(
  "workflow_resources",
  {
    id: text().primaryKey(),
    name: text().notNull(),
    ownerId: text("owner_id").notNull(),
    currentVersion: integer("current_version"),
    createdAt: timestamp("created_at").notNull(),
    deletedAt: timestamp("deleted_at"),
    /**
     * Moves on with every change of who may start or follow it: its members,
     * and grants and revocations of permissions on it or of it
     * (workflow-starts.ts). A start admitted under one generation is refused
     * once it moved, so no start lands on authority that changed under it.
     */
    policyGeneration: integer("policy_generation").notNull().default(1),
    /**
     * The parameter revision in force (`workflow_resource_params`): 0 while
     * no value was ever set. Every edit names the revision it read and
     * moves it on; a start freezes the values of the revision it read, and
     * is refused if an edit landed in between (workflow-starts.ts).
     */
    configRevision: integer("config_revision").notNull().default(0),
    /**
     * When an admin released the name of this deleted workflow, and who: it
     * no longer holds the name, which a new workflow may take. Set once, on
     * a deleted row only, and never cleared; the row is never live again
     * (migration 0107's triggers).
     */
    nameReleasedAt: timestamp("name_released_at"),
    nameReleasedBy: text("name_released_by"),
    /**
     * Its owner lets people ask Stephen to start it in a chat app: he may
     * offer it on a card to anyone who could start it themselves, and the
     * press starts it as them (channels/workflow-offers.ts). Off until the
     * owner turns it on.
     */
    askable: integer({ mode: "boolean" }).notNull().default(false),
    /**
     * The name people gave it, shown where `name` would be; null for none.
     * `name` stays the key everything references.
     */
    title: text(),
    /**
     * Moves on whenever what its draft is over may have changed: its live
     * version, and its deletion (a trigger, migration
     * 0304), so its draft's object follows at its next call
     * (draft-store.ts, the fence), whichever release made the change.
     */
    draftGeneration: integer("draft_generation").notNull().default(0),
    /**
     * Who made its live version live, and from which draft revision, as
     * its draft's object follows it (draft-store.ts, the fence): set in
     * the batch that makes a version live, after the trigger that clears
     * both whenever `current_version` changes, so a release that sets
     * neither leaves them null.
     */
    draftFromRevision: integer("draft_from_revision"),
    draftMadeLiveBy: text("draft_made_live_by", { mode: "json" }).$type<{
      personId: string;
      actor: AuditActor;
    }>(),
    /**
     * When its draft's object was erased after its deletion
     * (draft-erasures.ts); null while that is owed, or for a live
     * workflow.
     */
    draftErasedAt: timestamp("draft_erased_at"),
    /** When the clock last tried and failed to erase it: the others go first. */
    draftEraseTriedAt: timestamp("draft_erase_tried_at"),
  },
  (table) => [
    // Listing reads a person's own workflows by owner (`listWorkflowResources`).
    index("workflow_resources_owner_idx").on(table.ownerId),
    // Unique among the workflows that hold their name: every one but those
    // whose name was released.
    uniqueIndex("workflow_resources_name_unique")
      .on(table.name)
      .where(sql`name_released_at IS NULL`),
    // Every read by name, released holders' included
    // (`requireUnreleasedVersion`, `releaseWorkflowName`): the partial
    // index above serves only those that say `name_released_at IS NULL`.
    index("workflow_resources_name_released").on(
      table.name,
      table.nameReleasedAt
    ),
    // The newest live workflows, whose bindings wait on an admin's approval
    // in the Inbox (binding-requests.ts): read in order a page at a time,
    // deleted and unpublished ones never.
    index("workflow_resources_live_idx")
      .on(table.createdAt, table.id)
      .where(sql`deleted_at IS NULL AND current_version IS NOT NULL`),
  ]
);

/**
 * A client's own connector (client-connectors.ts): its draft is its own
 * object's (connector-draft.ts), this row only what is read across
 * connectors. `id` is `cc_` and 32 hex digits, which its connector's name
 * and provider equal, so neither is stored; `title` is what people call
 * it. Its company's builders write it, as they make Apps (`canBuild`).
 */
export const clientConnectors = sqliteTable("client_connectors", {
  id: text().primaryKey(),
  title: text().notNull(),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at").notNull(),
  deletedAt: timestamp("deleted_at"),
  deletedBy: text("deleted_by"),
  /**
   * Moves on whenever what its draft is over may have changed: its
   * deletion (a trigger), so its draft's object follows at its next call
   * (draft-store.ts, the fence), whichever release made the change.
   */
  draftGeneration: integer("draft_generation").notNull().default(0),
  /**
   * When its draft's object was erased after its deletion
   * (draft-erasures.ts); null while that is owed, or for a live one.
   */
  draftErasedAt: timestamp("draft_erased_at"),
  /** When the clock last tried and failed to erase it: the others go first. */
  draftEraseTriedAt: timestamp("draft_erase_tried_at"),
});

/**
 * Each published version of a workflow: written once, by its publication,
 * and never changed. `version` counts publications from 1;
 * `contract_version` is the semantic version publication gives its
 * contract, unique per workflow, so a semantic version always names the
 * same content. `definition` is its definition's canonical JSON, as
 * published (at most the format's 1 MiB), its `$schema` its format,
 * `contract` the canonical JSON of its input, output
 * and parameter schemas, and `manifest` the canonical JSON of what the
 * version pins: its definition, contract, build and the exact versions its
 * bindings resolved to (also in `sdk_resource_bindings`), each with its
 * SHA-256. Expressions are compiled into the build, so its hash covers
 * them: no evaluator is pinned beside it.
 */
export const workflowResourceVersions = sqliteTable(
  "workflow_resource_versions",
  {
    workflowResourceId: text("workflow_resource_id")
      .notNull()
      .references(() => workflowResources.id),
    version: integer().notNull(),
    /**
     * The semantic version publication gives the version's contract (its
     * catalog key's), unique per workflow.
     */
    contractVersion: text("contract_version").notNull(),
    definition: text().notNull(),
    /** The SHA-256 of `definition`. */
    definitionHash: text("definition_hash").notNull(),
    contract: text().notNull(),
    contractHash: text("contract_hash").notNull(),
    manifest: text().notNull(),
    manifestHash: text("manifest_hash").notNull(),
    authorId: text("author_id").notNull(),
    createdAt: timestamp("created_at").notNull(),
    /**
     * The seal whose references (`sdk_artifact_refs`) keep its build's
     * artifacts (src/sealed-artifacts.ts). Null for a version published
     * before seals, which this release refuses, to publish again.
     */
    sealId: text("seal_id"),
    /**
     * What people call it, `YY.MM.N`, as an App's version
     * (`app_versions.label`): given in the batch that first makes it live
     * (src/workflow-publish.ts). Null for a version never live.
     */
    label: text(),
  },
  (table) => [
    primaryKey({ columns: [table.workflowResourceId, table.version] }),
    uniqueIndex("workflow_resource_versions_contract_version").on(
      table.workflowResourceId,
      table.contractVersion
    ),
    uniqueIndex("workflow_resource_versions_label").on(
      table.workflowResourceId,
      table.label
    ),
  ]
);

/**
 * Whom each workflow is shared with (src/workflow-resources.ts): a person
 * (`member_type` `person`, `member_id` their user ID) or a team, in role
 * `user` or `builder`.
 * Sharing again changes the role; unsharing deletes the row; who did
 * which is in the audit log. Its owner has no row.
 */
export const workflowResourceMembers = sqliteTable(
  "workflow_resource_members",
  {
    workflowResourceId: text("workflow_resource_id")
      .notNull()
      .references(() => workflowResources.id),
    memberType: text("member_type", { enum: ["person", "team"] }).notNull(),
    memberId: text("member_id").notNull(),
    role: text({ enum: ["user", "builder"] }).notNull(),
    addedBy: text("added_by").notNull(),
    addedAt: timestamp("added_at").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.workflowResourceId, table.memberType, table.memberId],
    }),
    index("workflow_resource_members_member_idx").on(
      table.memberType,
      table.memberId
    ),
  ]
);

/**
 * Independent triggers (spec 15, 24; src/trigger-resources.ts): what
 * starts one workflow on its own, at the version live as each run starts
 * (a system event, a connector event, a webhook, a schedule, mail to its
 * address), owned by whoever created it, never by the workflow's owner or
 * an App, and configured once, as it is created: a trigger has no
 * versions. `enabled` false, or `deleted_at`, stops future starts, never
 * runs already started. Its starts need a permission of its own (`start`
 * on the workflow) like any other subject's.
 */
export const triggerResources = sqliteTable(
  "trigger_resources",
  {
    id: text().primaryKey(),
    ownerId: text("owner_id").notNull(),
    kind: text({
      enum: ["connector", "webhook", "schedule", "email"],
    }).notNull(),
    enabled: integer({ mode: "boolean" }).notNull(),
    createdAt: timestamp("created_at").notNull(),
    deletedAt: timestamp("deleted_at"),
    /**
     * For an email trigger: the tag it receives mail at, after the `+` in
     * the organization's inbox (workflows/inbound-email.ts), `t-` and 128
     * random bits (workflows/email-addresses.ts), set as it is created and
     * never changed, and set to null as it is deleted; null for any other
     * kind. Unlike its ID, shown only to whoever may see the trigger, and
     * never logged or audited.
     */
    emailAddress: text("email_address").unique(),
    /**
     * For an email trigger: the name its builder gave it, its label in
     * the app and never part of its address; null for none, and for any
     * other kind.
     */
    label: text(),
    /**
     * The workflow it starts, the SHA-256 of its configuration, and the
     * person its starts act for (`principal_binding`, a user ID the host
     * bound at creation: who created it, never the workflow's owner). Every
     * trigger is created with all three (trigger-resources.ts); the empty
     * default is only there because SQLite adds a NOT NULL column only with
     * one, and migration 0251 copied each existing trigger's from the
     * version it ran (`trigger_resource_versions`).
     */
    workflowResourceId: text("workflow_resource_id").notNull().default(""),
    configHash: text("config_hash").notNull().default(""),
    principalBinding: text("principal_binding").notNull().default(""),
    /** A connector trigger's event type, or a webhook trigger's. */
    eventType: text("event_type"),
    /**
     * For a schedule trigger: its five-field cron expression, the IANA time
     * zone it is read in, and the input each of its runs starts with
     * (canonical JSON, accepted by the workflow's live version as the
     * trigger was created, and checked again by every start), all checked as
     * it was created (trigger-resources.ts). Null for any other kind.
     */
    scheduleCron: text("schedule_cron"),
    scheduleTimeZone: text("schedule_time_zone"),
    scheduleInput: text("schedule_input"),
    /**
     * For a connector trigger: the connection whose events start it, the
     * part of it (a mailbox, a drive) or null for the account's own, and
     * how each event becomes its run's input (canonical JSON: input fields
     * to JSON Pointers into the event, and literal defaults), checked as it
     * was created (trigger-resources.ts). An email trigger keeps its
     * mapping of each message here too, with no connection. Null for any
     * other kind.
     */
    connectionId: text("connection_id"),
    connectionResource: text("connection_resource"),
    inputMapping: text("input_mapping"),
    /**
     * For a connector trigger: its event's read action, which it must be
     * granted on its connection to hear the event, and what the event says
     * happened, in English, both as the connection reported them when the
     * trigger was created (`ConnectApi.connectionEvents`), never changed.
     * Null for any other kind.
     */
    eventAction: text("event_action"),
    eventDescription: text("event_description"),
    /**
     * For a webhook trigger (GRA-1560): the event source whose events
     * start it (`event_sources`), of type `event_type`; each event's data
     * is its run's input. Null for any other kind.
     */
    eventSourceId: text("event_source_id"),
  },
  (table) => [
    // The webhook triggers that take a source's events.
    index("trigger_resources_source")
      .on(table.eventSourceId, table.eventType)
      .where(sql`${table.eventSourceId} IS NOT NULL`),
    // The connector triggers that take a connection's events.
    index("trigger_resources_connection")
      .on(table.connectionId, table.eventType)
      .where(sql`${table.connectionId} IS NOT NULL`),
    // A workflow's triggers: its page and the workflows list read them by
    // workflow, never every trigger.
    index("trigger_resources_workflow_idx").on(table.workflowResourceId),
    // A person's live triggers: the cap on how many they create counts
    // them (trigger-resources.ts), never every trigger.
    index("trigger_resources_owner")
      .on(table.ownerId)
      .where(sql`${table.deletedAt} IS NULL`),
  ]
);

/**
 * The deployment's event sources (GRA-1560, event-sources.ts): where an
 * outside system sends events, each created by an admin. `token` is what
 * its URL ends in, 128 random bits, shown only to admins and never
 * logged, set to null as it is deleted, so its URL takes nothing more.
 * Its secret is never stored: it is derived from its ID and
 * `secret_generation`, one more each time it is rotated, never reused;
 * `secret_revoked_at` is when it was revoked, until a new one is made.
 */
export const eventSources = sqliteTable("event_sources", {
  id: text().primaryKey(),
  name: text().notNull(),
  token: text().unique(),
  secretGeneration: integer("secret_generation").notNull(),
  secretRevokedAt: timestamp("secret_revoked_at"),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at").notNull(),
  deletedAt: timestamp("deleted_at"),
});

/**
 * What an event source accepted, for its admins to see
 * (workflows/source-deliveries.ts): one row for each delivery it accepted
 * (its ID the hash of the source and its `webhook-id`, so a sender's
 * retry is the same row) and each test event an admin sent it (`test`), with the event's type,
 * how many triggers it started (`triggers`; none for a test) and its data
 * (`payload`, JSON), which is set to null a day after `received_at`; the
 * row is deleted after seven days, or with its source. A source holds its
 * newest `eventSourceRetention.perSource` at most. Never a refused
 * delivery, and never a header, a signature or a sender's address.
 */
export const eventSourceDeliveries = sqliteTable(
  "event_source_deliveries",
  {
    id: text().primaryKey(),
    sourceId: text("source_id").notNull(),
    receivedAt: timestamp("received_at").notNull(),
    eventType: text("event_type").notNull(),
    test: integer({ mode: "boolean" }).notNull(),
    triggers: integer().notNull(),
    payload: text(),
  },
  (table) => [
    // A source's deliveries, newest first.
    index("event_source_deliveries_source").on(
      table.sourceId,
      table.receivedAt,
      table.id
    ),
    // What the clock clears and deletes by age.
    index("event_source_deliveries_received").on(table.receivedAt),
  ]
);

/**
 * How many deliveries an event source accepted or refused, by the hour
 * (workflows/source-deliveries.ts): one row for each source, outcome
 * (`accepted`, or why it refused: `eventSourceRefusalReasons`) and hour
 * (`hour`, when it began), with how many and when the last was. A flood
 * of refused deliveries writes as many rows as there are reasons an hour,
 * and nothing of any of them. Deleted after seven days, or with its
 * source.
 */
export const eventSourceCounts = sqliteTable(
  "event_source_counts",
  {
    sourceId: text("source_id").notNull(),
    outcome: text().notNull(),
    hour: timestamp("hour").notNull(),
    count: integer().notNull(),
    lastAt: timestamp("last_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.sourceId, table.outcome, table.hour] }),
    // What the clock deletes by age.
    index("event_source_counts_hour").on(table.hour),
  ]
);

/**
 * The runs waiting now for an outside event by a match
 * (workflows/event-waits.ts): one row for each type an event wait at
 * engine step `step` of run `run_id` takes, through its binding, from
 * `origin` (an event source, `source:<id>`, or a connection and part of
 * it, `connection:` and the two as JSON), by `match_hash` (the SHA-256 of
 * the field it matches and the value its enter step recorded; a personal
 * connection's keyed by its owner's own key, workflows/event-waits.ts
 * `keyedIn`, so nobody who reads D1 can guess it). Written as
 * the wait is reached, deleted as it ends, and past `expires_at` (its
 * deadline) taken by nothing. `tried_at` is when a hand-off to it last
 * came to nothing it could keep (its run unreadable or not admitting the
 * event), by which a delivery tries those never tried first.
 */
export const eventWaits = sqliteTable(
  "event_waits",
  {
    runId: text("run_id").notNull(),
    step: text().notNull(),
    eventType: text("event_type").notNull(),
    workflowId: text("workflow_id").notNull(),
    binding: text().notNull(),
    origin: text().notNull(),
    matchHash: text("match_hash").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    triedAt: timestamp("tried_at"),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.step, table.eventType] }),
    index("event_waits_match").on(
      table.origin,
      table.eventType,
      table.matchHash
    ),
  ]
);

/**
 * Outside events, kept until `expires_at` (a day) for a wait reached
 * after it came (workflows/event-waits.ts): its ID is its delivery's (an
 * event source and its `webhook-id`, or a connection and the event's own
 * ID, hashed), its origin as `event_waits` names it, its data the event's
 * (a shared connection's: its payload), and for a connection's the read
 * action whose data it carries, which a run's grant must allow. A
 * personal connection's names its owner (`owner_id`) and has no data
 * here: its payload is in the owner's own Workspace object
 * (`kept_event_payloads`), read only once a wait of theirs took it here.
 * Its `data_hash` is the same key's hash of its data, by which the same
 * ID delivered again with other data is told apart. A run's own mail
 * names the run that sent it (`stamped_run`), which never takes it. Each run takes one at most once (`kept_event_takes`),
 * however many runs take it. Deleted on the clock past `expires_at`, its
 * data with it (a payload in a Workspace object too); once its source is
 * deleted, which no run takes it from; once its connection is
 * disconnected; and a personal connection's with its owner's erasure.
 */
export const keptEvents = sqliteTable(
  "kept_events",
  {
    id: text().primaryKey(),
    origin: text().notNull(),
    eventType: text("event_type").notNull(),
    /** Null for a personal connection's (`owner_id`): see above. */
    data: text(),
    receivedAt: timestamp("received_at").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    action: text(),
    stampedRun: text("stamped_run"),
    ownerId: text("owner_id"),
    /** A personal connection's: its data's hash, keyed as its keys are. */
    dataHash: text("data_hash"),
  },
  (table) => [
    index("kept_events_origin").on(table.origin, table.receivedAt),
    index("kept_events_expires").on(table.expiresAt),
    index("kept_events_owner").on(table.ownerId),
  ]
);

/**
 * Which run took an outside event, and at which wait (workflows/event-
 * waits.ts), recorded once its run answered it as taken (`handed`): so a
 * run's later wait never takes it again, and no hand-off asks a run
 * whose wait has its answer. What makes a run take an event once, and a
 * wait one event, is its run's object (`fenceOf`), not this table.
 * Deleted with its event, or past a day for one never kept.
 */
export const keptEventTakes = sqliteTable(
  "kept_event_takes",
  {
    eventId: text("event_id").notNull(),
    runId: text("run_id").notNull(),
    step: text().notNull(),
    takenAt: timestamp("taken_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.eventId, table.runId] }),
    uniqueIndex("kept_event_takes_wait").on(table.runId, table.step),
  ]
);

/**
 * What a kept event may be matched by (workflows/event-waits.ts): the
 * SHA-256 of each JSON Pointer to a text, number or boolean in its data
 * and that value, within bounds (a personal connection's keyed by its
 * owner's key, as `event_waits.match_hash`). Deleted with its event.
 */
export const keptEventKeys = sqliteTable(
  "kept_event_keys",
  {
    eventId: text("event_id").notNull(),
    matchHash: text("match_hash").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.eventId, table.matchHash] }),
    index("kept_event_keys_match").on(table.matchHash),
  ]
);

/**
 * Which run refused which outside event at which wait, for a reason of
 * that event's own (its data doesn't fit the run's contract, or the run
 * can't take it now: workflows/event-waits.ts `refused`): the event is
 * never handed to that wait again, live or kept, so the waits behind it
 * still get it. Deleted with the event, or past a day for one never kept.
 */
export const eventWaitRefusals = sqliteTable(
  "event_wait_refusals",
  {
    eventId: text("event_id").notNull(),
    runId: text("run_id").notNull(),
    step: text().notNull(),
    refusedAt: timestamp("refused_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.eventId, table.runId, table.step] }),
    index("event_wait_refusals_refused").on(table.refusedAt),
  ]
);

/**
 * The connections a disconnect stopped (workflows/event-waits.ts
 * `deleteKeptOfConnections`), written in the batch that deletes their
 * kept events, before connect's record of it leaves its outbox: nothing
 * of theirs is kept or taken after (`kept`, `claimKept`), however late an
 * event read before the disconnect is delivered. Connect never makes a
 * disconnected connection active again (a reconnect mends only one that
 * needs it, and a new connection has a new ID), so it stays.
 */
export const stoppedConnections = sqliteTable("stopped_connections", {
  connectionId: text("connection_id").primaryKey(),
  stoppedAt: timestamp("stopped_at").notNull(),
});

/**
 * When each schedule trigger next starts its run (workflows/schedule-
 * triggers.ts): the occurrence due next, none once it stopped. Only a
 * live, enabled trigger starts anything; a disabled one's waits here
 * untouched until enabling it works out its next occurrence again, from
 * then. `failed_starts` counts the starts in a
 * row that were refused or failed in the workflow's own terms, toward
 * stopping it; `attempts` counts every failed try of the occurrence due,
 * core's own failures too, each try waiting twice as long as the one
 * before, up to an hour.
 */
export const triggerSchedules = sqliteTable(
  "trigger_schedules",
  {
    triggerId: text("trigger_id")
      .primaryKey()
      .references(() => triggerResources.id),
    nextAt: timestamp("next_at"),
    failedStarts: integer("failed_starts").notNull().default(0),
    attempts: integer().notNull().default(0),
    /**
     * When the last try of the occurrence failed: what the next try's
     * wait counts from. Null while no try of it has failed.
     */
    lastAttemptAt: timestamp("last_attempt_at"),
  },
  (table) => [
    // The schedules due by a time.
    index("trigger_schedules_next_at")
      .on(table.nextAt)
      .where(sql`${table.nextAt} IS NOT NULL`),
  ]
);

/**
 * The starts of independent workflows a chat's agent asked for, held
 * until the person it acts for confirms them in Grasp (src/held-starts.ts):
 * the workflow, whose version live as it is confirmed starts, the input
 * exactly as it would start (canonical
 * JSON, with its SHA-256), the agent, its person and its chat, and the
 * agent's key, scoped to the chat. One per chat and key: the agent asking
 * again is the same start. Decided once: confirmed (with the start it
 * made, or why that was refused) or declined; one not started past
 * `expires_at` lapsed. The input is kept only while the start is open:
 * emptied once it started (its run keeps it from then on, under run
 * retention), was refused, declined or lapsed; and the row goes with its
 * chat, or its person's erasure.
 */
export const agentHeldStarts = sqliteTable(
  "agent_held_starts",
  {
    id: text().primaryKey(),
    ...chatColumns(),
    agentId: text("agent_id").notNull(),
    personId: text("person_id").notNull(),
    workflowResourceId: text("workflow_resource_id")
      .notNull()
      .references(() => workflowResources.id),
    /** Null once the start is no longer open (held-starts.ts). */
    input: text(),
    inputHash: text("input_hash").notNull(),
    key: text().notNull(),
    createdAt: timestamp("created_at").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    decision: text({ enum: ["confirmed", "declined"] }),
    decidedAt: timestamp("decided_at"),
    startId: text("start_id"),
    /**
     * Why its confirmed start was refused for good as it was admitted (the
     * agent's grant or the person's role gone): it never starts. Null
     * while it may: a confirmed start with neither this nor `start_id`
     * stopped on the way, and its person may confirm it again.
     */
    refusal: text(),
  },
  (table) => [
    uniqueIndex("agent_held_starts_ref_key").on(
      table.workspaceId,
      table.chatId,
      table.key
    ),
    // A person's starts that wait.
    index("agent_held_starts_person")
      .on(table.personId, table.createdAt)
      .where(sql`${table.decision} IS NULL`),
    // Inputs still kept, by when they lapse: what the clock empties.
    index("agent_held_starts_kept")
      .on(table.expiresAt)
      .where(sql`${table.input} IS NOT NULL`),
  ]
);

/**
 * Where an event stands for a connector trigger, or a message for an email
 * trigger, that didn't start its run (src/workflows/connector-triggers.ts,
 * `startOnce`), by the trigger and the event's key: held back since
 * `held_since` (`settled` null), at its hourly limit or for a refusal that
 * may pass, or settled for it for good: `dropped`, held past a day, or
 * `refused`, refused for good. A settled row is a tombstone, so the same event
 * delivered again for another trigger's sake is known and starts nothing
 * here. The clock sweeps both past their retention.
 */
export const connectorTriggerHolds = sqliteTable(
  "connector_trigger_holds",
  {
    triggerId: text("trigger_id")
      .notNull()
      .references(() => triggerResources.id),
    eventKey: text("event_key").notNull(),
    heldSince: timestamp("held_since").notNull(),
    /**
     * The code of the refusal it was last held back for, never an error's
     * text; null for one held at the hourly limit only.
     */
    heldFor: text("held_for"),
    settled: text({ enum: ["dropped", "refused"] }),
    /**
     * Why it was refused, as one of `arrivalRefusals`, never an error's
     * text or anything of the event; null for one not refused, and for one
     * refused before this was kept.
     */
    settledReason: text("settled_reason", { enum: arrivalRefusals }),
    settledAt: timestamp("settled_at"),
  },
  (table) => [
    primaryKey({ columns: [table.triggerId, table.eventKey] }),
    // The holds the sweep deletes, oldest first, by the same expression
    // (connector-triggers.ts `sweepConnectorTriggerHolds`).
    index("connector_trigger_holds_age").on(
      sql`coalesce(${table.settledAt}, ${table.heldSince})`
    ),
  ]
);

/**
 * The places taken in each trigger's hourly room (src/workflows/
 * connector-triggers.ts, `startOnce`): one per event (or message) the
 * trigger started or refused for good, taken in one conditional insert
 * before either, so no more than `triggeredRunsPerHour` are taken an hour
 * however many arrive at once, and an event held back for want of one
 * writes no audit row. A place counts only within its hour: delivered
 * again within it, an event takes no other; after it, it takes its place
 * anew under the limit. The clock sweeps places past their hour.
 */
export const triggerHourSlots = sqliteTable(
  "trigger_hour_slots",
  {
    triggerId: text("trigger_id")
      .notNull()
      .references(() => triggerResources.id),
    eventKey: text("event_key").notNull(),
    takenAt: timestamp("taken_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.triggerId, table.eventKey] }),
    // A trigger's places this hour.
    index("trigger_hour_slots_taken").on(table.triggerId, table.takenAt),
    // The places past their hour, for the sweep.
    index("trigger_hour_slots_taken_at").on(table.takenAt),
  ]
);

/**
 * Each start of an independent workflow the host admitted
 * (src/workflow-starts.ts): its durable receipt, written in one statement
 * with the authorization it was admitted on, read again as the statement
 * ran. One per invoker, person it acts for and idempotency key, so the
 * same start sent again is the same start, and one person's key never
 * reaches another's start. It pins the exact workflow version and manifest, who
 * invoked it (a person, an App, an agent or a trigger, with the App
 * version for an App), the person it acts for, the workflow's
 * policy generation it was admitted under and its validated input
 * (canonical JSON, with its SHA-256). Never changed after, but for its
 * input and frozen parameter values, which run retention removes
 * (workflows/retention.ts): set to null once, with `details_removed_at`,
 * while every ID, hash and link stays, as the database enforces.
 */
export const workflowStartReceipts = sqliteTable(
  "workflow_start_receipts",
  {
    id: text().primaryKey(),
    invokerType: text("invoker_type", {
      enum: ["person", "app", "agent", "trigger"],
    }).notNull(),
    invokerId: text("invoker_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    workflowResourceId: text("workflow_resource_id")
      .notNull()
      .references(() => workflowResources.id),
    workflowResourceVersion: integer("workflow_resource_version").notNull(),
    manifestHash: text("manifest_hash").notNull(),
    /** The App version, for an App's start; null otherwise. */
    originAppVersion: integer("origin_app_version"),
    principalId: text("principal_id").notNull(),
    authorityGeneration: integer("authority_generation").notNull(),
    /** The validated input; null once retention removed it. */
    input: text(),
    inputHash: text("input_hash").notNull(),
    /**
     * The parameter values the start froze (canonical JSON of every
     * parameter's value: set, or its default), and the revision they were
     * read at; null once retention removed them. Sensitive values
     * included: a receipt is never listed or audited with them, nor with a
     * hash of them, which a guess at a short value could be checked
     * against.
     */
    params: text(),
    paramsRevision: integer("params_revision").notNull().default(0),
    /**
     * The bindings the start froze (canonical JSON: each alias, its kind,
     * contract and fingerprint, and the exact workflow version or approved
     * target serving it), and their SHA-256.
     */
    bindings: text().notNull().default("[]"),
    bindingsHash: text("bindings_hash").notNull().default(""),
    createdAt: timestamp("created_at").notNull(),
    /** When retention removed its input and parameter values. */
    detailsRemovedAt: timestamp("details_removed_at"),
    /**
     * What the workflow kept between its runs as the start was admitted,
     * read once and frozen: the hash of its snapshot
     * (`workflowStateSnapshots`), which every activation of its run reads
     * (`$state`); null once retention removed its details.
     */
    stateHash: text("state_hash"),
    /**
     * How many keys of what the workflow kept its run started without:
     * withheld, as the run that set each read what the company may no
     * longer read (workflow-state.ts `readableStateOf`, GRA-1996); null
     * for none. The run's page says so.
     */
    stateWithheld: integer("state_withheld"),
  },
  (table) => [
    uniqueIndex("workflow_start_receipts_key").on(
      table.invokerType,
      table.invokerId,
      table.principalId,
      table.idempotencyKey
    ),
    index("workflow_start_receipts_workflow").on(
      table.workflowResourceId,
      table.createdAt
    ),
    // The receipts retention has yet to reach, oldest first, by ID within
    // a time: the order the sweep pages them in (workflows/retention.ts).
    index("workflow_start_receipts_due_idx")
      .on(table.createdAt, table.id)
      .where(sql`${table.detailsRemovedAt} IS NULL`),
    // The receipts that still hold a snapshot (workflows/state-snapshots.ts).
    index("workflow_start_receipts_state_idx")
      .on(table.stateHash)
      .where(sql`${table.stateHash} IS NOT NULL`),
  ]
);

/**
 * Each run of an independent workflow (src/workflows/resource-runs.ts):
 * the run a start's receipt admitted, under the receipt's own ID, written
 * in the receipt's statement for a version with an executable build. It
 * pins the exact version, its manifest and its build's executable
 * identity, and the person it acts for; the engine runs it (engine.ts,
 * pinned to the same) and is the only authority on where it is, which
 * `status` follows by the engine's notifications, each applied only if
 * newer than the last (`engine_sequence`). A run that hasn't ended keeps
 * its workflow from being deleted (workflow-resources.ts). It holds no
 * details: its input and parameters are the receipt's, its output and
 * failure the engine's, both under run retention.
 */
export const workflowResourceRuns = sqliteTable(
  "workflow_resource_runs",
  {
    id: text()
      .primaryKey()
      .references(() => workflowStartReceipts.id),
    workflowResourceId: text("workflow_resource_id")
      .notNull()
      .references(() => workflowResources.id),
    version: integer().notNull(),
    manifestHash: text("manifest_hash").notNull(),
    buildHash: text("build_hash").notNull(),
    principalId: text("principal_id").notNull(),
    status: text({
      enum: [
        "starting",
        "running",
        "paused",
        "completed",
        "failed",
        "cancelled",
      ],
    }).notNull(),
    engineSequence: integer("engine_sequence").notNull().default(0),
    createdAt: timestamp("created_at").notNull(),
    endedAt: timestamp("ended_at"),
    /**
     * How often the repair sent its start (workflows/resource-runs.ts), and
     * when it may next: each run backs off on its own, and ends failed
     * past a bound, so runs that can't start never crowd out newer ones.
     */
    startAttempts: integer("start_attempts").notNull().default(0),
    nextStartAt: timestamp("next_start_at"),
    /**
     * Why core ended a run the engine never had (its start abandoned), as
     * an error code with nothing of the run in it: the engine, which
     * holds every other run's error, has nothing to say of it.
     */
    failureCode: text("failure_code"),
    /**
     * The newest activation generation whose step attempts the engine has
     * fenced (workflows/quotas.ts, `sharesReleased`): an attempt of it, or
     * an older one, whose admission lands later takes no share. An ended
     * run takes none whatever this says, so it moves only while the run
     * hasn't ended.
     */
    sharesFencedThrough: integer("shares_fenced_through").notNull().default(0),
    /**
     * For a run a trigger started from a run's stamped mail
     * (workflows/connector-triggers.ts): its lineage's root and its depth
     * under it (quotas.ts, `admitInLineage`), pinned with it. Null and 0 for
     * a run its own start admitted, the root of its own lineage. It joins
     * the mailing run's lineage, not its life, and is charged to its
     * workflow's account there (`accountRunId`).
     */
    rootRunId: text("root_run_id"),
    depth: integer().notNull().default(0),
    /**
     * When the archive of the App that started it asked it to stop
     * (app-status.ts, `stopRunsStartedBy`): asked once, never again by a
     * later pass while the engine ends it.
     */
    stopRequestedAt: timestamp("stop_requested_at"),
    /**
     * When the stop an erasure claimed for it (`stopRequestedAt`) was taken
     * (person-erasure.ts, `stopRunsFor`): the erasure's runs are done only
     * once each has this or has ended. Null while a claim's sender may
     * have died before it sent the stop.
     */
    stopTakenAt: timestamp("stop_taken_at"),
    /**
     * The newest control generation a page's pause, resume or cancel took
     * (page-workflows.ts): each admitted one takes the next, and goes to
     * the engine with it, which ignores one older than the newest it took.
     */
    controlGeneration: integer("control_generation").notNull().default(0),
    /**
     * Moves on with every write that changes what a page's snapshot of the
     * run shows (its status, a control admitted or settled), in the write's
     * own statement: the snapshot's revision is read from it.
     */
    summaryRevision: integer("summary_revision").notNull().default(0),
    /**
     * The run whose allowances its work is charged to (quotas.ts,
     * `triggeredAccountClaimed`), pinned with it: for a run a trigger
     * started in another run's lineage, its workflow's account there.
     * Null for a root.
     */
    accountRunId: text("account_run_id"),
    /**
     * When it first kept something it read through a connection in its
     * person's own Brain store (connection-capture.ts `captureRunRead`),
     * set before the Brain is written: such a run hands over only how it
     * ended (run-evidence.ts `readAnythingOf`), never a second copy that
     * would outlive the capture's erasure. Null for a run that kept none.
     */
    capturedAt: timestamp("captured_at"),
    /**
     * When it first took in what came from outside the company
     * (run-evidence.ts `markOutsideData`): a read through a connection,
     * an answer of an App that may hold such data, or an event from
     * outside. Set before what came in reaches the run; such a run hands
     * over only how it ended (`readAnythingOf`). Null for a run that took
     * in none.
     */
    outsideDataAt: timestamp("outside_data_at"),
  },
  (table) => [
    // A workflow's runs that haven't ended, for its deletion check, and its
    // failed ones, latest ended first, for who sees few runs
    // (workflows/overview.ts).
    index("workflow_resource_runs_workflow_idx").on(
      table.workflowResourceId,
      table.status,
      table.endedAt,
      table.id
    ),
    // Starts the engine is still to confirm, for the repair.
    index("workflow_resource_runs_starting_idx")
      .on(table.createdAt)
      .where(sql`${table.status} = 'starting'`),
    // Runs across workflows ended in a window, by how they ended: the
    // Workflows page's counts, as an App's runs are read
    // (workflows/run-view.ts).
    index("workflow_resource_runs_status_ended_idx").on(
      table.status,
      table.endedAt,
      table.id
    ),
    // A workflow's runs, newest first, for its page (`listResourceRuns`).
    index("workflow_resource_runs_newest_idx").on(
      table.workflowResourceId,
      table.createdAt,
      table.id
    ),
    // One person's runs of a workflow, newest first, for an App's
    // `workflows.<wf>.queries.runs` (workflow-reference-queries.ts).
    index("workflow_resource_runs_principal_idx").on(
      table.workflowResourceId,
      table.principalId,
      table.createdAt,
      table.id
    ),
    // Runs across workflows since a moment: how many ran today, of
    // workflows the reader may see or not (workflows/today.ts); and newest
    // first, as an App's runs are read, its ID breaking a tie
    // (workflows/run-view.ts).
    index("workflow_resource_runs_created_idx").on(table.createdAt, table.id),
  ]
);

/**
 * What each mail call of an independent workflow's run sent, for a native
 * mail connector's send or draft (src/workflows/mail-stamps.ts): the
 * call's stamp, which its message carries as a header, with every
 * recipient the call named and who sent it. A copy that reaches a mailbox
 * a connector trigger watches starts the trigger's run under the run, in
 * its lineage (src/workflows/connector-triggers.ts). Removed with its
 * run's details (src/workflows/retention.ts).
 */
export const resourceRunMailCalls = sqliteTable(
  "resource_run_mail_calls",
  {
    origin: text().primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => workflowResourceRuns.id),
    createdAt: timestamp("created_at").notNull(),
    stamp: text().notNull(),
    recipients: text({ mode: "json" }).$type<string[]>().notNull(),
    senders: text({ mode: "json" }).$type<string[]>().notNull(),
  },
  (table) => [
    index("resource_run_mail_calls_run_idx").on(table.runId),
    uniqueIndex("resource_run_mail_calls_stamp_idx").on(table.stamp),
  ]
);

/**
 * A workflow run's own files (GRA-724, workflows/run-files.ts): what its
 * steps write through a files permission, and connector reads keep, to
 * read back in later steps of the same run. Its bytes are in R2 (`FILES`,
 * EU), one object per chunk; a file is its run's alone, found only with
 * the run's ID, and goes with the run's details
 * (`sweepWorkflowStartDetails` marks it deleted, then `sweepRunFiles`
 * deletes its chunks and its row). No name or content of it reaches the
 * audit log.
 */
export const workflowRunFiles = sqliteTable(
  "workflow_run_files",
  {
    id: text().primaryKey(),
    runId: text("run_id").notNull(),
    workflowResourceId: text("workflow_resource_id").notNull(),
    /** The step whose task opened it: only that task writes it. */
    openedBy: text("opened_by").notNull(),
    /** The open's effect key: opening again with it answers this file. */
    openKey: text("open_key").notNull().unique(),
    name: text().notNull(),
    type: text().notNull(),
    /** Its bytes so far, reserved before they are stored. */
    size: integer().notNull().default(0),
    sha256: text(),
    state: text({ enum: ["writing", "done", "deleted"] }).notNull(),
    createdAt: timestamp("created_at").notNull(),
    finishedAt: timestamp("finished_at"),
    deletedAt: timestamp("deleted_at"),
  },
  (table) => [
    index("workflow_run_files_run_idx").on(table.runId, table.state),
    index("workflow_run_files_newest_idx").on(
      table.workflowResourceId,
      table.state,
      table.finishedAt,
      table.id
    ),
    // Unfinished files, oldest first, for the sweep.
    index("workflow_run_files_writing_idx")
      .on(table.createdAt)
      .where(sql`${table.state} = 'writing'`),
    // Deleted files, for the sweep that deletes their chunks.
    index("workflow_run_files_deleted_idx")
      .on(table.deletedAt)
      .where(sql`${table.state} = 'deleted'`),
  ]
);

/**
 * The chunks of a run file, in order: each its own R2 object, written
 * once with its SHA-256 and reserved (counted against the limits) before
 * it is stored. The append's effect key makes adding it again answer it.
 */
export const workflowRunFileChunks = sqliteTable(
  "workflow_run_file_chunks",
  {
    fileId: text("file_id").notNull(),
    index: integer().notNull(),
    key: text().notNull().unique(),
    appendKey: text("append_key").notNull().unique(),
    size: integer().notNull(),
    sha256: text().notNull(),
    stored: integer({ mode: "boolean" }).notNull().default(false),
  },
  (table) => [primaryKey({ columns: [table.fileId, table.index] })]
);

/**
 * Terminations core owes the engine for runs it ended while they were
 * still starting, cancelled or abandoned (workflows/resource-runs.ts):
 * the run's row ends at once and never changes again, so what is still
 * to tell the engine is kept here, written with that end, until the
 * engine confirms. The repair
 * sends each again, backing off, so an instance the engine made before
 * that end never keeps its lease or alarm.
 */
export const workflowResourceRunTerminations = sqliteTable(
  "workflow_resource_run_terminations",
  {
    runId: text("run_id")
      .primaryKey()
      .references(() => workflowResourceRuns.id),
    attempts: integer().notNull().default(0),
    nextAt: timestamp("next_at").notNull(),
  },
  (table) => [
    index("workflow_resource_run_terminations_next_idx").on(table.nextAt),
  ]
);

/**
 * The controls a person asked of an independent run through an App's
 * page (page-workflows.ts): one receipt per run and kind, whatever
 * key asked for it, so a request sent again while its answer was lost,
 * or asked again under another key, answers the same receipt rather than
 * ask twice. `admitted` until the run's stop is asked of the engine, then
 * `applied`, or `superseded` when the run ended otherwise first. Written
 * once and settled once (migration 0108's triggers).
 */
export const workflowResourceRunControls = sqliteTable(
  "workflow_resource_run_controls",
  {
    id: text().primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => workflowResourceRuns.id),
    appId: text("app_id")
      .notNull()
      .references(() => apps.id),
    principalId: text("principal_id").notNull(),
    key: text().notNull(),
    kind: text({ enum: ["pause", "resume", "cancel"] }).notNull(),
    state: text({ enum: ["admitted", "applied", "superseded"] }).notNull(),
    createdAt: timestamp("created_at").notNull(),
    settledAt: timestamp("settled_at"),
    /**
     * How often the repair applied it while it stayed admitted, and when it
     * may next (workflows/resource-runs.ts): each backs off on its own, so
     * one whose stop keeps failing never crowds out newer ones.
     */
    attempts: integer().notNull().default(0),
    nextAt: timestamp("next_at").notNull(),
    /**
     * When its stop was first asked of the engine, set once: what audits
     * that stop exactly once, however often it is asked again.
     */
    stopRequestedAt: timestamp("stop_requested_at"),
    /**
     * The run's control generation it was admitted under (its run's
     * `control_generation`), which it goes to the engine with; one applied
     * at once, the run already where it asked, keeps the run's current one.
     */
    generation: integer().notNull().default(0),
  },
  (table) => [
    // One cancel per run, whatever key asks for it; pauses and resumes are
    // as many as the run takes, one unresolved at a time, and one per key:
    // two overlapping requests under one key write one receipt between
    // them, even one the run is already past, which takes no generation.
    uniqueIndex("workflow_resource_run_controls_cancel_idx")
      .on(table.runId)
      .where(sql`${table.kind} = 'cancel'`),
    uniqueIndex("workflow_resource_run_controls_key_idx").on(
      table.runId,
      table.key,
      table.kind
    ),
    index("workflow_resource_run_controls_run_idx").on(
      table.runId,
      table.state
    ),
    index("workflow_resource_run_controls_due_idx").on(
      table.state,
      table.nextAt
    ),
  ]
);

/**
 * The keys a page's pause or resume of an independent run was asked
 * under (page-workflows.ts), each with the receipt it was answered: its
 * own, or, for one that joined a pause or resume already unresolved, that
 * one's. One per run, kind and key, so a request sent again under a key
 * is answered the receipt it was first, never decided anew: a retry of a
 * request that joined another can't undo a control admitted since.
 */
export const workflowResourceRunControlKeys = sqliteTable(
  "workflow_resource_run_control_keys",
  {
    runId: text("run_id")
      .notNull()
      .references(() => workflowResourceRuns.id),
    kind: text({ enum: ["pause", "resume"] }).notNull(),
    key: text().notNull(),
    receiptId: text("receipt_id")
      .notNull()
      .references(() => workflowResourceRunControls.id),
  },
  (table) => [primaryKey({ columns: [table.runId, table.kind, table.key] })]
);

/**
 * The host catalog of contracts independent workflows bind (spec 13.2;
 * src/workflow-catalog.ts): connector, model, decision and event contracts,
 * among others, each published once by an admin and never changed, so a key
 * always names the same descriptors. `contract` is the canonical JSON a
 * workflow's validation reads; `fingerprint` its SHA-256.
 */
export const workflowCatalogContracts = sqliteTable(
  "workflow_catalog_contracts",
  {
    key: text().primaryKey(),
    kind: text({
      enum: ["connector", "model", "decision", "event", "brain", "files"],
    }).notNull(),
    contract: text().notNull(),
    fingerprint: text().notNull(),
    publishedBy: text("published_by").notNull(),
    publishedAt: timestamp("published_at").notNull(),
  }
);

/**
 * Each revision of an independent workflow's parameter values
 * (src/workflow-params.ts): written once per edit, never changed, numbered
 * from 1 per workflow; the workflow's `config_revision` names the one in
 * force. `values` is the canonical JSON of the values set (a parameter
 * left out has its default), sensitive ones included: they are never
 * listed, audited or returned, only frozen into a start. A revision no
 * longer in force has its values removed by run retention once it was
 * replaced that long ago (workflows/retention.ts): set to null once, with
 * `values_removed_at`, while the revision, who set it and when stay.
 */
export const workflowResourceParams = sqliteTable(
  "workflow_resource_params",
  {
    workflowResourceId: text("workflow_resource_id")
      .notNull()
      .references(() => workflowResources.id),
    revision: integer().notNull(),
    values: text(),
    setBy: text("set_by").notNull(),
    setAt: timestamp("set_at").notNull(),
    valuesRemovedAt: timestamp("values_removed_at"),
  },
  (table) => [
    primaryKey({ columns: [table.workflowResourceId, table.revision] }),
    // The revisions whose values retention has yet to reach, oldest first
    // (workflows/retention.ts).
    index("workflow_resource_params_values_kept_idx")
      .on(table.setAt)
      .where(sql`${table.valuesRemovedAt} IS NULL`),
  ]
);

/**
 * What each independent workflow keeps between its runs (src/workflow-state.ts):
 * a value by key, canonical JSON, written by the run whose step set it
 * last. A run reads it once as it starts; at most `workflowStateMaxBytes`
 * per workflow in all. Deleted with its workflow.
 */
export const workflowState = sqliteTable(
  "workflow_state",
  {
    workflowResourceId: text("workflow_resource_id")
      .notNull()
      .references(() => workflowResources.id),
    key: text().notNull(),
    value: text().notNull(),
    runId: text("run_id").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workflowResourceId, table.key] }),
    // The keys a run set, as retention asks while it keeps the run's
    // evidence (workflows/retention.ts, `keptEvidenceReleased`).
    index("workflow_state_run_idx").on(table.runId),
  ]
);

/**
 * Each step that wrote a workflow's state (src/workflow-state.ts), by its
 * idempotency key: written in the batch of the write, so a step replayed
 * or tried again never writes twice. `bytes` is the workflow's state in
 * all once it landed, which may not pass the cap: the batch fails else.
 * `writeId` tells the batch's own receipt from one an earlier one wrote.
 * Removed with its run's details (workflows/retention.ts), once no step of
 * the run can replay.
 */
export const workflowStateWrites = sqliteTable(
  "workflow_state_writes",
  {
    stepKey: text("step_key").primaryKey(),
    workflowResourceId: text("workflow_resource_id")
      .notNull()
      .references(() => workflowResources.id),
    runId: text("run_id").notNull(),
    writeId: text("write_id").notNull(),
    bytes: integer().notNull(),
    writtenAt: timestamp("written_at").notNull(),
  },
  (table) => [
    index("workflow_state_writes_workflow_idx").on(table.workflowResourceId),
  ]
);

/**
 * What workflows kept between their runs as runs started
 * (src/workflows/state-snapshots.ts): each snapshot once, by the SHA-256
 * of its canonical JSON, which the starts' receipts and test runs that
 * froze it name. Removed once none does (workflows/retention.ts). Names
 * no person: the company's, as the state it copies.
 */
export const workflowStateSnapshots = sqliteTable("workflow_state_snapshots", {
  hash: text().primaryKey(),
  body: text().notNull(),
  createdAt: timestamp("created_at").notNull(),
});

/**
 * Whether each independent workflow is paused (src/workflow-pause.ts):
 * one row, once it was paused, moved on by every write (`revision`), each
 * write only over the revision it read. While `paused_at` is set it
 * starts no runs (workflow-starts.ts). A workflow's live version is its
 * current one, made live by a publish (src/workflow-publish.ts).
 */
export const workflowResourceLifecycles = sqliteTable(
  "workflow_resource_lifecycles",
  {
    workflowResourceId: text("workflow_resource_id")
      .primaryKey()
      .references(() => workflowResources.id),
    revision: integer().notNull(),
    pausedBy: text("paused_by"),
    pausedAt: timestamp("paused_at"),
    updatedAt: timestamp("updated_at").notNull(),
  }
);

/**
 * Which independent workflow each App binds, by an alias of the App's
 * (src/app-workflow-bindings.ts), whose live version its starts run. A
 * binding grants nothing: starting it still takes the App's own
 * `start` permission. At most one active binding per App and alias;
 * binding another workflow is a new binding. Removed ones stay.
 */
export const appWorkflowBindings = sqliteTable(
  "app_workflow_bindings",
  {
    id: text().primaryKey(),
    appId: text("app_id")
      .notNull()
      .references(() => apps.id),
    alias: text().notNull(),
    workflowResourceId: text("workflow_resource_id")
      .notNull()
      .references(() => workflowResources.id),
    /**
     * The version it was made at, whose contract was checked against the
     * App's declaration. A binding follows its workflow's live version
     * (src/app-workflow-bindings.ts): starts never run this one for it.
     */
    workflowResourceVersion: integer("workflow_resource_version").notNull(),
    status: text({ enum: ["active", "removed"] }).notNull(),
    boundBy: text("bound_by").notNull(),
    boundAt: timestamp("bound_at").notNull(),
    removedBy: text("removed_by"),
    removedAt: timestamp("removed_at"),
    /**
     * What the App's live version declares of the workflow under the
     * alias (its events, listen tasks and decisions), as canonical JSON,
     * set each time an App version is made live (apps.ts,
     * `activateVersion`); null while it declares nothing, none is live,
     * or the App was restored and made none live since (app-status.ts).
     * What a workflow's publish checks its version against
     * (src/app-workflow-bindings.ts, `requireBoundAppsDeclare`), so it
     * never loads an App's release.
     */
    contract: text(),
  },
  (table) => [
    uniqueIndex("app_workflow_bindings_active_idx")
      .on(table.appId, table.alias)
      .where(sql`${table.status} = 'active'`),
    index("app_workflow_bindings_workflow_idx").on(
      table.workflowResourceId,
      table.status
    ),
  ]
);

/**
 * Test runs of a workflow's draft checkpoint, never published
 * (workflows/candidate-runs.ts, GRA-815): each of the exact checkpoint
 * revision it names, compiled when it started into a build of its own,
 * pinned by the manifest's hash (`manifest`, `manifest_hash`), whose
 * artifacts the seal `reservation` names references
 * (src/sealed-artifacts.ts) while the row is.
 * Its input and parameters are frozen as it started (`input`, `params`:
 * the start's own values or the defaults, never the workflow's set ones),
 * and every named call it makes is answered from `fixtures`, never sent
 * anywhere. Not a `workflow_resource_runs` row: it is no run of a version,
 * nothing lists, binds or starts it but its workflow's builders, and it
 * is kept briefly. `status` follows the engine's notifications, each
 * applied only if newer than the last (`engine_sequence`).
 */
export const workflowCandidateRuns = sqliteTable(
  "workflow_candidate_runs",
  {
    id: text().primaryKey(),
    workflowResourceId: text("workflow_resource_id")
      .notNull()
      .references(() => workflowResources.id),
    draftRevision: integer("draft_revision").notNull(),
    manifest: text().notNull(),
    manifestHash: text("manifest_hash").notNull(),
    buildHash: text("build_hash").notNull(),
    reservation: text().notNull(),
    principalId: text("principal_id").notNull(),
    input: text().notNull(),
    params: text().notNull(),
    /**
     * What its workflow kept between its runs as it started: the hash of
     * its snapshot (`workflowStateSnapshots`), frozen for every
     * activation. A test run writes none back.
     */
    stateHash: text("state_hash"),
    /** How many kept keys it started without, as a start's receipt says. */
    stateWithheld: integer("state_withheld"),
    fixtures: text().notNull(),
    status: text({
      enum: ["starting", "running", "completed", "failed", "cancelled"],
    }).notNull(),
    engineSequence: integer("engine_sequence").notNull().default(0),
    /**
     * The newest activation generation whose attempts the engine fenced,
     * as an independent run's (workflows/quotas.ts, `fenceRecorded`).
     */
    sharesFencedThrough: integer("shares_fenced_through").notNull().default(0),
    /** Why core ended it, when the engine never had it (a start that failed). */
    failureCode: text("failure_code"),
    createdAt: timestamp("created_at").notNull(),
    endedAt: timestamp("ended_at"),
  },
  (table) => [
    // A workflow's test runs, newest first, for its builders.
    index("workflow_candidate_runs_workflow_idx").on(
      table.workflowResourceId,
      table.createdAt,
      table.id
    ),
    // The sweep of test runs kept long enough.
    index("workflow_candidate_runs_created_idx").on(table.createdAt),
    // What keeps a build's artifacts reserved (release-retention.ts).
    uniqueIndex("workflow_candidate_runs_reservation_idx").on(
      table.reservation
    ),
    // The test runs that hold a snapshot (workflows/state-snapshots.ts).
    index("workflow_candidate_runs_state_idx").on(table.stateHash),
  ]
);

/**
 * Tests of a draft at one revision over recent real items (GRA-513,
 * workflows/item-tests.ts): one row per item, the run whose input it took,
 * and the test run that ran it, or why none did. A started item's row is
 * written with its test run's, and none changes; swept with the test runs,
 * after a week.
 */
export const workflowItemTests = sqliteTable(
  "workflow_item_tests",
  {
    id: text().primaryKey(),
    testId: text("test_id").notNull(),
    workflowResourceId: text("workflow_resource_id")
      .notNull()
      .references(() => workflowResources.id),
    principalId: text("principal_id").notNull(),
    draftRevision: integer("draft_revision").notNull(),
    /** Its place in the test: 0 for the newest run's item. */
    position: integer().notNull(),
    sourceRunId: text("source_run_id").notNull(),
    /** Its test run (`workflow_candidate_runs`); null when none started. */
    candidateRunId: text("candidate_run_id"),
    /** Why its test run never started, as an error code. */
    refusalCode: text("refusal_code"),
    createdAt: timestamp("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("workflow_item_tests_position_idx").on(
      table.testId,
      table.position
    ),
    // The sweep of tests kept long enough.
    index("workflow_item_tests_created_idx").on(table.createdAt),
    // Whose test run of an item is (candidate-runs.ts, `readsItemRun`).
    index("workflow_item_tests_candidate_idx").on(table.candidateRunId),
  ]
);

/**
 * The business process each workflow serves (GRA-511,
 * workflow-resources.ts `setWorkflowProcess`), when a builder said: one
 * row per workflow, replaced when it changes and deleted when cleared.
 * Who set which is in the audit log. Grants nothing.
 */
export const workflowResourceProcesses = sqliteTable(
  "workflow_resource_processes",
  {
    workflowResourceId: text("workflow_resource_id")
      .primaryKey()
      .references(() => workflowResources.id),
    process: text().notNull(),
    setBy: text("set_by").notNull(),
    setAt: timestamp("set_at").notNull(),
  }
);

/**
 * The brain's records (brain-records.ts): one row each, never written
 * over, in the order they were added. `body` is the record as
 * `brainRecordSchema` parsed it, as canonical JSON, so a record sent again
 * compares as the same text. No row names who added it: the audit log does.
 */
export const brainRecords = sqliteTable(
  "brain_records",
  {
    /** The order records were added in: `brain.read` keeps it. */
    position: integer().primaryKey({ autoIncrement: true }),
    type: text({
      enum: [
        "source",
        "tool",
        "candidate",
        "statement",
        "team",
        "teamCount",
        "stakeholder",
        "gap",
        "workflow",
        "workflowVersion",
        "goal",
        "goalVersion",
        "goalLink",
        "vision",
      ],
    }).notNull(),
    id: text().notNull(),
    body: text().notNull(),
    addedAt: timestamp("added_at").notNull(),
    /**
     * When an admin took the record out of the brain (brain-forget.ts):
     * its body is then a tombstone holding no words, only what a removed
     * source still shows (its kind and day). Kept, never deleted, so its
     * id stays taken and the same record sent again is left as removed.
     */
    forgottenAt: timestamp("forgotten_at"),
    /** Unfinished work in the shared Brain. Existing records start unexamined. */
    projection: text({ enum: ["add", "erase"] }).default("add"),
    /** Published key, kept through withdrawal until the store confirms erasure. */
    projectedSource: text("projected_source"),
  },
  (table) => [
    uniqueIndex("brain_records_id_idx").on(table.id),
    uniqueIndex("brain_records_source_idx").on(table.projectedSource),
    index("brain_records_projection_idx")
      .on(table.projection, table.position)
      .where(sql.raw("projection IS NOT NULL")),
  ]
);

/**
 * The company's groups of teams (brain-team-groups.ts): the brain's
 * regions. One row per group, in the company's order.
 */
export const brainTeamGroups = sqliteTable("brain_team_groups", {
  id: text().primaryKey(),
  /** The company's own name for it. */
  name: text().notNull(),
  /** The brain's team ids in it, as JSON: each team in one group at most. */
  teamIds: text("team_ids").notNull(),
  /** Its place in the company's order. */
  position: integer().notNull(),
  savedAt: timestamp("saved_at").notNull(),
});

/**
 * Each time an admin saved the groups of teams, or Grasp arranged them
 * (brain-team-groups.ts): the groups whole, as they were before and after,
 * so an earlier set can be put back. Never changed or deleted; the audit
 * event of the change names its id, and who made it.
 */
export const brainTeamGroupSaves = sqliteTable("brain_team_group_saves", {
  id: text().primaryKey(),
  savedAt: timestamp("saved_at").notNull(),
  /** The groups before, as JSON: each one's id, name and teams. */
  before: text().notNull(),
  /** The groups after, as JSON, the same way. */
  after: text().notNull(),
});

/**
 * What became of the brain's gaps (brain-gaps.ts): one row once a
 * gap was asked about, answered or closed, never cleared: answered or
 * closed once, `asked_at` the newest ask while it was open.
 * A gap with no row is open and nobody was asked.
 */
export const brainGapStates = sqliteTable("brain_gap_states", {
  /** The gap's record id. */
  gapId: text("gap_id").primaryKey(),
  askedAt: timestamp("asked_at"),
  closedAt: timestamp("closed_at"),
  /** The answer, in the words of who gave it; null when closed without one. */
  answer: text(),
  /** Their name when they answered, as they chose to give it. */
  answeredBy: text("answered_by"),
});

/**
 * One request Stephen took on outside Grasp (channels/stephen-requests.ts):
 * labels and a day, never the words of the message or of his answer, and
 * never the time of day. Kept by the place's own id for the message, so a
 * resend counts once. Only `done` is billed. Kept 13 months, and gone with
 * the person when they are erased (person-erasure.ts).
 */
export const stephenRequests = sqliteTable(
  "stephen_requests",
  {
    /** `<platform>:<the platform's id for the message>`. */
    id: text().primaryKey(),
    /** `YYYY-MM-DD`, in the organization's time zone. */
    day: text().notNull(),
    place: text().notNull(),
    personId: text("person_id").notNull(),
    teamId: text("team_id"),
    kind: text({
      enum: ["answered", "lookedUp", "changed", "workflow"],
    }).notNull(),
    outcome: text({
      enum: ["done", "unanswered", "notPossible", "stopped", "failed"],
    }).notNull(),
    topicId: text("topic_id"),
    questionId: text("question_id"),
    /** `[{ id, ok }]`: the tools he called, in order. */
    tools: text().notNull(),
    /** `[{ id, why }]`: the tools it would have taken that are off or missing. */
    missing: text().notNull(),
    rating: text({ enum: ["up", "down"] }),
  },
  (table) => [
    index("stephen_requests_day_idx").on(table.day),
    index("stephen_requests_person_idx").on(table.personId),
    index("stephen_requests_question_idx").on(table.questionId),
    index("stephen_requests_topic_idx").on(table.topicId),
  ]
);

/**
 * The cards a request's answer posted that can be pressed later (a held
 * change, a workflow's Start), each by `write:<id>` or `offer:<id>`, with
 * the request it belongs to: a press on it updates that request, never
 * another the person made in the same chat since. Swept with its request.
 */
export const stephenRequestCards = sqliteTable("stephen_request_cards", {
  key: text().primaryKey(),
  requestId: text("request_id").notNull(),
  createdAt: timestamp("created_at").notNull(),
});

/** The company's topics Stephen's requests are sorted into (channels/request-sorting.ts). */
export const stephenRequestTopics = sqliteTable("stephen_request_topics", {
  id: text().primaryKey(),
  name: text().notNull(),
  createdAt: timestamp("created_at").notNull(),
});

/**
 * A question people ask Stephen, in Grasp's own wording, without names or
 * details, with the role best placed to answer it. A page names it only
 * once five or more people asked it.
 */
export const stephenRequestQuestions = sqliteTable(
  "stephen_request_questions",
  {
    id: text().primaryKey(),
    topicId: text("topic_id").notNull(),
    wording: text().notNull(),
    role: text(),
    createdAt: timestamp("created_at").notNull(),
  },
  (table) => [index("stephen_request_questions_topic_idx").on(table.topicId)]
);

/** One attempt on Grasp AI. Its ID joins the counts on model_usage.
 * Only outstanding holds participate in admission. No participant data,
 * provider payloads or keys are kept here. */
export const graspAiRequests = sqliteTable(
  "grasp_ai_requests",
  {
    id: text().primaryKey(),
    period: text().notNull(),
    model: text().notNull(),
    prices: text().notNull(),
    reservedNanos: integer("reserved_nanos").notNull(),
    heldNanos: integer("held_nanos").notNull(),
    state: text({
      enum: ["pending", "reported", "review", "refused"],
    }).notNull(),
    providerRequestId: text("provider_request_id"),
    cacheWriteHourTokens: integer("cache_write_hour_tokens"),
    createdAt: timestamp("created_at").notNull(),
    endedAt: timestamp("ended_at"),
  },
  (table) => [
    index("grasp_ai_holds_idx")
      .on(table.period, table.heldNanos)
      .where(sql`held_nanos > 0`),
    index("grasp_ai_period_idx").on(table.period),
    index("grasp_ai_created_idx").on(table.createdAt),
  ]
);

/** Maintained by the usage triggers in migration 0365. Admission reads
 * one row plus outstanding holds, even at the end of a busy month. */
export const graspAiMonths = sqliteTable("grasp_ai_months", {
  period: text().primaryKey(),
  spentNanos: integer("spent_nanos").notNull(),
});

/** One row per answer, written atomically with settlement and its audit event. */
export const modelUsage = sqliteTable(
  "model_usage",
  {
    /** The provider request's ID, so a batch tried again writes it once. */
    id: text().primaryKey(),
    /** The UTC month it counts in, such as `2026-11`. */
    period: text().notNull(),
    /** The person it was made by or for; null for none. */
    personId: text("person_id"),
    /** What asked: its trigger's type (`person`, `agent`, `workflow`, `system`). */
    triggerType: text("trigger_type").notNull(),
    /**
     * The agent or teammate that asked, distinguished by trigger type; for
     * a chat with a Soul, the Soul, asked through the assistant. Null for
     * every other trigger, and for rows written before agents were told
     * apart, which were all the organization's one agent's.
     */
    agentId: text("agent_id"),
    /** The workflow it was made for: an App's, in its App, or an independent one (no App). */
    workflowAppId: text("workflow_app_id"),
    workflowId: text("workflow_id"),
    /** The run lineage it counts in: its root run, or its account's. */
    runId: text("run_id"),
    /** The App's model binding it was made through, by its App and alias. */
    bindingAppId: text("binding_app_id"),
    bindingAlias: text("binding_alias"),
    /** `<provider>/<model>`. */
    model: text().notNull(),
    /**
     * What the call was for, as its `model.call` audit event says
     * (`brain.recall_analysis`, say): the Brain's spend by purpose is read
     * from it (model-spend.ts `brainSpendByPurpose`). Nullable only as the
     * column was added: every row the gateway writes names it.
     */
    purpose: text(),
    /** Whose key: `organization`, or `platform` for Grasp's own features. */
    credential: text().notNull(),
    /** Which of Grasp's own features, on Grasp's key. */
    feature: text(),
    inputTokens: integer("input_tokens").notNull(),
    outputTokens: integer("output_tokens").notNull(),
    cacheReadTokens: integer("cache_read_tokens").notNull(),
    cacheWriteTokens: integer("cache_write_tokens").notNull(),
    /** US dollars at the provider's list prices (pi's `calculateCost`). */
    cost: real().notNull(),
    /** Frozen list cost for Grasp AI. Never an invoice or a customer charge. */
    costNanos: integer("cost_nanos"),
    /** Whether any of it is an estimate, not the provider's count. */
    estimated: integer({ mode: "boolean" }).notNull(),
    createdAt: timestamp("created_at").notNull(),
  },
  (table) => [
    index("model_usage_period_idx").on(table.period, table.credential),
    index("model_usage_person_idx").on(
      table.period,
      table.personId,
      table.credential
    ),
    // The rows past their retention (`sweepModelUsage`).
    index("model_usage_created_idx").on(table.createdAt),
    index("model_usage_workflow_idx").on(
      table.period,
      table.workflowAppId,
      table.workflowId
    ),
    index("model_usage_binding_idx").on(
      table.period,
      table.bindingAppId,
      table.bindingAlias
    ),
  ]
);

/**
 * One row per chat turn that ran (src/turn-records.ts): how long the
 * person waited for its first model request, first token, first text and
 * its end, what its model requests used and cost, its tools, retries,
 * fallbacks and rate-limit waits, and how it ended. Beside `model_usage`,
 * whose rows are per response: a turn's spend is summed there, never
 * counted twice. Identifiers, counts and times only, never what was said.
 */
export const chatTurns = sqliteTable(
  "chat_turns",
  {
    /** The turn's ID: its question's request ID, so a record written again is kept once. */
    id: text().primaryKey(),
    ...chatColumns(),
    /** Where it was asked: `web`, a chat platform (`slack`, `teams`), or `wake` for a turn nobody asked for there and then. */
    surface: text().notNull(),
    /** `<provider>/<model>`, as the turn asked for it. */
    model: text().notNull(),
    /** How hard it asked the model to think; null for the model's default. */
    effort: text(),
    /** When the question reached the chat's Workspace. */
    sentAt: timestamp("sent_at").notNull(),
    /**
     * Milliseconds from `sent_at` to the turn's first model request (a
     * summary's, should pi compact first), its first token (any delta:
     * text, thinking or a tool call), its first text the chat's watchers
     * could be shown, and its end. Null where it never came, or for a turn
     * a restart cut short (`resumed`).
     */
    firstRequestMs: integer("first_request_ms"),
    firstTokenMs: integer("first_token_ms"),
    firstTextMs: integer("first_text_ms"),
    doneMs: integer("done_ms").notNull(),
    /**
     * What the chat's model requests in the turn used and cost, summaries
     * and cancelled ones included: prompt tokens with the cache's. Not the
     * recall's analysis, which is the Brain's (`brain.recall_analysis`).
     */
    inputTokens: integer("input_tokens").notNull(),
    outputTokens: integer("output_tokens").notNull(),
    cacheReadTokens: integer("cache_read_tokens").notNull(),
    cacheWriteTokens: integer("cache_write_tokens").notNull(),
    /** US dollars at list prices, as the gateway charged each response. */
    cost: real().notNull(),
    /**
     * Each tool it called, by name: `{ "<tool>": { "calls": n, "ms": t } }`,
     * `t` the sum of its calls' own times, a wait for a slot among the
     * reads of one round included (chat-agent.ts `readsAtOnce`): reads that
     * ran together overlap, so `t` may pass the turn's.
     */
    tools: text({ mode: "json" })
      .$type<Record<string, { calls: number; ms: number }>>()
      .notNull(),
    /** Requests pi sent again after a restart cut them off. */
    retries: integer().notNull(),
    /** Models the gateway fell back to after a provider refused one. */
    fallbacks: integer().notNull(),
    /** Rate limits the gateway waited out, and how long in all. */
    rateLimitWaits: integer("rate_limit_waits").notNull(),
    rateLimitWaitMs: integer("rate_limit_wait_ms").notNull(),
    /** The last response's stop reason (`stop`, `length`, `toolUse`, `error`, `aborted`); null for none. */
    stopReason: text("stop_reason"),
    /** `answered`, `failed` or `cancelled`. */
    outcome: text().notNull(),
    /** Why it failed: the gateway's code (`model.timeout`), or what stopped it (`history_revoked`). */
    code: text(),
    /** Whether pi compacted the chat during the turn. */
    compacted: integer({ mode: "boolean" }).notNull(),
    /**
     * Questions the person sent while the turn ran, which it took in and
     * answered after its own (chat-harness.ts `queueQuestion`): its times and use
     * cover them too.
     */
    queued: integer().notNull().default(0),
    /** Whether a restart cut it short and the chat's object took it up again: its times are then unknown. */
    resumed: integer({ mode: "boolean" }).notNull(),
  },
  (table) => [
    // The rows past their retention (`sweepModelUsage`).
    index("chat_turns_sent_idx").on(table.sentAt),
  ]
);

/**
 * How each provider's requests fared last, by whose key, noted after each
 * response in the batch that records it (src/model-usage.ts): when one
 * last worked, and when one last failed and how, never what it carried.
 * What an admin reads as a provider's status (src/ai-providers.ts).
 */
export const providerHealth = sqliteTable(
  "provider_health",
  {
    provider: text().notNull(),
    /** `organization` or `platform`. */
    credential: text().notNull(),
    lastOkAt: integer("last_ok_at"),
    lastFailedAt: integer("last_failed_at"),
    /** How it last failed (`TransportFailure`'s kind). */
    lastFailure: text("last_failure"),
    /** The HTTP status it last failed with, if it answered. */
    lastStatus: integer("last_status"),
    /**
     * What its failing requests show, by the HTTP class seen: `refused`,
     * `not_answering` or `limiting` (`ProviderTrouble`); null while the
     * last one worked, and once the organization replaced the key.
     */
    failingClass: text("failing_class"),
    /** Since when: the first failure of that kind after the last that worked. */
    failingSince: integer("failing_since"),
  },
  (table) => [primaryKey({ columns: [table.provider, table.credential] })]
);

/**
 * Files people uploaded straight into the Brain (brain-uploads.ts), each
 * a source `upload:<id>` there: who uploaded it and who may read it,
 * fixed for its life, and, for one shared with a team or everyone, the
 * name of the file its current version came from, for an admin's listing
 * of shared uploads to erase (no content: the text is the Brain's alone,
 * and an upload for one person keeps even its name in their own store).
 * A row is written before the Brain is given anything under its key, and
 * goes only once that key was erased, so every upload the Brain holds is
 * named here for its deletion.
 */
export const brainUploads = sqliteTable(
  "brain_uploads",
  {
    id: text().primaryKey(),
    uploadedBy: text("uploaded_by").notNull(),
    /** The file's name, as its uploader gave it: null for `me`. */
    name: text(),
    /** Who may read it: its uploader alone, a team, or everyone. */
    readers: text({ enum: ["me", "team", "everyone"] }).notNull(),
    /** The team, for `team`. */
    teamId: text("team_id"),
    /**
     * Its current version, as the Brain answered the add that made it: 0
     * until the first lands. A retried add the Brain answers with an older
     * version changes nothing here.
     */
    version: integer().notNull().default(0),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
    /**
     * When its uploader removed it, a shared one (only they remove):
     * out of use in the Brain for good, its history kept, until an admin
     * erases it (brain-uploads.ts). Null while it is in use. Written first,
     * before the Brain is asked, with `removalOwed`.
     */
    removedAt: timestamp("removed_at"),
    /**
     * Whether the removal is still owed: the Brain's removal not yet known
     * to have returned, or its event not yet stored. The clock completes it
     * (`completeOwedRemovals`).
     */
    removalOwed: integer("removal_owed", { mode: "boolean" })
      .notNull()
      .default(false),
  },
  (table) => [
    check(
      "brain_uploads_team_named",
      sql`${table.readers} <> 'team' OR ${table.teamId} IS NOT NULL`
    ),
    // The removals still owed, oldest first, for the clock to complete
    // (brain-uploads.ts `completeOwedRemovals`): never the whole table. Its
    // condition a literal, as the query writes it, so SQLite uses it.
    index("brain_uploads_removal_owed_idx")
      .on(table.removedAt)
      .where(sql.raw("removal_owed = 1")),
    // The uploads shared with a team or everyone, newest first, for an
    // admin's list (brain-uploads.ts `sharedUploadsFor`): a page reads its
    // own rows, never everyone's own uploads. Its condition a literal, as
    // the query writes it.
    index("brain_uploads_shared_idx")
      .on(table.createdAt, table.id)
      .where(sql.raw("readers <> 'me'")),
  ]
);

/**
 * What core has still to hand over to the new Brain (src/brain-hand-overs.ts):
 * a source by its producer's kind and that producer's id for it, noted from
 * the audit event of the change that touched it, until its hand-over ended:
 * the row goes in the same batch as the one event that says how
 * (src/brain-sources.ts). Never content: what is handed over is read from
 * core's records when the Brain's queue runs the hand-over. `noting` is the
 * ID of the event that noted it, so the relay marks, and a hand-over ends,
 * only the noting it took; a source noted anew by another event is handed
 * over again.
 */
export const brainHandOvers = sqliteTable(
  "brain_hand_overs",
  {
    /** A kind brain-hand-overs.ts registers; the relay drops one it doesn't. */
    producer: text().notNull(),
    sourceId: text("source_id").notNull(),
    noting: text().notNull(),
    notedAt: timestamp("noted_at").notNull(),
    /**
     * When the relay put this noting on the Brain's queue; null until then,
     * and again once it is noted anew.
     */
    relayedAt: timestamp("relayed_at"),
  },
  (table) => [
    primaryKey({ columns: [table.producer, table.sourceId] }),
    // What the relay reads, oldest first: only what it has yet to relay,
    // so it never steps over notings already on the queue.
    index("brain_hand_overs_unrelayed_idx")
      .on(table.notedAt)
      .where(sql`${table.relayedAt} IS NULL`),
  ]
);

/**
 * Whose run results the new Brain holds, by workflow (src/brain-run-sources.ts):
 * one row per person and workflow a run of theirs was handed over for, in
 * their own store (not one an App started). When they lose the workflow's
 * role, the clock marks the row revoked and owed, then the Brain takes those
 * runs' sources out of use a page at a time (history kept), then the
 * removal is no longer owed and its one event is stored. A work record for the clock alone: no read of the Brain reads it.
 */
export const brainRunSources = sqliteTable(
  "brain_run_sources",
  {
    personId: text("person_id").notNull(),
    workflowId: text("workflow_id").notNull(),
    /** Whether a run of theirs was handed over since the last revocation. */
    inUse: integer("in_use", { mode: "boolean" }).notNull().default(true),
    /** When the last revocation was marked: the runs created by then are its. */
    revokedAt: timestamp("revoked_at"),
    /** How many runs that revocation covers, counted when it was marked. */
    runs: integer(),
    /** Whether that revocation's removal or its event is still owed. */
    removalOwed: integer("removal_owed", { mode: "boolean" })
      .notNull()
      .default(false),
    /**
     * Where the owed removal's next page starts, in the order of the index
     * its runs are read by: after the run created at `removedThroughAt`
     * with ID `removedThrough`, the last it took out of use. Before its
     * first page, the last revocation's moment and no run (after every run
     * that one covered), or both null for a first revocation.
     */
    removedThroughAt: timestamp("removed_through_at"),
    removedThrough: text("removed_through"),
    /**
     * When a tick last took the owed removal for a page, whether the page
     * went through or failed: the clock gives the one tried longest ago
     * its turn first, those never tried before all. Null until then.
     */
    triedAt: timestamp("tried_at"),
  },
  (table) => [
    primaryKey({ columns: [table.personId, table.workflowId] }),
    // What the clock checks each minute: the rows in use alone, and the
    // removals still owed, those tried longest ago (or never) first. Each
    // condition a literal, as the queries write it, so SQLite uses it.
    index("brain_run_sources_in_use_idx")
      .on(table.personId, table.workflowId)
      .where(sql.raw("in_use = 1")),
    index("brain_run_sources_owed_idx")
      .on(table.triedAt, table.revokedAt)
      .where(sql.raw("removal_owed = 1")),
  ]
);

/**
 * How each person's own store of the new Brain is doing, as its own alarm
 * last found it (src/brain-own-stores.ts): one row per store, written by
 * the store about itself when its tick ends, and removed once the person's
 * erasure has erased the store. Numbers and flags only, keyed by the
 * SHA-256 of the person's id, never the id: staff read only their sums
 * (the Brain's staff report), never a row.
 */
export const brainOwnStores = sqliteTable("brain_own_stores", {
  /** The SHA-256 of the person's id, in hex. */
  store: text().primaryKey(),
  /** When the store's tick ended: an older report never replaces a newer one. */
  reportedAt: timestamp("reported_at").notNull(),
  /** Items waiting in its queue. */
  waiting: integer().notNull(),
  /** When the one waiting longest was added; null while none waits. */
  oldestWaitingAt: timestamp("oldest_waiting_at"),
  /** Items parked in its queue. */
  parked: integer().notNull(),
  /** Whether a step of its tick last failed, its queue is paused, or its ledger isn't read through. */
  failing: integer({ mode: "boolean" }).notNull(),
  /** Whether its rebuild for the model core runs isn't done yet. */
  notRebuilt: integer("not_rebuilt", { mode: "boolean" }).notNull(),
  /** Whether its SQLite is near what one object holds (`storeNearLimit`). */
  nearLimit: integer("near_limit", { mode: "boolean" }).notNull(),
});

/**
 * Every address a person's sign-ins proved (`accounts.verified_email`),
 * the current one and those a later sign-in replaced (auth.ts): for their
 * erasure alone, which forgets the reader tokens of each and then these
 * rows (person-erasure.ts `identity`, source-readers.ts). Nothing reads
 * it for access: a past address proves nothing.
 */
export const signInAddresses = sqliteTable(
  "sign_in_addresses",
  {
    userId: text("user_id").notNull(),
    address: text().notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.address] })]
);

// The personal suite connections a reader can prove accounts through.
// Keep only opaque ids here. Connect owns verified addresses and group
// proofs, which can be replaced during a token renewal.
export const personalAccounts = sqliteTable(
  "personal_accounts",
  {
    connectionId: text("connection_id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (table) => [index("personal_accounts_user_idx").on(table.userId)]
);

/**
 * A member's Personal AI toggle and default model (personal-ai.ts,
 * personal-ai-rpc.ts). Connect owns their keys; core owns whether Personal AI
 * is active for their private web chats and which of their connected models
 * is their default. Erased with their identity (person-erasure.ts).
 */
export const personalAiSettings = sqliteTable("personal_ai_settings", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  enabled: integer({ mode: "boolean" }).notNull(),
  defaultModel: text("default_model"),
  updatedAt: timestamp("updated_at").notNull(),
});

/**
 * The token the Brain knows each account on a copied reader list by
 * (source-readers.ts, GRA-1761), so the Brain never holds an address or an
 * object ID, and nor does this table: `key` is a keyed hash of the account
 * as lists name it (`<provider>:<account>`, compared form), `token` random,
 * minted the first time a list names the account. `person` is the member
 * who last proved the account theirs as they read (null until one has):
 * erasing them deletes their rows (person-erasure.ts `identity`), so the
 * lists made before name a token nobody holds again; a later list naming
 * the account mints a new one.
 */
export const sourceReaderTokens = sqliteTable(
  "source_reader_tokens",
  {
    key: text().primaryKey(),
    person: text(),
    token: text().notNull(),
    createdAt: timestamp("created_at").notNull(),
  },
  (table) => [index("source_reader_tokens_person_idx").on(table.person)]
);

/**
 * Every group of a provider's that a copied reader list ever named
 * (source-readers.ts `readerPrincipalsOf`, GRA-1761), by the Brain's name
 * of it (`group:<provider>:<tenant>:<group>`), written before the list
 * reaches the Brain. A person reads as only those of their own groups
 * that are here (`heldPrincipalsOf`): the groups sources are shared with,
 * however many groups they are in. A group is no person; nothing is
 * removed, as a name no source holds any more costs a reader nothing.
 */
export const sourceReaderGroups = sqliteTable("source_reader_groups", {
  name: text().primaryKey(),
  /**
   * When the last whole read of an Entra group's members that was kept
   * started (GRA-2146), by either read that keeps them: the daily read of
   * a group mapped to a team (directory-group-reads.ts) or the read of
   * the groups reader lists name (directory-reader-groups.ts); null while
   * none was. No older read's rows land after it, and the second read
   * paces itself by it. What proves a group is
   * `directory_group_members.read_at`.
   */
  directoryReadAt: timestamp("directory_read_at"),
  /**
   * The clock's slot of the directory's last try of the group, whether it
   * read it whole or not: the reads take groups the longest untried
   * first, so one that keeps failing holds up no other.
   */
  directoryTriedAt: timestamp("directory_tried_at"),
});

/**
 * What Grasp proposes for a team's routine (opportunities.ts, GRA-1750),
 * at the evidence it rests on: the model's answer, held to what it was
 * given, kept so it is asked once per evidence. Only while that evidence
 * stands: an opportunity list forgets the rest. No person's data: a form,
 * an App's id, systems from the catalog and step numbers.
 */
export const opportunityProposals = sqliteTable(
  "opportunity_proposals",
  {
    /** The onboarding's id for the team's piece of work. */
    routine: text().notNull(),
    /** The drawing it rests on, by its id in the Brain. */
    evidence: text().notNull(),
    /** The proposal, as JSON (opportunities.ts `proposalSchema`). */
    proposal: text().notNull(),
    createdAt: timestamp("created_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.routine, table.evidence] })]
);

/**
 * Opportunities an admin dismissed (opportunities.ts, GRA-1750), each at
 * the evidence it was shown with: hidden until that changes. Who dismissed
 * it is in the audit log, not here.
 */
export const opportunityDismissals = sqliteTable(
  "opportunity_dismissals",
  {
    id: text("id").notNull(),
    routine: text().notNull(),
    reason: text().$type<NonNullable<OpportunityDismissal["reason"]>>(),
    evidence: text().notNull(),
    createdAt: timestamp("created_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.routine, table.evidence] }),
    uniqueIndex("opportunity_dismissals_id_idx").on(table.id),
  ]
);

/**
 * One explicit adoption per interview proposal. A change to what was seen
 * alongside the drawing never moves the baseline or restarts the count.
 * Keep no activity fingerprint. A team can fall below the reporting
 * threshold. Erasing the interview proposal also removes the link.
 */
export const opportunityWorkflows = sqliteTable(
  "opportunity_workflows",
  {
    /** The audit target. Only this row ties it to a proposal and workflow. */
    id: text().primaryKey(),
    routine: text().notNull(),
    drawingSource: text("drawing_source").notNull(),
    baseline: text({ mode: "json" }).$type<OpportunityBaseline>().notNull(),
    workflowId: text("workflow_id").notNull(),
    version: integer().notNull(),
    linkedAt: timestamp("linked_at").notNull(),
    /**
     * One later published version an admin chose to track after improving
     * the workflow, and from when: its runs count apart, so the version
     * linked first keeps its own figures. Set once, never moved.
     */
    improvedVersion: integer("improved_version"),
    improvedAt: timestamp("improved_at"),
  },
  (table) => [
    uniqueIndex("opportunity_workflows_proposal_idx").on(
      table.routine,
      table.drawingSource
    ),
    foreignKey({
      columns: [table.routine, table.drawingSource],
      foreignColumns: [
        opportunityProposals.routine,
        opportunityProposals.evidence,
      ],
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.workflowId, table.version],
      foreignColumns: [
        workflowResourceVersions.workflowResourceId,
        workflowResourceVersions.version,
      ],
    }),
  ]
);

/**
 * What an organization admin judged of one finished run of a linked
 * workflow (opportunity-workflows.ts): whether it was useful and, when
 * they timed it, the hands-on minutes comparable manual work takes and
 * the minutes the run actually took of people, corrections, review and
 * fallback included. Both minutes or neither. Reported, never measured.
 * Who judged is in the audit log, not here. `revision`, new and opaque on
 * every write, guards each correction and withdrawal: a token never comes
 * back after a withdrawal and a new assessment. Removed with its link or
 * its run.
 */
export const opportunityRunAssessments = sqliteTable(
  "opportunity_run_assessments",
  {
    linkId: text("link_id")
      .notNull()
      .references(() => opportunityWorkflows.id, { onDelete: "cascade" }),
    runId: text("run_id")
      .notNull()
      .references(() => workflowResourceRuns.id, { onDelete: "cascade" }),
    useful: integer({ mode: "boolean" }).notNull(),
    manualMinutes: integer("manual_minutes"),
    actualMinutes: integer("actual_minutes"),
    revision: text().notNull(),
    assessedAt: timestamp("assessed_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.linkId, table.runId] }),
    check(
      "opportunity_run_assessments_timed",
      sql`(manual_minutes IS NULL) = (actual_minutes IS NULL)`
    ),
  ]
);

export const teammateDrafts = sqliteTable(
  "teammate_drafts",
  {
    teammateId: text("teammate_id")
      .notNull()
      .references(() => teammates.id),
    draftId: text("draft_id").notNull(),
    syncVersion: integer("sync_version").notNull(),
    state: text("state").notNull(),
    requesterKey: text("requester_key"),
    /** The workflow that asked for it, by ID; none where a person did. */
    workflow: text("workflow"),
    requestedAt: integer("requested_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.teammateId, t.draftId] }),
    index("teammate_requests_idx").on(t.requesterKey, t.requestedAt, t.draftId),
    index("teammate_drafts_teammate_id_state_updated_at_draft_id_idx").on(
      t.teammateId,
      t.state,
      t.updatedAt,
      t.draftId
    ),
    check(
      "teammate_drafts_valid_0",
      sql`sync_version>0 and state in ('writing','review','dismissed','done')`
    ),
  ]
);
export const teammateErasures = sqliteTable(
  "teammate_erasures",
  {
    teammateId: text("teammate_id")
      .notNull()
      .references(() => teammates.id),
    kind: text("kind").notNull(),
    lookup: text("lookup").notNull(),
    keyVersion: integer("key_version"),
    phase: text("phase").notNull(),
    operationId: text("operation_id"),
    nextAt: integer("next_at"),
    attempts: integer("attempts").notNull().default(0),
    completedAt: integer("completed_at"),
  },
  (t) => [
    primaryKey({ columns: [t.teammateId, t.kind, t.lookup] }),
    index("teammate_erasures_kind_lookup_teammate_id_idx").on(
      t.kind,
      t.lookup,
      t.teammateId
    ),
    index("teammate_erasures_phase_next_at_teammate_id_idx").on(
      t.phase,
      t.nextAt,
      t.teammateId
    ),
    index("teammate_erasures_operation_id_phase_idx").on(
      t.operationId,
      t.phase
    ),
    check(
      "teammate_erasures_valid_0",
      sql`kind in ('person','address','teammate','left') and (kind='address')=(key_version is not null)`
    ),
    check(
      "teammate_erasures_valid_1",
      sql`phase in ('touched','pending','done') and attempts>=0 and (phase='pending')=(next_at is not null) and (phase='done')=(completed_at is not null) and (phase='touched')=(operation_id is null)`
    ),
  ]
);
