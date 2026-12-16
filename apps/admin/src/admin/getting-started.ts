// What it takes before a company's admins get in and its people get
// their interview links, in the order it is done: who has to do each,
// and how it stands. Pure: the page that shows it is getting-started.tsx.

/** One thing that has to be in place. */
export type StartItemId =
  | "closed"
  | "admin"
  | "roster"
  | "plan"
  | "agreements"
  | "links";

/** One thing that has to be in place, and how it stands. */
export interface StartItem {
  id: StartItemId;
  /**
   * `done` once it is in place; `todo` while it is Grasp's to do, here;
   * `waits` while it is the company's, or follows from the others.
   */
  state: "done" | "todo" | "waits";
  /** What it is, as a row's label. */
  title: string;
  /** How it stands, and what it holds up, in a line. */
  detail: string;
}

/** What the items are read from: the admin's own record, and the company's Grasp. */
export interface StartFacts {
  /** The gate: open to the company's people now, and when Grasp gave its go. */
  gate: { open: boolean; openedAt: string | null };
  /** Who the deployment makes its admins when they first sign in. */
  admins: readonly string[];
  /** Whether the company's flow interviews its people. */
  interviews: boolean;
  roster: boolean;
  plan: boolean;
  agreed: boolean;
  told: boolean;
  /** Invitations are on hold until interviews resume. */
  paused: boolean;
}

const closedItem = ({ open, openedAt }: StartFacts["gate"]): StartItem => {
  const title = "Workspace access during onboarding";
  if (!open) {
    return {
      id: "closed",
      state: "done",
      title,
      detail: "Only organization admins and Grasp staff can sign in.",
    };
  }
  // Opened since, on Grasp's go or as its flow says: nothing left to close.
  if (openedAt !== null) {
    return {
      id: "closed",
      state: "done",
      title,
      detail: "The workspace has opened to the whole organization.",
    };
  }
  return {
    id: "closed",
    state: "todo",
    title,
    detail:
      "Everyone can sign in. Restrict access during onboarding to organization admins and Grasp staff.",
  };
};

const companyItem = (
  id: "roster" | "plan",
  done: boolean,
  title: string,
  waiting: string
): StartItem => ({
  id,
  state: done ? "done" : "waits",
  title,
  detail: done ? "Confirmed by the organization’s admin." : waiting,
});

/** What holds the links, of what comes before them: the first of them, in words. */
const linksDetail = ({
  roster,
  plan,
  agreed,
  paused,
}: Pick<StartFacts, "roster" | "plan" | "agreed" | "paused">): string => {
  if (paused) {
    return "Invitations are on hold until interviews resume.";
  }
  if (!roster) {
    return "Waiting for the staff list.";
  }
  if (!plan) {
    return "Waiting for the interview schedule.";
  }
  return agreed
    ? "Invitations go out by email on the scheduled dates."
    : "Record the agreements to release scheduled invitations.";
};

/**
 * What has to be in place, in order: for every company the closed gate
 * and an admin who can sign in; where its people are
 * interviewed, the staff list and the plan from its admin, the
 * agreements from Grasp, and then the links, which go out by themselves.
 */
export const startItems = (facts: StartFacts): StartItem[] => {
  const { admins } = facts;
  const always: StartItem[] = [
    closedItem(facts.gate),
    {
      id: "admin",
      state: admins.length > 0 ? "done" : "todo",
      title: "Organization admin",
      detail:
        admins.length > 0
          ? `${admins.join(", ")}: admin access starts at first sign-in.`
          : "Assign an admin so the organization can start onboarding.",
    },
  ];
  if (!facts.interviews) {
    return always;
  }
  return [
    ...always,
    companyItem(
      "roster",
      facts.roster,
      "Staff list",
      "The organization’s admin confirms who belongs to each team."
    ),
    companyItem(
      "plan",
      facts.plan,
      "Interview schedule",
      "The organization’s admin chooses when interviews start."
    ),
    {
      id: "agreements",
      state: facts.agreed ? "done" : "todo",
      title: "Agreements",
      detail: facts.agreed
        ? "Agreements recorded."
        : "Record the agreements before invitations can go out.",
    },
    {
      id: "links",
      state: facts.told ? "done" : "waits",
      title: "Interview invitations",
      detail: facts.told ? "The team has been notified." : linksDetail(facts),
    },
  ];
};

/**
 * Whether the company is past its start, so the list has nothing left to
 * say: its team is told, where its people are interviewed; elsewhere,
 * once every item is in place.
 */
export const started = (facts: StartFacts): boolean =>
  facts.interviews
    ? facts.told
    : startItems(facts).every(({ state }) => state === "done");
