/**
 * What each entry of an organization's log says, in English, ported from
 * the prototype (grasplabs/prototype `components/admin/org-log.tsx`, its
 * `happened`). The entries are the model's (`logItemsOf`); this
 * only says them. Names come along (people's, teams'), never anything
 * someone wrote or said.
 */
import type {
  LogActor,
  LogItemEvent,
  LogTopic,
} from "@grasp-os/shared/admin/admin-log";

import { agreementWords, counted } from "./words.ts";

/** What an entry is about, as the log's filter names it. */
export const topicWords: Record<LogTopic, string> = {
  interviews: "Interviews and links",
  agreements: "Agreements",
  platform: "The platform",
  setup: "Setting up",
};

/** Who did it, as the log's filter and its chart name them. */
export const actorWords: Record<LogActor, string> = {
  grasp: "Grasp staff",
  company: "Organization",
  person: "Interview participant",
  itself: "Grasp automation",
};

/** What a log entry says. */
export const logLine = (event: LogItemEvent): string => {
  switch (event.kind) {
    case "added": {
      return "Added this organization.";
    }
    case "agreement": {
      return `In place: ${agreementWords[event.paper]}.`;
    }
    case "joined": {
      return `${counted(event.count, "person", "people")} made their account.`;
    }
    case "told": {
      return `The organization notified its team. ${counted(event.leads, "team lead", "team leads")} got a link.`;
    }
    case "lead": {
      return `${event.lead} completed the team lead interview. ${event.team.name} received ${counted(event.links, "invitation", "invitations")}.`;
    }
    case "reminded": {
      return `${counted(event.count, "person", "people")} got the one reminder.`;
    }
    case "talked": {
      return [
        event.count > 0
          ? `${counted(event.count, "person", "people")} finished their interview.`
          : "",
        event.stopped > 0 ? `${event.stopped} stopped halfway.` : "",
      ]
        .filter((part) => part !== "")
        .join(" ");
    }
    case "go": {
      return "Grasp approved workspace access.";
    }
    case "closed": {
      return `The link closed. ${event.talked} of ${event.people} talked.`;
    }
    default: {
      return event satisfies never;
    }
  }
};
