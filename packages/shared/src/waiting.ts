import { z } from "zod";

import type { PendingBindings } from "./binding-approvals.ts";
import type { ListedConnection } from "./connections.ts";
import type { CatalogSource } from "./connector-catalog.ts";
import type { DecisionView } from "./decisions.ts";
import { defineErrorFamily } from "./errors.ts";
import type { PendingAction } from "./held-actions.ts";
import type { HeldStart } from "./held-starts.ts";
import type { HomeBriefEntry, HomePrepared } from "./home-preferences.ts";
import { identifierMaxLength, identifierSchema } from "./ids.ts";
import type { ChatId } from "./ids.ts";
import type {
  AppMessageNotification,
  EventsDroppedNotification,
  EventsStoppedNotification,
  GapAskedNotification,
  PackageNotification,
  TriggerStoppedNotification,
  TriggerWorkflowChangedNotification,
} from "./notifications.ts";
import type { PageLanguage } from "./page-limits.ts";
import { grantReviewSchema } from "./permissions.ts";
import type { Permission } from "./permissions.ts";
import type { ChatOutcome, RoutineNews } from "./routines.ts";
import type { SkillShare } from "./skills.ts";
import type { Card, Decision, Public } from "./teammates.ts";
import type { UnknownOutcome } from "./unknown-outcomes.ts";
import { unknownOutcomeKeySchema } from "./unknown-outcomes.ts";

// What waits on a person (core's decisions/waiting-rpc.ts): one feed of
// everything that stops until they decide or do something, each item of a kind,
// with the verdicts it takes there and then. Core reads every kind
// through its own API, as the person may read it, so the feed shows
// nobody anything they couldn't see already, and a verdict acts through
// that same kind's own call, its checks and audit included: the feed adds
// no way to decide anything. An item goes by itself once what it is
// about is settled, wherever that was. A kind settled on its own page (a
// decision, which is confirmed there; a connection to sign in to again; a question of the brain)
// takes no verdict here.

/** Why a call on what waits was refused. */
export const waitingErrors = defineErrorFamily({
  "waiting.invalid_verdict":
    "That isn't a verdict one of the kinds of what waits takes.",
  "waiting.invalid_item": "That isn't an item of what waits.",
  "waiting.invalid_snooze":
    "Snooze time must be between one minute and thirty days from now.",
  "waiting.not_dismissible":
    "This item requires a decision and cannot be dismissed.",
});

/** Who an item waits on: the person themself, or an admin. */
export type WaitsOn = { type: "person"; userId: string } | { type: "admin" };

interface ItemBase {
  /** Stable from one read to the next: its kind and what it is about, e.g. `heldWrite:<id>`. */
  id: string;
  /** When it came in (ISO 8601); null when core keeps no date for it, only that it waits now. */
  at: string | null;
  /** Something stops until it is settled: a run, a call, a connection. */
  urgent: boolean;
  waitsOn: WaitsOn;
  /**
   * The connection it is about, by its catalog entry and account, while
   * the person may see it: set on a connector's items alone (`heldWrite`,
   * `unknownOutcome`, `signInAgain`, `stoppedEvents`, `droppedEvents`).
   */
  source?: HomeItemSource;
}

/** Who or what asked for a held write, by the name this person may read. */
export interface HeldWriteAsker {
  kind: "chat" | "app" | "workflow";
  name: string | null;
}

/** A change an agent, App or run wants to make, held until the person approves it. */
export interface HeldWriteItem extends ItemBase {
  kind: "heldWrite";
  verdicts: ("approve" | "decline")[];
  action: PendingAction;
  /** The chat, app, or workflow that asked for this write, when resolved. */
  askedBy?: HeldWriteAsker;
}

/** A start of a workflow a chat's agent asked for, held until the person confirms it. */
export interface HeldStartItem extends ItemBase {
  kind: "heldStart";
  verdicts: ("confirm" | "decline")[];
  start: HeldStart;
}

/** A change sent for the person whose answer was lost: they say whether it happened. */
export interface UnknownOutcomeItem extends ItemBase {
  kind: "unknownOutcome";
  verdicts: ("happened" | "notHappened")[];
  outcome: UnknownOutcome;
}

/** A permission an App or agent asked for, which an admin grants or rejects. */
export interface PermissionRequestItem extends ItemBase {
  kind: "permissionRequest";
  verdicts: ("grant" | "reject")[];
  request: Permission;
  /**
   * The version of the asking App current as it was read, which a grant
   * approves (`GrantReview`); for a workflow's request on one of an App's
   * functions, that App's; null for any other request, or an App with
   * none current.
   */
  reviewedVersion: number | null;
}

/** One of the brain's open questions an admin asked the person: answered in the brain. */
export interface OpenQuestionItem extends ItemBase {
  kind: "openQuestion";
  verdicts: never[];
  notification: GapAskedNotification;
}

/** A schedule trigger the person owns that stopped after too many failed starts: enabled again where they manage it. */
export interface StoppedScheduleItem extends ItemBase {
  kind: "stoppedSchedule";
  verdicts: never[];
  notification: TriggerStoppedNotification;
}

/** A workflow the person's triggers start, of which someone else made another version live: their triggers start it, acting as them. */
export interface WorkflowChangedItem extends ItemBase {
  kind: "workflowChanged";
  verdicts: never[];
  notification: TriggerWorkflowChangedNotification;
}

/** Packages of an App the person builds, revoked as malware or newly advised against. */
export interface PackageNoticeItem extends ItemBase {
  kind: "packageNotice";
  verdicts: never[];
  notification: PackageNotification;
}

/**
 * A mailbox or drive the person's triggers listen to, which connect
 * stopped hearing: their triggers there start nothing new until it
 * answers again.
 */
export interface StoppedEventsItem extends ItemBase {
  kind: "stoppedEvents";
  verdicts: never[];
  notification: EventsStoppedNotification;
  /** The connection's account and catalog entry, while the person may see it. */
  account: {
    name: string | null;
    source: CatalogSource;
    provider: string;
  } | null;
}

/**
 * A source the person's triggers listen to, whose records connect began
 * leaving out as they don't fit its event: their triggers start nothing
 * for those.
 */
export interface DroppedEventsItem extends ItemBase {
  kind: "droppedEvents";
  verdicts: never[];
  notification: EventsDroppedNotification;
  /** The connection's account and catalog entry, while the person may see it. */
  account: StoppedEventsItem["account"];
}

/** What an App the person can open told them: opened on the App's page. */
export interface AppMessageItem extends ItemBase {
  kind: "appMessage";
  verdicts: never[];
  notification: AppMessageNotification;
}

/**
 * An App's or a workflow's live version whose bindings no admin approved,
 * so it can't reach what they declare: for the organization's admins, who
 * approve each binding on it (`BindingApprovalsApi.approve`).
 */
export interface BindingApprovalItem extends ItemBase {
  kind: "bindingApproval";
  verdicts: never[];
  pending: PendingBindings;
}

/** A connection whose access ran out, which the person can sign in to again on its page. */
export interface SignInAgainItem extends ItemBase {
  kind: "signInAgain";
  verdicts: never[];
  connection: ListedConnection;
  /** Its catalog entry, by the name the catalog gives it (its provider's ID when it lists none). */
  connector: { source: CatalogSource; id: string; name: string };
}

/** A decision a workflow's run waits for the person to answer: reviewed and confirmed on its page. */
export interface DecisionItem extends ItemBase {
  kind: "decision";
  verdicts: never[];
  decision: DecisionView;
}

/**
 * A person's ask to share one of their skills with the company or a team: for the
 * organization's admins, who read its text and decide it on the
 * skills page (`SkillsApi.approve`, `decline`).
 */
export interface SkillShareItem extends ItemBase {
  kind: "skillShare";
  verdicts: never[];
  share: SkillShare;
}

/**
 * One item from the person's own Home brief: a meeting today or tomorrow,
 * or a mail thread that waits for their reply. Its content lives only in
 * the person's own Workspace object; its `id` is a per-person HMAC-SHA256
 * of `entry.key` derived in `Workspace` (`workspace.ts`), which is the
 * only identifier stored in D1 `home_item_state`.
 */
export interface BriefItem extends ItemBase {
  kind: "brief";
  verdicts: never[];
  entry: HomeBriefEntry;
  /** Current company facts for this meeting, read only when the feed is listed. */
  meetingPrep?: string[];
  /** The open mail of this meeting's guests, worked out as the feed is listed. */
  meetingMail?: { title: string; url: string }[];
  /** What was prepared for a mail card; null before, and for a meeting. */
  prepared: HomePrepared | null;
  /**
   * Which state of a mail card this is, as core prepares it: the message it
   * answers, what it needs and the skills that prepare it. What was
   * prepared for another state isn't this one's. Null for a meeting.
   */
  state: string | null;
  /**
   * Whether a reply can go out from Home: `off` while the company hasn't
   * turned on sending, `none` where its mailbox can't, or for a meeting.
   */
  sending: "on" | "off" | "none";
  /** This card's own sending mailbox has a native signature. */
  hasSignature?: boolean;
  /** The address its reply is sent from: absent where none can be. */
  mailbox?: string;
}

export interface TeammateHandoverItem extends ItemBase {
  kind: "teammateHandover";
  verdicts: [];
  teammate: Pick<
    Public,
    "teammateId" | "name" | "hue" | "shape" | "variant" | "starter" | "ownerId"
  > & {
    generation: number;
    /** Only the new owner sees the count, once pending erasures are complete. */
    waiting: number | null;
  };
}
export interface TeammateDraftItem extends ItemBase {
  kind: "teammateDraft";
  verdicts: [];
  draft: Decision &
    Pick<
      Public,
      "name" | "hue" | "starter" | "shape" | "variant" | "ownerId" | "ownerName"
    > &
    Pick<
      Card,
      "requester" | "copied" | "subject" | "outside" | "delivery" | "approvedBy"
    > & {
      state: "writing" | "review";
      /** Held back until a problem passes or its Soul wakes. */
      waiting?: true;
      /** To check, and how many things its Soul still needs; absent where that is none. */
      asks?: number;
      reviewerRole: "owner" | "backup";
      contact: string | null;
      failure: Card["failure"];
    };
}
/** A Soul's face beside what it answered; null once it is gone. */
type Face = Pick<
  Public,
  "teammateId" | "name" | "hue" | "shape" | "variant" | "starter"
> | null;
/** A routine of the person's that answered, asks something, or couldn't ask: gone once they open its chat, or answer what it asks. */
export interface RoutineItem extends ItemBase {
  kind: "routine";
  verdicts: never[];
  routine: RoutineNews;
  teammate: Face;
}
/** How a chat the person asked a Soul in stands since they left it. */
export interface TeammateChatNews {
  chatId: ChatId;
  teammateId: Public["teammateId"];
  title: string;
  /** When it was last active (ISO 8601). */
  at: string;
  state: ChatOutcome;
}
/** How long after a chat with a Soul was last active Home tells of it. */
export const teammateChatNewsMs = 30 * 24 * 60 * 60 * 1000;
/** A chat of the person's with a Soul that ended, or asks something: gone once they open it, or answer what it asks. */
export interface TeammateChatItem extends ItemBase {
  kind: "teammateChat";
  verdicts: never[];
  chat: TeammateChatNews;
  teammate: Face;
}
export type WaitingItem =
  | TeammateDraftItem
  | RoutineItem
  | TeammateChatItem
  | TeammateHandoverItem
  | HeldWriteItem
  | UnknownOutcomeItem
  | PermissionRequestItem
  | OpenQuestionItem
  | StoppedScheduleItem
  | WorkflowChangedItem
  | PackageNoticeItem
  | StoppedEventsItem
  | DroppedEventsItem
  | AppMessageItem
  | BindingApprovalItem
  | SignInAgainItem
  | DecisionItem
  | HeldStartItem
  | SkillShareItem
  | BriefItem;

export type WaitingKind = WaitingItem["kind"];

/**
 * The parts core reads the feed from, each through its own API: one that
 * fails leaves the rest, and the feed says which it couldn't read.
 */
export const waitingParts = [
  "teammates",
  "held",
  "outcomes",
  "requests",
  "notifications",
  "connections",
  "decisions",
  "heldStarts",
  "bindings",
  "skillShares",
  "brief",
] as const;
export type WaitingPart = (typeof waitingParts)[number];

/** The bounds of what a person sets aside of what waits on them. */
export const homeItemLimits = {
  maxItemIdLength: identifierMaxLength,
  /** One minute. */
  minSnoozeMs: 60_000,
  /** Thirty days. */
  maxSnoozeMs: 30 * 24 * 3_600_000,
} as const;

/**
 * The connection an item is about, as its catalog names it: drawn by its
 * catalog entry's mark, never by a list of vendors.
 */
export interface HomeItemSource {
  /** Its catalog entry's ID: a native provider, or a connector's ID. */
  id: string;
  /** Its catalog entry's name, or the connection's own while the catalog lists none. */
  name: string;
  /** Its catalog entry's logo, served by core, or null. */
  logo: string | null;
  /** The account at the provider, while there is one. */
  account?: string | null;
}

/**
 * The kinds of item a person may dismiss: notices, which settle nothing.
 * Every other kind waits on a decision, given here or on its own page,
 * and may only be snoozed.
 */
const dismissibleKinds = [
  "stoppedSchedule",
  "workflowChanged",
  "packageNotice",
  "stoppedEvents",
  "droppedEvents",
  "appMessage",
  "brief",
  "routine",
  "teammateChat",
] as const satisfies readonly WaitingKind[];
export const dismissibleWaitingKinds: ReadonlySet<WaitingKind> = new Set(
  dismissibleKinds
);

/** What the person set an item aside as, while it lasts. */
export type HomeItemStateEntry =
  | { status: "snoozed"; snoozeUntil: string; updatedAt: string }
  | { status: "dismissed"; updatedAt: string };

// An outcome's key has three identifiers (up to six JSON characters per
// code unit), a 64-character permission action and a safe integer claim.
// The workflow subject has the longest field names.
const outcomePrefix = "unknownOutcome:";
const maxOutcomeIdLength =
  outcomePrefix.length +
  JSON.stringify([
    {
      subject: { type: "workflow", workflowId: "" },
      connectionId: "",
      action: "",
      idempotencyKey: "",
    },
    Number.MAX_SAFE_INTEGER,
  ]).length +
  3 * 6 * identifierMaxLength +
  64;
const outcomeParts = z.tuple([unknownOutcomeKeySchema, z.int().nonnegative()]);

/** Only an outcome's encoded key and claim may exceed one identifier. */
export const homeItemIdSchema = z
  .string()
  .min(1)
  .regex(/^[^\p{Cc}\p{Cs}]+$/u)
  .refine((id) => {
    if (id.length <= homeItemLimits.maxItemIdLength) {
      return true;
    }
    if (id.length > maxOutcomeIdLength || !id.startsWith(outcomePrefix)) {
      return false;
    }
    try {
      return outcomeParts.safeParse(JSON.parse(id.slice(outcomePrefix.length)))
        .success;
    } catch {
      return false;
    }
  });

/** Sets an item aside until a time, between one minute and thirty days on. */
export const snoozeItemSchema = z.strictObject({
  itemId: homeItemIdSchema,
  /** ISO 8601; core checks it is between one minute and thirty days from now. */
  snoozeUntil: z.iso.datetime({ offset: true }),
});

/** Dismisses a notice, named with its kind, which its ID starts with. */
export const dismissItemSchema = z.strictObject({
  itemId: homeItemIdSchema,
  kind: z.enum(dismissibleKinds),
});

/** Puts an item set aside back among what waits. */
export const reopenItemSchema = z.strictObject({
  itemId: homeItemIdSchema,
});

/** A chosen personal connection whose sync is stale or failing. */
export interface BriefSyncIssue {
  connectionId: string;
  /** What it reaches, as people know it (e.g. Google Workspace, Microsoft 365). */
  name: string;
  status: "failing" | "stale";
  /** When it last synced successfully (ISO 8601), or null if never or not known now. */
  lastSuccessAt: string | null;
}

/** Metadata about the person's Home brief, read alongside the waiting feed. */
export interface WaitingBriefMeta {
  /** Whether a brief is currently being made. */
  making: boolean;
  /** Whether the organization has an AI provider to make a brief. */
  canMake: boolean;
  /** How many "Don't show me" topics the person currently keeps (0..20). */
  muteRuleCount: number;
  /** Personal enabled connections whose mail or calendar sync is stale or failing. */
  syncIssues: BriefSyncIssue[];
}

/** A page of the decisions that wait on the person, after those the feed lists. */
export interface WaitingDecisions {
  items: WaitingItem[];
  /** Where the next page goes on; null at the last. */
  next: string | null;
}

/** Everything that waits on the person now. */
export interface WaitingFeed {
  /** When the teammate part was read. A partial page gives a lower bound. */
  teammateDrafts?: { toCheck: number; whole: boolean };
  /** When core read it (ISO 8601): what an item without a date of its own waits as of. */
  readAt: string;
  /** Urgent first, then the newest, an item without a date as of `readAt`. */
  items: WaitingItem[];
  /**
   * What the person set aside of them, by item ID: a snooze that ran out
   * is gone. May name items no longer in `items`.
   */
  itemStates: Record<string, HomeItemStateEntry>;
  /** The parts that couldn't be read, with why: the feed may be missing their items. */
  unread: { part: WaitingPart; code: string }[];
  /**
   * Where the decisions go on after those in `items`, a page of them
   * (`WaitingApi.decisions`); absent when they are all there.
   */
  nextDecisions?: string;
  /** How many of the person's notifications are unread, of all they can see. */
  unreadNotifications: number;
  /** Status of the person's own Home brief, when the `brief` part was read. */
  brief?: WaitingBriefMeta;
}

/** A verdict on one item, with what the person reviewed as they gave it. */
export const waitingVerdictSchema = z.union([
  z.strictObject({
    kind: z.literal("heldWrite"),
    id: identifierSchema,
    verdict: z.literal("approve"),
    /** The hash of exactly the input the person was shown. */
    inputHash: identifierSchema,
  }),
  z.strictObject({
    kind: z.literal("heldWrite"),
    id: identifierSchema,
    verdict: z.literal("decline"),
  }),
  z.strictObject({
    kind: z.literal("heldStart"),
    id: identifierSchema,
    verdict: z.literal("confirm"),
    /** The hash of exactly the args the person was shown. */
    argsHash: identifierSchema,
  }),
  z.strictObject({
    kind: z.literal("heldStart"),
    id: identifierSchema,
    verdict: z.literal("decline"),
  }),
  z.strictObject({
    kind: z.literal("unknownOutcome"),
    key: unknownOutcomeKeySchema,
    /** The call's claim, as shown: one sent again since is another item. */
    claim: z.int().nonnegative(),
    verdict: z.enum(["happened", "notHappened"]),
  }),
  z.strictObject({
    kind: z.literal("permissionRequest"),
    id: identifierSchema,
    verdict: z.literal("grant"),
    reviewed: grantReviewSchema,
  }),
  z.strictObject({
    kind: z.literal("permissionRequest"),
    id: identifierSchema,
    verdict: z.literal("reject"),
  }),
]);
export type WaitingVerdict = z.input<typeof waitingVerdictSchema>;

/** What a verdict came to. */
export interface WaitingSettled {
  kind: WaitingVerdict["kind"];
}

/** What waits on the signed-in person, and their verdicts on it. */
export interface WaitingApi {
  /**
   * What waits on the person now, everything but the decisions past the
   * first page of them (`nextDecisions`), each kind as Grasp lists it for
   * them: permission requests and apps to approve only for the
   * organization's admins. Reading it marks nothing read.
   * `language` is the one the page is in: Home writes to them in it from
   * its next brief on.
   */
  list: (language?: PageLanguage) => Promise<WaitingFeed>;
  /** The page of decisions after `cursor`: the feed's `nextDecisions`, or the last page's `next`. */
  decisions: (cursor: string) => Promise<WaitingDecisions>;
  /**
   * Gives a verdict on one item, through its kind's own call, which
   * checks again that the person may give it and records it as it
   * always does. Refused as that call refuses it.
   */
  settle: (verdict: WaitingVerdict) => Promise<WaitingSettled>;
  /**
   * Sets an item aside for the person alone until `snoozeUntil`, in place
   * of whatever it was set aside as. Refused past the bounds of
   * `homeItemLimits` (`waiting.invalid_snooze`).
   */
  snooze: (
    input: z.input<typeof snoozeItemSchema>
  ) => Promise<HomeItemStateEntry>;
  /**
   * Dismisses a notice for the person alone, and marks it read. Refused
   * for any kind that waits on a decision (`waiting.not_dismissible`).
   */
  dismiss: (
    input: z.input<typeof dismissItemSchema>
  ) => Promise<HomeItemStateEntry>;
  /** Puts an item back among what waits; done already when it was never set aside. */
  reopen: (input: z.input<typeof reopenItemSchema>) => Promise<void>;
}
