import type {
  BrainContestedFact,
  BrainEntityRef,
} from "@grasp-os/shared/brain-memories";
import type {
  PendingAction,
  UnknownOutcome,
  UnknownOutcomeListing,
} from "@grasp-os/shared/connect";
import type { DecisionView } from "@grasp-os/shared/decisions";
import type { HeldStart } from "@grasp-os/shared/held-starts";
import type {
  AppMessageNotification,
  GapAskedNotification,
  TriggerStoppedNotification,
  TriggerWorkflowChangedNotification,
} from "@grasp-os/shared/notifications";
import type { Permission } from "@grasp-os/shared/permissions";
import type {
  BindingApprovalItem,
  SkillShareItem,
} from "@grasp-os/shared/waiting";
import { i18n } from "@lingui/core";
import { plural, t } from "@lingui/core/macro";

import { requestAsker, requestQuestion } from "../activity/pending.tsx";
import type { PendingRequests } from "../activity/pending.tsx";
import { attributeLabelOf } from "../brain/attribute-labels.ts";
import { eventNameOf } from "../connections/event-names.ts";
import {
  connectionLabel,
  integrationKey,
} from "../connections/integrations.ts";
import { formatDateTime } from "../format.ts";
import type { Loaded } from "../load-from-core.tsx";
import { conflictItemId } from "./conflicts.ts";
import type { NotificationsPage } from "./notifications-page.ts";
import { decidesRequests } from "./waiting.ts";
import type { Viewer, Waiting } from "./waiting.ts";

// The inbox, as the prototype derives it (`lib/inbox.ts`): what waits on a
// person to decide, each item made from what core says waits now, so an
// item goes by itself once what it is about is settled. The prototype's
// kinds are kept, so the filter and the marks are the same; what core
// lists today fills those it has (a connection to sign in to again) and
// kinds of its own: a change an agent wants to make, a change sent for
// the person whose answer was lost, a permission an App
// or agent asked for, a workflow's bindings to approve. Core keeps nothing the inbox adds (put away until a date, given
// to someone, dismissed with why), so none of that is here. Pure.

export type InboxKind =
  | "checkDrawing"
  | "checkProposal"
  | "approveChange"
  | "confirmResult"
  | "conflict"
  | "openQuestion"
  | "unknownAiTool"
  | "signInAgain"
  | "externalDomain"
  | "heldWrite"
  | "heldStart"
  | "unknownOutcome"
  | "everyonesOutcome"
  | "permissionRequest"
  | "stoppedSchedule"
  | "workflowChanged"
  | "packageNotice"
  | "stoppedEvents"
  | "droppedEvents"
  | "appMessage"
  | "bindingApproval"
  | "skillShare"
  | "decision";

/** Where an item can be opened: the page of what it is about. */
export type Target =
  | { kind: "independentWorkflow"; workflow: string; section?: "triggers" }
  /**
   * An App: its own page, or the section of its settings where what the
   * item is about is decided.
   */
  | {
      kind: "app";
      app: string;
      place?: "connections";
    }
  | { kind: "integration"; integration: string }
  | { kind: "chat"; chat: string }
  | { kind: "brain" }
  | { kind: "skills" }
  | { kind: "decision"; decision: string }
  /** A thing the Brain remembers: its document on the Memories page. */
  | { kind: "memory"; entity: BrainEntityRef };

/** What an item was made from: what its page shows of it and acts on. */
export type InboxSource =
  | { type: "held"; action: PendingAction }
  | { type: "heldStart"; start: HeldStart }
  | { type: "outcome"; outcome: UnknownOutcome }
  | { type: "everyonesOutcome"; listing: UnknownOutcomeListing; person: string }
  | { type: "request"; request: Permission; pending: PendingRequests }
  | { type: "bindings"; item: BindingApprovalItem }
  | { type: "skillShare"; item: SkillShareItem }
  | { type: "reconnect"; integration: string }
  | { type: "asked"; notification: GapAskedNotification }
  | { type: "stopped"; notification: TriggerStoppedNotification }
  | {
      type: "workflowChanged";
      notification: TriggerWorkflowChangedNotification;
    }
  | { type: "packageNotice"; notification: PackageNotification }
  | { type: "stoppedEvents"; notification: EventsStoppedNotification }
  | { type: "droppedEvents"; notification: EventsDroppedNotification }
  | { type: "appMessage"; notification: AppMessageNotification }
  | { type: "decision"; decision: DecisionView }
  /** A fact sources disagree on; `you` when it is about the person themselves. */
  | { type: "conflict"; fact: BrainContestedFact; you: boolean };

export interface InboxItem {
  /** Stable from one read to the next: its kind and what it is about, e.g. "held:<id>". */
  id: string;
  kind: InboxKind;
  title: string;
  /** What it is about, in a few words. The list shows this, with the kind. */
  context: string;
  /** What the list's row says under it in place of its kind and date, where it says more. */
  summary?: string;
  /** Whose it is, when it is someone else's: their face stands for it in the list. */
  face?: string;
  /** The application or connection it is about, when it is about one: its tile stands for it. */
  logo?: { name: string };
  /** What happened and why it waits, in a few plain sentences. */
  body: string[];
  /** Short facts in the item: a label and its value. */
  facts: { label: string; value: string }[];
  /** Where it can be opened. */
  about?: Target;
  /** Who it is for, as a role or a person; none means an admin. */
  forWhom?: { role: string } | { person: string };
  /** ISO 8601, when it came in. */
  date: string;
  /** Something waits or stops until this is decided. */
  urgent: boolean;
  /** Who asks, by name, where the item says it: an approval's quiet line names them. */
  asker?: string;
  source: InboxSource;
}

/** Urgent first, then the newest, then by title: the inbox's own order. */
const order = (a: InboxItem, b: InboxItem): number =>
  Number(b.urgent) - Number(a.urgent) ||
  b.date.localeCompare(a.date) ||
  a.title.localeCompare(b.title);

/** A held write's name: what it does, on which connection. */
const heldName = (action: PendingAction): string => {
  const title = action.description?.title ?? action.action;
  const connection = action.connectionName ?? action.connectionId;
  return t`${title} on ${connection}`;
};

/** Where a held write came from: its chat, or its App. */
const heldAbout = ({ context }: PendingAction): Target =>
  context.type === "chat"
    ? { kind: "chat", chat: context.chatId }
    : { kind: "app", app: context.appId };

/** A change an agent or App wants to make, held until the person approves it. */
const heldItems = (
  actions: readonly PendingAction[],
  me: string
): InboxItem[] =>
  actions.map((action) => {
    const name = heldName(action);
    const connection = action.connectionName ?? action.connectionId;
    return {
      id: `held:${action.id}`,
      kind: "heldWrite",
      title: t`Approve ${name}?`,
      context: name,
      body: [
        t`Nothing is sent or changed on ${connection} until you approve it, with exactly what is shown.`,
      ],
      facts: [{ label: t`Connection`, value: connection }],
      about: heldAbout(action),
      forWhom: { person: me },
      date: action.requestedAt,
      // What asked for it waits on the answer.
      urgent: true,
      source: { type: "held", action },
    };
  });

/**
 * A start of a workflow a chat's agent asked for, held until the person
 * confirms it: nothing runs before, and it runs with exactly what is shown.
 */
const heldStartItems = (
  starts: readonly HeldStart[],
  me: string
): InboxItem[] =>
  starts.map((start) => {
    const name = start.workflowName;
    return {
      id: `heldStart:${start.id}`,
      kind: "heldStart",
      title: t`Start ${name}?`,
      context: name,
      body: [
        t`Your chat's agent asked to start this workflow for you. Nothing runs until you confirm it, with exactly the input shown.`,
      ],
      facts: [
        { label: t`Workflow`, value: name },
        { label: t`Waits until`, value: formatDateTime(start.expiresAt) },
      ],
      forWhom: { person: me },
      date: start.requestedAt,
      // The chat's agent waits on the answer.
      urgent: true,
      source: { type: "heldStart", start },
    };
  });

/** What a call of unknown outcome did, and where: its tool's title, or its action. */
const outcomeName = (outcome: UnknownOutcome): string => {
  const title = outcome.description?.title ?? outcome.key.action;
  const connection = outcome.connectionName ?? outcome.key.connectionId;
  return t`${title} on ${connection}`;
};

/**
 * A change Grasp sent for the person whose answer was lost: only they say
 * whether it happened (`item-detail.tsx`).
 */
const outcomeItems = (
  outcomes: readonly UnknownOutcome[],
  me: string
): InboxItem[] =>
  outcomes.map((outcome) => {
    const who = outcomeName(outcome);
    const connection = outcome.connectionName ?? outcome.key.connectionId;
    return {
      // Its key and its claim: the same call sent again and lost again
      // is another item.
      id: `outcome:${JSON.stringify([outcome.key, outcome.claim])}`,
      kind: "unknownOutcome",
      title: t`Did this happen? ${who}`,
      context: who,
      body: [],
      facts: [
        { label: t`Connection`, value: connection },
        { label: t`Sent`, value: formatDateTime(outcome.sentAt) },
      ],
      forWhom: { person: me },
      date: outcome.sentAt,
      // A run may wait on the answer that was lost.
      urgent: true,
      source: { type: "outcome", outcome },
    };
  });

/** A permission an App or agent asked for, which an admin grants or rejects. */
const requestItems = (pending: PendingRequests): InboxItem[] =>
  pending.requests.map((request) => {
    const { directory } = pending;
    const asker = requestAsker(request, directory);
    return {
      asker,
      id: `request:${request.id}`,
      kind: "permissionRequest",
      title: requestQuestion(request, directory),
      // The row says who asks and, where the request says it plainly, what.
      context: asker,
      body: [],
      // Who asked and when stand under the approval's Details.
      facts: [],
      about:
        request.subject.type === "app"
          ? {
              kind: "app",
              app: request.subject.appId,
              place: "connections",
            }
          : undefined,
      date: request.requestedAt,
      urgent: false,
      source: { type: "request", request, pending },
    };
  });

/**
 * A version of a workflow whose bindings no admin approved, so its starts
 * are refused: approved here, binding by binding, by an admin.
 */
const bindingItems = (
  pending: readonly BindingApprovalItem[],
  readAt: string
): InboxItem[] =>
  pending.map((item) => {
    const { workflow, version, bindings } = item.pending;
    const { name } = workflow;
    const count = bindings.length;
    return {
      id: item.id,
      kind: "bindingApproval",
      title: t`Approve what ${name} reaches`,
      context: name,
      body: [
        t`Version ${version} of ${name} is live, but nothing starts it until an admin approves what it reaches: each model and connection it calls, and the Brain.`,
      ],
      facts: [
        { label: t`Version`, value: String(version) },
        {
          label: t`Waiting`,
          value: plural(count, {
            one: "# binding",
            other: "# bindings",
          }),
        },
      ],
      about: { kind: "independentWorkflow", workflow: workflow.id },
      date: readAt,
      urgent: item.urgent,
      source: { type: "bindings", item },
    };
  });

/** Whom a share is for, as the inbox says it: its title and its body. */
const skillShareWords = (
  share: SkillShareItem["share"]
): { title: string; body: string } => {
  const { name, requestedBy, audience } = share;
  const asker = requestedBy.name ?? requestedBy.userId;
  if (audience.kind === "company") {
    return {
      title: t`Share ${name} with the company?`,
      body: t`${asker} asked to share their skill ${name} with the company. Approved, every member's agents use it. Read it on the skills page before you decide.`,
    };
  }
  const team = audience.team.name ?? audience.team.id;
  return {
    title: t`Share ${name} with ${team}?`,
    body: t`${asker} asked to share their skill ${name} with the team ${team}. Approved, its members' agents use it. Read it on the skills page before you decide.`,
  };
};

/**
 * A person's ask to share one of their skills with the company or one of
 * their teams: read and decided by an admin on the skills page, where its
 * text is.
 */
const skillShareItems = (shares: readonly SkillShareItem[]): InboxItem[] =>
  shares.map((item) => {
    const { name, requestedAt, requestedBy } = item.share;
    const { title, body } = skillShareWords(item.share);
    return {
      asker: requestedBy.name ?? requestedBy.userId,
      id: item.id,
      kind: "skillShare",
      title,
      context: name,
      body: [body],
      facts: [{ label: t`Asked`, value: formatDateTime(requestedAt) }],
      about: { kind: "skills" },
      date: requestedAt,
      urgent: false,
      source: { type: "skillShare", item },
    };
  });

/** A question of the brain an admin asked the person, as the role that can answer it, while it is open. */
const askedItems = (
  notifications: NotificationsPage,
  me: string
): InboxItem[] =>
  notifications.page.notifications.flatMap((notification): InboxItem[] => {
    if (notification.type !== "gap_asked") {
      return [];
    }
    const { question, owner, at } = notification;
    return [
      {
        id: `asked:${notification.id}`,
        kind: "openQuestion",
        title: question,
        context: owner,
        body: [t`Everyone in the company reads your answer, with your name.`],
        facts: [{ label: t`Asked`, value: formatDateTime(at) }],
        about: { kind: "brain" },
        forWhom: { person: me },
        date: at,
        urgent: false,
        source: { type: "asked", notification },
      },
    ];
  });

/** What core's rescan found of an App's approved packages. */
type PackageNotification = Extract<
  NotificationsPage["page"]["notifications"][number],
  { type: "package_revoked" | "package_advisory" }
>;

/**
 * What core's rescan found of the approved packages of an App the person
 * builds: revoked as malware, or a new advisory.
 */
const packageNoticeItems = (
  notifications: NotificationsPage,
  me: string
): InboxItem[] =>
  notifications.page.notifications.flatMap((notification): InboxItem[] => {
    if (
      notification.type !== "package_revoked" &&
      notification.type !== "package_advisory"
    ) {
      return [];
    }
    const { at, advisory, app, appName: name } = notification;
    const about: Target = { kind: "app", app };
    const found = `${notification.package.name}@${notification.package.version}`;
    const revoked = notification.type === "package_revoked";
    return [
      {
        id: `packageNotice:${notification.id}`,
        kind: "packageNotice",
        title: revoked
          ? t`Packages of ${name} were revoked as malware`
          : t`A new advisory affects the packages of ${name}`,
        context: name,
        body: [
          revoked
            ? t`${found} was reported as malware, so Grasp revoked the packages approved with it: nothing of ${name} that uses them is built or started. Remove the package, then ask for a new set to be approved.`
            : t`${found}, approved for ${name}, now has a known security issue. It stays approved until you update or remove it.`,
        ],
        facts: [
          { label: t`Package`, value: found },
          { label: t`Advisory`, value: advisory },
          { label: t`Found`, value: formatDateTime(at) },
        ],
        about,
        forWhom: { person: me },
        date: at,
        urgent: revoked,
        source: { type: "packageNotice", notification },
      },
    ];
  });

/** Connect stopped hearing a source: what the notification says of it. */
type EventsStoppedNotification = Extract<
  NotificationsPage["page"]["notifications"][number],
  { type: "events_stopped" }
>;

/**
 * What a stopped source's triggers heard, by its event type: mail, a
 * drive's files (connect's own types), or the changes any connector
 * declares (a CRM's deals, a calendar's events).
 */
type Heard = "mail" | "files" | "changes";

const heardOf = (event: string): Heard => {
  if (event.endsWith(".mail.received")) {
    return "mail";
  }
  return event.endsWith(".file.created") ? "files" : "changes";
};

/** The title of a stopped source: what it stopped hearing, at whose account when the feed named it. */
const stoppedTitle = (heard: Heard, name: string | undefined): string => {
  if (name === undefined) {
    if (heard === "mail") {
      return t`Your triggers stopped hearing new mail`;
    }
    return heard === "files"
      ? t`Your triggers stopped hearing new files`
      : t`Your triggers stopped hearing new changes`;
  }
  if (heard === "mail") {
    return t`Your triggers stopped hearing new mail at ${name}`;
  }
  return heard === "files"
    ? t`Your triggers stopped hearing new files at ${name}`
    : t`Your triggers stopped hearing new changes at ${name}`;
};

/** What a stopped source's part is called: a mailbox, a drive, or a place. */
const partLabel = (heard: Heard): string => {
  if (heard === "mail") {
    return t`Mailbox`;
  }
  return heard === "files" ? t`Drive` : t`Place`;
};

/** What a stopped source is about, where no account names it. */
const heardContext = (heard: Heard): string => {
  if (heard === "mail") {
    return t`Mail`;
  }
  return heard === "files" ? t`Files` : t`Connection`;
};

/** What to do of a stopped source, for why connect stopped hearing it. */
const stoppedBody = (reason: EventsStoppedNotification["reason"]): string => {
  if (reason === "refused") {
    return t`The provider refused access, so your triggers there start nothing new. Sign in to the connection again, or ask whoever manages it to give its access back. Grasp asks again once a day.`;
  }
  // No change to the connection helps the next four. The first two are
  // the sync card's words (error-words.ts `sync.service_off`,
  // `sync.org_blocked`), one message each in the catalog.
  if (reason === "service_off") {
    return t`This service isn't switched on for Grasp yet, so it couldn't be read. Connecting again won't fix it. Contact Grasp support.`;
  }
  if (reason === "org_blocked") {
    return t`Your company's settings for this service don't allow Grasp to read it. Connecting again won't fix it. Ask whoever manages it at your company to allow Grasp.`;
  }
  // A rate limit only the vendor lifts: connect waits as long as it asks.
  if (reason === "rate_limited") {
    return t`The service has asked Grasp to wait on every read for more than a day, so nothing new arrives from there for now. Grasp waits as long as it asks and then reads on by itself. Connecting again won't change it.`;
  }
  return reason === "source_failed"
    ? t`The service couldn't reliably tell Grasp what changed, so your triggers there start nothing new for now. Grasp tries again once a day. Connecting again won't fix it. If it doesn't come back, contact Grasp support.`
    : t`Reading it kept failing, so your triggers there start nothing new for now. Grasp keeps trying; if it doesn't come back, check the connection.`;
};

/** Why connect stopped hearing a source where nothing on the connection helps. */
const notOnTheConnection: ReadonlySet<EventsStoppedNotification["reason"]> =
  new Set(["service_off", "org_blocked", "source_failed", "rate_limited"]);

/** A mailbox or drive the person's triggers listen to, which connect stopped hearing. */
const stoppedEventsItems = (
  notifications: NotificationsPage,
  me: string
): InboxItem[] =>
  notifications.page.notifications.flatMap((notification): InboxItem[] => {
    if (notification.type !== "events_stopped") {
      return [];
    }
    const { at, reason, resource } = notification;
    const heard = heardOf(notification.event);
    const account = notifications.accounts?.get(notification.connection);
    const name = account?.name ?? undefined;
    return [
      {
        id: `stoppedEvents:${notification.id}`,
        kind: "stoppedEvents",
        title: stoppedTitle(heard, name),
        context: name ?? heardContext(heard),
        body: [stoppedBody(reason)],
        facts: [
          ...(resource === null
            ? []
            : [{ label: partLabel(heard), value: resource }]),
          { label: t`Stopped`, value: formatDateTime(at) },
        ],
        // Opened where something there can help, never where it can't.
        ...(account === undefined || notOnTheConnection.has(reason)
          ? {}
          : {
              about: {
                kind: "integration",
                integration: integrationKey(account.source, account.provider),
              },
            }),
        forWhom: { person: me },
        date: at,
        urgent: true,
        source: { type: "stoppedEvents", notification },
      },
    ];
  });

/** Connect began leaving out a source's records: what the notification says of it. */
type EventsDroppedNotification = Extract<
  NotificationsPage["page"]["notifications"][number],
  { type: "events_dropped" }
>;

/**
 * A source the person's triggers listen to whose records connect began
 * leaving out, as they don't fit what its connector says the event holds.
 */
const droppedEventsItems = (
  notifications: NotificationsPage,
  me: string
): InboxItem[] =>
  notifications.page.notifications.flatMap((notification): InboxItem[] => {
    if (notification.type !== "events_dropped") {
      return [];
    }
    const { at, resource } = notification;
    // One of the release's own events in the page's language; any other in
    // the connector's words, as the person's trigger keeps them; its type
    // once they have none there.
    const event =
      eventNameOf(notification.event, notification.description) ??
      notification.event;
    const account = notifications.accounts?.get(notification.connection);
    const name = account?.name ?? undefined;
    return [
      {
        id: `droppedEvents:${notification.id}`,
        kind: "droppedEvents",
        title:
          name === undefined
            ? t`Your triggers missed events at a connection`
            : t`Your triggers missed events at ${name}`,
        context: name ?? event,
        body: [
          t`Some events there didn't fit what the connection's connector expects, so Grasp left them out and your triggers started nothing for them. Grasp keeps reading new events but won't go back for these: check the account for what your triggers missed, and handle it by hand.`,
        ],
        facts: [
          { label: t`Event`, value: event },
          ...(resource === null ? [] : [{ label: t`Where`, value: resource }]),
          { label: t`Since`, value: formatDateTime(at) },
        ],
        ...(account === undefined
          ? {}
          : {
              about: {
                kind: "integration",
                integration: integrationKey(account.source, account.provider),
              },
            }),
        forWhom: { person: me },
        date: at,
        urgent: true,
        source: { type: "droppedEvents", notification },
      },
    ];
  });

/** A schedule trigger of the person's that stopped after its starts kept failing, until they enable it again. */
const stoppedItems = (
  notifications: NotificationsPage,
  me: string
): InboxItem[] =>
  notifications.page.notifications.flatMap((notification): InboxItem[] => {
    if (notification.type !== "trigger_stopped") {
      return [];
    }
    const { workflowName, at } = notification;
    return [
      {
        id: `stopped:${notification.id}`,
        kind: "stoppedSchedule",
        title: t`The schedule of ${workflowName} stopped`,
        context: workflowName,
        body: [
          t`Its runs kept failing to start, so it starts no more. Fix what stopped them, then turn it on again in the workflow's Triggers: it goes on from its next time.`,
        ],
        facts: [{ label: t`Stopped`, value: formatDateTime(at) }],
        // Its Triggers, in its Settings, where its owner turns it on again.
        about: {
          kind: "independentWorkflow",
          workflow: notification.workflow,
          section: "triggers",
        },
        forWhom: { person: me },
        date: at,
        urgent: false,
        source: { type: "stopped", notification },
      },
    ];
  });

/** A workflow the person's triggers start, of which someone else made another version live: their triggers start it, acting as them. */
const workflowChangedItems = (
  notifications: NotificationsPage,
  me: string
): InboxItem[] =>
  notifications.page.notifications.flatMap((notification): InboxItem[] => {
    if (notification.type !== "trigger_workflow_changed") {
      return [];
    }
    const { workflowName, at } = notification;
    return [
      {
        id: `workflowChanged:${notification.id}`,
        kind: "workflowChanged",
        title: t`Your triggers start a new version of ${workflowName}`,
        context: workflowName,
        body: [
          t`Someone else made another version of this workflow live. Your triggers start it from now on, acting as you. Its History shows who changed what; turn a trigger off in its Triggers if you don't want that.`,
        ],
        facts: [{ label: t`Changed`, value: formatDateTime(at) }],
        about: {
          kind: "independentWorkflow",
          workflow: notification.workflow,
          section: "triggers",
        },
        forWhom: { person: me },
        date: at,
        urgent: false,
        source: { type: "workflowChanged", notification },
      },
    ];
  });

/** What an App the person can open told them, opened on the App's page. */
const appMessageItems = (
  notifications: NotificationsPage,
  me: string
): InboxItem[] =>
  notifications.page.notifications.flatMap((notification): InboxItem[] => {
    if (notification.type !== "app_message") {
      return [];
    }
    const { app, appName, title, body, at } = notification;
    return [
      {
        id: `appMessage:${notification.id}`,
        kind: "appMessage",
        title,
        context: appName,
        body: body === null ? [] : [body],
        facts: [
          { label: t`App`, value: appName },
          { label: t`Sent`, value: formatDateTime(at) },
        ],
        about: { kind: "app", app },
        forWhom: { person: me },
        date: at,
        urgent: false,
        source: { type: "appMessage", notification },
      },
    ];
  });

/**
 * A decision a workflow's run waits for the person to answer: answered on
 * its own page, where they review what it is about and confirm.
 */
const decisionItems = (
  decisions: readonly DecisionView[],
  me: string,
  readAt: string
): InboxItem[] =>
  decisions.map((decision) => {
    const { name } = decision.workflowResource;
    return {
      id: `decision:${decision.id}`,
      kind: "decision",
      title: decision.description,
      context: name,
      body: [
        t`A run of ${name} waits for your answer. Nothing more happens in it until someone answers, or until it stops waiting.`,
      ],
      facts: [
        { label: t`Workflow`, value: name },
        { label: t`Answer by`, value: formatDateTime(decision.expiresAt) },
      ],
      about: { kind: "decision", decision: decision.id },
      forWhom: { person: me },
      // Core says what waits now, not since when: as of the read.
      date: readAt,
      // Its run waits on the answer.
      urgent: true,
      source: { type: "decision", decision },
    };
  });

/** What a fact sources disagree on is about, as the inbox names it. */
const conflictSubject = (fact: BrainContestedFact, you: boolean): string => {
  if (you) {
    return t({
      message: "You",
      context: "the person themselves, as the Brain names them",
    });
  }
  if (fact.about.unreadable) {
    return t`Something you corrected, which you can no longer read`;
  }
  return fact.about.name ?? t`Without a name`;
};

/**
 * A fact sources disagree on that nobody settled, for the person whose it
 * is to settle (`conflicts.ts`): settled here by keeping one side, which
 * the Brain confirms over the others.
 */
const conflictItems = (
  facts: readonly BrainContestedFact[],
  own: string | null | undefined,
  readAt: string
): InboxItem[] =>
  facts.map((fact) => {
    const { entity } = fact.about;
    const you = entity.store === "own" && entity.id === own;
    const name = conflictSubject(fact, you);
    const topic = attributeLabelOf(fact.attribute, i18n);
    // When the newest side was learned: what made it a question.
    const date =
      fact.sides
        .map(({ learnedAt }) => learnedAt)
        .toSorted()
        .at(-1) ?? readAt;
    return {
      id: conflictItemId(entity, fact.attribute),
      kind: "conflict",
      title: t`Which is right about ${name}?`,
      context: name,
      summary: t({
        message: `${topic} · Sources disagree`,
        comment:
          "an inbox row: what a memory is filed under, then why it waits",
      }),
      body: [t`Sources say different things. Pick the one Grasp should keep.`],
      facts: [
        { label: t`Subject`, value: name },
        { label: t`Topic`, value: topic },
        {
          label: t`Scope`,
          value:
            entity.store === "own"
              ? t({
                  message: "Only you",
                  context: "a memory nobody else may read",
                })
              : t({ message: "Shared", context: "a memory others may read" }),
        },
      ],
      about: { kind: "memory", entity },
      date,
      urgent: false,
      source: { type: "conflict", fact, you },
    };
  });

/** What is ready of a part of what waits; nothing of one that couldn't be read. */
const readyOf = <T>(part: Loaded<T> | undefined): T | undefined =>
  part?.state === "ready" ? part.data : undefined;

/**
 * Everyone's open calls of unknown outcome, for the organization's
 * admins to follow up with each person: only that person can say what
 * became of it, so there is nothing here to decide and nothing it blocks.
 * The admin's own are theirs to answer already (`outcomeItems`), so
 * `readWaiting` leaves them out.
 */
const everyonesOutcomeItems = (
  waiting: Waiting,
  viewer: Viewer
): InboxItem[] => {
  // The organization's admins alone, as `readWaiting` reads them for.
  const everyones = decidesRequests(viewer)
    ? readyOf(waiting.everyonesOutcomes)
    : undefined;
  if (everyones === undefined) {
    return [];
  }
  return everyones.listed.map((listing) => {
    const person =
      everyones.people.get(listing.onBehalfOf) ?? listing.onBehalfOf;
    const change = listing.title ?? listing.action;
    const connection = listing.connectionName ?? listing.connectionId;
    return {
      id: `everyonesOutcome:${listing.id}`,
      kind: "everyonesOutcome",
      title: change,
      context: change,
      summary: `${person} · ${connection}`,
      face: person,
      logo: { name: connection },
      // Its page shows what became of it and its facts (item-detail.tsx).
      body: [],
      facts: [],
      date: listing.sentAt,
      urgent: false,
      source: { type: "everyonesOutcome", listing, person },
    };
  });
};

/**
 * Every item that waits on the person, in the inbox's order: what blocks
 * something first, then the newest. `readAt` dates what core lists
 * without a date of its own.
 */
export const inboxItems = (
  waiting: Waiting,
  viewer: Viewer & { name: string },
  readAt: string
): InboxItem[] => {
  const me = viewer.name;
  const held = readyOf(waiting.held) ?? [];
  const outcomes = readyOf(waiting.outcomes) ?? [];
  const requests = decidesRequests(viewer)
    ? readyOf(waiting.requests)
    : undefined;
  const notifications = readyOf(waiting.notifications);
  const decisions = readyOf(waiting.decisions) ?? [];
  const heldStarts = readyOf(waiting.heldStarts) ?? [];
  const bindings = decidesRequests(viewer)
    ? (readyOf(waiting.bindings) ?? [])
    : [];
  const skillShares = decidesRequests(viewer)
    ? (readyOf(waiting.skillShares) ?? [])
    : [];
  const conflicts = readyOf(waiting.conflicts) ?? [];
  const reconnect = (readyOf(waiting.reconnect) ?? []).map(
    ({ integration, connection }): InboxItem => {
      const app = connectionLabel(connection, integration);
      return {
        id: `signIn:${connection.id}`,
        kind: "signInAgain",
        title: t`Sign in to ${app} again`,
        context: app,
        logo: { name: integration.name },
        body: [
          t`The connection stopped working. Workflows that use it wait until someone signs in again.`,
        ],
        facts: [],
        about: {
          kind: "integration",
          integration: integrationKey(integration.source, integration.id),
        },
        forWhom: { person: me },
        date: readAt,
        urgent: true,
        source: {
          type: "reconnect",
          integration: integrationKey(integration.source, integration.id),
        },
      };
    }
  );
  return [
    ...decisionItems(decisions, me, readAt),
    ...heldItems(held, me),
    ...heldStartItems(heldStarts, me),
    ...outcomeItems(outcomes, me),
    ...everyonesOutcomeItems(waiting, viewer),
    ...(requests === undefined ? [] : requestItems(requests)),
    ...bindingItems(bindings, readAt),
    ...skillShareItems(skillShares),
    ...(notifications === undefined ? [] : askedItems(notifications, me)),
    ...(notifications === undefined ? [] : stoppedItems(notifications, me)),
    ...(notifications === undefined
      ? []
      : workflowChangedItems(notifications, me)),
    ...(notifications === undefined
      ? []
      : packageNoticeItems(notifications, me)),
    ...(notifications === undefined
      ? []
      : stoppedEventsItems(notifications, me)),
    ...(notifications === undefined
      ? []
      : droppedEventsItems(notifications, me)),
    ...(notifications === undefined ? [] : appMessageItems(notifications, me)),
    ...reconnect,
    ...conflictItems(conflicts, waiting.ownEntity, readAt),
  ].toSorted(order);
};

/** The parts of what waits that couldn't be read: the inbox says so rather than look empty. */
export const unread = (waiting: Waiting): Loaded<unknown>[] => {
  const parts: (Loaded<unknown> | undefined)[] = [
    waiting.held,
    waiting.outcomes,
    waiting.requests,
    waiting.notifications,
    waiting.reconnect,
    waiting.decisions,
    waiting.heldStarts,
    waiting.bindings,
    waiting.skillShares,
    waiting.everyonesOutcomes,
    waiting.conflicts,
  ];
  return parts.filter(
    (part): part is Loaded<unknown> =>
      part !== undefined && part.state !== "ready"
  );
};
