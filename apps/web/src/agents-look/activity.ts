import type { Desk, Entry, Step } from "./teammates.ts";

// What a teammate did, one line for each thing, from its thread: the live
// activity of its details. Pure.

/** What each kind of step is, in two words. */
export const stepSays: Readonly<Record<Step["kind"], string>> = {
  mail: "Read email",
  brain: "Checked Brain",
  calendar: "Checked Calendar",
  playbook: "Checked Playbook",
};

export interface Done {
  id: string;
  at: string;
  what: string;
  /** More about it, quieter. */
  about: string;
}

const proposalSays = {
  pending: "Waits for your yes",
  approved: "Approved",
  sending: "Sending",
  sent: "Sent",
  aside: "Set aside",
  failed: "Not sent",
  invalidated: "Draft void",
  unknown_outcome: "Delivery unclear",
} as const;

const doneIn = (
  entry: Entry,
  nameOf: (teammate: string) => string
): readonly Done[] => {
  const { id, at } = entry;
  switch (entry.kind) {
    case "checks": {
      return entry.steps.map(({ id: step, at: when, kind, says }) => ({
        id: step,
        at: when,
        what: stepSays[kind],
        about: says,
      }));
    }
    case "mail": {
      const { from, subject } = entry.mail;
      return [
        {
          id,
          at,
          what: entry.rehearsal ? "Read a test email" : "Email came in",
          about: from === "" ? subject : `${from}: ${subject}`,
        },
      ];
    }
    case "proposal": {
      const { status, to, rehearsal } = entry.proposal;
      return [
        {
          id,
          at,
          what: rehearsal ? "Answered a test" : proposalSays[status],
          about: `Reply to ${to.name}`,
        },
      ];
    }
    case "lesson": {
      return [
        {
          id,
          at,
          what: "Learned from you",
          about: `Playbook version ${entry.version}`,
        },
      ];
    }
    case "handoff": {
      return [
        {
          id,
          at,
          what: `${entry.way === "to" ? "Handed to" : "Took over from"} ${nameOf(entry.teammate)}`,
          about: entry.what,
        },
      ];
    }
    case "said": {
      // Words are in the thread; here stands what it did.
      return [];
    }
    default: {
      return entry satisfies never;
    }
  }
};

const shownMax = 12;

/** The last things it did, the newest first. */
export const activityOf = (
  { thread }: Pick<Desk, "thread">,
  nameOf: (teammate: string) => string
): Done[] =>
  thread
    .flatMap((entry) => doneIn(entry, nameOf))
    .slice(-shownMax)
    .toReversed();
