/**
 * What the company brain is built from: everything steps 1 and 2 of the
 * onboarding collected, as records. The prototype read these from its mock
 * workspace; here they are what core assembles (`brain.read`, core's
 * brain-rpc.ts) and the web app's brain is built from. Only the fields the
 * brain reads are here, as the prototype named them.
 */

import { z } from "zod";

import type {
  BrainRecordInput,
  BrainRecordsAdded,
  WorkflowVersionRecord,
} from "./brain-records.ts";
import { defineErrorFamily } from "./errors.ts";
import { minTeamShown } from "./onboarding.ts";
import type { WorkKnowledge } from "./work-knowledge.ts";

/** The standard business processes a workflow belongs to. */
export type ProcessId = "o2c" | "i2r" | "p2p" | "r2c" | "r2r" | "h2r";

export type WorkflowStatus = "drawn" | "designed" | "testing" | "running";

/**
 * One value of something that changes over time, with where and when it
 * came in. A new value is added, never written over the old one: the newest
 * counts, the older ones are its history.
 */
export interface Dated {
  sourceId: string;
  /** ISO date it came in. */
  date: string;
  /**
   * For a member, in a week where a conversation an admin added gave a
   * value of this history: that week's Monday, which every value of the
   * week is ordered by, in the order they came in (`inHistoryOrder`), as
   * that conversation's own `date` says only its week.
   */
  week?: string;
}

/** What a value is ordered by in its history: its week where it has one, else its day. */
export const historyKey = (value: Pick<Dated, "date" | "week">): string =>
  value.week ?? value.date;

/**
 * `history` oldest first, by `historyKey`; of one key, as it stands (a
 * stable sort): what is newest, and what came before it.
 */
export const inHistoryOrder = <T extends Pick<Dated, "date" | "week">>(
  history: readonly T[]
): T[] =>
  history.toSorted((a, b) => historyKey(a).localeCompare(historyKey(b)));

export interface Company {
  name: string;
  sector: string;
  people: number;
}

/** One answer the board gave on the Vision page, from one source. */
export interface Answer extends Dated {
  text: string;
}

/** Step 1: the Vision page, in leadership's own words. */
export interface Vision {
  ambition: string;
  whyNow: string;
  /** The teams to interview in step 2. */
  inviteTeamIds: string[];
  /** The monthly budget for AI, oldest first; empty while nobody answered. */
  budget: Answer[];
  /** Who approves a new tool, oldest first; empty while nobody answered. */
  toolApproval: Answer[];
  sourceId: string;
  version: number;
  confirmedBy?: string;
  confirmedAt?: string;
}

/** One wording of a goal, from one source. */
export interface GoalVersion extends Dated {
  title: string;
  howWeNotice: string;
}

/** A board goal from the vision. Adjusting it adds a version; the newest counts. */
export interface Goal {
  id: string;
  /** Oldest first; the first is where it was set. Never empty. */
  versions: GoalVersion[];
  /**
   * The IDs of the company's independent workflows that serve it, in the
   * order they were linked: only those the reader has a role in, while
   * they aren't deleted.
   */
  workflows: string[];
}

/** A role in a team, from the directory: how many people hold it, never who. */
export interface Role {
  name: string;
  people: number | null;
}

/** The one person per team interviewed in step 2, kept as a role. */
export interface Stakeholder extends Dated {
  role: string;
  /** When they were invited into Grasp; empty until they are. */
  invitedAt?: string;
}

/** What one directory import or client list said about a team's size and roles. */
export interface TeamCount extends Dated {
  people: number | null;
  /** Empty when the source lists no roles. */
  roles?: Role[];
}

export interface Team {
  id: string;
  name: string;
  /** What it does, as the company's admin described it on the roster; none when they didn't. */
  does?: string;
  /** Where the team was first found. */
  sourceId: string;
  /** Size and roles per import, oldest first; the newest counts. */
  counts: TeamCount[];
  /** Who is interviewed for this team, oldest first; the newest counts. */
  stakeholders: Stakeholder[];
}

/**
 * One of the company's groups of teams, as Grasp arranged it: a region of
 * the brain.
 */
export interface TeamGroup {
  id: string;
  /** The company's own name for it. */
  name: string;
  /** Its teams, by the brain's team ids, in the company's order. */
  teamIds: string[];
}

/**
 * How many interviews the brain learned from in a week, never who gave them
 * or on which day: each week holds at least five; a quieter week is left
 * out.
 */
export interface InterviewWeek {
  /** The Monday of the week, as an ISO date. */
  week: string;
  interviews: number;
}

/** Whether a tool is an AI tool or has AI built in. */
export type AiKind = "tool" | "builtIn" | "none";

export interface Tool {
  id: string;
  name: string;
  teamIds: string[];
  sourceId: string;
  /** Where its source reads only weeks: the day it was named (`heardOn`). */
  date?: string;
  /** As the team said it. Empty is unknown. */
  ai?: AiKind;
}

/** A source's id, as the brain takes one. */
export const sourceIdSchema = z.string().min(1).max(200);

/** One turn, answer or passage in a transcript. */
export interface TranscriptTurn {
  /** Where it is, in the transcript's unit: "12:26", or the answer or passage number. */
  at: string;
  /** Who spoke or answered, as a role, or the section a passage is in. */
  speaker: string;
  text: string;
}

/** A stretch of a transcript about one topic, from where it starts until the next one. */
export interface TranscriptChapter {
  title: string;
  /** Where it starts, in the transcript's unit. */
  at: string;
}

/** A source's own words in order, and the topics it moved through. */
export interface Transcript {
  /** What `at` counts: a minute ("12:26") or a passage ("3"). A minute when left out. */
  unit?: "minute" | "passage";
  turns: TranscriptTurn[];
  chapters: TranscriptChapter[];
}

/** One interview, chat, document or import: where a fact came from. */
export interface Source {
  id: string;
  kind: "interview" | "chat" | "document" | "import" | "runLog";
  title: string;
  /** ISO date. */
  date: string;
  /** Who gave it, as a role. */
  who?: string;
  /** How it was collected: "Live, 45 minutes", "Chat link", "OAuth". */
  how?: string;
  /** The onboarding step that collected it. */
  step?: 1 | 2 | 3 | 4 | 5 | 6;
  /** For an import from a connection: what it read. */
  connection?: "directory" | "signIn" | "pulse";
  /** For an interview: a team's stakeholder, or any other employee. */
  interviewee?: "stakeholder" | "employee";
  /**
   * The teams this source speaks for. The first is its speaker's own
   * (`speakerOf`), the one team an interview makes interviewed.
   */
  teamIds?: string[];
  /**
   * The team its speaker spoke for first is no team the brain reads any
   * more (a replaced kickoff's): `teamIds` keeps the others it speaks
   * for, none of them its speaker's, so who spoke is no team's. Only as
   * read, never stored.
   */
  speakerTeamMissing?: true;
  /** An interview written up as an article, paragraph by paragraph. */
  article?: string[];
  /** How many turns its transcript has, when it has one. */
  transcriptTurns?: number;
  /**
   * The whole conversation, word for word; its statements are highlights
   * in it. Never sent by `brain.read`.
   */
  transcript?: Transcript;
  /**
   * An admin may take it out of the brain (`brain.forget`): one of the
   * brain's own records. The onboarding's sources and Knowledge's
   * documents leave the brain their own way.
   */
  forgettable?: true;
  /**
   * When (ISO date) it was taken out of the brain: it keeps only its id,
   * kind and day, so what still names it can say its source was removed.
   */
  removedAt?: string;
}

/**
 * The ISO day a statement, tool or gap came in: its own `date` where it
 * has one (a member's pool of conversations reads it as the Monday of the
 * week its own conversation came in, not the pool's first), else its
 * source's.
 */
export const heardOn = (
  record: { date?: string },
  source: Pick<Source, "date"> | undefined
): string => record.date ?? source?.date ?? "";

/**
 * The id of the team `source`'s speaker spoke for: its first, none where
 * their team is missing (`speakerTeamMissing`). Never another team it
 * speaks for, which it mentions.
 */
export const speakerTeamIdOf = (
  source: Pick<Source, "teamIds" | "speakerTeamMissing"> | undefined
): string | undefined =>
  source?.speakerTeamMissing === true ? undefined : source?.teamIds?.[0];

/**
 * Whether `source` is the board's interview: of step 1, naming no
 * interviewee, as the kickoff is. Only step 1 says so: an interview of
 * another step, or of none, that names no interviewee is a team's,
 * never guessed the board's from its title or who. A `Source` has no way
 * to say a later interview is the board's, so a board's check-in in
 * step 5 reads as a team's until it does.
 */
export const isBoardInterview = (
  source: Pick<Source, "kind" | "step" | "interviewee">
): boolean =>
  source.kind === "interview" &&
  source.step === 1 &&
  source.interviewee === undefined;

/**
 * Who gave `source`, as the company may read it: the team it speaks for
 * (its first), and their role only where five or more of that team hold
 * it by the team's newest count, so it never points at one person. None
 * where `teams` has no such team, or their team is missing
 * (`speakerTeamMissing`): a speaker is only ever placed in their own
 * source's team, never in another it speaks for or something they said
 * names.
 */
export const speakerOf = (
  teams: readonly Team[],
  source: Pick<Source, "teamIds" | "who" | "speakerTeamMissing"> | undefined
): { team: Team; role: string | null } | undefined => {
  const speaker = speakerTeamIdOf(source);
  const team = teams.find(({ id }) => id === speaker);
  if (team === undefined) {
    return undefined;
  }
  // The newest; of one day (or week), the one added last.
  const newest = inHistoryOrder(team.counts).at(-1);
  const who = source?.who;
  const counts = newest?.roles?.filter(({ name }) => name === who) ?? [];
  const holders = counts[0]?.people ?? 0;
  // A contradictory headcount cannot establish who may be named.
  const safe =
    holders >= minTeamShown &&
    holders <= (newest?.people ?? holders) &&
    counts.every(({ people }) => people === holders);
  return { team, role: safe && who !== undefined && who !== "" ? who : null };
};

/** What a statement is about. */
export type StatementKind =
  | "goal"
  | "blocker"
  | "timeSink"
  | "handover"
  | "tool"
  | "rule"
  | "wish";

/** One claim from one source, in the words it was said. */
export interface Statement {
  id: string;
  kind: StatementKind;
  text: string;
  sourceId: string;
  /** Where its source reads only weeks: the day it was said (`heardOn`). */
  date?: string;
  teamIds: string[];
  toolIds: string[];
  /** The candidate process it is about, if any. */
  candidateId?: string;
  /**
   * The earlier statement this one follows up: the same blocker or time
   * sink, said again later, perhaps with a different pain, or resolved.
   * The earlier statement is never edited.
   */
  followsUp?: string;
  /** How much it hurts, as the team said it: only for blockers, time sinks and handovers. */
  pain?: "low" | "medium" | "high";
}

/** A process that might be worth turning into a workflow. */
export interface Candidate {
  id: string;
  name: string;
  /** The drawn workflow, once step 3 has drawn it. */
  workflowId?: string;
}

/** Something not known yet, with who can answer it. */
export interface Gap {
  id: string;
  question: string;
  /** Role that can answer it. */
  owner: string;
  /** Where it was noticed. */
  sourceId: string;
  /** Where its source reads only weeks: the day it was noticed (`heardOn`). */
  date?: string;
  /** Brain note ids, statement ids or workflow ids this gap is about. */
  about: string[];
  /** ISO date the owner was last asked. Empty while nobody was asked. */
  askedAt?: string;
  closedAt?: string;
  /** The answer in the words of who gave it, and who that was. */
  answer?: string;
  answeredBy?: string;
}

/** One step of a drawn workflow, as far as the brain reads it. */
export interface Step {
  /** What is done, as an instruction. */
  text?: string;
  /** The role that does it, never a name. */
  who?: string;
  /** The tools it uses, comma-separated as the client names them. */
  tool?: string;
  /** How long one takes, as estimated. */
  minutes?: WorkflowDrawing["steps"][number]["minutes"];
  /** Not every item goes the same way after this step: the paths, each with its own steps. */
  split?: { paths: { steps: Step[] }[] };
}

/** A version of a workflow: its steps and who confirmed it. */
export interface Version {
  steps: Step[];
  confirmedBy?: string;
  confirmedAt?: string;
}

/** A workflow on the Workflows page, as far as the brain reads it. */
export interface Workflow {
  id: string;
  name: string;
  /** The main team. */
  teamId?: string;
  /** The board goal it serves. */
  goalId?: string;
  processId?: ProcessId;
  status: WorkflowStatus;
  baseline: Version;
  target?: Version;
  /** Measured periods, the first from when it went live. */
  results?: { period: { from: string } }[];
  /** Its name in the language its people speak. */
  local?: string;
  /** Each time it was drawn from the interviews, oldest first: the newest is its baseline. */
  drawings?: WorkflowDrawing[];
}

/** One drawing of a workflow from the onboarding's interviews: never who told what. */
export type WorkflowDrawing = Omit<
  WorkflowVersionRecord,
  "type" | "workflowId"
> & {
  /**
   * The ISO week (`2026-W42`) of the newest approval of the lines checked
   * to back what it keeps, as its people had approved them when it was
   * drawn: what says how old it is, never `date`, which is when it was
   * drawn. None where that is not known. Never a day, never whose.
   */
  heard?: string;
};

/** A connector Grasp has, or could have, for a system. */
export interface Connection {
  name: string;
  /** A file name in /logos, or none. */
  logo?: string;
  status: "connected" | "available";
  /** Tool names in workflow steps that this connection covers. */
  matches: string[];
  /**
   * Whether the Brain keeps what an agent reads for this person through it
   * (GRA-1730): a native provider with a tool that answers one item
   * (core's `nativeItemReads`, the table capture keeps by), connected by
   * the person themselves. Absent for every other.
   */
  keepsReads?: true;
  /**
   * Connected, but it can't tell Grasp what changed in it (GRA-1763):
   * only what is done there through Grasp is seen. Absent for one that
   * can (core's brain-rpc.ts), and for one not connected.
   */
  activityGap?: true;
}

/** Everything the brain is built from. */
export interface Workspace {
  company: Company;
  vision: Vision;
  goals: Goal[];
  teams: Team[];
  /**
   * The company's groups of teams, in its order: the brain's regions. A
   * team in none waits for Grasp to arrange it, after the staff list is
   * saved.
   */
  teamGroups: TeamGroup[];
  /**
   * Which set of `teamGroups` this is, to save them again
   * (`saveTeamGroups`): null before any was kept.
   */
  teamGroupsRevision: string | null;
  /** The interviews the brain learned from, week by week, oldest first. */
  interviewWeeks: InterviewWeek[];
  tools: Tool[];
  sources: Source[];
  statements: Statement[];
  candidates: Candidate[];
  gaps: Gap[];
  workflows: Workflow[];
  connections: Connection[];
}

/** Most statements one call takes out of the brain. */
export const brainForgetMaxStatements = 50;

/**
 * What is taken out of the brain: a whole source, with everything said
 * in it, or some things that were said.
 */
export const brainForgetTargetSchema = z.union([
  z.strictObject({ source: sourceIdSchema }),
  z.strictObject({
    statements: z.array(sourceIdSchema).min(1).max(brainForgetMaxStatements),
  }),
]);
export type BrainForgetTarget = z.infer<typeof brainForgetTargetSchema>;

/**
 * What taking a source or statements out of the brain takes with it, as
 * it stands now (`brain.forgetPreview`): what `brain.forget` would take,
 * by id. The notes resting only on it are what the brain, built without
 * those statements, no longer has.
 */
export interface BrainForgetPreview {
  /** The source that goes, if one does; null for statements alone, or one gone already. */
  source: string | null;
  /** The statements that go. */
  statements: string[];
}

/**
 * What a picture of a chat's thinking is drawn from (`brain.thinking`):
 * the brain's teams, what each said with whoever gave its source
 * (`speakerOf`): their team (`""` where none of `teams` is theirs, never
 * a team the statement names) and their role where it may be named; and
 * its workflows with their hours a week, `null` where they aren't known.
 */
export interface ThinkingGround {
  teams: Pick<Team, "id" | "name">[];
  statements: (Pick<Statement, "id" | "text" | "kind" | "sourceId"> & {
    teamId: string;
    who?: string;
  })[];
  workflows: (Pick<Workflow, "id" | "name"> & { hours: number | null })[];
}

/**
 * The brain's tools as `brain.read` gives them, and the brain's teams by
 * name (`brain.tools`): what Integrations' Recommended reads, without the
 * rest of the workspace or its connections.
 */
export interface BrainTools {
  tools: Tool[];
  teams: Pick<Team, "id" | "name">[];
}

/**
 * The brain's workspace, assembled by core from what it holds: the
 * onboarding, the brain's records and the connections. Each part as the
 * person may read it; what core has no source for yet comes back empty.
 */
export interface BrainApi {
  read: () => Promise<Workspace>;
  /**
   * What a picture of a chat's thinking is drawn from, as `read` gives
   * it, and nothing else: no Knowledge, so nothing to audit.
   */
  thinking: () => Promise<ThinkingGround>;
  /**
   * The brain's tools and its teams' names, as `read` gives them, and
   * nothing else: no connections, so connect isn't asked.
   */
  tools: () => Promise<BrainTools>;
  /**
   * Adds records to the brain (brain-records.ts), all or none: for
   * admins. A record core holds already, exactly so, is left as it is.
   */
  addRecords: (records: BrainRecordInput[]) => Promise<BrainRecordsAdded>;
  /**
   * Asks an open gap of its owner, again if it was asked before: for the
   * company's admins. `askedAt` is the newest ask.
   */
  askAboutGap: (gapId: string) => Promise<Gap>;
  /**
   * Answers an open gap in the person's own words, and closes it, the
   * brain showing their name as it is now: for every member, not Grasp's
   * staff.
   */
  answerGap: (gapId: string, answer: string) => Promise<Gap>;
  /**
   * The open gaps the person may answer from their inbox: every one the
   * brain still has for the company's admins, asked of someone or
   * not; for anyone else only those asked of them. In the order the
   * brain added them.
   */
  openGaps: () => Promise<Gap[]>;
  /**
   * What taking a source or statements out of the brain takes with it,
   * nothing taken yet: for the company's admins.
   */
  forgetPreview: (target: BrainForgetTarget) => Promise<BrainForgetPreview>;
  /**
   * Takes a source, with everything said in it, or statements out of the
   * brain, for good, audited without what they said: for the company's
   * admins. Taking out again what is gone takes nothing; returns what it
   * took.
   */
  forget: (target: BrainForgetTarget) => Promise<BrainForgetPreview>;
  /** Closes an open gap without an answer: for the company's admins. */
  closeGap: (gapId: string) => Promise<Gap>;
  /**
   * Takes a gap's answer away, and who gave it, keeping the gap closed:
   * for the company's admins.
   */
  redactGapAnswer: (gapId: string) => Promise<Gap>;
  /**
   * What Grasp knows about a piece of work, in its own sentences, for
   * everyone signed in (`WorkKnowledge`): never a quote, a name or a day.
   */
  work: (id: string) => Promise<WorkKnowledge>;
  /**
   * Asks to hear more people about a piece of work in Stephen's next
   * interviews: for the company's admins.
   */
  askMorePeople: (id: string) => Promise<WorkKnowledge>;
  /**
   * Saves the company's Brain spaces (names, order, and team membership)
   * in place of the set `revision` names (`Workspace.teamGroupsRevision`):
   * for the company's admins. Refused with `brain.spaces_changed` when the
   * spaces changed since, with nothing changed.
   */
  saveTeamGroups: (
    revision: string | null,
    groups: TeamGroupInput[]
  ) => Promise<TeamGroup[]>;
}

/** The most Brain spaces an admin may keep. */
export const teamGroupsMax = 20;

/** The longest a Brain space's name may be. */
export const teamGroupNameMax = 80;

/** The most teams one Brain space may hold. */
export const teamGroupTeamsMax = 200;

/** One Brain space as an admin saves it: optional existing id, name, and its teams. */
export interface TeamGroupInput {
  id?: string;
  name: string;
  teamIds: string[];
}

/** Why a brain call was refused. */
export const brainErrors = defineErrorFamily({
  "brain.invalid": "That isn't a valid moment, page, page size or source.",
  "brain.forget_missing": "This is no longer in the Brain.",
  "brain.work_not_found": "This work is no longer in the Brain.",
  "brain.spaces_changed":
    "The spaces changed since you opened them. Reload them, then make your change again.",
  "brain.opportunity_changed":
    "The opportunity or workflow changed. Reload the page before linking.",
  "brain.outcome_changed":
    "The workflow, its runs or an assessment changed. Look at them again, then try again.",
});
