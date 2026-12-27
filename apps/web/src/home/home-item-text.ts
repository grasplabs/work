import type { PendingAction } from "@grasp-os/shared/held-actions";
import type {
  BindingApprovalItem,
  DroppedEventsItem,
  RoutineItem,
  TeammateChatItem,
  SkillShareItem,
  StoppedEventsItem,
  TeammateDraftItem,
  TeammateHandoverItem,
  WaitingItem,
} from "@grasp-os/shared/waiting";
import { i18n } from "@lingui/core";
import type { MessageDescriptor } from "@lingui/core";
import { msg, t } from "@lingui/core/macro";

import { requestAsker, requestQuestion } from "../activity/pending.tsx";
import { draftOf } from "../chat/approvals/held-drafts.ts";
import { summaryOf, tellingOf } from "../chat/approvals/held-summary.ts";
import { eventNameOf } from "../connections/event-names.ts";
import {
  connectionLabel,
  integrationKey,
} from "../connections/integrations.ts";
import { toolWords } from "../connections/tool-choices.ts";
import type { Directory } from "../directory.ts";
import { formatList } from "../format.ts";
import type { Target } from "../inbox/target-link.tsx";

// What an item on Home is called: its title, a verb first where there is
// something to do; what it is about, in a few words; and where it can be
// opened. Read as Home draws, in the page's language. Pure.

/** What Home calls an item, and where it opens. */
export interface ItemText {
  title: string;
  context: string;
  target: Target | undefined;
}

/** A held write's or lost call's connection, by the name people know it by. */
const connectionOf = ({
  connectionName,
  connectionId,
}: Pick<PendingAction, "connectionName" | "connectionId">): string =>
  connectionName ?? connectionId;

/** A held write's short title: what it does, with its subject/title or telling field when available. */
const heldTitle = (action: PendingAction): string => {
  const what = (action.description?.title ?? action.action).trim();
  const draft = draftOf(action);
  let detail: string | undefined;
  if (draft === undefined) {
    const telling = tellingOf(
      summaryOf(action.input, action.description),
      formatList
    );
    // Skip bare numbers (e.g. `42`) so generic numeric inputs stay plain ("Create an invoice").
    if (telling !== undefined && !/^\d+(?:[.,]\d+)?$/u.test(telling.trim())) {
      detail = telling;
    }
  } else {
    detail = draft.kind === "email" ? draft.subject : draft.title;
  }
  const cleanDetail = detail?.replaceAll(/\s+/gu, " ").trim();
  if (
    cleanDetail === undefined ||
    cleanDetail === "" ||
    cleanDetail.toLowerCase() === what.toLowerCase()
  ) {
    return what;
  }
  return t`${what}: ${cleanDetail}`;
};

/** What a stopped source's triggers heard: mail, a drive's files, or any connector's changes. */
export type Heard = "mail" | "files" | "changes";

export const heardOf = (event: string): Heard => {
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

/** The title of a source the Brain syncs that connect stopped reading, at whose account when the feed named it. */
const brainStoppedTitle = (name: string | undefined): string =>
  name === undefined
    ? t`The Brain stopped syncing a connection`
    : t`The Brain stopped syncing ${name}`;

/**
 * What each sync the Brain takes reads one source of, by its type
 * (core's brain/sync/taken.ts `brainSyncsTaken`). Its part is the provider's
 * own ID of a library or a folder, which says nothing to a person and is never
 * shown.
 */
const brainSourceNames: Readonly<Partial<Record<string, MessageDescriptor>>> = {
  "microsoft-365/libraries": msg`One document library`,
  "microsoft-365/mail": msg`One mail folder`,
  "microsoft-365/calendar": msg`Calendar`,
  "google-workspace/calendar": msg`Calendar`,
  "google-workspace/drive": msg`Files`,
  "google-workspace/gmail": msg`Mail`,
};

/** What of its account a stopped source of the Brain's is, if Home knows its sync. */
export const brainSourceOf = (event: string): string | undefined => {
  const name = Object.hasOwn(brainSourceNames, event)
    ? brainSourceNames[event]
    : undefined;
  return name === undefined ? undefined : i18n._(name);
};

/** What a stopped source is about, where no account names it. */
const heardContext = (heard: Heard): string => {
  if (heard === "mail") {
    return t`Mail`;
  }
  return heard === "files" ? t`Files` : t`Connection`;
};

/** Why connect stopped hearing a source where nothing on the connection helps. */
const notOnTheConnection: ReadonlySet<
  StoppedEventsItem["notification"]["reason"]
> = new Set(["service_off", "org_blocked", "source_failed", "rate_limited"]);

/** The account of a source the person's triggers listen to, as a place to open. */
const accountTarget = ({
  account,
}: StoppedEventsItem | DroppedEventsItem): Target | undefined =>
  account === null
    ? undefined
    : {
        kind: "integration",
        integration: integrationKey(account.source, account.provider),
      };

/** Whom a share of a skill is for, as its title says it. */
const shareTitle = ({ name, audience }: SkillShareItem["share"]): string => {
  if (audience.kind === "company") {
    return t`Share ${name} with the company?`;
  }
  const team = audience.team.name ?? audience.team.id;
  return t`Share ${name} with ${team}?`;
};

/** The kinds Home draws as something to know. */
type NoticeSubject = Extract<
  WaitingItem,
  {
    kind:
      | "stoppedSchedule"
      | "workflowChanged"
      | "packageNotice"
      | "stoppedEvents"
      | "droppedEvents"
      | "appMessage"
      | "brief";
  }
>;

/** The kinds Home asks a yes or a word of here. */
type AskSubject = Extract<
  WaitingItem,
  {
    kind: "heldWrite" | "heldStart" | "unknownOutcome" | "permissionRequest";
  }
>;

/** What Home calls a dropped-events notice. */
const droppedEventsText = (
  subject: Extract<NoticeSubject, { kind: "droppedEvents" }>
): ItemText => {
  const { notification } = subject;
  const name = subject.account?.name ?? undefined;
  // One of the release's own events in the page's language; any other
  // in the connector's words; its type once they have none.
  const event =
    eventNameOf(notification.event, notification.description) ??
    notification.event;
  return {
    title:
      name === undefined
        ? t`Your triggers missed events at a connection`
        : t`Your triggers missed events at ${name}`,
    context: name ?? event,
    target: accountTarget(subject),
  };
};

/** What Home calls a chat that stopped short or asks its person something, by `name`, who or what asked there. */
const unfinishedTitle = (name: string, state: "stopped" | "asks"): string =>
  state === "asks"
    ? t`${name} waits for your answer`
    : t`${name} stopped before it was done`;

/** A routine by how its last time went, which opens the answer, or its Soul where there is none. */
const routineText = ({
  routine: { name, outcome },
  teammate,
}: RoutineItem): ItemText => {
  const context = teammate?.name ?? "Grasp";
  if (outcome.state === "refused") {
    return {
      title: outcome.off ? t`${name} was switched off` : t`${name} didn’t run`,
      context,
      target:
        teammate === null
          ? undefined
          : { kind: "teammate", teammate: teammate.teammateId },
    };
  }
  return {
    title:
      outcome.state === "done"
        ? t`${name} is ready`
        : unfinishedTitle(name, outcome.state),
    context,
    target: { kind: "chat", chat: outcome.chatId },
  };
};

/** A chat with a Soul by how it stands since the person left it, which opens it. */
const teammateChatText = ({
  chat: { chatId, state, title },
  teammate,
}: TeammateChatItem): ItemText => {
  const name = teammate?.name ?? "Grasp";
  return {
    title: state === "done" ? t`${name} is done` : unfinishedTitle(name, state),
    context: title,
    target: { kind: "chat", chat: chatId },
  };
};

/** What Home calls something to know. */
const noticeText = (subject: NoticeSubject): ItemText => {
  switch (subject.kind) {
    case "stoppedSchedule":
    case "workflowChanged": {
      const { workflow, workflowName } = subject.notification;
      return {
        title:
          subject.kind === "stoppedSchedule"
            ? t`The schedule of ${workflowName} stopped`
            : t`Your triggers start a new version of ${workflowName}`,
        context: workflowName,
        // Its Triggers, in its Settings, where its owner turns one on or off.
        target: { kind: "independentWorkflow", workflow, section: "triggers" },
      };
    }
    case "packageNotice": {
      const { notification } = subject;
      const name = notification.appName;
      return {
        title:
          notification.type === "package_revoked"
            ? t`Packages of ${name} were revoked as malware`
            : t`A new advisory affects the packages of ${name}`,
        context: name,
        target: { kind: "app", app: notification.app },
      };
    }
    case "stoppedEvents": {
      const heard = heardOf(subject.notification.event);
      const name = subject.account?.name ?? undefined;
      return {
        title:
          subject.notification.readFor === "brain"
            ? brainStoppedTitle(name)
            : stoppedTitle(heard, name),
        context: name ?? heardContext(heard),
        // Opened where something there can help, never where it can't.
        target: notOnTheConnection.has(subject.notification.reason)
          ? undefined
          : accountTarget(subject),
      };
    }
    case "droppedEvents": {
      return droppedEventsText(subject);
    }
    case "appMessage": {
      const { app, appName, title } = subject.notification;
      return { title, context: appName, target: { kind: "app", app } };
    }
    case "brief": {
      return {
        title: subject.entry.text,
        context: subject.source?.name ?? "",
        target: undefined,
      };
    }
    default: {
      return subject satisfies never;
    }
  }
};

/** What Home calls something it asks a yes or a word of. */
const askText = (subject: AskSubject, directory: Directory): ItemText => {
  switch (subject.kind) {
    case "heldWrite": {
      const { action } = subject;
      const { context } = action;
      return {
        title: heldTitle(action),
        context: connectionOf(action),
        target:
          context.type === "chat"
            ? { kind: "chat", chat: context.chatId }
            : { kind: "app", app: context.appId },
      };
    }
    case "heldStart": {
      const name = subject.start.workflowName;
      return { title: t`Start ${name}?`, context: name, target: undefined };
    }
    case "unknownOutcome": {
      const { outcome } = subject;
      const connection = outcome.connectionName ?? outcome.key.connectionId;
      // A tool that gives itself no title is named by its own name's words.
      const title =
        outcome.description?.title ??
        toolWords(outcome.key.action, subject.source?.name ?? connection);
      const who = t`${title} on ${connection}`;
      return {
        title: t`Did this happen? ${who}`,
        context: connection,
        target: undefined,
      };
    }
    case "permissionRequest": {
      const { request } = subject;
      return {
        title: requestQuestion(request, directory),
        // Who asks, as the request names it.
        context: requestAsker(request, directory),
        target:
          request.subject.type === "app"
            ? { kind: "app", app: request.subject.appId, place: "connections" }
            : undefined,
      };
    }
    default: {
      return subject satisfies never;
    }
  }
};

/** What a teammate did in a routine or a chat, and one that changed hands by what it needs. */
const teammateText = (
  subject: RoutineItem | TeammateChatItem | TeammateHandoverItem
): ItemText => {
  if (subject.kind === "routine") {
    return routineText(subject);
  }
  if (subject.kind === "teammateChat") {
    return teammateChatText(subject);
  }
  const { name, ownerId } = subject.teammate;
  return ownerId === null
    ? {
        title: t`${name} has no owner`,
        context: t`Nobody checks what it writes`,
        target: undefined,
      }
    : {
        title: t`${name} is yours now`,
        context: t`Paused until you wake it up`,
        target: undefined,
      };
};

/** A teammate's draft, by what it is about. */
const draftText = ({ draft }: TeammateDraftItem): ItemText => {
  const { name, contact, subject } = draft;
  return {
    title: subject,
    context: contact === null ? name : t`${name}, to ${contact}`,
    target: undefined,
  };
};

/** An App or a workflow, by what of it waits for an admin's approval. */
const bindingText = ({ pending }: BindingApprovalItem): ItemText => {
  const { id, name, type } = pending.subject;
  return {
    title: t`Approve what ${name} reaches`,
    context: name,
    target:
      type === "app"
        ? { kind: "app", app: id, place: "connections" }
        : { kind: "independentWorkflow", workflow: id },
  };
};

/** What Home calls the item, by its kind. */
export const itemText = (
  subject: WaitingItem,
  directory: Directory
): ItemText => {
  if ("teammate" in subject) {
    return teammateText(subject);
  }
  switch (subject.kind) {
    case "heldWrite":
    case "heldStart":
    case "unknownOutcome":
    case "permissionRequest": {
      return askText(subject, directory);
    }
    case "stoppedSchedule":
    case "workflowChanged":
    case "packageNotice":
    case "stoppedEvents":
    case "droppedEvents":
    case "appMessage":
    case "brief": {
      return noticeText(subject);
    }
    case "bindingApproval": {
      return bindingText(subject);
    }
    case "teammateDraft": {
      return draftText(subject);
    }
    case "skillShare": {
      return {
        title: shareTitle(subject.share),
        context: subject.share.name,
        target: { kind: "skills" },
      };
    }
    case "openQuestion": {
      const { question, owner } = subject.notification;
      return { title: question, context: owner, target: { kind: "brain" } };
    }
    case "signInAgain": {
      const { connection, integration } = subject;
      const app = connectionLabel(connection, integration);
      return {
        title: t`Sign in to ${app} again`,
        context: app,
        target: {
          kind: "integration",
          integration: integrationKey(integration.source, integration.id),
        },
      };
    }
    case "decision": {
      const { decision } = subject;
      const { name } = decision.workflowResource;
      return {
        title: t`${name} waits for your answer`,
        context: decision.description,
        target: { kind: "decision", decision: decision.id },
      };
    }
    default: {
      return subject satisfies never;
    }
  }
};
