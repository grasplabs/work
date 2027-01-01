import { z } from "zod";

import { sha256Hex } from "./encoding.ts";
import { defineErrorFamily } from "./errors.ts";
import { sha256Schema } from "./ids.ts";
import type { InterviewCard } from "./interview-cards.ts";
import type { VoiceOpen, VoiceSessionJoin } from "./interview-voice.ts";
import { canonicalJson } from "./json.ts";
import { interviewerSchema } from "./onboarding.ts";
import type { InterviewKind } from "./onboarding.ts";

// Everyone who takes part in the onboarding has an interview of their own
// (core's onboarding/interview-rpc.ts). It opens from the day it goes out
// until the interviews close, for them alone: they sign in with the
// company's sign-in, and the first account to open the interviews' page
// whose address the interview was sent to is the one it belongs to from
// then on (GRA-1790). Anyone else signed in is told they have none. The
// page reaches it over core's connection (`InterviewApi`), as every page
// reaches core.

/**
 * The parts of an interview, in order: someone's work as a whole (`week`),
 * then one piece of it up close (`anchor` to `result`), and them and AI
 * (`you`) last before the read-back. A lead's interview has no `week`.
 */
export const interviewPhases = [
  "open",
  "week",
  "anchor",
  "story",
  "steps",
  "exceptions",
  "numbers",
  "result",
  "you",
  "readback",
] as const;

/**
 * Which order the read-back's parts are read in, as a number that goes up
 * whenever that order changes.
 * A place in the read-back (`confirmed`) is a page's number, and means
 * another page under another order: one kept under another number is not
 * trusted, and the read-back starts over (core's `#forSpeaker`). Agreeing
 * to a page twice costs a moment; skipping one agrees to lines never read.
 */
export const readBackOrder = 2;

/** What a fact is about: the kinds Stephen marks in what someone says. */
export const factTags = [
  "step",
  "system",
  "handoff",
  "wait",
  "exception",
  "rule",
  "judgment",
  "workaround",
  "ai",
  "wish",
  "number",
  "done",
  "stop",
  "case",
  "term",
  "next",
  "work",
  /**
   * Who does the work someone was asked about and does not do, by the
   * name they said: whom Grasp asks about it next (GRA-1285).
   */
  "who",
  /**
   * A piece of work that comes back, in their own words, with how often
   * and about how long one takes, as they said: what their week is made of.
   */
  "task",
] as const;

/** Where someone invited stands. */
export const personStates = [
  "invited",
  "opened",
  "progress",
  "incomplete",
  "completed",
  "expired",
] as const;

/** How Stephen says a line. */
export const voiceTags = [
  "warm, relaxed",
  "sincere, steady",
  "curious, gently",
  "softly",
  "interested, a little lighter",
  "patient",
  "neutral, light",
  "upbeat, understanding",
  "upbeat, reassuring",
  "sincere, steady, reassuring",
  "amused, soft chuckle",
  "warm",
  "easy, light",
  "clear, measured pace",
  "warm, grateful",
  "warm, kind",
] as const;

/** The most lines and facts one interview keeps, and the longest of each. */
export const interviewLimits = {
  lines: 400,
  facts: 200,
  marks: 40,
  line: 4000,
  fact: 300,
  file: 200,
} as const;

const factTagSchema = z.enum(factTags);
type FactTag = (typeof factTags)[number];

/** One line said in an interview: Stephen's, or the person's. */
export const interviewLineSchema = z.strictObject({
  from: z.enum(["stephen", "person"]),
  text: z.string().max(interviewLimits.line),
  /** A person's line that was typed, not heard. */
  typed: z.literal(true).optional(),
  /** In a person's line: what Stephen marked in it. */
  marks: z
    .array(
      z.strictObject({
        quote: z.string().max(interviewLimits.fact),
        tag: factTagSchema,
      })
    )
    .max(interviewLimits.marks)
    .optional(),
  /** A file they shared with this line, by its name. */
  file: z.string().max(interviewLimits.file).optional(),
  /** How Stephen said his line. */
  tone: z.enum(voiceTags).optional(),
  /**
   * Removed by the person whose interview it is (GRA-1897): its words, its
   * marks and its file's name are gone, and it keeps only its place, so
   * the conversation's positions stay where they were.
   */
  removed: z.literal(true).optional(),
});
export type InterviewLine = z.output<typeof interviewLineSchema>;

/** A line as an interview keeps it: one removed holds nothing but who said it. */
const keptLineSchema = interviewLineSchema.refine(
  (line) =>
    line.removed !== true ||
    (line.text === "" &&
      line.marks === undefined &&
      line.file === undefined &&
      line.typed === undefined &&
      line.tone === undefined),
  "A removed line holds nothing"
);

/** `line` removed: who said it, and nothing of what (`removed`). */
export const removedLine = (line: InterviewLine): InterviewLine => ({
  from: line.from,
  text: "",
  removed: true,
});

/** One thing Stephen understood, as he reads it back. */
export const interviewFactSchema = z.strictObject({
  id: z.string().regex(/^[a-z]\d{1,4}$/u),
  tag: factTagSchema,
  /** As he reads it back, in their language. */
  text: z.string().trim().min(1).max(interviewLimits.fact),
  /** The same as the record keeps it, in English. */
  record: z.string().max(interviewLimits.fact),
  /** Taken out by the person in the read-back. */
  out: z.literal(true).optional(),
  /** Said in the read-back where it was missing: the part it goes in. */
  pin: z
    .int()
    .min(0)
    .max(interviewLimits.facts - 1)
    .optional(),
  /** Read back and agreed to before. */
  agreed: z.literal(true).optional(),
  /**
   * Where the person chose this line goes (GRA-1987): `team`, shared in
   * their company as how their team works; missing, only counted
   * anonymously. Missing
   * is the strict side, so an interview saved before there was a choice
   * reaches no team result. Approving binds it (`factRevision`).
   */
  share: z.literal("team").optional(),
});
export type InterviewFact = z.output<typeof interviewFactSchema>;

/**
 * The tags whose lines start out shared as how the team works: what
 * describes how the work runs. Every tag not listed, a tag added later
 * included, starts out only counted anonymously: what someone wishes,
 * what they use AI for and think of it, and their own list or unofficial
 * tool, any of which can get someone in trouble. Only where a line
 * starts: the person moves any line before approving.
 */
const teamByDefault: ReadonlySet<FactTag> = new Set([
  "step",
  "system",
  "handoff",
  "wait",
  "exception",
  "rule",
  "judgment",
  "number",
  "done",
  "stop",
  "case",
  "term",
  "next",
  "work",
  "task",
]);

/**
 * Whether a line of `tag`, in an interview of `kind`, is only used to know
 * whom to ask, and is never shared: who does the work names a colleague,
 * and the work someone says they do instead of what they were asked about
 * decides which colleague is asked (core's onboarding/store.ts
 * `#queueReferral`). A lead's work is their team's: what their map is drawn
 * from.
 */
export const onlyForAsking = (tag: FactTag, kind: InterviewKind): boolean =>
  tag === "who" || (tag === "work" && kind === "own");

/** Where a line of `tag`, in an interview of `kind`, starts out as Stephen writes it down. */
export const shareByDefault = (
  tag: FactTag,
  kind: InterviewKind
): InterviewFact["share"] =>
  teamByDefault.has(tag) && !onlyForAsking(tag, kind) ? "team" : undefined;

/**
 * Whether `fact`, in an interview of `kind`, is shared as how the team
 * works: chosen so, and not a line only used to know whom to ask. The one
 * rule for what of an interview reaches a team's results (core's
 * onboarding/store.ts `drawInput`).
 */
export const sharedWithTeam = (
  { tag, share }: Pick<InterviewFact, "tag" | "share">,
  kind: InterviewKind
): boolean => share === "team" && !onlyForAsking(tag, kind);

/**
 * A fact as an interview keeps it: one erased (`erasedFact`) keeps its id
 * and place, so no id is ever given to another, and holds no words.
 */
const keptFactSchema = interviewFactSchema
  .extend({ text: z.string().trim().max(interviewLimits.fact) })
  .refine(
    (fact) =>
      fact.text === ""
        ? fact.out === true &&
          fact.record === "" &&
          fact.pin === undefined &&
          fact.share === undefined
        : true,
    "An erased fact holds nothing"
  );

/**
 * `fact`, taken out and then erased for good (GRA-1897): its id, its kind
 * and that it is out, nothing of what it said.
 */
export const erasedFact = (fact: InterviewFact): InterviewFact => ({
  id: fact.id,
  tag: fact.tag,
  text: "",
  record: "",
  out: true,
});

/** What a fact's id holds: `f` and its number. */
const factNumber = /^f(?<number>\d+)$/u;

/**
 * The id the next fact written down in `facts` gets: one past the
 * highest, so no id is given twice, whatever was erased or left out.
 */
export const nextFactId = (facts: readonly InterviewFact[]): string => {
  const highest = Math.max(
    0,
    ...facts.map(({ id }) => Number(factNumber.exec(id)?.groups?.number ?? 0))
  );
  return `f${highest + 1}`;
};

/** Whether `fact` was erased (`erasedFact`): it is read out and counted nowhere. */
export const isErased = (fact: InterviewFact): boolean =>
  fact.out === true && fact.text === "";

/** How long what they write with their rating may be, in characters. */
export const interviewFeedbackLimit = 2000;

/**
 * Where someone's interview is, as their page keeps it and sends it to be
 * kept. Checked item by item: a save with anything else in it, or more of
 * it than an interview holds, is refused whole.
 *
 * Exactly the shape the release before kept, which reads it as strictly:
 * a key added here makes every interview this release keeps unreadable to
 * that release after a rollback, and its next save replaces the row. A new
 * key is read first, in a release of its own, and written one release
 * later. What they write with their rating is not in it: it is kept beside
 * it (the `feedback` request).
 */
export const interviewProgressSchema = z.strictObject({
  person: z.enum(personStates),
  told: z.boolean(),
  mode: z.enum(["talk", "type"]).nullable(),
  lines: z.array(keptLineSchema).max(interviewLimits.lines),
  facts: z
    .array(keptFactSchema)
    .max(interviewLimits.facts)
    .refine(
      (facts) => new Set(facts.map(({ id }) => id)).size === facts.length,
      "Each fact once"
    ),
  phase: z.enum(interviewPhases),
  wants: z.enum(["answer", "file", "readback", "end"]),
  /** When they started talking, in ms since the epoch. */
  startedAt: z.number().nonnegative().nullable(),
  /**
   * Their last turn, in ms since the epoch, and the time between turns
   * that was time away and is not counted in the minutes Stephen is told
   * (the page's `ticked`). None on an interview kept before there was this
   * clock: it counts from `startedAt`, as it did.
   */
  seenAt: z.number().nonnegative().optional(),
  awayMs: z.number().nonnegative().optional(),
  confirmed: z.int().min(0).max(interviewLimits.facts),
  /**
   * The order of the read-back `confirmed` counts pages of
   * (`readBackOrder`). None on an interview kept before the order was
   * noted: its place is of an order that is gone.
   */
  readBack: z.int().min(1).optional(),
  adding: z.boolean(),
  addedAt: z.number().nonnegative(),
  /** How they found it, from 1 to 5, when they said so. */
  rating: z.int().min(1).max(5).optional(),
  interviewer: interviewerSchema.optional(),
});
export type InterviewProgress = z.output<typeof interviewProgressSchema>;

/**
 * What someone agrees to before anything they say is recorded or read by
 * a model (GRA-329): why the interview is held, who reads what comes of
 * it, and which version of the page saying so they read. The version goes
 * up whenever what the page says about it changes: whoever agreed to an
 * older one is asked again before anything more is recorded.
 */
export const participationNotice = {
  version: 3,
  /**
   * Why: how their team's work is done, for the company's Grasp; and, from
   * version 3 (GRA-2604), how well the interview did its job, rated by an
   * automated check in fixed categories (core's
   * onboarding/interview-review.ts).
   */
  purpose: "onboarding.interview_and_its_quality_check",
  /**
   * Who reads it (GRA-1987): everyone in the company, the lines they chose
   * to share, as how their team works (a team's claims and drawings are
   * read by every member, GRA-1748); what they think, only counted
   * anonymously across it. Never by name. And Grasp's staff, from version
   * 3: the check's ratings totalled for the company as a whole, once
   * enough interviews are rated (`minTeamShown`), never one person's,
   * never anything said.
   */
  audience:
    "company.team_work_and_anonymous_views;grasp.company_wide_interview_ratings",
} as const;

/**
 * The revision of a fact as it stands: what approving it binds to. Any
 * change to its kind, to what was read back, to what the record keeps or
 * to where it goes (`share`) makes a new revision, which counts only once
 * it is approved too: a line moved after approval is taken back first.
 * One only counted anonymously has the revision it had before there was
 * a choice, so an approval from then still counts, anonymously.
 */
export const factRevision = async ({
  id,
  tag,
  text,
  record,
  share,
}: Pick<
  InterviewFact,
  "id" | "tag" | "text" | "record" | "share"
>): Promise<string> =>
  await sha256Hex(
    canonicalJson(
      share === undefined
        ? [id, tag, text, record]
        : [id, tag, text, record, share]
    )
  );

/** The standing facts of `progress` that `ids` name, each at its revision: what approving them names. */
export const approvalOf = async (
  { facts }: InterviewProgress,
  ids: readonly string[]
): Promise<ApprovedFact[]> =>
  await Promise.all(
    facts
      .filter(({ id, out }) => out !== true && ids.includes(id))
      .map(async (fact) => ({
        id: fact.id,
        revision: await factRevision(fact),
      }))
  );

/** One fact as read back and approved: which, at which revision. */
export const approvedFactSchema = z.strictObject({
  id: interviewFactSchema.shape.id,
  revision: sha256Schema,
});
export type ApprovedFact = z.output<typeof approvedFactSchema>;

/**
 * A save (`InterviewApi.save`): the version this copy was saved as (0
 * before it ever was), where the interview stands, and the page that sends
 * it, with how many saves it sent with this one: a later save of the page
 * that made the version kept goes on from it, though the version it made
 * never reached the page (its answer lost, or still on its way as the page
 * closed). `agreed` names the facts in it they agreed to that core hasn't
 * answered yet, which only the last save of a page that goes does: kept, it
 * approves them as they stand in it, as `InterviewApi.approve` would.
 */
export const interviewSaveSchema = z.strictObject({
  version: z.int().min(0),
  progress: interviewProgressSchema,
  page: z.strictObject({ id: z.uuid(), save: z.int().min(1) }).optional(),
  agreed: z
    .array(interviewFactSchema.shape.id)
    .max(interviewLimits.facts)
    .optional(),
});
export type InterviewSave = z.input<typeof interviewSaveSchema>;

/** The version of the notice they read and agree to (`participationNotice`). */
export const interviewNoticeSchema = z.int().min(1);

/** The facts read back that they approve, each at the revision they saw. */
export const approvedFactsSchema = z
  .array(approvedFactSchema)
  .min(1)
  .max(interviewLimits.facts)
  .refine(
    (facts) => new Set(facts.map(({ id }) => id)).size === facts.length,
    "Each fact once"
  );

/** When to remind them: a moment the page picked on their own clock (a morning is theirs, not core's). */
export const remindAtSchema = z.iso.datetime();

/**
 * What they write with their rating, once they finished: kept beside their
 * interview, never in it (`interviewProgressSchema`), so a release that
 * doesn't know it reads the interview as it did. Empty takes it away.
 */
export const interviewFeedbackSchema = z.string().max(interviewFeedbackLimit);

/** What the interviews' page opens for the account an interview belongs to. */
export interface InterviewSession {
  state: "open";
  /** Their first name, their team, and their lead's first name. */
  name: string;
  team: string;
  lead: string | null;
  kind: InterviewKind;
  /** The company's name, as its Grasp has it; missing or empty when it has none yet. */
  company?: string;
  /** The last day the link takes anything, as an ISO day. */
  closes: string;
  /** The interviews are over: what was said can be read and deleted, no more. */
  closed: boolean;
  /**
   * Grasp can email them a reminder ("Not now"): the deployment sends
   * mail and the list has their address.
   */
  reminds: boolean;
  /**
   * The 7 days (DELETE_DAYS) after they first approved what was read back
   * are over: the interview only reads, and nothing is added or deleted.
   */
  readOnly: boolean;
  /**
   * What was said, none before anything was saved. Whether they read what
   * this is (`told`) and which facts they agreed to (`agreed`) are core's,
   * from what they agreed to there, never what the page last said.
   */
  progress: InterviewProgress | null;
  /** What they wrote with their rating (`InterviewApi.giveFeedback`); null when nothing. */
  feedback: string | null;
  version: number;
  /** They withdrew: what they said is theirs to read and delete, and nothing more is taken. */
  withdrawn: boolean;
  /**
   * What the Brain kept of their interview, or of their team's claims, is
   * still being removed: a withdrawal's or a delete's erasure that hasn't
   * landed yet, which core's clock finishes.
   */
  removing: boolean;
}

/** What saving answers: the version kept, or the newer copy that was. */
export type InterviewSaved =
  | { saved: true; version: number }
  | { saved: false; version: number; progress: InterviewProgress | null };

/** What taking part answers: the notice they agreed to, and when they first did. */
export interface InterviewParticipation {
  notice: number;
  at: string;
}

/**
 * What approving answers: the receipt of exactly these revisions, the same
 * however often it is asked, and when they were first approved; or, when
 * what was read back isn't what is kept any more, the copy kept.
 */
export type InterviewApproval =
  | { approved: true; receipt: string; at: string }
  | { approved: false; version: number; progress: InterviewProgress | null };

/**
 * What withdrawing answers: when they withdrew, the first time they did,
 * and `removing` while what the Brain kept of it is still being removed
 * (the request's erasures didn't all land; core's clock finishes them).
 */
export interface InterviewWithdrawal {
  withdrawn: true;
  at: string;
  removing?: true;
}

/**
 * What asking for a reminder answers: when it goes, as core keeps it. The
 * one asked for before, while that hasn't gone yet.
 */
export interface InterviewLater {
  at: string;
}

/** What giving feedback answers: what is kept now, null when nothing. */
export interface InterviewFeedback {
  feedback: string | null;
}

/**
 * What deleting answers, and `removing` while what the Brain kept of it is
 * still being removed (the request's erasures didn't all land; core's
 * clock finishes them).
 */
export interface InterviewDeleted {
  deleted: true;
  removing?: true;
}

/**
 * The signed-in person's own interview, over core's connection
 * (`CoreApi.interview`): the one their account holds, or the first time,
 * the one sent to the address the company's sign-in verified for them.
 * Every call refuses with an `interviewErrors` code: `interview.sign_in`
 * with no session that may open one, `interview.not_found` when they have
 * none, as for anyone else.
 */
export interface InterviewApi {
  /** Their interview, opened: the first opening makes it their account's, for good. */
  open: () => Promise<InterviewSession>;
  /** Keeps where it stands, as of `save.version`; an older copy is answered with the one kept. */
  save: (save: InterviewSave) => Promise<InterviewSaved>;
  /** Deletes everything said in it. */
  delete: () => Promise<InterviewDeleted>;
  /** They read what it is for (`participationNotice`) and agree to take part. */
  participate: (notice: number) => Promise<InterviewParticipation>;
  /** They approve the facts read back, each at the revision they saw. */
  approve: (facts: ApprovedFact[]) => Promise<InterviewApproval>;
  /** They withdraw: nothing of it is used from now on. */
  withdraw: () => Promise<InterviewWithdrawal>;
  /** Not now: a reminder at `at` (ISO 8601). */
  remindLater: (at: string) => Promise<InterviewLater>;
  /** What they write with their rating; empty takes it away. */
  giveFeedback: (feedback: string) => Promise<InterviewFeedback>;
  /**
   * What came out of it as kept now, on cards for them to go through
   * (interview-cards.ts), the most told first; none when no model gave any.
   */
  cards: () => Promise<InterviewCard[]>;
  /** Opens its live conversation with Grasp's ElevenLabs agent (interview-voice.ts). */
  openVoice: (open: VoiceOpen) => Promise<VoiceSessionJoin>;
  /** The page left the conversation, which it ended at ElevenLabs itself: taken on its pass alone. */
  closeVoice: (pass: string) => Promise<void>;
}

/** Why an interview refused something. */
export const interviewErrors = defineErrorFamily({
  "interview.not_found":
    "No interview is waiting for this account. Sign in with the work account your invitation was sent to.",
  "interview.not_yet": "Your interview isn't open yet. Come back once it is.",
  "interview.paused":
    "The interviews are paused for now. Try again a little later.",
  "interview.closed": "The interviews are over. Thank you for your time.",
  "interview.sign_in": "Sign in with your work account to open your interview.",
  "interview.deleted":
    "You deleted this interview. Start again to talk with Stephen.",
  "interview.rate_limited":
    "You're going a bit fast. Wait a minute, then continue.",
  "interview.invalid": "That isn't something an interview takes.",
  "interview.not_participating":
    "Read what this interview is for and agree to take part first.",
  "interview.notice_changed":
    "What this interview is for has changed. Read it again before you go on.",
  "interview.withdrawn":
    "You withdrew from this interview. Nothing more is taken from it.",
  "interview.finished":
    "You talked with Stephen already. There is nothing to remind you of.",
  "interview.ended":
    "This interview can no longer continue: its details were deleted after 30 days. You can still read it, withdraw or delete it.",
  "interview.no_address":
    "We have no email address to remind you at. Your interview stays open: come back when it suits you.",
  "interview.no_mail":
    "Grasp sends no email here, so it can't remind you. Your interview stays open: come back when it suits you.",
  // Why the live conversation (`InterviewApi.openVoice`) didn't open.
  "interview.voice_elsewhere":
    "Your interview is already open in another window. Close it there, then try again.",
  "interview.voice_busy":
    "Too many interviews are running right now. Try again in a few minutes.",
  "interview.voice_closing":
    "Your last conversation is still closing. Try again in a minute.",
  "interview.voice_spent":
    "That is as long as the interview can run today. Come back tomorrow to go on.",
  "interview.voice_limit_reached":
    "This interview has reached its limit, so it can't go on. What you said is kept.",
  "interview.voice_not_started": "The interview could not start. Try again.",
});
export type InterviewErrorCode = Parameters<typeof interviewErrors.create>[0];
