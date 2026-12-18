// What `/agents-look` needs to know of teammates and may ask of them: the
// one boundary between the page and whoever answers it. Its calls are
// core's own (`session.teammates`), by core's names, so the adapter to core
// (live-port.ts) and the preview (preview-port.ts) answer the same page.
// What core has no call for yet is apart at the end, and the page offers it
// only where `Can` says so. Whatever settles a draft names the generation,
// the revision and the hash it was decided on, so an answer to something
// that changed meanwhile is refused, never applied.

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
  /** Undefined where the company keeps none. */
  team?: Team | undefined;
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
  /** None where nobody says which line each was written by. */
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

/** How far a teammate may go by itself: core's `TeammateTrustMode`. */
export type TrustMode = "asks_first" | "does_it_then_tells_you";

/** What it may send outside the company by itself: core's `ExternalDisclosurePolicy`. */
export const disclosurePolicies = [
  "confirm_each",
  "known_thread_allowed",
  "never_external",
] as const;
export type DisclosurePolicy = (typeof disclosurePolicies)[number];

/** Where a draft stands: core's states, a dismissed one as `aside`. */
export type ProposalStatus =
  | "pending"
  | "approved"
  | "sending"
  | "sent"
  | "aside"
  | "failed"
  | "invalidated"
  /** It may have arrived or not: a person says which, and it is never sent again blindly. */
  | "unknown_outcome";

/** Something a teammate wrote, with where it stands. */
export interface Proposal {
  id: string;
  revision: number;
  /** The teammate's generation it was written in. */
  generation: number;
  /** The exact text and evidence a yes is given to. */
  hash: string;
  status: ProposalStatus;
  to: { name: string; address: string };
  subject: string;
  /** What it answers; none for one it starts. */
  mail?: Mail | undefined;
  reply: Reply;
  /** What went out, where a person changed it. */
  approvedText?: string | undefined;
  /** Who said yes: the person, or its own trust. */
  by?: "you" | "itself" | undefined;
  /** Why it asks although it may send by itself. */
  heldBecause?: string | undefined;
  /** Why it didn't go out. */
  failure?: string | undefined;
  /** The last decision can still be taken back. */
  canUndo: boolean;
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

/** How a teammate works, a line at a time. */
export interface Playbook {
  name: string;
  version: number;
  rules: readonly Rule[];
  /** The newest first; none where only the current one is kept. */
  history: readonly PlaybookVersion[];
}

/** One thing a teammate checked while it worked. */
export interface Step {
  id: string;
  at: string;
  kind: "mail" | "brain" | "calendar" | "playbook";
  says: string;
}

/** A file a teammate made or was given. */
export interface SharedFile {
  name: string;
  /** "12 pages · 1.2 MB". */
  about: string;
}

/** One entry of a person's thread with a teammate. */
export type Entry = { id: string; at: string } & (
  | {
      kind: "said";
      from: "you" | "teammate";
      text: string;
      cites?: readonly Cite[];
      file?: SharedFile;
    }
  /** An email that came in, or was given to it as a test. */
  | { kind: "mail"; mail: Mail; rehearsal: boolean }
  /** What it checked, one after another. */
  | { kind: "checks"; steps: readonly Step[]; done: boolean }
  | { kind: "proposal"; proposal: Proposal }
  /** Its playbook, changed by the person. */
  | { kind: "lesson"; version: number; changes: readonly RuleChange[] }
  /** Work passed between two teammates. */
  | { kind: "handoff"; way: "to" | "from"; teammate: string; what: string }
);

/** A workflow it runs at set times or after something happens. */
export interface Routine {
  id: string;
  name: string;
  /** "Every day at 8:00 AM". */
  when: string;
  on: boolean;
}

/** Something a teammate was given to read or to write with. */
export interface Grant {
  id: string;
  kind: "brain" | "calendar" | "mail" | "connector";
  name: string;
  /** What it may do with it, and what not. */
  reach: string;
}

/** How far it may go by itself, and how near it is to going further. */
export interface Trust {
  mode: TrustMode;
  policy: DisclosurePolicy;
  /** Drafts approved unchanged since it last had to ask again. */
  cleanApprovals: number;
  requiredApprovals: number;
  /** It has earned sending by itself, and a person may let it. */
  eligible: boolean;
  /** What stands between it and that, in words. */
  blocked?: string | undefined;
}

/** What the person looking may do with a teammate. */
export interface Access {
  /** Its thread, its drafts, its playbook and what it was given. */
  canInspectThread: boolean;
  /** Say yes or no to what it wrote, and tell it what to do. */
  canAct: boolean;
  /** Its trust, its routines and whether it runs. */
  canManage: boolean;
}

/** What only the people it lets in see of a teammate. */
export interface Desk {
  /** Goes up whenever what it may do changes. */
  generation: number;
  /** None for one that always works as the platform's own assistant does. */
  trust?: Trust | undefined;
  playbook?: Playbook | undefined;
  routines: readonly Routine[];
  grants: readonly Grant[];
  /** The oldest first. */
  thread: readonly Entry[];
}

export interface Teammate {
  id: string;
  name: string;
  /** The company's Chief of Staff, who has the Orb for a face. */
  chief: boolean;
  look: Look;
  /** What it owns, in a few words: "Every customer email". */
  role: string;
  /** Who it works for and who answers for it: a person's ID. */
  owner: string;
  /** Its name in an email address. */
  handle: string;
  address: string;
  mood: Mood;
  /** What it says of itself now, in one line. */
  line: string;
  /** Drafts that wait for a yes; 0 where the person may not see them. */
  waiting: number;
  trustMode: TrustMode;
  access: Access;
  /** None for a person it doesn't let in, or until it is read. */
  desk?: Desk | undefined;
  /** Why its desk couldn't be read. */
  deskFailed?: string | undefined;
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
  team?: Team | undefined;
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
  role: string;
  handle: string;
  /** How it should work, in the person's words; empty for how a teammate starts. */
  instructions: string;
  /** Who it will work for: a person's ID. */
  owner: string;
}

/** A draft that waits for the person, wherever it was written. */
export interface Waiting {
  teammate: string;
  proposal: string;
  to: string;
  subject: string;
  status: "pending" | "failed" | "unknown_outcome";
}

/** What whoever answers the page can do beyond core's own calls. */
export interface Can {
  /** Keep the look a person chose; without it, a teammate's look follows from its handle. */
  look: boolean;
  /** Answer what a person writes; without it, words are kept as a line of the playbook. */
  say: boolean;
  redraft: boolean;
  /** Have an email come in as if a customer wrote it. */
  simulate: boolean;
  /** Turn a routine on and off. */
  routines: boolean;
  /** Show a new teammate beside a real answer before it starts. */
  shadow: boolean;
  /** Make a teammate for a colleague. */
  assignOthers: boolean;
}

export interface TeammatesPage {
  company: string;
  /** What stands after a new teammate's handle; undefined until one is known. */
  mailDomain: string | undefined;
  /** Who is looking: a person's ID. */
  you: string;
  people: readonly Person[];
  /** Everyone's at this company, the Chief of Staff first. */
  teammates: readonly Teammate[];
  /** What waits for the person, the oldest first. */
  waiting: readonly Waiting[];
  listings: readonly Listing[];
  ideas: readonly Idea[];
  /** Customer emails to test with. */
  samples: readonly Mail[];
  /** Something worth asking, in words a person would send. */
  starters: readonly string[];
  can: Can;
}

/** Where reading the page stands. What was read stays while it is read again. */
export type TeammatesState =
  | { status: "loading" }
  | { status: "failed"; why: string }
  | { status: "ready"; page: TeammatesPage };

/** Why something wasn't done, in words for the person who asked for it. */
export class RefusalError extends Error {
  override readonly name = "RefusalError";
}

/** The look that goes with a handle, where nobody keeps a chosen one: always the same for the same handle. */
export const lookFrom = (handle: string): Look => {
  let sum = 0;
  for (const letter of handle) {
    sum = (sum * 31 + (letter.codePointAt(0) ?? 0)) % 9973;
  }
  return {
    shape: shapes[sum % shapes.length] ?? "orb",
    hue: hues[Math.floor(sum / shapes.length) % hues.length] ?? "mint",
  };
};

/** What a handle may be: core's rule. */
export const handlePattern = /^[a-z](?:[a-z0-9-]{0,22}[a-z0-9])?$/u;

/** A handle from a name, with a number after it where another teammate has it; empty where the name gives none. */
export const handleFrom = (name: string, taken: readonly string[]): string => {
  const plain = name
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replace(/^[^a-z]+/u, "")
    .slice(0, 20)
    .replace(/-+$/u, "");
  let handle = plain;
  for (let next = 2; handle !== "" && taken.includes(handle); next += 1) {
    handle = `${plain}-${next}`;
  }
  return handle;
};

/** A draft, as it was decided on. */
export interface Decision {
  teammateId: string;
  proposalId: string;
  generation: number;
}

/** Lines of a playbook a person changes, from the version they read. */
export interface Lesson {
  version: number;
  changes: readonly RuleChange[];
}

export interface TeammatesPort {
  mode: "preview" | "live";
  /** The page as it is now: the same object until something changes. */
  state: () => TeammatesState;
  /** Calls `changed` after every change until the returned function ends it. */
  subscribe: (changed: () => void) => () => void;

  /** Reads everyone's teammates again. */
  list: () => Promise<void>;
  /** Reads one teammate's desk again. */
  get: (teammateId: string) => Promise<void>;
  /** Makes a teammate, which asks first; gives its ID. */
  create: (made: NewTeammate) => Promise<string>;
  /** Stops it at once: it asks first again, and what waits is void. */
  pause: (teammateId: string) => Promise<void>;
  resume: (teammateId: string) => Promise<void>;
  promoteTrust: (teammateId: string) => Promise<void>;
  demoteTrust: (teammateId: string) => Promise<void>;
  setDisclosurePolicy: (change: {
    teammateId: string;
    policy: DisclosurePolicy;
  }) => Promise<void>;
  updatePlaybook: (change: {
    teammateId: string;
    /** The draft that taught it. */
    proposalId?: string | undefined;
    /** Some lines changed, or the whole written anew from the version read. */
    to: Lesson | { version: number; text: string };
  }) => Promise<void>;

  /** Sends a draft as `text`; its lesson is kept in the same act, or neither is. */
  approveProposal: (
    verdict: Decision & {
      revision: number;
      hash: string;
      text: string;
      lesson?: Lesson | undefined;
    }
  ) => Promise<void>;
  dismissProposal: (decision: Decision) => Promise<void>;
  /** Takes back a dismissal, or a yes before it goes out. */
  undoProposal: (decision: Decision) => Promise<void>;
  /** Has one that surely didn't go out wait for a yes again, as a new revision. */
  retryProposal: (decision: Decision) => Promise<void>;
  /** Says whether one nobody could follow arrived. */
  reconcileUnknownOutcome: (
    decision: Decision & { outcome: "happened" | "not_happened" }
  ) => Promise<void>;
  /** Has it answer an email as a test. Nothing goes out. */
  rehearseShadow: (test: { teammateId: string; mail: Mail }) => Promise<void>;
  /** Has an email come in as if it were sent to it. */
  simulateInbound: (inbound: {
    teammateId: string;
    mail: Mail;
  }) => Promise<void>;
  /** Writes again in a few days, unless they answer before. */
  startFollowUp: (after: {
    teammateId: string;
    proposalId: string;
  }) => Promise<void>;
  /** What waits for the person, as Home asks it. */
  listPendingForHome: () => Promise<readonly Waiting[]>;

  // Core has no call for these yet: offered only where `Can` says so.

  /** Writes to a teammate; settles once it has the words, not the answer. */
  say: (message: { teammateId: string; text: string }) => Promise<void>;
  /** Writes a draft anew, by the playbook as it is now: one that waits, or one that is void. */
  redraftProposal: (decision: Decision) => Promise<void>;
  setRoutine: (change: {
    teammateId: string;
    routine: string;
    on: boolean;
  }) => Promise<void>;
  /** Has a teammate that doesn't exist yet answer a recent email; null when none fits what it owns. */
  shadow: (made: NewTeammate) => Promise<Shadow | null>;
  /** Makes the person one of their own from the directory; gives its ID. */
  addListing: (listing: string) => Promise<string>;
}
