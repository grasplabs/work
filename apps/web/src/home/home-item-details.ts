import { internalErrors } from "@grasp-os/shared/errors";
import type {
  BindingApprovalItem,
  DroppedEventsItem,
  PackageNoticeItem,
  RoutineItem,
  SignInAgainItem,
  SkillShareItem,
  StoppedEventsItem,
  WaitingItem,
} from "@grasp-os/shared/waiting";
import { plural, t } from "@lingui/core/macro";

import { eventNameOf } from "../connections/event-names.ts";
import { codeText } from "../errors/error-words.ts";
import { formatDateTime } from "../format.ts";
import { brainSourceOf, heardOf } from "./home-item-text.ts";
import type { Heard } from "./home-item-text.ts";

// What a card on Home says of an item it draws on its generic body (a
// notice, or a decision made on its own page): what happened and what to
// do, in a few plain sentences, and its short facts. Read as Home draws,
// in the page's language. Pure.

/** A short fact of an item: a label and its value. */
export interface Fact {
  label: string;
  value: string;
}

/** What a card says of an item: its sentences, and its facts. */
export interface ItemDetails {
  paragraphs: string[];
  facts: Fact[];
}

/** The kinds Home draws with their sentences and facts. */
export type DetailedItem = Extract<
  WaitingItem,
  {
    kind:
      | "stoppedSchedule"
      | "workflowChanged"
      | "packageNotice"
      | "stoppedEvents"
      | "droppedEvents"
      | "appMessage"
      | "routine"
      | "teammateChat"
      | "signInAgain"
      | "skillShare"
      | "bindingApproval";
  }
>;

/** What a stopped source's part is called: a mailbox, a drive, or a place. */
const partLabel = (heard: Heard): string => {
  if (heard === "mail") {
    return t`Mailbox`;
  }
  return heard === "files" ? t`Drive` : t`Place`;
};

/** What to do of a stopped source, for why connect stopped hearing it. */
const stoppedBody = (
  reason: StoppedEventsItem["notification"]["reason"]
): string => {
  if (reason === "refused") {
    return t`The provider refused access, so your triggers there start nothing new. Sign in to the connection again, or ask whoever manages it to give its access back. Grasp asks again once a day.`;
  }
  // No change to the connection helps the next four. The first two are
  // the sync card's words (errors/error-words.ts `sync.service_off`,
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

/**
 * What to do of a source the Brain syncs that connect stopped reading:
 * the words of a stopped source where they name no trigger
 * (`stoppedBody`), else the Brain's own.
 */
const brainStoppedBody = (
  reason: StoppedEventsItem["notification"]["reason"]
): string => {
  if (reason === "refused") {
    return t`The provider refused access, so nothing new from there reaches the Brain. Sign in to the connection again, or ask whoever manages it to give its access back. Grasp asks again once a day.`;
  }
  if (reason === "source_failed") {
    return t`The service couldn't reliably tell Grasp what changed, so nothing new from there reaches the Brain for now. Grasp tries again once a day. Connecting again won't fix it. If it doesn't come back, contact Grasp support.`;
  }
  return reason === "failed"
    ? t`Reading it kept failing, so nothing new from there reaches the Brain for now. Grasp keeps trying; if it doesn't come back, check the connection.`
    : stoppedBody(reason);
};

const stoppedEvents = ({ notification }: StoppedEventsItem): ItemDetails => {
  const { at, reason, resource } = notification;
  const stopped = { label: t`Stopped`, value: formatDateTime(at) };
  if (notification.readFor === "brain") {
    const source = brainSourceOf(notification.event);
    return {
      paragraphs: [brainStoppedBody(reason)],
      facts: [
        ...(source === undefined ? [] : [{ label: t`Place`, value: source }]),
        stopped,
      ],
    };
  }
  return {
    paragraphs: [stoppedBody(reason)],
    facts: [
      ...(resource === null
        ? []
        : [
            {
              label: partLabel(heardOf(notification.event)),
              value: resource,
            },
          ]),
      stopped,
    ],
  };
};

const droppedEvents = ({ notification }: DroppedEventsItem): ItemDetails => {
  const { at, resource } = notification;
  const event =
    eventNameOf(notification.event, notification.description) ??
    notification.event;
  return {
    paragraphs: [
      t`Some events there didn't fit what the connection's connector expects, so Grasp left them out and your triggers started nothing for them. Grasp keeps reading new events but won't go back for these: check the account for what your triggers missed, and handle it by hand.`,
    ],
    facts: [
      { label: t`Event`, value: event },
      ...(resource === null ? [] : [{ label: t`Where`, value: resource }]),
      { label: t`Since`, value: formatDateTime(at) },
    ],
  };
};

const packageNotice = ({ notification }: PackageNoticeItem): ItemDetails => {
  const { at, advisory, appName: name } = notification;
  const found = `${notification.package.name}@${notification.package.version}`;
  return {
    paragraphs: [
      notification.type === "package_revoked"
        ? t`${found} was reported as malware, so Grasp revoked the packages approved with it: nothing of ${name} that uses them is built or started. Remove the package, then ask for a new set to be approved.`
        : t`${found}, approved for ${name}, now has a known security issue. It stays approved until you update or remove it.`,
    ],
    facts: [
      { label: t`Package`, value: found },
      { label: t`Advisory`, value: advisory },
      { label: t`Found`, value: formatDateTime(at) },
    ],
  };
};

const bindingApproval = ({ pending }: BindingApprovalItem): ItemDetails => {
  const { subject, version, bindings } = pending;
  const { name } = subject;
  const count = bindings.length;
  return {
    paragraphs: [
      subject.type === "app"
        ? t`Version ${version} of ${name} is live, but its actions can't use what they declare until an admin approves what each reaches: each model and connection, and the Brain.`
        : t`Version ${version} of ${name} is live, but nothing starts it until an admin approves what it reaches: each model and connection it calls, and the Brain.`,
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
  };
};

const skillShare = ({ share }: SkillShareItem): ItemDetails => {
  const { name, requestedAt, requestedBy, audience } = share;
  const asker = requestedBy.name ?? requestedBy.userId;
  const facts = [{ label: t`Asked`, value: formatDateTime(requestedAt) }];
  if (audience.kind === "company") {
    return {
      paragraphs: [
        t`${asker} asked to share their skill ${name} with the company. Approved, every member's agents use it. Read it on the skills page before you decide.`,
      ],
      facts,
    };
  }
  const team = audience.team.name ?? audience.team.id;
  return {
    paragraphs: [
      t`${asker} asked to share their skill ${name} with the team ${team}. Approved, its members' agents use it. Read it on the skills page before you decide.`,
    ],
    facts,
  };
};

const signInAgain = (_item: SignInAgainItem): ItemDetails => ({
  paragraphs: [
    t`The connection stopped working. Workflows that use it wait until someone signs in again.`,
  ],
  facts: [],
});

/** Why a routine couldn't ask; nothing where there is an answer to open. */
const routine = ({
  routine: { outcome },
  teammate,
}: RoutineItem): ItemDetails => {
  if (outcome.state !== "refused") {
    return { paragraphs: [], facts: [] };
  }
  if (outcome.code === "teammate.not_found") {
    return {
      paragraphs: [t`This Soul isn’t here any more.`],
      facts: [],
    };
  }
  if (outcome.code === "teammate.paused" && teammate !== null) {
    const { name } = teammate;
    return { paragraphs: [t`${name} was paused at that time.`], facts: [] };
  }
  const unexpected = internalErrors.create("internal.unexpected").message;
  return {
    paragraphs: [codeText(outcome.code, unexpected, "own")],
    facts: [],
  };
};

/** What a card says of the item, by its kind. */
export const itemDetails = (item: DetailedItem): ItemDetails => {
  switch (item.kind) {
    case "stoppedEvents": {
      return stoppedEvents(item);
    }
    case "droppedEvents": {
      return droppedEvents(item);
    }
    case "packageNotice": {
      return packageNotice(item);
    }
    case "bindingApproval": {
      return bindingApproval(item);
    }
    case "skillShare": {
      return skillShare(item);
    }
    case "signInAgain": {
      return signInAgain(item);
    }
    case "routine": {
      return routine(item);
    }
    case "teammateChat": {
      return { paragraphs: [], facts: [] };
    }
    case "stoppedSchedule": {
      return {
        paragraphs: [
          t`Its runs kept failing to start, so it starts no more. Fix what stopped them, then turn it on again in the workflow's Settings › When it runs: it goes on from its next time.`,
        ],
        facts: [
          { label: t`Stopped`, value: formatDateTime(item.notification.at) },
        ],
      };
    }
    case "workflowChanged": {
      return {
        paragraphs: [
          t`Someone else made another version of this workflow live. Your triggers start it from now on, acting as you. Its Settings › History shows who changed what; turn a trigger off in its Settings › When it runs if you don't want that.`,
        ],
        facts: [
          { label: t`Changed`, value: formatDateTime(item.notification.at) },
        ],
      };
    }
    case "appMessage": {
      const { appName, body, at } = item.notification;
      return {
        paragraphs: body === null ? [] : [body],
        facts: [
          { label: t`App`, value: appName },
          { label: t`Sent`, value: formatDateTime(at) },
        ],
      };
    }
    default: {
      return item satisfies never;
    }
  }
};
