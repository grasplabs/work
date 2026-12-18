import type { AgentPalette } from "@grasp-os/shared/agents";

// What `/agents-look` needs to know of teammates and may ask of them: the
// one boundary between the page and whoever answers it. The preview answers
// from memory (preview-port.ts); core's teammate RPCs take its place with
// the same shape. Everything that changes a teammate names the generation it
// was decided on, and everything that settles a draft its digest, so an
// answer to something that changed meanwhile is refused, never applied.

/** How much a teammate does by itself: it waits for a yes, or it does it and says so right after. */
export type Trust = "ask_first" | "notify";

/** Where a fact a reply rests on was found. */
export type CiteKind = "brain" | "calendar";

/** One thing a reply rests on. */
export interface Cite {
  id: string;
  kind: CiteKind;
  /** It, in a few words: "Enterprise SLA: first answer within 4 hours". */
  says: string;
  /** Where it is kept: "Brain · Company". */
  where: string;
  /** What Grasp learned it from. */
  from: string;
  /** The words of the reply that rest on it. */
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

/** A customer's email. */
export interface CustomerMail {
  id: string;
  from: string;
  address: string;
  subject: string;
  text: string;
  /** When it came (ISO 8601). */
  at: string;
}

/** A reply a teammate wrote, which waits for a yes. */
export interface Draft {
  id: string;
  /** The revision a yes is given to. */
  digest: string;
  teammate: string;
  mail: CustomerMail;
  /** Why it is here, in one line. */
  why: string;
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

export interface PlaybookVersion {
  number: number;
  at: string;
  by: string;
  what: string;
}

/** The skill a teammate works by, kept in the Brain. */
export interface Playbook {
  name: string;
  version: number;
  rules: readonly Rule[];
  /** The newest first. */
  history: readonly PlaybookVersion[];
}

/** A change to one line of a playbook: the line as it stands (none, for a new one) and as it will. */
export interface RuleChange {
  before: Rule | undefined;
  after: Rule;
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

/** Something a teammate did, as it can be looked up. */
export interface ReceiptEntry {
  id: string;
  at: string;
  what: string;
  /** What came of it. */
  outcome: string;
  to: string;
  /** How it went out: "Approved by Ruben", "Sent by itself". */
  how: string;
  reply: string;
  cites: readonly Cite[];
}

export interface Teammate {
  id: string;
  name: string;
  palette: AgentPalette;
  /** What it does, in one plain line. */
  job: string;
  address: string;
  /** Who answers for it. */
  sponsor: string;
  status: "active" | "paused";
  trust: Trust;
  /** Goes up whenever what it may do changes. */
  generation: number;
  /** How its drafts were met: approved as they were, or changed first. */
  record: { clean: number; edited: number };
  /** What it keeps an eye on while nothing waits: "6 open quotes". */
  watches: string;
  playbook: Playbook;
  grants: readonly Grant[];
  runs: readonly TeammateWorkflow[];
  calledBy: readonly TeammateWorkflow[];
  /** The newest first. */
  receipts: readonly ReceiptEntry[];
}

/** A job a new teammate can take over. */
export interface Job {
  id: string;
  name: string;
  /** What the person would say: "Chase late invoices". */
  ask: string;
  palette: AgentPalette;
}

/** A recent thread, answered by the person then and by the teammate now. */
export interface ShadowThread {
  mail: CustomerMail;
  /** What the person sent, and how long after. */
  sent: string;
  sentAfter: string;
  wrote: Reply;
  /** What is better about it, in one line. */
  gain: string;
}

/** A teammate at work beside the person, before it exists: nothing of it goes out. */
export interface Shadow {
  job: Job;
  threads: readonly ShadowThread[];
  /** What it would be given to read. */
  grants: readonly Grant[];
}

/** What a rehearsal shows as it goes: each thing it looked at, then the draft. */
export type RehearsalStep =
  | { kind: "read"; says: string }
  | { kind: "brain" | "calendar" | "playbook"; says: string }
  | { kind: "draft"; draft: Draft };

export interface TeammatesPage {
  teammates: readonly Teammate[];
  /** What waits for a yes, the oldest first. */
  drafts: readonly Draft[];
  jobs: readonly Job[];
  /** Customer emails to test with, by teammate. */
  samples: Readonly<Record<string, readonly CustomerMail[]>>;
}

interface Decided {
  teammate: string;
  generation: number;
}

/** What the page asks of teammates. Each refuses with an error when what it names has changed. */
export interface TeammatesPort {
  read: () => Promise<TeammatesPage>;
  setPaused: (change: Decided & { paused: boolean }) => Promise<void>;
  setTrust: (change: Decided & { trust: Trust }) => Promise<void>;
  /** Sends a draft as `text`, to `to`. */
  approve: (verdict: {
    draft: string;
    digest: string;
    text: string;
    to: readonly string[];
  }) => Promise<void>;
  /** Takes a draft off what waits; `reopen` puts it back. */
  setAside: (verdict: { draft: string; digest: string }) => Promise<void>;
  reopen: (verdict: { draft: string; digest: string }) => Promise<void>;
  /** Changes a playbook, as a new version of it, from the `version` it was read at. */
  learn: (lesson: {
    teammate: string;
    version: number;
    changes: readonly RuleChange[];
  }) => Promise<void>;
  /** Has a teammate that doesn't exist yet answer recent threads; null when no thread fits the job. */
  shadow: (ask: string) => Promise<Shadow | null>;
  /** Makes it a teammate, which asks first; gives its ID. */
  hire: (job: string) => Promise<string>;
  /** Has a teammate answer a test email. Nothing goes out. */
  rehearse: (
    test: { teammate: string; mail: CustomerMail },
    signal: AbortSignal
  ) => AsyncIterable<RehearsalStep>;
}
