import {
  canSignInAgain,
  unknownOutcomeListLimit,
} from "@grasp-os/shared/connect";
import type {
  ListedConnection,
  PendingAction,
  UnknownOutcome,
  UnknownOutcomeCursor,
} from "@grasp-os/shared/connect";
import { isExpectedError } from "@grasp-os/shared/errors";
import {
  noHomePreferences,
  briefItemIdPattern,
} from "@grasp-os/shared/home-preferences";
import type { HomeBriefEntry } from "@grasp-os/shared/home-preferences";
import { errorFields, log } from "@grasp-os/shared/log";
import { pageLanguages } from "@grasp-os/shared/page-limits";
import type { PageLanguage } from "@grasp-os/shared/page-limits";
import type { Permission } from "@grasp-os/shared/permissions";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import {
  dismissItemSchema,
  homeItemIdSchema,
  homeItemLimits,
  reopenItemSchema,
  snoozeItemSchema,
  teammateChatNewsMs,
  waitingErrors,
  waitingParts,
  waitingVerdictSchema,
} from "@grasp-os/shared/waiting";
import type {
  BriefItem,
  BriefSyncIssue,
  HeldWriteItem,
  HomeItemSource,
  HomeItemStateEntry,
  RoutineItem,
  StoppedEventsItem,
  TeammateChatItem,
  TeammateHandoverItem,
  WaitingApi,
  WaitingBriefMeta,
  WaitingFeed,
  WaitingItem,
  WaitingKind,
  WaitingPart,
  WaitingSettled,
  WaitingVerdict,
} from "@grasp-os/shared/waiting";
import { waitUntil } from "cloudflare:workers";
import { and, eq, exists, isNull, lte, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { z } from "zod";

import type { AppsRpc } from "./apps-rpc.ts";
import { activeMember } from "./auth/auth.ts";
import type { BindingApprovalsRpc } from "./bindings/approvals-rpc.ts";
import { homeFeeds, statesAtConnect } from "./brain/sync.ts";
import { offeredAmong } from "./connections/connections.ts";
import type { ConnectionsRpc } from "./connections/connections.ts";
import type { PendingActionsRpc } from "./connections/held-actions/pending-actions.ts";
import type { UnknownOutcomesRpc } from "./connections/held-actions/unknown-outcomes.ts";
import { connectionOwnersOf } from "./connections/owners.ts";
import { classesOn } from "./connections/tool-classes.ts";
import {
  brainSyncItems,
  brainSyncSources,
  homeItemState,
  notifications,
} from "./db/core/schema.ts";
import { inList } from "./db/d1.ts";
import { insertWhere } from "./db/insert-where.ts";
import type { DecisionsRpc } from "./decisions/rpc.ts";
import { workspace } from "./durable-objects.ts";
import type { HeldStartsRpc } from "./held-starts-rpc.ts";
import { refreshHomeFirst } from "./home-auto-refresh.ts";
import { expired } from "./home-brief.ts";
import { suiteOf } from "./home-calls.ts";
import {
  homeChoicesOf,
  ownAmong,
  shownEntry,
  shownPrepared,
  suiteProductOf,
} from "./home-choices.ts";
import { withDueFollowUps } from "./home-follow-ups.ts";
import { withStandingDrafts } from "./home-knowledge.ts";
import { withMeetingMail, withMeetingPrep } from "./home-meeting-prep.ts";
import { keepHomeLanguage } from "./home-refresh.ts";
import { clearReplyFiles } from "./home-send.ts";
import { allInOrder } from "./in-order.ts";
import { modelSettings } from "./models.ts";
import {
  waitingNotifications,
  withinRole,
} from "./organization/notifications.ts";
import type { NotificationsRpc } from "./organization/notifications.ts";
import type { PermissionsRpc } from "./permissions/rpc.ts";
import { personalWorkspaceId } from "./personal-workspace.ts";
import { CoreRpcTarget } from "./rpc-target.ts";
import { withPerson } from "./session-check.ts";
import type { SessionCheck } from "./session-check.ts";
import type { SkillsRpc } from "./skills-rpc.ts";

// What waits on a person, in one feed (@grasp-os/shared/waiting). It
// keeps nothing of its own: each part is read through the namespace the
// person reaches it by anyway, with that namespace's checks, so the feed
// can't show anyone more than those do; what connect holds for them is
// read as their chats' follows read it
// (connections/held-actions/pending-actions.ts `heldInGrasp`); a verdict is
// that namespace's own call, which checks again and audits as it always does.
// What the feed decides itself is only whom a kind waits on, where its
// namespace lists more than that: permission requests (listed for builders too)
// and apps to approve wait on the organization's admins; a connection on
// whoever may sign in to it again; a version up for review on the member who
// answers for its App; a share of a skill on the organization's admins. Not
// audited: reading it shows a person what they may already see, as the parts
// do.
//
// The one thing it keeps is what each person set aside of their own feed
// (`home_item_state`): an item snoozed until a time, or a notice
// dismissed, by the item's ID. Only theirs, by the session's person, and
// it settles nothing: what the item is about still waits until settled
// through its own call. Not audited either: it changes nothing anyone but
// that person sees.

/** The namespaces the feed is read from and acts through: the session's own. */
export interface WaitingSources {
  /**
   * What connect holds for the person
   * (connections/held-actions/pending-actions.ts `heldInGrasp`).
   */
  held: (person: Identity) => Promise<PendingAction[]>;
  pendingActions: Pick<PendingActionsRpc, "confirm" | "decline">;
  unknownOutcomes: UnknownOutcomesRpc;
  permissions: PermissionsRpc;
  apps: AppsRpc;
  notifications: NotificationsRpc;
  connections: Pick<ConnectionsRpc, "list" | "catalog">;
  decisions: DecisionsRpc;
  heldStarts: HeldStartsRpc;
  /** Apps' and workflows' bindings that wait on an admin (`bindingApprovals.pending`). */
  bindings: Pick<BindingApprovalsRpc, "pending">;
  /** Shares of skills that wait for an admin (`skills.waiting`). */
  skills: Pick<SkillsRpc, "waiting">;
}

/** Who reads the feed: whom each item is for follows from it. */
interface Reader {
  env: Env;
  person: Identity;
  /** The item waits on the reader themself. */
  forMe: { type: "person"; userId: string };
  /** One of the organization's admins. */
  admin: boolean;
  /** The language of the page that asks, if it said. */
  language: PageLanguage | undefined;
  /** The clock at which the feed is read (ms since epoch). */
  now: number;
}

/** How long ago a personal mail/calendar sync may last have been read to its end before Home flags it stale: a quiet one is read every quarter of an hour. */
export const homeBriefSyncStaleMs = 60 * 60 * 1000;

/** Whether a sync last read at `readAt` has stood still too long by `now`. */
const isLongAgo = (readAt: number, now: number): boolean =>
  now - readAt > homeBriefSyncStaleMs;

/** What one part came to: its items, and for notifications/brief, what the page says besides. */
interface PartRead {
  teammateDrafts?: WaitingFeed["teammateDrafts"];
  partial?: WaitingFeed["unread"][number];
  items: WaitingItem[];
  notifications?: Pick<WaitingFeed, "unreadNotifications">;
  brief?: WaitingBriefMeta;
}

/** Each part's read, through its namespace, into the feed's items. */
type Parts = Record<
  WaitingPart,
  (sources: WaitingSources, reader: Reader) => Promise<PartRead>
>;

/** Every page of the person's calls of unknown outcome, as `list` pages them. */
const everyOutcome = async (
  outcomes: UnknownOutcomesRpc
): Promise<UnknownOutcome[]> => {
  const all: UnknownOutcome[] = [];
  let before: UnknownOutcomeCursor | undefined;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- each page goes on from the last
    const page = await outcomes.list(before);
    all.push(...page);
    const last = page.at(-1);
    if (page.length < unknownOutcomeListLimit || last === undefined) {
      return all;
    }
    before = last.cursor;
  }
};

/**
 * The version of the App a grant of `request` approves, as it is current
 * now (`current`): the asking App's, or, for a workflow's request on one
 * of an App's functions, that App's. Null for any other request.
 */
const reviewedVersionOf = (
  { subject, object }: Permission,
  current: ReadonlyMap<string, number | null>
): number | null => {
  if (subject.type === "app") {
    return current.get(subject.appId) ?? null;
  }
  return object.type === "app" && object.function !== undefined
    ? (current.get(object.appId) ?? null)
    : null;
};

/**
 * The permission requests waiting for an admin, each with the version of
 * its App current now: what a grant approves.
 */
const requestItems = async (
  { permissions, apps }: WaitingSources,
  { admin }: Reader
): Promise<PartRead> => {
  if (!admin) {
    return { items: [] };
  }
  const requests = await permissions.list(undefined, "requested");
  // What a grant would approve, read only when a request waits.
  const listed = requests.length === 0 ? [] : await apps.list();
  const current = new Map(listed.map((app) => [app.id, app.currentVersion]));
  return {
    items: requests.map((request) => ({
      kind: "permissionRequest",
      id: `permissionRequest:${request.id}`,
      at: request.requestedAt,
      urgent: false,
      waitsOn: { type: "admin" },
      verdicts: ["grant", "reject"],
      request,
      reviewedVersion: reviewedVersionOf(request, current),
    })),
  };
};

/** The person's notifications: questions they were asked, schedules of theirs that stopped, workflows changed under their triggers, sources connect stopped hearing or began leaving out for their triggers, what core found of their approved packages, and what Apps told them. */
const notificationItems = async (
  { connections }: WaitingSources,
  { env, person, forMe }: Reader
): Promise<PartRead> => {
  const page = await waitingNotifications(env, person);
  // Named by their accounts as the person may see them: read only when a
  // source connect stopped hearing or began leaving out is among them.
  const named = page.notifications.some(
    ({ type }) => type === "events_stopped" || type === "events_dropped"
  )
    ? await connections.list()
    : [];
  const connectionsById = new Map(named.map((listed) => [listed.id, listed]));
  /** The account `connection` is of, while the person may see it. */
  const accountOf = (connection: string): StoppedEventsItem["account"] => {
    const listed = connectionsById.get(connection);
    // A connection to a connector made from a URL listens for no events:
    // never one of these.
    return listed === undefined || listed.source === "connector"
      ? null
      : {
          name: listed.accountName,
          source: listed.source,
          provider: listed.provider,
        };
  };
  return {
    items: page.notifications.map((notification): WaitingItem => {
      const base = { at: notification.at, urgent: false, waitsOn: forMe };
      switch (notification.type) {
        case "gap_asked": {
          return {
            ...base,
            kind: "openQuestion",
            id: `openQuestion:${notification.id}`,
            verdicts: [],
            notification,
          };
        }
        case "trigger_stopped": {
          return {
            ...base,
            kind: "stoppedSchedule",
            id: `stoppedSchedule:${notification.id}`,
            verdicts: [],
            notification,
          };
        }
        case "trigger_workflow_changed": {
          return {
            ...base,
            kind: "workflowChanged",
            id: `workflowChanged:${notification.id}`,
            verdicts: [],
            notification,
          };
        }
        case "events_stopped": {
          return {
            ...base,
            kind: "stoppedEvents",
            urgent: true,
            id: `stoppedEvents:${notification.id}`,
            verdicts: [],
            notification,
            account: accountOf(notification.connection),
          };
        }
        case "events_dropped": {
          return {
            ...base,
            kind: "droppedEvents",
            urgent: true,
            id: `droppedEvents:${notification.id}`,
            verdicts: [],
            notification,
            account: accountOf(notification.connection),
          };
        }
        case "package_revoked":
        case "package_advisory": {
          return {
            ...base,
            kind: "packageNotice",
            urgent: notification.type === "package_revoked",
            id: `packageNotice:${notification.id}`,
            verdicts: [],
            notification,
          };
        }
        case "app_message": {
          return {
            ...base,
            kind: "appMessage",
            id: `appMessage:${notification.id}`,
            verdicts: [],
            notification,
          };
        }
        default: {
          return notification satisfies never;
        }
      }
    }),
    notifications: {
      unreadNotifications: page.unread,
    },
  };
};

/** The person's connections whose access ran out, among those they may sign in to again. */
const connectionItems = async (
  { connections }: WaitingSources,
  { person, forMe }: Reader
): Promise<PartRead> => {
  const listed = await connections.list();
  // What a connection's entry is called and whether it is offered, read
  // only when one waits to be signed in to again.
  const catalog = listed.some(({ status }) => status === "needs_reauth")
    ? await connections.catalog()
    : { entries: [] };
  const entries = new Map(
    catalog.entries.map((entry) => [`${entry.source}:${entry.id}`, entry])
  );
  return {
    items: listed.flatMap((connection): WaitingItem[] => {
      const entry = entries.get(`${connection.source}:${connection.provider}`);
      const waits =
        connection.status === "needs_reauth" &&
        canSignInAgain(connection, entry, person);
      return waits
        ? [
            {
              kind: "signInAgain",
              id: `signInAgain:${connection.id}`,
              // Core says what waits now, not since when.
              at: null,
              // Workflows that use it wait until someone signs in again.
              urgent: true,
              waitsOn: forMe,
              verdicts: [],
              connection,
              integration: {
                source: connection.source,
                id: connection.provider,
                // The catalog alone has its name: its ID stands in.
                name: entry?.name ?? connection.provider,
              },
            },
          ]
        : [];
    }),
  };
};

/** Where the mail and calendar syncs of one connection stand together. */
interface ConnectionSyncState {
  /** One of them can't be read any more, or what was read can't be kept. */
  failing: boolean;
  /** When each was last read to its end (ms since the epoch), null for never. */
  readAt: (number | null)[];
}

/**
 * Where the mail and calendar syncs of `connectionIds` stand, by connection:
 * connect reads them and says when it last could, and core keeps what it
 * read, and says when that failed (`brain_sync_sources`: `personId`'s own
 * rows alone, never a shared connection's or another person's). When connect
 * doesn't answer, only core's part is known.
 *
 * What fails counts once the last success is long ago, or at once while
 * there was none: it is tried again in a minute, and one hiccup of an
 * Outlook folder is no news. A first read the provider's rate limit holds
 * counts once it was held that long. What core failed to keep counts only
 * where connect's last whole read is long ago too: connect reads no further
 * while a page of its waits for core, and a quiet mailbox gives core nothing
 * new for hours. A folder deleted for good fails until
 * connect next lists the folders, within a day.
 */
const syncStatesOf = async (
  env: Env,
  personId: string,
  connectionIds: readonly string[],
  now: number
): Promise<Map<string, ConnectionSyncState>> => {
  const [read, unkept] = await Promise.all([
    statesAtConnect(env, connectionIds),
    drizzle(env.DB)
      .selectDistinct({ connectionId: brainSyncSources.connectionId })
      .from(brainSyncSources)
      .where(
        and(
          eq(brainSyncSources.personId, personId),
          eq(brainSyncSources.dropped, false),
          inList(brainSyncSources.connectionId, connectionIds),
          inList(brainSyncSources.feed, homeFeeds),
          sql`${brainSyncSources.lastErrorAt} > coalesce(${brainSyncSources.lastSuccessAt}, 0)`,
          sql`coalesce(${brainSyncSources.lastSuccessAt}, 0) < ${now - homeBriefSyncStaleMs}`
        )
      ),
  ]);
  const states = new Map<string, ConnectionSyncState>();
  const stateOf = (connectionId: string): ConnectionSyncState => {
    const state = states.get(connectionId) ?? { failing: false, readAt: [] };
    states.set(connectionId, state);
    return state;
  };
  for (const { connectionId, feed, failedAt, limitedSince, readAt } of read ??
    []) {
    if (homeFeeds.includes(feed)) {
      const state = stateOf(connectionId);
      state.failing ||=
        readAt === null
          ? failedAt !== null ||
            (limitedSince !== null && isLongAgo(limitedSince, now))
          : failedAt !== null && isLongAgo(readAt, now);
      state.readAt.push(readAt);
    }
  }
  for (const { connectionId } of unkept) {
    const state = stateOf(connectionId);
    state.failing ||=
      state.readAt.length === 0 ||
      state.readAt.some((at) => at === null || isLongAgo(at, now));
  }
  return states;
};

/** Whether `connection` is a mailbox and calendar Home reads: Google's or Microsoft's own suite. */
const isMailSuite = ({
  source,
  provider,
}: Pick<ListedConnection, "source" | "provider">): boolean =>
  source === "native" && (provider === "google" || provider === "microsoft");

/**
 * Where a connection with no sync recorded stands: one just connected that
 * Home reads can still have been missed; an app without mail has none.
 */
const unsyncedYet = (
  connection: ListedConnection | undefined
): ConnectionSyncState | undefined =>
  connection !== undefined && isMailSuite(connection)
    ? { failing: false, readAt: [] }
    : undefined;

/** Whether a connection's syncs fail, or one of them hasn't been read since a brief missed what was new in it (`missed`). */
const isFailing = (
  { failing, readAt }: ConnectionSyncState,
  missed: number | undefined
): boolean =>
  failing ||
  (missed !== undefined &&
    (readAt.length === 0 || readAt.some((at) => at === null || at < missed)));

/**
 * Stale or failing mail/calendar syncs among `personId`'s own enabled active
 * connections (`syncStatesOf`), and those whose newest items the last brief
 * couldn't fetch (`unreadAt`), until connect says they were read since.
 */
const syncIssuesOf = async (
  env: Env,
  personId: string,
  enabledIds: readonly string[],
  ownActive: ReadonlyMap<string, ListedConnection>,
  unreadAt: ReadonlyMap<string, number>,
  now: number
): Promise<BriefSyncIssue[]> => {
  if (enabledIds.length === 0) {
    return [];
  }
  const states = await syncStatesOf(env, personId, enabledIds, now);
  const nameCounts = new Map<string, number>();
  for (const connectionId of enabledIds) {
    const connection = ownActive.get(connectionId);
    if (connection !== undefined) {
      nameCounts.set(
        connection.name,
        (nameCounts.get(connection.name) ?? 0) + 1
      );
    }
  }
  const issues: BriefSyncIssue[] = [];
  for (const connectionId of enabledIds) {
    const connection = ownActive.get(connectionId);
    const state = states.get(connectionId) ?? unsyncedYet(connection);
    if (state === undefined || connection === undefined) {
      continue;
    }
    const stale = state.readAt.some((at) => at !== null && isLongAgo(at, now));
    const failing = isFailing(state, unreadAt.get(connectionId));
    if (failing || stale) {
      const lastReadAt = Math.max(0, ...state.readAt.map((at) => at ?? 0));
      const label =
        (nameCounts.get(connection.name) ?? 0) > 1 &&
        connection.accountName !== null &&
        connection.accountName.trim().length > 0
          ? `${connection.name} (${connection.accountName})`
          : connection.name;
      issues.push({
        connectionId,
        name: label,
        status: failing ? "failing" : "stale",
        lastSuccessAt:
          lastReadAt === 0 ? null : new Date(lastReadAt).toISOString(),
      });
    }
  }
  return issues.toSorted(
    (a, b) =>
      a.name.localeCompare(b.name) ||
      a.connectionId.localeCompare(b.connectionId)
  );
};

/** Whether a reply on `entry`, of `mailbox`, can go out from Home (home-send.ts), where the company lets Grasp write to others or not (`allowed`). */
const sendingOf = (
  entry: HomeBriefEntry,
  mailbox: ListedConnection | undefined,
  allowed: boolean
): BriefItem["sending"] => {
  const sends =
    entry.kind === "reply" &&
    entry.thread !== "" &&
    mailbox !== undefined &&
    isMailSuite(mailbox);
  if (!sends) {
    return "none";
  }
  return allowed ? "on" : "off";
};

// Transfers stay visible until the owner resumes the Desk. Orphaned
// profiles have no reviewer, so admins receive no information about work.
const handovers = async (
  { env, person, forMe }: Reader,
  /** Which of their drafts its new owner may be shown (teammate-lists.ts `draftsShown`). */
  shown: SQL
): Promise<TeammateHandoverItem[]> => {
  const { eligible, erasing, face, handedTo } =
    await import("./teammate-access.ts");
  const user = person.userId;
  const rows = await drizzle(env.DB).all<
    TeammateHandoverItem["teammate"] & { at: number }
  >(
    sql`select teammates.id teammateId,teammates.generation,${face},teammates.owner_id ownerId,
      case when teammates.owner_id is null then teammates.updated_at else teammates.handover_at end at,
      case when teammates.owner_id=${user} and not ${erasing(sql`teammates.id`)} then
        (select count(*) from teammate_drafts d where d.teammate_id=teammates.id and ${shown})
      end waiting from teammates where (${handedTo(user)} and ${eligible(user)})
        or (teammates.state='paused' and teammates.owner_id is null and ${eligible(user, true)})`
  );
  return rows.map(({ at, ...teammate }) => ({
    kind: "teammateHandover",
    id: `teammateHandover:${teammate.teammateId}:${teammate.generation}`,
    at: new Date(at).toISOString(),
    urgent: true,
    waitsOn: forMe,
    verdicts: [],
    teammate,
  }));
};

/**
 * What the person's own routines (routines.ts) and the chats they asked a
 * Soul in (`Workspace.teammateChatNews`) have to tell them, each with its
 * Soul's face.
 */
const soulItems = async ({
  env,
  person,
  forMe,
  now,
}: Reader): Promise<(RoutineItem | TeammateChatItem)[]> => {
  const own = workspace(env, personalWorkspaceId(person.userId));
  const [ofRoutines, ofChats] = await Promise.all([
    own.routineNews(person.userId),
    own.teammateChatNews(person.userId, now),
  ]);
  const news = [...ofRoutines, ...ofChats];
  if (news.length === 0) {
    return [];
  }
  const { eligible, face } = await import("./teammate-access.ts");
  const ids = [...new Set(news.map(({ teammateId }) => teammateId))];
  // Only those the person can open: none while its owner is suspended.
  const faces = await drizzle(env.DB).all<NonNullable<RoutineItem["teammate"]>>(
    sql`select id teammateId,${face} from teammates
      where ${inList(sql`id`, ids)} and state!='erased'
        and (owner_id is null or ${eligible(sql`teammates.owner_id`)})`
  );
  const itemOf = ({ at, teammateId }: (typeof news)[number]) => ({
    at,
    urgent: false,
    waitsOn: forMe,
    verdicts: [],
    teammate: faces.find((each) => each.teammateId === teammateId) ?? null,
  });
  // Set aside, each is back with what it has to tell next (`withoutAnswered`).
  return [
    ...ofRoutines.map((routine) => ({
      kind: "routine" as const,
      id: `routine:${routine.routineId}`,
      ...itemOf(routine),
      routine,
    })),
    ...ofChats.map((chat) => ({
      kind: "teammateChat" as const,
      id: `teammateChat:${chat.chatId}`,
      ...itemOf(chat),
      chat,
    })),
  ];
};
const parts: Parts = {
  teammates: async (_sources, reader) => {
    const { env, person, forMe } = reader;
    if (person.staff || person.guest) {
      return { items: [] };
    }
    const { draftsShown, waitingDrafts } = await import("./teammate-lists.ts");
    const shown = await draftsShown(env, person.userId);
    const [{ drafts, code, more }, handedOver, ofSouls] = await allInOrder([
      waitingDrafts(env, person.userId, shown),
      handovers(reader, shown.where),
      soulItems(reader),
    ]);
    const hydrated: PartRead = {
      items: drafts.map(({ at, draft }) => ({
        kind: "teammateDraft",
        id: `teammateDraft:${draft.draftId}`,
        at,
        urgent:
          draft.failure !== null ||
          draft.delivery?.state === "unknown" ||
          draft.delivery?.state === "refused",
        waitsOn: forMe,
        verdicts: [],
        draft,
      })),
      teammateDrafts: {
        toCheck: drafts.filter(
          ({ draft }) =>
            draft.state === "review" &&
            draft.delivery?.state !== "queued" &&
            draft.delivery?.state !== "sending"
        ).length,
        whole: !more && code === undefined,
      },
      ...(code === undefined ? {} : { partial: { part: "teammates", code } }),
    };
    hydrated.items.push(...handedOver, ...ofSouls);
    return hydrated;
  },
  held: async (sources, { env, person, forMe }) => {
    const held = await sources.held(person);
    const ownWorkspace = personalWorkspaceId(person.userId);
    // Only resolve titles for the person's own Grasp chats, never chat-app
    // conversations (`channel:<person>`) or another workspace.
    const chatIds = held.flatMap((action) =>
      action.context.type === "chat" &&
      action.context.workspaceId === ownWorkspace
        ? [action.context.chatId]
        : []
    );
    const needsApps = held.some(
      (action) => action.subject.type === "app" || action.context.type === "app"
    );
    const [chatNames, appList] = await Promise.all([
      chatIds.length === 0
        ? Promise.resolve<Record<string, string>>({})
        : workspace(env, ownWorkspace).chatTitles(person.userId, chatIds),
      needsApps ? sources.apps.list() : Promise.resolve([]),
    ]);
    const appNames = new Map(appList.map(({ id, name }) => [id, name]));
    return {
      items: held.map((action) => {
        let askedBy: HeldWriteItem["askedBy"];
        if (action.subject.type === "workflow") {
          askedBy = { kind: "workflow", name: null };
        } else if (action.context.type === "chat") {
          askedBy = {
            kind: "chat",
            name:
              action.context.workspaceId === ownWorkspace
                ? (chatNames[action.context.chatId] ?? null)
                : null,
          };
        } else {
          const appId =
            action.subject.type === "app"
              ? action.subject.appId
              : action.context.appId;
          askedBy = { kind: "app", name: appNames.get(appId) ?? null };
        }
        return {
          kind: "heldWrite",
          id: `heldWrite:${action.id}`,
          at: action.requestedAt,
          // What asked for it waits on the answer.
          urgent: true,
          waitsOn: forMe,
          verdicts: ["approve", "decline"],
          action,
          askedBy,
        };
      }),
    };
  },
  outcomes: async ({ unknownOutcomes }, { forMe }) => {
    const outcomes = await everyOutcome(unknownOutcomes);
    return {
      items: outcomes.map((outcome) => ({
        kind: "unknownOutcome",
        // Its key and its claim: the same call sent again and lost again
        // is another item.
        id: `unknownOutcome:${JSON.stringify([outcome.key, outcome.claim])}`,
        at: outcome.sentAt,
        // A run may wait on the answer that was lost.
        urgent: true,
        waitsOn: forMe,
        // Nobody lets go out again what they can't read (`withheld`).
        verdicts:
          outcome.withheld === undefined
            ? ["happened", "notHappened"]
            : ["happened"],
        outcome,
      })),
    };
  },
  requests: requestItems,
  notifications: notificationItems,
  connections: connectionItems,
  // Live App and workflow versions whose bindings no admin approved: an
  // App's requests through them and a workflow's starts are refused, so
  // they are urgent. Every one, however many are live (bindings/requests.ts
  // reads them a page at a time), as `outcomes` reads every page.
  bindings: async ({ bindings }, { admin }) => {
    if (!admin) {
      return { items: [] };
    }
    const pending = await bindings.pending();
    return {
      items: pending.map((each) => ({
        kind: "bindingApproval",
        id: `bindingApproval:${each.subject.type}:${each.subject.id}:${each.version}`,
        at: null,
        urgent: true,
        waitsOn: { type: "admin" },
        verdicts: [],
        pending: each,
      })),
    };
  },
  decisions: async ({ decisions }, { forMe }) => {
    const waiting = await decisions.waiting();
    return {
      items: waiting.map((decision) => ({
        kind: "decision",
        id: `decision:${decision.id}`,
        at: null,
        // Its run waits on the answer.
        urgent: true,
        waitsOn: forMe,
        verdicts: [],
        decision,
      })),
    };
  },
  heldStarts: async ({ heldStarts }, { forMe }) => {
    const held = await heldStarts.list();
    return {
      items: held.map((start) => ({
        kind: "heldStart",
        id: `heldStart:${start.id}`,
        at: start.requestedAt,
        // The chat's agent waits on the answer.
        urgent: true,
        waitsOn: forMe,
        verdicts: ["confirm", "decline"],
        start,
      })),
    };
  },
  // Shares of skills that wait on the organization's own admins, decided
  // on the skills page, where their text is read.
  skillShares: async ({ skills }, { admin }) => {
    if (!admin) {
      return { items: [] };
    }
    const waiting = await skills.waiting();
    return {
      items: waiting.map((share) => ({
        kind: "skillShare",
        id: `skillShare:${share.id}`,
        at: share.requestedAt,
        urgent: false,
        waitsOn: { type: "admin" },
        verdicts: [],
        share,
      })),
    };
  },
  // The person's own Home brief (meetings today/tomorrow, mail needing a
  // reply), kept only in their own Workspace object. Personal connections
  // only. Company facts are added separately to open meetings at read time.
  brief: async ({ connections }, { env, person, forMe, language }) => {
    const own = workspace(env, personalWorkspaceId(person.userId));
    const readPrefs = async () => {
      try {
        return await own.homePreferences(person.userId);
      } catch (error) {
        if (
          isExpectedError(error) &&
          error.code === "home.preferences_unreadable"
        ) {
          return { preferences: noHomePreferences, version: 0 };
        }
        throw error;
      }
    };
    const [keptBrief, keptPrefs, settings, listed, classes] = await Promise.all(
      [
        own.homeBriefForFeed(person.userId),
        readPrefs(),
        modelSettings(env),
        connections.list(),
        classesOn(env),
        language === undefined
          ? undefined
          : keepHomeLanguage(env, person.userId, language),
      ]
    );

    // Their own active connections of unhidden entries alone, as in all of
    // Home: not one to sign in to again (`signInAgain`).
    const ownActive = ownAmong(await offeredAmong(env, listed), person.userId);
    const { enabledConnectionIds: enabledIds } = homeChoicesOf(
      keptPrefs,
      ownActive
    );
    const enabledSet = new Set<string>(enabledIds);
    const now = Date.now();
    const entries = await withStandingDrafts(
      env,
      person.userId,
      await withDueFollowUps(
        env,
        person.userId,
        keptBrief.entries.filter(({ entry }) => {
          const connectionId = entry.cites[0]?.connectionId;
          return (
            connectionId !== undefined &&
            enabledSet.has(connectionId) &&
            !expired(entry, now)
          );
        }),
        new Date(now)
      )
    );
    const items: BriefItem[] = entries.map(
      ({ id, entry, prepared, state }) => ({
        kind: "brief",
        id,
        at: entry.at,
        urgent: false,
        waitsOn: forMe,
        verdicts: [],
        entry: entry.kind === "reply" ? shownEntry(entry, enabledSet) : entry,
        prepared:
          prepared === null ? null : shownPrepared(prepared, enabledSet),
        state,
        sending: sendingOf(
          entry,
          entry.cites[0] && ownActive.get(entry.cites[0].connectionId),
          classes.includes("reach-others")
        ),
      })
    );
    // A single lookup per active Gmail account, even for a stack of drafts.
    // The client gets presence alone. Missing mailbox settings never hide mail.
    const mailboxes = new Set(
      items.flatMap(({ entry, sending }) => {
        const id = entry.cites[0]?.connectionId;
        return sending === "on" &&
          id &&
          ownActive.get(id)?.provider === "google"
          ? [id]
          : [];
      })
    );
    // The address each reply goes out from, as a send picks it: without it
    // the card names the account.
    const sendsFrom = async () => {
      const ids = new Set(
        items.flatMap(({ entry, sending }) =>
          sending === "none" ? [] : (entry.cites[0]?.connectionId ?? [])
        )
      );
      if (ids.size === 0) {
        return;
      }
      const owners = await connectionOwnersOf(env, [...ids]).catch(() => []);
      const addresses = new Map(
        owners.map((owner) => [owner.id, suiteOf(owner)?.mailbox])
      );
      for (const item of items) {
        const mailbox = addresses.get(item.entry.cites[0]?.connectionId ?? "");
        if (item.sending !== "none" && mailbox !== undefined) {
          item.mailbox = mailbox;
        }
      }
    };
    await Promise.all([
      sendsFrom(),
      ...[...mailboxes].map(async (id) => {
        const signature = await own
          .homeSignature(person.userId, id)
          .catch(() => null);
        if (signature !== null) {
          for (const item of items) {
            if (
              item.sending === "on" &&
              item.entry.cites[0]?.connectionId === id
            ) {
              item.hasSignature = true;
            }
          }
        }
      }),
    ]);
    const syncIssues = await syncIssuesOf(
      env,
      person.userId,
      enabledIds,
      ownActive,
      new Map(
        (keptBrief.brief?.sources ?? []).flatMap(({ connectionId, unreadAt }) =>
          unreadAt === null
            ? []
            : [[connectionId, Date.parse(unreadAt)] as const]
        )
      ),
      now
    );
    return {
      items,
      brief: {
        making: keptBrief.making,
        canMake: settings.models.length > 0,
        muteRuleCount: keptPrefs.preferences.muteRules.length,
        syncIssues,
      },
    };
  },
};

/**
 * Reads one part. A part that fails leaves the rest: the feed names it,
 * with its code when the failure is one a caller may see.
 */
const readPart = async (
  part: WaitingPart,
  read: () => Promise<PartRead>
): Promise<PartRead | { part: WaitingPart; code: string }> => {
  try {
    return await read();
  } catch (error) {
    if (isExpectedError(error)) {
      return { part, code: error.code };
    }
    log.error("waiting.part_failed", { part, ...errorFields(error) });
    return { part, code: "internal.unexpected" };
  }
};

/** Priority bucket: urgent first, then upcoming brief meetings (earliest first), then newest first. */
const orderBucket = (item: WaitingItem): number => {
  if (item.urgent) {
    return 0;
  }
  return item.kind === "brief" && item.entry.kind === "meeting" ? 1 : 2;
};

/** Urgent first, then soonest meetings, then newest (one without a date as of `readAt`), then by ID. */
const ordered = (items: WaitingItem[], readAt: string): WaitingItem[] =>
  items.toSorted((a, b) => {
    const bucket = orderBucket(a) - orderBucket(b);
    if (bucket !== 0) {
      return bucket;
    }
    if (orderBucket(a) === 1) {
      return (
        (a.at ?? readAt).localeCompare(b.at ?? readAt) ||
        a.id.localeCompare(b.id)
      );
    }
    return (
      (b.at ?? readAt).localeCompare(a.at ?? readAt) || a.id.localeCompare(b.id)
    );
  });

/**
 * The person's connections and the catalog, each asked of connect at most
 * once for one read of the feed, however many parts need them.
 */
const askedOnce = (
  connections: WaitingSources["connections"]
): WaitingSources["connections"] => {
  let listed: ReturnType<typeof connections.list> | undefined;
  let catalog: ReturnType<typeof connections.catalog> | undefined;
  return {
    list: async () => await (listed ??= connections.list()),
    catalog: async () => await (catalog ??= connections.catalog()),
  };
};

/** The connection of the first source a brief's item names. */
const firstCited = ({ cites }: BriefItem["entry"]): string | undefined =>
  cites[0]?.connectionId;

/** The connection a connector's item is about; undefined for any other item. */
const connectionOf = (item: WaitingItem): string | undefined => {
  // What a Soul or a routine tells is about no connection.
  if ("teammate" in item) {
    return undefined;
  }
  switch (item.kind) {
    case "heldWrite": {
      return item.action.connectionId;
    }
    case "unknownOutcome": {
      return item.outcome.key.connectionId;
    }
    case "signInAgain": {
      return item.connection.id;
    }
    case "stoppedEvents":
    case "droppedEvents": {
      return item.notification.connection;
    }
    case "brief": {
      return firstCited(item.entry);
    }
    case "teammateDraft":
    case "heldStart":
    case "permissionRequest":
    case "openQuestion":
    case "stoppedSchedule":
    case "workflowChanged":
    case "packageNotice":
    case "appMessage":
    case "bindingApproval":
    case "decision":
    case "skillShare": {
      return undefined;
    }
    default: {
      return item satisfies never;
    }
  }
};

/**
 * `items`, each connector's with the connection it is about as the person
 * may see it (`source`), read only when one is among them. Where the
 * connections can't be read, the items go without: their part says so.
 */
const withSources = async (
  items: WaitingItem[],
  connections: WaitingSources["connections"]
): Promise<WaitingItem[]> => {
  if (items.every((item) => connectionOf(item) === undefined)) {
    return items;
  }
  try {
    const [listed, catalog] = await Promise.all([
      connections.list(),
      connections.catalog(),
    ]);
    const entries = new Map(
      catalog.entries.map((entry) => [`${entry.source}:${entry.id}`, entry])
    );
    const byId = new Map(
      listed.map((connection) => [connection.id, connection])
    );
    const sources = new Map(
      listed.map((connection): [string, HomeItemSource] => {
        const entry = entries.get(
          `${connection.source}:${connection.provider}`
        );
        return [
          connection.id,
          {
            id: connection.provider,
            name: entry?.name ?? connection.name,
            logo: entry?.logo ?? null,
            account: connection.accountName,
          },
        ];
      })
    );
    return items.map((item) => {
      const connectionId = connectionOf(item);
      const base =
        connectionId === undefined ? undefined : sources.get(connectionId);
      if (base === undefined || connectionId === undefined) {
        return item;
      }
      if (item.kind === "brief") {
        const suite = suiteProductOf(item.entry, byId.get(connectionId) ?? {});
        return suite === null
          ? { ...item, source: base }
          : { ...item, source: { ...base, ...suite, logo: null } };
      }
      return { ...item, source: base };
    });
  } catch (error) {
    if (!isExpectedError(error)) {
      log.error("waiting.sources_failed", errorFields(error));
    }
    return items;
  }
};

/**
 * A snooze whose time ran out, or a dismissed Soul's chat older than Home
 * tells of chats (`teammateChatNewsMs`). Reading a notice and dismissing it
 * are separate choices; notices' dismissals go with their notices.
 */
const stale = (now: number) =>
  or(
    and(
      eq(homeItemState.status, "snoozed"),
      or(
        isNull(homeItemState.snoozeUntil),
        lte(homeItemState.snoozeUntil, new Date(now))
      )
    ),
    and(
      sql`${homeItemState.itemId} LIKE 'teammateChat:%'`,
      lte(homeItemState.updatedAt, new Date(now - teammateChatNewsMs))
    )
  );

/** Deletes `userId`'s rows that no longer count. */
const pruned = (db: DrizzleD1Database, userId: string, now: number) =>
  db
    .delete(homeItemState)
    .where(and(eq(homeItemState.userId, userId), stale(now)));

/** As {@link pruned}, logging a failure rather than throwing it. */
const pruneQuietly = async (
  db: DrizzleD1Database,
  userId: string,
  now: number
): Promise<void> => {
  try {
    await pruned(db, userId, now);
  } catch (error) {
    log.warn("home.item_states_prune_failed", errorFields(error));
  }
};

/** What `userId` set aside, as of `now`, by item ID; prunes what ran out without waiting for it. */
const itemStatesOf = async (
  db: DrizzleD1Database,
  userId: string,
  now: number
): Promise<WaitingFeed["itemStates"]> => {
  const rows = await db
    .select({
      itemId: homeItemState.itemId,
      status: homeItemState.status,
      snoozeUntil: homeItemState.snoozeUntil,
      updatedAt: homeItemState.updatedAt,
    })
    .from(homeItemState)
    .where(eq(homeItemState.userId, userId));
  const states: WaitingFeed["itemStates"] = {};
  let anyStale = false;
  for (const { itemId, status, snoozeUntil, updatedAt } of rows) {
    if (status !== "snoozed") {
      if (
        itemId.startsWith("teammateChat:") &&
        updatedAt.getTime() <= now - teammateChatNewsMs
      ) {
        anyStale = true;
      } else {
        // A sent reply stays off the feed under the same rules as a dismissal.
        states[itemId] = {
          status: "dismissed",
          updatedAt: updatedAt.toISOString(),
        };
      }
    } else if (snoozeUntil === null || snoozeUntil.getTime() <= now) {
      anyStale = true;
    } else {
      states[itemId] = {
        status,
        snoozeUntil: snoozeUntil.toISOString(),
        updatedAt: updatedAt.toISOString(),
      };
    }
  }
  if (anyStale) {
    // After the answer, best effort: the next read or write prunes again
    // what this misses.
    waitUntil(pruneQuietly(db, userId, now));
  }
  return states;
};

/** Every kind of item, to name one in a log by its ID alone. */
const kinds: Record<WaitingKind, true> = {
  teammateHandover: true,
  teammateDraft: true,
  teammateChat: true,
  routine: true,
  heldWrite: true,
  heldStart: true,
  unknownOutcome: true,
  permissionRequest: true,
  openQuestion: true,
  stoppedSchedule: true,
  workflowChanged: true,
  packageNotice: true,
  stoppedEvents: true,
  droppedEvents: true,
  appMessage: true,
  bindingApproval: true,
  signInAgain: true,
  decision: true,
  skillShare: true,
  brief: true,
};

/** Adds `value` to the set keyed by `key` in `map`. */
const addToMapSet = (
  map: Map<string, Set<string>>,
  key: string,
  value: string
) => {
  let set = map.get(key);
  if (set === undefined) {
    set = new Set();
    map.set(key, set);
  }
  set.add(value);
};

/**
 * Looks up synced Brain source keys (`sync:<key>`) in `brain_sync_items` by
 * exact primary key `(connection_id, feed, item_id)` — zero full-connection
 * scans, purely B-tree point lookups.
 */
const lookupSyncKeys = async (
  db: DrizzleD1Database,
  feed: "calendar" | "gmail" | "mail",
  idsByConn: ReadonlyMap<string, ReadonlySet<string>>,
  out: Set<string>
): Promise<void> => {
  if (idsByConn.size === 0) {
    return;
  }
  const connIds = [...idsByConn.keys()];
  const itemIds = [
    ...new Set([...idsByConn.values()].flatMap((set) => [...set])),
  ];
  if (itemIds.length === 0) {
    return;
  }
  const rows = await db
    .select({
      connectionId: brainSyncItems.connectionId,
      itemId: brainSyncItems.itemId,
      key: brainSyncItems.key,
    })
    .from(brainSyncItems)
    .where(
      and(
        inList(brainSyncItems.connectionId, connIds),
        eq(brainSyncItems.feed, feed),
        inList(brainSyncItems.itemId, itemIds)
      )
    )
    .all();
  for (const row of rows) {
    if (idsByConn.get(row.connectionId)?.has(row.itemId) === true) {
      out.add(`sync:${row.key}`);
    }
  }
};

/**
 * Builds exact Outlook mail `item_id` values (`<place>/<message>`) for active
 * mail folders of `personId` from `brain_sync_sources` (using its primary key
 * `(connection_id, feed, place)`), plus any explicit folder named in the held
 * write. Bounded to 100 folder rows.
 */
const outlookMailIdsOf = async (
  db: DrizzleD1Database,
  personId: string,
  messageIdsByConn: ReadonlyMap<string, ReadonlySet<string>>,
  explicitFoldersByConn: ReadonlyMap<string, ReadonlySet<string>>
): Promise<Map<string, Set<string>>> => {
  const out = new Map<string, Set<string>>();
  if (messageIdsByConn.size === 0) {
    return out;
  }
  const connIds = [...messageIdsByConn.keys()];
  const sources = await db
    .select({
      connectionId: brainSyncSources.connectionId,
      place: brainSyncSources.place,
    })
    .from(brainSyncSources)
    .where(
      and(
        eq(brainSyncSources.personId, personId),
        eq(brainSyncSources.dropped, false),
        inList(brainSyncSources.connectionId, connIds),
        eq(brainSyncSources.feed, "mail")
      )
    )
    .limit(100)
    .all();
  const placesByConn = new Map<string, Set<string>>();
  for (const source of sources) {
    addToMapSet(placesByConn, source.connectionId, source.place);
  }
  for (const [connectionId, folders] of explicitFoldersByConn) {
    for (const folder of folders) {
      addToMapSet(placesByConn, connectionId, folder);
    }
  }
  for (const [connectionId, messageIds] of messageIdsByConn) {
    const places = placesByConn.get(connectionId);
    if (places === undefined) {
      continue;
    }
    for (const place of places) {
      for (const messageId of messageIds) {
        addToMapSet(out, connectionId, `${place}/${messageId}`);
      }
    }
  }
  return out;
};

/** Extracts explicit thread, event, and message targets from held writes on brief connections. */
const heldTargetsOf = (
  items: readonly WaitingItem[],
  briefConnections: ReadonlySet<string>
) => {
  const heldBriefKeys = new Set<string>();
  const eventIdsByConn = new Map<string, Set<string>>();
  const messageIdsByConn = new Map<string, Set<string>>();
  const foldersByConn = new Map<string, Set<string>>();
  for (const item of items) {
    if (
      item.kind !== "heldWrite" ||
      !briefConnections.has(item.action.connectionId) ||
      typeof item.action.input !== "string"
    ) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(item.action.input);
    } catch {
      continue;
    }
    const parsedInput = z.record(z.string(), z.unknown()).safeParse(parsed);
    if (!parsedInput.success) {
      continue;
    }
    const input = parsedInput.data;
    const { connectionId } = item.action;
    for (const field of ["threadId", "conversationId"]) {
      const value = input[field];
      if (typeof value === "string" && value.length > 0) {
        heldBriefKeys.add(`thread:${connectionId}/${value}`);
      }
    }
    for (const field of ["eventId", "event"]) {
      const value = input[field];
      if (typeof value === "string" && value.length > 0) {
        heldBriefKeys.add(`event:${connectionId}/${value}`);
        addToMapSet(eventIdsByConn, connectionId, value);
      }
    }
    for (const field of ["messageId", "message"]) {
      const value = input[field];
      if (typeof value === "string" && value.length > 0) {
        addToMapSet(messageIdsByConn, connectionId, value);
      }
    }
    for (const field of ["folderId", "folder"]) {
      const value = input[field];
      if (typeof value === "string" && value.length > 0) {
        addToMapSet(foldersByConn, connectionId, value);
      }
    }
  }
  return { heldBriefKeys, eventIdsByConn, messageIdsByConn, foldersByConn };
};

/**
 * Drops any brief item already represented by a `signInAgain` item for the
 * same connection or a `heldWrite` for the same thread or event: the
 * actionable item wins, so the person never sees the same thing twice.
 */
const dedupBriefItems = async (
  env: Env,
  personId: string,
  items: WaitingItem[]
): Promise<WaitingItem[]> => {
  const briefItems = items.filter(
    (item): item is BriefItem => item.kind === "brief"
  );
  if (briefItems.length === 0) {
    return items;
  }
  const reauthConnections = new Set(
    items.flatMap((item) =>
      item.kind === "signInAgain" ? [item.connection.id] : []
    )
  );
  const briefConnections = new Set<string>(
    briefItems.flatMap((item) =>
      item.entry.cites.map(({ connectionId }) => connectionId)
    )
  );
  const { heldBriefKeys, eventIdsByConn, messageIdsByConn, foldersByConn } =
    heldTargetsOf(items, briefConnections);
  const heldCiteKeys = new Set<string>();
  if (eventIdsByConn.size > 0 || messageIdsByConn.size > 0) {
    const db = drizzle(env.DB);
    const outlookIds = await outlookMailIdsOf(
      db,
      personId,
      messageIdsByConn,
      foldersByConn
    );
    await Promise.all([
      lookupSyncKeys(db, "calendar", eventIdsByConn, heldCiteKeys),
      lookupSyncKeys(db, "gmail", messageIdsByConn, heldCiteKeys),
      lookupSyncKeys(db, "mail", outlookIds, heldCiteKeys),
    ]);
  }
  return items.filter((item) => {
    if (item.kind !== "brief") {
      return true;
    }
    if (
      item.entry.cites.some(({ connectionId }) =>
        reauthConnections.has(connectionId)
      )
    ) {
      return false;
    }
    if (
      heldBriefKeys.has(item.entry.key) ||
      (item.entry.kind === "reply" &&
        heldBriefKeys.has(
          `thread:${item.entry.cites[0]?.connectionId}/${item.entry.thread}`
        ))
    ) {
      return false;
    }
    return !item.entry.cites.some(({ key }) => heldCiteKeys.has(key));
  });
};

/** When the latest came of what `item` tells of; undefined for one that stays what it is. */
const latestOf = (item: WaitingItem): string | undefined => {
  if (item.kind === "routine" || item.kind === "teammateChat") {
    return item.at ?? undefined;
  }
  // Of any mail the card answers, one added to it since too.
  return item.kind === "brief" && item.entry.kind === "reply"
    ? (item.entry.at ?? item.entry.latestAt)
    : undefined;
};

/**
 * `states` without a mail card marked done before its conversation went
 * on, and a routine or a Soul's chat set aside before it answered again:
 * what they were done with was the message before. A mail dated later than `now` says
 * nothing of when it came, and would never stay done.
 */
const withoutAnswered = (
  states: WaitingFeed["itemStates"],
  items: readonly WaitingItem[],
  now: number
): WaitingFeed["itemStates"] => {
  const reopened = new Set(
    items.flatMap((item) => {
      const state = states[item.id];
      if (
        state === undefined ||
        (state.status === "snoozed" &&
          item.kind !== "routine" &&
          item.kind !== "teammateChat")
      ) {
        return [];
      }
      const latest = Date.parse(latestOf(item) ?? "");
      return latest > Date.parse(state.updatedAt) && latest <= now
        ? [item.id]
        : [];
    })
  );
  return Object.fromEntries(
    Object.entries(states).filter(([id]) => !reopened.has(id))
  );
};

/** The kind an item's ID names, for a log: never the rest of the ID. */
const kindOf = (itemId: string): string => {
  const kind = itemId.slice(0, itemId.indexOf(":"));
  return Object.hasOwn(kinds, kind) ? kind : "unknown";
};

/** Everything that waits on `person`, each part read on its own. */
const feedOf = async (
  env: Env,
  given: WaitingSources,
  person: Identity,
  language: PageLanguage | undefined
): Promise<WaitingFeed> => {
  const sources = { ...given, connections: askedOnce(given.connections) };
  const now = Date.now();
  const reader: Reader = {
    env,
    person,
    forMe: { type: "person", userId: person.userId },
    admin: isAdmin(person.role),
    language,
    now,
  };
  const [read, itemStates] = await Promise.all([
    Promise.all(
      waitingParts.map(
        async (part) =>
          await readPart(part, async () => await parts[part](sources, reader))
      )
    ),
    itemStatesOf(drizzle(env.DB), person.userId, now),
  ]);
  const readAt = new Date().toISOString();
  const items: WaitingItem[] = [];
  const unread: WaitingFeed["unread"] = [];
  let teammateDrafts: WaitingFeed["teammateDrafts"];
  let counts: PartRead["notifications"];
  let brief: WaitingBriefMeta | undefined;
  for (const result of read) {
    if ("code" in result) {
      unread.push(result);
    } else {
      if (result.partial) {
        unread.push(result.partial);
      }
      items.push(...result.items);
      teammateDrafts ??= result.teammateDrafts;
      counts ??= result.notifications;
      brief ??= result.brief;
    }
  }
  const deduped = await dedupBriefItems(env, person.userId, items);
  const states = withoutAnswered(itemStates, deduped, now);
  const listed = ordered(
    await withSources(deduped, sources.connections),
    readAt
  );
  return {
    readAt,
    items: withMeetingMail(
      await withMeetingPrep(env, person.userId, listed, states, now),
      states
    ),
    itemStates: states,
    unread,
    unreadNotifications: counts?.unreadNotifications ?? 0,
    ...(teammateDrafts === undefined ? {} : { teammateDrafts }),
    ...(brief === undefined ? {} : { brief }),
  };
};

/** The item an input to set one aside names, or `waiting.invalid_item`. */
const itemIdOf = (input: unknown): string => {
  const parsed = homeItemIdSchema.safeParse(
    typeof input === "object" && input !== null && "itemId" in input
      ? input.itemId
      : undefined
  );
  if (!parsed.success) {
    throw waitingErrors.create("waiting.invalid_item");
  }
  return parsed.data;
};

type NoticeKind = Exclude<
  z.output<typeof dismissItemSchema>["kind"],
  "brief" | "routine" | "teammateChat"
>;

/**
 * The Home item each stored notification type is shown as, for every type
 * the column holds: a type added to it doesn't compile until it is shown as
 * one, or as none (a question, which is never set aside).
 */
const noticeKindOfType = {
  gap_asked: null,
  trigger_stopped: "stoppedSchedule",
  trigger_workflow_changed: "workflowChanged",
  package_revoked: "packageNotice",
  package_advisory: "packageNotice",
  events_stopped: "stoppedEvents",
  brain_sync_stopped: "stoppedEvents",
  company_brain_sync_stopped: "stoppedEvents",
  events_dropped: "droppedEvents",
  app_message: "appMessage",
} as const satisfies Record<
  (typeof notifications.$inferSelect)["type"],
  NoticeKind | null
>;

/**
 * The stored types an item of `kind` may be. A guessed prefix must not
 * dismiss a different kind or mark a question read.
 */
const noticeTypesOf = (kind: NoticeKind) =>
  Object.entries(noticeKindOfType).flatMap(([type, shownAs]) =>
    shownAs === kind ? [type] : []
  );

/** What the person may do about what waits on them. */
export class WaitingRpc extends CoreRpcTarget implements WaitingApi {
  readonly #env: Env;
  readonly #check: SessionCheck;
  readonly #sources: WaitingSources;

  constructor(env: Env, check: SessionCheck, sources: WaitingSources) {
    super();
    this.#env = env;
    this.#check = check;
    this.#sources = sources;
  }

  async list(language?: PageLanguage): Promise<WaitingFeed> {
    const spoken = z.enum(pageLanguages).safeParse(language).data;
    return await withPerson(this.#check, async (person) => {
      waitUntil(refreshHomeFirst(this.#env, person.userId));
      return await feedOf(this.#env, this.#sources, person, spoken);
    });
  }

  async snooze(
    input: z.input<typeof snoozeItemSchema>
  ): Promise<HomeItemStateEntry> {
    return await withPerson(this.#check, async ({ userId }) => {
      const itemId = itemIdOf(input);
      const parsed = snoozeItemSchema.safeParse(input);
      if (
        itemId.startsWith("teammateDraft:") ||
        itemId.startsWith("teammateHandover:")
      ) {
        throw waitingErrors.create("waiting.invalid_item");
      }
      const now = Date.now();
      const until = parsed.success
        ? Date.parse(parsed.data.snoozeUntil)
        : Number.NaN;
      if (
        Number.isNaN(until) ||
        until < now + homeItemLimits.minSnoozeMs ||
        until > now + homeItemLimits.maxSnoozeMs
      ) {
        throw waitingErrors.create("waiting.invalid_snooze");
      }
      // A person may only put off brief items from their own brief: never
      // another person's or a forged brief ID.
      if (
        itemId.startsWith("brief:") &&
        (!briefItemIdPattern.test(itemId) ||
          !(await workspace(
            this.#env,
            personalWorkspaceId(userId)
          ).hasHomeBriefItem(userId, itemId)))
      ) {
        throw waitingErrors.create("waiting.invalid_item");
      }
      await this.#set(userId, itemId, now, until);
      log.info("home.item_snoozed", { userId, itemKind: kindOf(itemId) });
      return {
        status: "snoozed",
        snoozeUntil: new Date(until).toISOString(),
        updatedAt: new Date(now).toISOString(),
      };
    });
  }

  async dismiss(
    input: z.input<typeof dismissItemSchema>
  ): Promise<HomeItemStateEntry> {
    return await withPerson(this.#check, async ({ userId }) => {
      const itemId = itemIdOf(input);
      // Its kind one of the notices (`dismissibleWaitingKinds`), and the
      // one its ID names.
      const parsed = dismissItemSchema.safeParse(input);
      if (!parsed.success || !itemId.startsWith(`${parsed.data.kind}:`)) {
        throw waitingErrors.create("waiting.not_dismissible");
      }
      const { kind } = parsed.data;
      const now = Date.now();
      if (kind === "brief") {
        if (
          !briefItemIdPattern.test(itemId) ||
          !(await workspace(
            this.#env,
            personalWorkspaceId(userId)
          ).hasHomeBriefItem(userId, itemId))
        ) {
          throw waitingErrors.create("waiting.invalid_item");
        }
        await this.#set(userId, itemId, now, "brief");
        await clearReplyFiles(this.#env, userId, itemId);
        log.info("home.item_dismissed", { userId, itemKind: kind });
        return { status: "dismissed", updatedAt: new Date(now).toISOString() };
      }
      if (kind === "routine" || kind === "teammateChat") {
        await this.#set(userId, itemId, now, kind);
        log.info("home.item_dismissed", { userId, itemKind: kind });
        return { status: "dismissed", updatedAt: new Date(now).toISOString() };
      }
      const id = itemId.slice(kind.length + 1);
      await this.#set(userId, itemId, now, { kind, id });
      // Every other dismissible kind is a notification: read once dismissed, so
      // the count of unread ones agrees. Best effort, as it is dismissed
      // already: one gone since is read enough.
      try {
        await this.#sources.notifications.markRead(
          [id],
          new Date(now).toISOString()
        );
      } catch (error) {
        if (!isExpectedError(error)) {
          log.error("home.item_dismissed_unread", errorFields(error));
        }
      }
      log.info("home.item_dismissed", { userId, itemKind: kind });
      return { status: "dismissed", updatedAt: new Date(now).toISOString() };
    });
  }

  async reopen(input: z.input<typeof reopenItemSchema>): Promise<void> {
    await withPerson(this.#check, async ({ userId }) => {
      const parsed = reopenItemSchema.safeParse(input);
      if (
        parsed.success &&
        (parsed.data.itemId.startsWith("teammateDraft:") ||
          parsed.data.itemId.startsWith("teammateHandover:"))
      ) {
        throw waitingErrors.create("waiting.invalid_item");
      }
      if (!parsed.success) {
        throw waitingErrors.create("waiting.invalid_item");
      }
      const { itemId } = parsed.data;
      await drizzle(this.#env.DB)
        .delete(homeItemState)
        .where(
          and(
            eq(homeItemState.userId, userId),
            eq(homeItemState.itemId, itemId)
          )
        );
      log.info("home.item_reopened", { userId, itemKind: kindOf(itemId) });
    });
  }

  /** Sets one personal snooze or dismissal, replacing the previous choice. */
  async #set(
    userId: string,
    itemId: string,
    now: number,
    choice:
      | number
      | "brief"
      | "routine"
      | "teammateChat"
      | { kind: NoticeKind; id: string }
  ): Promise<void> {
    const db = drizzle(this.#env.DB);
    const state = {
      status: typeof choice === "number" ? "snoozed" : "dismissed",
      snoozeUntil: typeof choice === "number" ? new Date(choice) : null,
      updatedAt: new Date(now),
    } as const;
    // A removal may have completed since the session check. A notification
    // may also have gone away, or be kept from them since their role
    // changed. None of these can leave a new row behind.
    const allowed = and(
      activeMember(this.#env, userId),
      typeof choice === "number" || typeof choice === "string"
        ? undefined
        : exists(
            db
              .select({ id: notifications.id })
              .from(notifications)
              .where(
                and(
                  eq(notifications.personId, userId),
                  eq(notifications.id, choice.id),
                  inList(notifications.type, noticeTypesOf(choice.kind)),
                  withinRole(this.#env)
                )
              )
          )
    );
    const [, written] = await db.batch([
      pruned(db, userId, now),
      insertWhere(
        db,
        homeItemState,
        { userId, itemId, ...state },
        allowed
      ).onConflictDoUpdate({
        target: [homeItemState.userId, homeItemState.itemId],
        set: state,
      }),
    ]);
    if (written.meta.changes === 0) {
      throw waitingErrors.create("waiting.invalid_item");
    }
  }

  async settle(verdict: WaitingVerdict): Promise<WaitingSettled> {
    return await withPerson(this.#check, async () => {
      const parsed = waitingVerdictSchema.safeParse(verdict);
      if (!parsed.success) {
        throw waitingErrors.create("waiting.invalid_verdict");
      }
      return await this.#settle(parsed.data);
    });
  }

  async #settle(
    verdict: z.output<typeof waitingVerdictSchema>
  ): Promise<WaitingSettled> {
    const sources = this.#sources;
    switch (verdict.kind) {
      case "heldWrite": {
        await (verdict.verdict === "approve"
          ? sources.pendingActions.confirm(verdict.id, verdict.inputHash)
          : sources.pendingActions.decline(verdict.id));
        return { kind: verdict.kind };
      }
      case "heldStart": {
        await (verdict.verdict === "confirm"
          ? sources.heldStarts.confirm(verdict.id, verdict.argsHash)
          : sources.heldStarts.decline(verdict.id));
        return { kind: verdict.kind };
      }
      case "unknownOutcome": {
        await sources.unknownOutcomes.resolve(
          verdict.key,
          verdict.verdict === "happened" ? "happened" : "not_happened",
          verdict.claim
        );
        return { kind: verdict.kind };
      }
      case "permissionRequest": {
        await (verdict.verdict === "grant"
          ? sources.permissions.grant(verdict.id, verdict.reviewed)
          : sources.permissions.decline(verdict.id));
        return { kind: verdict.kind };
      }
      default: {
        return verdict satisfies never;
      }
    }
  }
}
