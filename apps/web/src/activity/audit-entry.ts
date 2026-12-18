import type { AuditActor, AuditEvent } from "@grasp-os/shared/audit";
import { chatPlatformName } from "@grasp-os/shared/chat";
import {
  AppWindowIcon,
  CircleUserIcon,
  ServerIcon,
  WandSparklesIcon,
  WorkflowIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { i18n } from "@lingui/core";
import { msg, ph } from "@lingui/core/macro";

import { agentName, appName, personName } from "../directory.ts";
import type { Directory } from "../directory.ts";
import { actionWords, detailWords } from "./audit-words.ts";

// An audit entry as the trail says it, in its rows and in its details
// (audit-log.tsx, audit-event.tsx): who did it, with their icon, and what
// it did, in words.

/** Who did it, by name where the page knows it, and the ID to filter by. */
export const actorOf = (
  actor: AuditActor,
  directory: Directory
): { label: string; id?: string } => {
  if (actor.type === "person") {
    const name = personName(directory, actor.userId);
    if (actor.via !== undefined) {
      const app = chatPlatformName(actor.via);
      return { label: i18n._(msg`${name}, in ${app}`), id: actor.userId };
    }
    return { label: name, id: actor.userId };
  }
  if (actor.type === "staff") {
    const name = personName(directory, actor.userId);
    return { label: i18n._(msg`${name} (Grasp staff)`), id: actor.userId };
  }
  if (actor.type === "agent") {
    const { agentId } = actor;
    // Its name where the page read it; "Agent <id>" where it didn't.
    const agent =
      directory.agents?.has(agentId) === true
        ? agentName(directory, agentId)
        : i18n._(msg`Agent ${agentId}`);
    const person = personName(directory, actor.onBehalfOf);
    if (actor.via !== undefined) {
      const app = chatPlatformName(actor.via);
      return {
        label: i18n._(msg`${agent} for ${person}, in ${app}`),
        id: agentId,
      };
    }
    return {
      label: i18n._(msg`${agent} for ${person}`),
      id: agentId,
    };
  }
  if (actor.type === "app") {
    return {
      label: `${appName(directory, actor.appId)} (${actor.part})`,
      id: actor.appId,
    };
  }
  if (actor.type === "workflow") {
    const app = appName(directory, actor.appId);
    const { workflowId } = actor;
    return {
      label: i18n._(msg`${ph({ app })}: run of ${workflowId}`),
      id: actor.runId,
    };
  }
  // The platform itself: a name, the same in every language.
  return { label: "Grasp" };
};

/** What the entry did, in words; the action as recorded where there are none. */
export const entryWords = (
  event: Pick<AuditEvent, "action" | "detail"> | null | undefined
): string => {
  if (event === null || event === undefined) {
    return i18n._(msg`Unreadable event`);
  }
  const text = actionWords(event.action);
  return (
    detailWords(event) ?? (text === undefined ? event.action : i18n._(text))
  );
};

/** The icon for who did it, where they have no face: an agent, an App, a run, Grasp. */
export const actorIcon = (actor: AuditActor): IconData => {
  switch (actor.type) {
    case "agent":
    case "teammate": {
      return WandSparklesIcon;
    }
    case "app": {
      return AppWindowIcon;
    }
    case "workflow": {
      return WorkflowIcon;
    }
    case "system": {
      return ServerIcon;
    }
    case "person":
    case "staff": {
      return CircleUserIcon;
    }
    default: {
      return actor satisfies never;
    }
  }
};
