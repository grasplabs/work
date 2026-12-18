// What `/agents-look` needs to know of teammates and may ask of them: the
// one boundary between the page and whoever answers it. The preview answers
// from memory (preview-port.ts); core's teammate RPCs take its place with
// the same shape. The page watches: whatever changes, asked here or not,
// arrives as the page as it is now. Everything that changes a teammate
// names the generation it was decided on, and everything that settles a
// draft its digest, so an answer to something that changed meanwhile is
// refused, never applied.

/** The eight silhouettes a teammate can have. */
export const shapes = [
  "orb",
  "oval",
  "squircle",
  "pill",
  "triangle",
  "hex",
  "cloud",
  "drop",
] as const;
export type Shape = (typeof shapes)[number];

/** The ten colours it can be drawn in. */
export const hues = [
  "espresso",
  "coral",
  "tangerine",
  "amber",
  "leaf",
  "mint",
  "cobalt",
  "violet",
  "rose",
  "slate",
] as const;
export type Hue = (typeof hues)[number];

/** What a teammate looks like, everywhere it is shown. */
export interface Look {
  shape: Shape;
  hue: Hue;
}

/** What it is doing, which its eyes show and the words beside it always say too. */
export type Mood = "watching" | "working" | "needs_yes" | "paused" | "happy";

export const teams = [
  "Leadership",
  "Sales",
  "Operations",
  "Finance",
  "Support",
  "Engineering",
] as const;
export type Team = (typeof teams)[number];

export interface Person {
  id: string;
  name: string;
  role: string;
  team: Team;
}

/** Where something a teammate says was found. */
export type CiteKind = "brain" | "calendar" | "channel";

/** One thing a message rests on. */
export interface Cite {
  id: string;
  kind: CiteKind;
  /** It, in a few words: "Enterprise SLA: 4h response". */
  says: string;
  /** Where it is kept: "Brain · Company". */
  where: string;
  /** What Grasp learned it from. */
  from: string;
  /** The words of the message that rest on it; empty for all of it. */
  words: string;
}

/** One sentence of a reply, and the line of the playbook (or the fact) it was written by. */
export interface Sentence {
  key: string;
  /** What it is about, for the playbook's line when it is taught anew: "the answer time". */
  about: string;
  text: string;
}

export interface Reply {
  text: string;
  sentences: readonly Sentence[];
  cites: readonly Cite[];
  /** What stands for a name or a time in this reply, so a sentence taught from it fits the next customer. */
  fills: Readonly<Record<string, string>>;
}

/** An email someone wrote. */
export interface Mail {
  from: string;
  address: string;
  subject: string;
  text: string;
}

/** Something a teammate wrote, which waits for a yes. */
export interface Draft {
  id: string;
  /** The revision a yes is given to. */
  digest: string;
  to: { name: string; address: string };
  subject: string;
  /** What it answers; none for one it starts. */
  mail?: Mail;
  reply: Reply;
  /** Written for a test: it never goes out. */
  rehearsal: boolean;
}

/** One line of a playbook: what to do, and the words for it where they are fixed. */
export interface Rule {
  id: string;
  text: string;
  /** The words, with `{first name}` and the like; empty when that sentence is left out. */
  phrase?: string;
  /** The version that last changed it. */
  since: number;
}

/** A change to one line of a playbook: the line as it stands (none, for a new one) and as it will. */
export interface RuleChange {
  before: Rule | undefined;
  after: Rule;
}

export interface PlaybookVersion {
  number: number;
  at: string;
  by: string;
  changes: readonly RuleChange[];
}

/** The skill a teammate works by, kept in the Brain. */
export interface Playbook {
  name: string;
  version: number;
  rules: readonly Rule[];
  /** The newest first. */
  history: readonly PlaybookVersion[];
}

/** One thing a teammate looked at while it worked. */
export interface Step {
  id: string;
  kind: "mail" | "brain" | "calendar" | "playbook";
  says: string;
  /** It found nothing there. */
  empty?: boolean;
}

/** A file a teammate made or was given. */
export interface SharedFile {
  name: string;
  /** "12 pages · 1.2 MB". */
  about: string;
}

/** How a draft was settled. */
export type Outcome =
  /** By the person's yes, or by itself where its trust allows that. */
  | { kind: "sent"; text: string; clean: boolean; by: "you" | "itself" }
  | { kind: "aside" };

/** One entry of a person's thread with a teammate. */
export type Entry = { id: string; at: string } & (
  | {
      kind: "said";
      from: "you" | "teammate";
      text: string;
      cites?: readonly Cite[];
      file?: SharedFile;
    }
  /** A customer's email, given to it as a test. */
  | { kind: "mail"; mail: Mail }
  /** What it looked at, one after another. */
  | { kind: "steps"; steps: readonly Step[]; done: boolean }
  | { kind: "approval"; draft: Draft; outcome?: Outcome }
  /** Its playbook, changed by the person. */
  | { kind: "lesson"; version: number; changes: readonly RuleChange[] }
  /** Work passed between two teammates. */
  | { kind: "handoff"; way: "to" | "from"; teammate: string; what: string }
);

/** Where one thing on a teammate's screen stands. */
export type Progress = "done" | "live" | "next";

/** What a teammate has before it now, drawn small in the inspector. */
export type Screen = {
  /** What it does there, in one line: "Moving the kickoff to 3:00 PM". */
  now: string;
} & (
  | {
      kind: "calendar";
      days: readonly {
        name: string;
        /** From and length in half hours, the day starting at 9:00. */
        blocks: readonly {
          id: string;
          name: string;
          at: number;
          long: number;
          /** Its own doing, rather than what was there already. */
          own?: boolean;
          live?: boolean;
        }[];
      }[];
    }
  | {
      kind: "list";
      /** "Inbox", "Invoices". */
      name: string;
      rows: readonly {
        id: string;
        name: string;
        about: string;
        end?: string;
        state: Progress;
      }[];
    }
  | {
      kind: "flow";
      steps: readonly { id: string; name: string; state: Progress }[];
    }
);

/** Something it does at set times. */
export interface Routine {
  id: string;
  name: string;
  /** "Every day at 8:00 AM". */
  when: string;
  on: boolean;
}

/** Something a teammate was given to read. */
export interface Grant {
  id: string;
  kind: "brain" | "calendar" | "mail";
  name: string;
  /** What it may do with it, and what not. */
  reach: string;
}

/** A workflow this teammate runs, or is a step of. */
export interface TeammateWorkflow {
  id: string;
  name: string;
  /** What makes it start, and what makes it stop. */
  line: string;
  steps: readonly { text: string; own: boolean }[];
}

/** How far a teammate may go without a yes. */
export interface Trust {
  /** It sends; off, it drafts and waits for a yes. */
  sends: boolean;
  /** It sends to people outside the company too; off, only to colleagues. */
  external: boolean;
}

/** How often it comes by: all the time, once a day, once a week. */
export type Cadence = "active" | "daily" | "weekly";

export interface Teammate {
  id: string;
  name: string;
  look: Look;
  /** What it owns, in a few words: "Every customer email". */
  owns: string;
  /** Who it works for and who answers for it: a person's ID. */
  owner: string;
  address: string;
  /** The person's go-to teammate: one of theirs at most. */
  primary: boolean;
  cadence: Cadence;
  mood: Mood;
  /** What it says of itself now, in one line. */
  line: string;
  /** Drafts that wait for a yes. */
  waiting: number;
  trust: Trust;
  /** Goes up whenever what it may do changes. */
  generation: number;
  playbook: Playbook;
  routines: readonly Routine[];
  grants: readonly Grant[];
  runs: readonly TeammateWorkflow[];
  stepOf: readonly TeammateWorkflow[];
  screen: Screen;
  /** The oldest first. */
  thread: readonly Entry[];
}

/** A teammate in the directory: one a colleague has, or one somebody suggests. */
export interface Listing {
  id: string;
  name: string;
  look: Look;
  /** What it does, in five to seven words. */
  line: string;
  /** Who shares it: a person's ID. */
  by: string;
  team: Team;
  /** In the row at the top. */
  featured: boolean;
  /** Among what is suggested for this company. */
  suggested: boolean;
  /** The person who would gain most from it, who has no teammate yet. */
  fits?: string;
  /** The teammate at work it is taken from, to look at. */
  teammate?: string;
  /** The person's own, once added: a teammate's ID. */
  added?: string;
}

/** A job to start a new teammate from. */
export interface Idea {
  id: string;
  name: string;
  look: Look;
  /** What it would own, as the person would say it. */
  owns: string;
  line: string;
}

/** A recent email, answered by the person then and by the new teammate now. */
export interface Shadow {
  mail: Mail;
  sent: string;
  /** How long after it came: "19 hours later". */
  sentAfter: string;
  wrote: Reply;
  /** What is better about it, in one line. */
  gain: string;
}

/** A teammate as a person makes it. */
export interface NewTeammate {
  name: string;
  look: Look;
  owns: string;
  /** Who it will work for: a person's ID. */
  owner: string;
}

export interface TeammatesPage {
  /** Who is looking: a person's ID. */
  you: string;
  people: readonly Person[];
  /** Everyone's at this company. */
  teammates: readonly Teammate[];
  listings: readonly Listing[];
  ideas: readonly Idea[];
  /** Customer emails to test with. */
  samples: readonly Mail[];
}

interface Decided {
  teammate: string;
  generation: number;
}

interface Verdict {
  teammate: string;
  draft: string;
  digest: string;
}

/** What the page asks of teammates. Each refuses with an error when what it names has changed. */
export interface TeammatesPort {
  /** Gives the page as it is, now and after every change, until the returned function ends it. */
  watch: (onPage: (page: TeammatesPage) => void) => () => void;
  /** Writes to a teammate, which answers in the thread; settles once it has. */
  say: (message: { teammate: string; text: string }) => Promise<void>;
  /** Has it answer a customer's email in the thread. Nothing goes out. */
  test: (test: { teammate: string; mail: Mail }) => Promise<void>;
  /**
   * Sends a draft as `text`. With `lesson`, the person's changes become the
   * playbook's in the same act, from the `version` they were read at.
   */
  approve: (
    verdict: Verdict & {
      text: string;
      lesson?: { version: number; changes: readonly RuleChange[] };
    }
  ) => Promise<void>;
  /** Takes a draft off what waits; `reopen` puts it back. */
  setAside: (verdict: Verdict) => Promise<void>;
  reopen: (verdict: Verdict) => Promise<void>;
  setPaused: (change: Decided & { paused: boolean }) => Promise<void>;
  setTrust: (change: Decided & { trust: Trust }) => Promise<void>;
  setRoutine: (
    change: Decided & { routine: string; on: boolean }
  ) => Promise<void>;
  /** Makes it the person's go-to teammate, in place of the one that was. */
  setPrimary: (teammate: string) => Promise<void>;
  /** Has a teammate that doesn't exist yet answer a recent email; null when none fits what it owns. */
  shadow: (made: NewTeammate) => Promise<Shadow | null>;
  /** Makes it a teammate, which asks first; gives its ID. */
  hire: (made: NewTeammate) => Promise<string>;
  /** Makes the person one of their own from the directory; gives its ID. */
  add: (listing: string) => Promise<string>;
}
