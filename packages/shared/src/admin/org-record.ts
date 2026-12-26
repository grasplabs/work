import type { AdminFailingJob } from "../admin-snapshot.ts";
import type { ReviewTotals } from "../interview-review.ts";
import type { InterviewLocale as Locale } from "../onboarding.ts";
import type { DocumentReading } from "./document-reading.ts";
import type { InterviewFact, InterviewLine } from "./interview-turn.ts";
import type { PersonState, Phase } from "./interviews.ts";
import type { Member } from "./onboarding-admin.ts";

/**
 * An organization as Grasp's admin works with it: who it is, what its admin did in their own
 * onboarding, its teams and people, every person's link and interview, and the work drawn from what
 * they said. Core and web count days with the helpers here.
 */

// ---------------------------------------------------------------------------------------------
// The organization

export interface OrgContact {
  name: string;
  /** Their job: "COO". */
  title: string;
  email: string;
}

/** Who the organization is, as Grasp added it. */
export interface OrgProfile {
  id: string;
  name: string;
  /** What it does, in a few words: "an insurance and mortgage advice firm". */
  about: string;
  /** Its website, without the protocol. */
  website: string;
  place: string;
  /** The language its people speak, unless one of them chooses another. */
  language: Locale;
  /** Who decided on Grasp there. */
  sponsor: OrgContact;
  /** Who goes through the onboarding there. */
  admin: OrgContact;
  /** When Grasp added it, as an ISO time. */
  created: string;
  /** Made to try things out: its people are played, and it says so everywhere. */
  test: boolean;
}

/** A document the company's admin shared in their onboarding: what Stephen took from it, never the file. */
export interface KeptDocument {
  name: string;
  size: number;
  reading?: DocumentReading;
  /** Why it could not be read. */
  problem?: string;
  /** Their answer to the one question Stephen had about it. */
  answer?: string;
}

/** Where the company's own admin is in their onboarding, and what they shared. */
export interface ClientRecord {
  status: "off" | "active" | "done";
  step: string;
  reached: number;
  /** Where the people came from. */
  directory: "microsoft" | "google" | "list" | null;
  /** The places their documents live, by id: Grasp sets these up with them. */
  sources: string[];
  sourcesWanted: string[];
  documents: KeptDocument[];
  pulse: "downloaded" | "mdm" | "sent" | "skipped" | null;
  pulseTo: string | null;
  /** Their HR platform, when they use one: Grasp sets it up with them. */
  hr: string | null;
  hrWanted: string | null;
  /** The message to the team as they edited it; none keeps the one Grasp wrote. */
  message: string | null;
  /** What needed them, settled. */
  settled: string[];
  doneOn: string | null;
  /** Whose links they took to send, by person: copied, or in a list. A link out since is new to them. */
  handed: string[];
}

export const NEW_CLIENT: ClientRecord = {
  status: "off",
  step: "welcome",
  reached: 0,
  directory: null,
  sources: [],
  sourcesWanted: [],
  documents: [],
  pulse: null,
  pulseTo: null,
  hr: null,
  hrWanted: null,
  message: null,
  settled: [],
  doneOn: null,
  handed: [],
};

/** A team, as the staff list and its admin have it. */
export interface RosterTeam {
  id: string;
  name: string;
  /** Its lead, by person: with several, the first. */
  lead: string | null;
  /** Who else leads it, by person, where the organization names more than one lead, as Grasp's core does. */
  coLeads?: string[];
  /** What it does, once its lead said so. */
  does: string;
  /** Not taking part: nobody in it gets a link. */
  off: boolean;
  /** The day it was asked in, as an ISO day, when that was after the interviews had started: its lead gets the same days to talk first. */
  since?: string;
}

/** Someone who works there. */
export interface RosterPerson {
  id: string;
  name: string;
  email: string;
  team: string;
  /** Their job, as the list has it. */
  title: string;
  /** Away these weeks: they get no link, and nothing waits for them. */
  away: boolean;
  /** The piece of work Stephen asks them about, by id, once their lead named it. */
  work: string | null;
}

export interface Roster {
  teams: RosterTeam[];
  people: RosterPerson[];
}

/** When the interviews run: from the start day, for so many days. */
export interface Plan {
  /** The first day, as an ISO day: the leads get their link that morning. */
  start: string;
  days: number;
  /** When the admin said they told the team, as an ISO time. */
  told: string;
  /**
   * The moment the first links go out, as an ISO time, as whoever sends them set it: a day and an
   * hour of their own clock. None is the morning of the start day.
   */
  at?: string;
  /**
   * Teams that do not go with the first links, by team: the moment theirs go out, or null while
   * nobody has planned that yet. A team not named here goes with the first.
   */
  later?: Record<string, string | null>;
}

/** The usual length of the interviews, in days. */
export const PLAN_DAYS = 14;

/** One person's link: its secret, and what happened to it. Times are ISO. */
export interface LinkRecord {
  person: string;
  secret: string;
  /** When it went out to them: none while it waits for its day, or for their lead. */
  sent: string | null;
  opened: string | null;
  reminded: string | null;
}

/** Where someone's interview is: the same as the page keeps while they talk. */
export interface InterviewProgress {
  person: PersonState;
  told: boolean;
  mode: "talk" | "type" | null;
  lines: InterviewLine[];
  facts: InterviewFact[];
  phase: Phase;
  wants: "answer" | "file" | "readback" | "end";
  startedAt: number | null;
  confirmed: number;
  adding: boolean;
  addedAt: number;
  /** How they found talking to Stephen, from 1 to 5, when they said so at the end: it is theirs to give or not. */
  rating?: number;
  /** What they wrote with their rating, about talking to Stephen, when they wrote something. */
  feedback?: string;
}

export const NOTHING_SAID: InterviewProgress = {
  person: "invited",
  told: false,
  mode: null,
  lines: [],
  facts: [],
  phase: "open",
  wants: "answer",
  startedAt: null,
  confirmed: 0,
  adding: false,
  addedAt: 0,
};

/** The lowest and the highest someone can rate their interview. */
export const RATINGS = [1, 2, 3, 4, 5] as const;

/** A lead talks about the team's work; everyone else about one piece of their own. */
export type InterviewKind = "lead" | "employee";

/** One person's interview as the Worker keeps it. */
export interface HeldInterview {
  person: string;
  kind: InterviewKind;
  progress: InterviewProgress;
  /** Goes up with every save, so a save from an older copy is refused. */
  version: number;
  /** When it last changed, as an ISO time. */
  updated: string;
  /** When they first agreed to what was read back; none before. It stays while they come back to add something. */
  completed: string | null;
  /** When they last left in the middle, and in which part. */
  stopped: { at: string; phase: Phase } | null;
  /**
   * What Stephen wrote down, as numbers alone, where what was said stays elsewhere: a client's
   * core keeps it behind its audited transcript read, and its admin snapshot carries only the
   * counts (`admin-snapshot-adapter.ts`). Every fact written down, and how many of those the person
   * took out in the read-back. With it, `progress` holds no lines or facts, and none are missing.
   */
  counted?: { facts: number; out: number };
}

/** What one person said about a piece of work, as positions in the drawn work: what the admin's record counts. */
export interface Told {
  start: boolean;
  steps: number[];
  end: boolean;
  way: { step: number; other: boolean } | null;
  waits: number[];
  differently: number[];
  decides: boolean;
  own: boolean;
  ai: boolean;
  volume: [number, number] | null;
  /** Whose count `volume` is: theirs alone, the whole team's, or not said. None when they gave no count. */
  volumeOf?: "me" | "team" | "unknown";
  takes: [number, number, number] | null;
  wrong: number | null;
  right: boolean;
  ask: boolean;
  next: boolean;
  example: string | null;
  term: boolean;
  out: string[];
  /**
   * Their own minutes for each step they gave them for, by step: quickest,
   * normal, longest, filled in from each other; and the normal one only
   * as they gave it themselves, none when they didn't (`normal`).
   */
  stepMinutes: {
    step: number;
    minutes: [number, number, number];
    normal: number | null;
  }[];
  /** Their own share out of ten of each case off the normal path they gave one for, by case. */
  caseShares: { case: number; outOfTen: number }[];
  /**
   * Their numbers as they gave them themselves, each part on its own and
   * never filled in from another (GRA-1084): what a median over five or
   * more is taken from.
   */
  gave: GivenNumbers;
}

/** One person's own numbers for a piece of work, each part only as they gave it (`Told.gave`). */
export interface GivenNumbers {
  quiet: number | null;
  busy: number | null;
  /** Whether quiet and busy are a week's or a month's. */
  per: "week" | "month" | null;
  /** How long one whole one takes them, in minutes exactly as given, never rounded: quickest, normal, longest. */
  takes: [number | null, number | null, number | null];
}

/** A step as drawn: one instruction, who does it, where, and how long people said one takes. */
export interface DrawnStep {
  text: string;
  who: string;
  tool: string;
  /** Minutes for one: the quickest, a normal one and the longest anyone said; none when nobody said. */
  minutes: [number, number, number] | null;
  /** Also described in a document the admin shared. */
  documented: boolean;
}

/**
 * A piece of work as drawn from the agreed facts of everyone who does it: the same parts the
 * admin's record shows, and who told which. Numbers are never averaged: each person's are kept.
 */
export interface DrawnWork {
  /**
   * When it was drawn, as an ISO time: as its drawing began, before what
   * it was drawn from was read. And from whose interviews.
   */
  at: string;
  from: string[];
  starts: string;
  steps: DrawnStep[];
  waits: string[];
  /** A case off the normal path: when it happens, what is done then, how many out of ten (none when nobody said), and the step it follows. */
  differently: {
    when: string;
    does: string;
    outOfTen: number | null;
    after: number;
  }[];
  decides: string;
  own: string;
  ai: string;
  right: string;
  ask: string;
  next: string;
  term: { word: string; meaning: string } | null;
  /** A step some describe another way, and why. */
  differs: {
    step: number;
    other: string;
    why: "condition" | "place" | "conflict";
    because: string;
  } | null;
  per: "week" | "month";
  unit: "minutes" | "hours";
  /** What each person told, by person. */
  told: Record<string, Told>;
  /** What nobody could say yet: the next interviews ask it. */
  open: string[];
  /**
   * Who said each one-line answer as it stands (`decides` to `next`): the
   * brain shows one only when five or more who aren't the lead did
   * (GRA-1084).
   */
  heard: Partial<Record<HeardAnswer, string[]>>;
}

/** The one-line answers of a drawing whose tellers are counted (`DrawnWork.heard`). */
export const heardAnswers = [
  "decides",
  "own",
  "ai",
  "right",
  "ask",
  "next",
] as const;
export type HeardAnswer = (typeof heardAnswers)[number];

/** A piece of recurring work a team does. */
export interface WorkRecord {
  id: string;
  team: string;
  /** Grasp's own name for it, in English. */
  name: string;
  /** Its name in the language its people speak: what they and their company read. */
  local?: string;
  /** What one of them is called, and several. */
  item: [one: string, many: string];
  /** Who does it, by person. */
  doers: string[];
  /** How much of the team's time it takes, against its other work. */
  share: number;
  /** Named by the lead in their interview, or added by Grasp. */
  from: "lead" | "grasp";
  drawn: DrawnWork | null;
  /** Agreed facts came in since it was drawn. */
  stale: boolean;
}

/** Anything that can go as JSON: what Grasp's staff keep per organization is kept as it comes. */
export type Json =
  | string
  | number
  | boolean
  | null
  | Json[]
  | { [key: string]: Json };

/** Something that happened at the organization, and who did it. */
export interface OrgEvent {
  at: string;
  /** Grasp's staff by email, the company's admin, a person by id, or Grasp itself. */
  by: string;
  what: string;
  /** What it was about, by id or in a few words. */
  about?: string;
}

/** What the Worker counts AI use under: the company's own onboarding and what it shared, the interviews, the work drawn from them, and the company's opinions put together from them. */
export const METER_PURPOSES = [
  "reading",
  "interviews",
  "drawing",
  "opinions",
] as const;
export type MeterPurpose = (typeof METER_PURPOSES)[number];

/**
 * What the calls to one model took: how many there were, the tokens it read new and the tokens it
 * read from what it had kept of an earlier call, the tokens it wrote, and for a voice the seconds
 * it spoke.
 */
export interface Metered {
  calls: number;
  tokensIn: number;
  kept: number;
  tokensOut: number;
  seconds: number;
}

/** One day's AI use at an organization, as the Worker counted it: by what it was for, then by model. */
export interface MeterDay {
  day: string;
  use: Partial<Record<MeterPurpose, Record<string, Metered>>>;
}

// ---------------------------------------------------------------------------------------------
// What each may see

/** One person's link as Grasp's staff sees it: the code to send, and where they stand. */
export interface StaffLink extends LinkRecord {
  code: string;
  state: PersonState | "waiting";
}

/** Everything about one organization, for Grasp's staff. */
export interface StaffSnapshot {
  profile: OrgProfile;
  clientCode: string;
  client: ClientRecord;
  roster: Roster | null;
  plan: Plan | null;
  /** What Grasp's staff did by hand, as the admin keeps it per organization. */
  grasp: Record<string, Json>;
  links: StaffLink[];
  interviews: HeldInterview[];
  works: WorkRecord[];
  /** Teams whose work is known from their lead. */
  mapped: string[];
  events: OrgEvent[];
  /** The AI used for this organization, day by day, as the Worker counted it. */
  usage: MeterDay[];
  now: string;
  /** Who is in the company's platform, where that is known: a client's core names its members; the prototype's Worker had none. */
  members?: Member[];
  /** How much Grasp knows, in percent, where the organization counts it itself, as a client's core does for its gate. */
  known?: number;
  /** Grasp's staff paused the interviews, where the organization holds that itself, as a client's core does. */
  paused?: boolean;
  /**
   * What a client's core says its interview reviews come to (`AdminSnapshot.reviews`): totals
   * only, never one interview's; none while too few are reviewed, or where core doesn't say.
   */
  reviews?: ReviewTotals | null;
  /** Its background jobs that don't do their work, as a client's core says them (`AdminSnapshot.failingJobs`). */
  failingJobs?: AdminFailingJob[];
}

// ---------------------------------------------------------------------------------------------
// What follows from it

/** The day an ISO time falls on, as an ISO day. */
export const dayOf = (time: string): string => time.slice(0, 10);

/** Whole days from one ISO day to another. */
export const daysBetween = (from: string, to: string): number =>
  Math.round(
    (Date.parse(`${to.slice(0, 10)}T12:00:00Z`) -
      Date.parse(`${from.slice(0, 10)}T12:00:00Z`)) /
      86_400_000
  );

/** The ISO day `count` days after `day`. */
export const addDays = (day: string, count: number): string => {
  const date = new Date(`${day.slice(0, 10)}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
};

/** The ISO day `count` working days after `day`, or before it for a count below zero: weekends do not count. */
export const addWorkingDays = (day: string, count: number): string => {
  let at = day.slice(0, 10);
  let left = Math.abs(count);
  while (left > 0) {
    at = addDays(at, Math.sign(count));
    const weekday = new Date(`${at}T12:00:00Z`).getUTCDay();
    if (weekday !== 0 && weekday !== 6) {
      left -= 1;
    }
  }
  return at;
};
