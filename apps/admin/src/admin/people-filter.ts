import type { PersonView } from "@grasp-os/shared/admin/onboarding-admin";

// Who Interviews › People shows: everyone, or the people in one state
// that asks something of Grasp (the one reminder, a mail to send again)
// or says how far they are. The states that ask something come first.

export const personShows = [
  "all",
  "remind",
  "failed",
  "started",
  "waiting",
  "nolink",
  "talked",
  "notasked",
] as const;
export type PersonShow = (typeof personShows)[number];

export const personShowWords: Record<PersonShow, string> = {
  all: "Everyone",
  remind: "Can be reminded",
  failed: "Mail failed",
  started: "Started, not finished",
  waiting: "Link out, not started",
  nolink: "No link yet",
  talked: "Talked",
  notasked: "Not asked",
};

/** What decides whether someone shows, beyond where their link stands. */
export interface PersonFacts {
  /** Their link's or reminder's mail failed. */
  failed: boolean;
  /** The links have closed: nobody can be reminded any more. */
  closed: boolean;
}

/** Whether `each` is among those `show` names. */
export const showsPerson = (
  show: PersonShow,
  each: PersonView,
  { failed, closed }: PersonFacts
): boolean => {
  switch (show) {
    case "all": {
      return true;
    }
    case "remind": {
      return each.mayRemind && !closed;
    }
    case "failed": {
      return failed;
    }
    case "started": {
      return each.state === "progress" || each.state === "incomplete";
    }
    case "waiting": {
      return (
        each.state === "invited" ||
        each.state === "opened" ||
        each.state === "expired"
      );
    }
    case "nolink": {
      return each.state === "waiting";
    }
    case "talked": {
      return each.state === "completed";
    }
    case "notasked": {
      return each.state === "away";
    }
    default: {
      return show satisfies never;
    }
  }
};

/** `value` as a show, when it is one other than everyone. */
export const showOf = (value: unknown): PersonShow | undefined =>
  personShows.find((each) => each !== "all" && each === value);
