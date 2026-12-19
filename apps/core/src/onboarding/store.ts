import {
  DELETE_DAYS,
  STARTING_ORG_RULES,
} from "@grasp-os/shared/admin/onboarding-admin";
import type { OrgRules } from "@grasp-os/shared/admin/onboarding-admin";
import {
  addDays,
  addWorkingDays,
  dayOf,
  daysBetween,
} from "@grasp-os/shared/admin/org-record";
import type {
  DrawnWork,
  Told,
  WorkRecord,
} from "@grasp-os/shared/admin/org-record";
import { createAuditEvent } from "@grasp-os/shared/audit";
import type { AuditActor, AuditDetailValue } from "@grasp-os/shared/audit";
import type { StatementKind } from "@grasp-os/shared/brain";
import { brainRecordSchema } from "@grasp-os/shared/brain-records";
import type { WorkflowVersionRecord } from "@grasp-os/shared/brain-records";
import { sha256Hex } from "@grasp-os/shared/encoding";
import {
  erasedFact,
  factRevision,
  interviewProgressSchema,
  isErased,
  onlyForAsking,
  participationNotice,
  readBackOrder,
  sharedWithTeam,
} from "@grasp-os/shared/interview-links";
import type {
  ApprovedFact,
  InterviewApproval,
  InterviewFact,
  InterviewFeedback,
  InterviewLine,
  InterviewParticipation,
  InterviewProgress,
  InterviewLater,
  InterviewSaved,
  InterviewSession,
  InterviewWithdrawal,
} from "@grasp-os/shared/interview-links";
import { interviewReviewSchema } from "@grasp-os/shared/interview-review";
import type { ReviewTotals } from "@grasp-os/shared/interview-review";
import type { FactTag } from "@grasp-os/shared/interview-turn";
import { canonicalJson } from "@grasp-os/shared/json";
import {
  isVisionShared,
  kickoffErrors,
  visionFields,
} from "@grasp-os/shared/kickoff";
import type {
  KickoffReading,
  KickoffView,
  VisionField,
} from "@grasp-os/shared/kickoff";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  agreementsSchema,
  leadsOfTeam,
  onboardingErrors,
  minTeamShown,
  planDays,
  planSchema,
  remindAfterWorkingDays,
} from "@grasp-os/shared/onboarding";
import type {
  Agreements,
  Difference,
  InterviewKind,
  InterviewLocale,
  FailedMail,
  LinkToSend,
  OnboardingReview,
  MailHeld,
  OnboardingView,
  Plan,
  Roster,
  SettleChoice,
} from "@grasp-os/shared/onboarding";
import type {
  Campaign,
  CampaignAsk,
  CampaignTeam,
  TeamHold,
} from "@grasp-os/shared/onboarding-campaign";
import {
  noChoices,
  setupChoicesSchema,
} from "@grasp-os/shared/onboarding-choices";
import type { SetupChoices } from "@grasp-os/shared/onboarding-choices";
import type { OnboardingContext } from "@grasp-os/shared/onboarding-context";
import type {
  DocumentReading,
  OnboardingDocument,
} from "@grasp-os/shared/onboarding-documents";
import {
  defaultFlow,
  flowAgreements,
  flowAgreementsOf,
  flowInterviews,
  flowOpening,
  flowScreens,
  setupPlaceSchema,
  startingFlowOf,
  storedFlowOf,
  withDone,
} from "@grasp-os/shared/onboarding-flow";
import type {
  OnboardingFlow,
  SetupPlace,
  SetupStepId,
} from "@grasp-os/shared/onboarding-flow";
import {
  byIdSchema,
  drawnWorkSchema,
  orgRulesSchema,
  stephenSetupSchema,
} from "@grasp-os/shared/onboarding-staff";
import type {
  StaffWorks,
  StephenSetup,
  StephenSetupView,
} from "@grasp-os/shared/onboarding-staff";
import { opportunityDeckSchema } from "@grasp-os/shared/opportunity-deck";
import type {
  AdminDeckView,
  OpportunityDeck,
} from "@grasp-os/shared/opportunity-deck";
import { interviewPagePath } from "@grasp-os/shared/page-paths";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  lte,
  ne,
  not,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle as drizzleD1 } from "drizzle-orm/d1";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { z } from "zod";

import { drainObjectOutbox } from "../audit-outbox.ts";
import { signInConfig } from "../auth/config.ts";
import { handOverProducers } from "../brain-hand-overs.ts";
import { companyNameIn } from "../company-name.ts";
import { organizations, personErasures } from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";
import { insertWhere } from "../db/insert-where.ts";
import { migrateOnWake } from "../db/migrate.ts";
import migrations from "../db/onboarding/migrations/migrations.js";
import type { Verification } from "../db/onboarding/schema.ts";
import {
  approvals,
  askedAbout,
  moreVoices,
  auditOutbox,
  brainClaims,
  brainDrawings,
  brainInterviews,
  brainOpinions,
  brainSent,
  brainTeams,
  countedPeople,
  countedWorks,
  drawFailures,
  referrals,
  drawnWorks,
  erasedAddresses,
  events,
  leftAddresses,
  interviewReviews,
  interviewStates,
  interviews,
  linesToForget,
  spokenKeys,
  documents,
  kickoff,
  links,
  mailOutbox,
  onboarding,
  opinionBackers,
  opinionCandidates,
  opinionInputs,
  opinionPeople,
  participations,
  people,
  readbacks,
  teamCoLeads,
  teamCounts,
  teams,
  checkedDifferences,
  settledWorks,
  usage,
  voiceConversations,
  voiceUse,
  works,
} from "../db/onboarding/schema.ts";
import { CoreObject, withOwnObject } from "../durable-objects.ts";
import {
  emailHashOf,
  erasedEmailsAmong,
  isErasedEmail,
  normalizedEmail,
} from "../erased-people.ts";
import {
  deliverMail,
  dropMailAbout,
  mailAbout,
  mailsByAbout,
  mailState,
  mailWaitsForLimit,
  releaseHeld,
  queueAgain,
  queueMail,
} from "../mail-outbox.ts";
import type { MailState, MailToQueue } from "../mail-outbox.ts";
import { mailDomain, mailFlowOf, mailSends, sendMail } from "../mail.ts";
import { platformAi } from "../platform-ai.ts";
import { forgetStored } from "../speech-cache.ts";
import {
  checkedOwnCounts,
  intakeIds,
  intakeOf,
  withoutNames,
} from "./brain-intake.ts";
import type {
  IntakeClaim,
  IntakeDrawing,
  OwnCount,
  TeamIntake,
} from "./brain-intake.ts";
import {
  candidateId,
  candidateInputOf,
  companyMayHaveOpinions,
  companyOpinions,
  givenUpPrefix,
  OpinionTeamError,
  opinionChecks,
  mergeInputOf,
  opinionBackersMin,
  teamCandidates,
} from "./company-opinions.ts";
import type { CandidateBrief } from "./company-opinions.ts";
import { companyTeamsText } from "./company-teams.ts";
import type { CompanyTeam } from "./company-teams.ts";
import { storedDocumentReadingSchema } from "./document-reading.ts";
import { checkedSupport } from "./drawing-support.ts";
import type { Support } from "./drawing-support.ts";
import {
  reviewedFromNotice,
  reviewInterview,
  reviewTotalsOf,
} from "./interview-review.ts";
import { companyKickoffOf, companyKickoffText } from "./kickoff-company.ts";
import type { CompanyKickoff } from "./kickoff-company.ts";
import {
  contextOf,
  kickoffBrief,
  storedAnswersSchema,
  storedReadingSchema,
} from "./kickoff.ts";
import { linkMail, reminderMail, updateMail } from "./mail-text.ts";
import type { Proposer } from "./proposals.ts";
import { referralOf, referred } from "./referral.ts";
import {
  agreementsIn,
  closesOn,
  dueLinks,
  leads,
  leadsTalked,
  mondayOf,
  progressOf,
  sendsFrom,
  takingPart,
  teamHold,
} from "./rules.ts";
import type { InterviewState, TeamCount } from "./rules.ts";
import { SourcesFallError } from "./sources-fall.ts";
import type { FallingSource, SourceRemover } from "./sources-fall.ts";
import { interviewBrief, setupView } from "./stephen-setup.ts";
import { onboardingStoreName } from "./store-stub.ts";
import { checksFor, teamClaims } from "./team-claims.ts";
import { assignWork, companyName, drawTeamMap } from "./team-map.ts";
import { tellsHowItGoes, toldAbout, toldByEnough } from "./told-work.ts";
import { drawWork, heldFor, knownOf } from "./work-drawing.ts";
import type { WorkBrief, WorkKnown } from "./work-drawing.ts";

// The onboarding's store: one Durable Object per deployment holds who works
// where, the plan, everyone's link and where each interview stands, the log
// and the AI used. It is the only place any of it is kept. Each side reads
// only what it may (rpc.ts): the company's admin numbers per team, never
// anyone's words; Grasp's staff more, as their issues come. What it can't
// let happen, from the threat model (GRA-307), and what stops it here:
//
// - A link going out before its moment, while the interviews are paused,
//   or before the agreements are in: the alarm releases links, and only
//   while `isOpen()`, by the plan's moments (`dueLinks`).
// - The admin's numbers singling someone out: `view()` returns numbers
//   only, none for a team until five were asked, moving once a day, from
//   tallies that editing the roster doesn't move (`progressOf`).
// - A roster past its limits: refused by `rosterSchema` before it reaches
//   here (rpc.ts).
// - A change without a trace: every change by the admin or staff is in the
//   audit log, with ids and counts, never names or words.
// - Someone opening an interview that isn't their own (GRA-287, GRA-1790,
//   interview-rpc.ts): the store is given only the account signed in and
//   the address the company's sign-in verified for it, and opens one
//   person's interview for the one account it belongs to: the first whose
//   verified address it was sent to (`#heldAt`).
//   What each person does on their link is in the onboarding's own log,
//   which only staff read, never in the audit log, which the company's
//   admin reads: what someone does with what they said is theirs. A
//   delete from the link too: the admin sees each lead's status, so its moment alone
//   would tell them which lead it was (GRA-368).
// - A deleted interview left anywhere (GRA-368): deleting one, from its
//   link, by staff, with a new start or by taking someone off the roster,
//   takes out at once what they said, where it stood, every drawing it
//   was in (drawn again from who is left, or emptied), every claim and
//   drawing of the new Brain that no longer stands without it (out of use
//   before the change commits, `#recountStanding`), and Stephen's lines
//   kept from it (shared/interview-speech.ts). A drawing or an intake under way when
//   it goes is thrown away, or what it noted forgotten, as it ends.
// - A mail going twice, or a link to someone gone from the list: mail goes
//   through the outbox (mail-outbox.ts), once by its key, the link filled
//   in only as the mail is sent. Each link goes by email on its day, and
//   one reminder after `remindAfterWorkingDays`; the admin's update twice
//   a week holds the admin's own numbers, never a name (mail-text.ts).
// - A removed document's reading living on (GRA-970): removing a shared
//   document forgets its reading here, every drawing that may have had it
//   for context, and those drawings in the brain (`forgetDocuments`). A
//   drawing under way when it goes is thrown away as it ends, and drawn
//   again.

/** The one store of a deployment, by the name it is reached under. */
const storeName = onboardingStoreName;

/** The deployment's onboarding store. */
/**
 * The KV key of how often something was erased from what the onboarding
 * holds (`#purged`: the kickoff deleted, `deleteKickoff`): what anything
 * reading the kickoff or the interviews to write from them later checks
 * it still finds, or keeps nothing.
 */
const purgesKey = "purges";

/**
 * The KV key of the number the last key queued to go from the voice's
 * cache was given (`#queueLines`): store-wide, and it only grows, so a
 * row of `forget_lines` never carries a number it carried before, and a
 * take-out deletes a row only as it read it (`forgetLinesNow`).
 */
const queuedKey = "forget_lines_queued";

/**
 * How often the kickoff changed (a save or an answer), store-wide: the
 * key the new Brain is given with its text at each hand-over
 * (`kickoffToHand`). A version is that text as it stood when the
 * hand-over ran: changes that land between two hand-overs are one
 * version, the later text holding all of them, so nothing anyone could
 * read is lost. A change back to earlier words still counts, so it is a
 * new version, never a retry of an old one; a retry of a hand-over with
 * no change since reads the same key and text and adds nothing.
 */
const kickoffChangesKey = "kickoff_changes";

/**
 * The KV keys of the opportunity deck (`@grasp-os/shared/opportunity-deck`):
 * the last one put together, the staff member's ask the alarm owes (by
 * email, since when, the purge mark it began at, and when the alarm began
 * putting it together), why the last attempt was held back, the
 * fingerprint of what the last one was made from (`deckView`), and how
 * many were asked today. A purge, and any erasure it may rest on, drops
 * all but the count (`#forgetDeck`).
 */
const deckKey = "opportunity_deck";
const deckOwedKey = "opportunity_deck_owed";
const deckHeldKey = "opportunity_deck_held";
const deckSourcesKey = "opportunity_deck_sources";
const deckAsksKey = "opportunity_deck_asks";

/**
 * The day's mail limit the gateway last said it held the outbox's mail to
 * (mail.ts, `capped`), for the admin's notice; absent while it said none.
 */
const mailLimitKey = "mail_limit";

/**
 * Set while the last send, of the outbox's or a guest's code, was refused
 * because staff stopped the organization's mail; gone once one is sent
 * (`noteMailFlow`): the admin's paused notice.
 */
const mailStoppedKey = "mail_stopped";

/** The deck's ask, as the alarm owes it (`deckOwedKey`). */
const deckOwedSchema = z.strictObject({
  email: z.string(),
  since: z.string(),
  mark: z.int(),
  /** When the alarm began putting it together; none before it did. */
  started: z.string().nullable().default(null),
});

/** How many decks were asked for on `day` (`deckAsksKey`). */
const deckAsksSchema = z.strictObject({ day: z.string(), count: z.int() });

/**
 * The most decks asked for in a day: each is up to a dozen calls of the
 * map's model on Grasp's key (opportunity-deck.ts), and nothing else
 * bounds how often staff ask.
 */
const decksPerDay = 3;

/**
 * The longest one alarm runs, as Cloudflare cuts an alarm handler off
 * (15 minutes of wall time), and a minute: a deck begun longer ago and not
 * done was cut off, by that or a restart (`deckNext`).
 */
const deckAttemptMs = 16 * 60 * 1000;

/** Why the last deck was held back (`deckHeldKey`). */
const deckHeldSchema = z.strictObject({
  at: z.string(),
  reasons: z.array(z.string()),
});

/**
 * What core gives the store for what it can't import, its modules reading
 * the store back (onboarding/object.ts): each made for the env of the
 * object's own work (`withOwnObject`).
 */
export interface OnboardingHooks {
  /** How claims and drawings that stop standing are taken out of use in the Brain (`#removeFallen`). */
  removeFallen: SourceRemover;
  /** How what Grasp proposes for a routine is asked (`#proposer`). */
  proposer: Proposer;
  /** How the Brain's teams in no region are arranged into regions (`#arrange`). */
  arrange: () => Promise<void>;
  /** How the opportunity deck is put together (`#makeDeck`). */
  makeDeck: DeckMaker;
  /** How a close that outlasted the page is settled through the model gateway. */
  settleConversation: (
    who: string,
    held: { hold: string; conversation: string },
    now: string
  ) => Promise<void>;
}

/** How the deck is put together for a staff member, by email (core's onboarding/opportunity-deck.ts). */
export type DeckMaker = (
  email: string
) => Promise<
  { deck: OpportunityDeck; sources: string } | { heldBack: string[] }
>;

/**
 * The teams of the list the admin last confirmed (GRA-2055), by id and
 * name, with a version one more at each confirm: what core makes in
 * Settings › Members when it doesn't have them yet (staff-list-teams.ts
 * `syncTeams`), never an older version after a newer.
 */
const confirmedTeamsKey = "confirmed_teams";

const confirmedTeamsSchema = z.object({
  version: z.int().positive(),
  teams: z.array(z.object({ id: z.string(), name: z.string() })),
});

/** What `confirmedTeams` answers. */
export type ConfirmedTeams = z.infer<typeof confirmedTeamsSchema>;

/**
 * The company's teams as the admin last confirmed them (`#rosterConfirmed`):
 * when, and each confirmed team taking part, its name, the admin's own
 * description and its head count. What every member reads on the Brain
 * page (`companyTeams`); gone with the Brain's copy when the admin erases
 * it (`eraseTeamsFromBrain`), until the next confirmed save.
 */
const rosterConfirmedKey = "roster_confirmed";

const companyTeamSchema = z.object({
  id: z.string(),
  name: z.string(),
  does: z.string(),
  people: z.int(),
});

const rosterConfirmedSchema = z.object({
  at: z.string(),
  teams: z.array(companyTeamSchema),
});

/**
 * What the new Brain was last given of the company's teams: under which of
 * its ids (`rosterBrainIdKey`), the key of that change (a count that only
 * grows, so a text back to an earlier one is a new version), and the text.
 * Gone once the admin erased it (`eraseTeamsFromBrain`), so the next
 * confirmed save gives the Brain the teams afresh.
 */
const rosterHandedKey = "roster_handed";

const rosterHandedSchema = z.object({
  id: z.string(),
  change: z.int(),
  text: z.string(),
});

/**
 * How often the admin erased the company's teams from the Brain: the
 * teams' id there is `teams-<that count>` (`rosterBrainId`), so the teams
 * given after an erase are a source of their own, never under the key the
 * erase closed.
 */
const rosterErasesKey = "roster_erases";

/**
 * What starts the key of each id of the company's teams the admin erased
 * that the Brain may still hold, the rest being that id: set with the
 * erase in one transaction, gone once core's erasure of it returned
 * (`rosterErased`).
 */
const rosterErasurePrefix = "roster_erasure_owed:";

/**
 * What starts the key of each kickoff the admin deleted whose source the
 * new Brain still holds (`deleteKickoff`), the rest being its id there:
 * set with the delete in one transaction, gone once core's erasure of it
 * returned (`kickoffErased`). One a deleted kickoff, so a second delete
 * before the first's erasure leaves both owed.
 */
const kickoffErasurePrefix = "kickoff_erasure_owed:";

/** What the audit log names as acted on. */
const target = { type: "onboarding", id: storeName } as const;

/** The teams and people new on a list saved while a plan was set, by id, until the admin confirms it. */
const unconfirmedSchema = z.object({
  teams: z.array(z.string()),
  people: z.array(z.string()),
});

/** Whether a team or person waits for the admin to confirm: new on the list, or waiting already. */
const waits = (id: string, known: Set<string>, waited: Set<string>) =>
  !known.has(id) || waited.has(id);

/** Most calls one link makes in a minute: a person talks far slower. */
const linkCallsPerMinute = 60;

/**
 * Why no live conversation was held (`reserveListening`): one of the
 * link's still live, all the deployment's conversations held, the link's
 * holds not yet settled, or the day's listening spent.
 */
export type ListeningRefusal = "elsewhere" | "busy" | "closing" | "spent";

/**
 * How a live conversation is counted in the onboarding's use: its own
 * kind, never Stephen's voice alone, as the agent listens, answers and
 * speaks.
 */
const conversationTook = {
  purpose: "interviews",
  model: "conversation",
} as const satisfies Took;

/**
 * How long a conversation held but not yet named at ElevenLabs counts as
 * still opening: longer than core waits on ElevenLabs as it opens one
 * (voice.ts, 10 s).
 */
const openingSeconds = 60;

// Even a call whose page disappeared needs a final duration. The alarm
// keeps only when to ask, by hold. The row owns the call and user.
const closingPrefix = "voice_closing:";
const checkCloseMs = 60_000;

/**
 * How long a missing conversation's token could still join it. Only
 * after that, while the call could still be live, can a missing reply
 * distinguish a failed join from a call the provider no longer keeps.
 */
const unjoinedSeconds = 10 * 60;

/**
 * How long a held conversation may still run, from when it was held: its
 * token may join it until `unjoinedSeconds`, and it runs the longest a
 * conversation does from then. Until ElevenLabs reports it over, it counts
 * as live that long (`reserveListening`): core never learns when it was
 * joined.
 */
const liveSeconds = unjoinedSeconds + platformAi.agent.maxConversationSeconds;

/** By then even a last-minute join has run as long as it can. */
const settleBy = (at: string): number => Date.parse(at) + liveSeconds * 1000;

/** The time `seconds` before `time` (ms since the epoch), as ISO 8601. */
const secondsBefore = (time: number, seconds: number): string =>
  new Date(time - seconds * 1000).toISOString();

/** Why someone's interview refused a request (interview-rpc.ts). */
export type LinkRefusal =
  | "interview.not_found"
  | "interview.not_yet"
  | "interview.paused"
  | "interview.closed"
  | "interview.deleted"
  | "interview.limited"
  | "interview.not_participating"
  | "interview.voice_not_started"
  | "interview.notice_changed"
  | "interview.withdrawn"
  | "interview.finished"
  | "interview.no_address"
  | "interview.no_mail"
  | "interview.invalid";

/**
 * Who opens an interview (interview-caller.ts): the account their session
 * is for, and the address the company's sign-in verified for it.
 */
export interface LinkCaller {
  account: string;
  address: string;
}

/** What a link's request gets from the store: an answer, or why not. */
export type LinkAnswer<T> =
  | { ok: true; value: T }
  | { ok: false; code: LinkRefusal };

/**
 * What core settles with the new Brain after a request on someone's link
 * (interview-rpc.ts, onboarding/brain-bridge.ts): whose link it is, and the teams
 * whose claims they backed before it. Only for whoever holds the link, so
 * anyone else's request does nothing more on a real link than on one that
 * never was.
 */
export interface LinkWork {
  person: string;
  backed: string[];
}

/** A request on a link that may change what the new Brain holds. */
export type LinkActed<T> = LinkAnswer<T> & { work?: LinkWork };

const refused = (code: LinkRefusal) => ({ ok: false, code }) as const;

/** `answer`, with the work core settles after it (`LinkActed`). */
const acted = <T>(work: LinkWork, answer: LinkAnswer<T>): LinkActed<T> => ({
  ...answer,
  work,
});

/** Each fact's revision as saved, by its id (`interviews.revisions`). */
const revisionsSchema = z.record(z.string(), z.string());

/** A fact at a revision, as approvals are looked up by. */
const revisionKey = (fact: string, revision: string): string =>
  `${fact}\u0000${revision}`;

/** What counts of an interview, as it stands for comparing: the same facts at the same revisions. */
const admissionKey = (keys: readonly string[]): string =>
  keys.toSorted().join("\u0001");

/**
 * The receipt of a read-back: from exactly the revisions approved, so the
 * same approval asked again, a lost answer retried, finds the same one.
 */
const receiptOf = async (facts: readonly ApprovedFact[]): Promise<string> => {
  const hash = await sha256Hex(
    admissionKey(facts.map(({ id, revision }) => revisionKey(id, revision)))
  );
  return `rb-${hash.slice(0, 32)}`;
};
const answered = <T>(value: T) => ({ ok: true, value }) as const;

/** A person's first name, as Stephen calls them. */
const firstName = (name: string): string => name.trim().split(/\s+/u)[0] ?? "";

/** What a lead's interview knows of their team: its size, and who is in it by name and job. */
const teamKnown = (
  leadName: string,
  team: string,
  members: readonly Roster["people"][number][]
): string[] => {
  // Someone erased counts, without a name or job to give (`eraseEntries`).
  const named = members.filter(({ name }) => name !== "");
  return [
    `${firstName(leadName)} leads ${team}, a team of ${members.length + 1}.`,
    ...(named.length === 0
      ? []
      : [
          `The people in the team, by name and job: ${named
            .map(({ name, title }) =>
              title === "" ? name : `${name} (${title})`
            )
            .join("; ")}.`,
        ]),
  ];
};

/**
 * Waits for `promise`, and logs it failing instead of throwing: for the
 * delivery of mail after it, which runs all the same.
 */
const quietly = async (promise: Promise<unknown>): Promise<void> => {
  try {
    await promise;
  } catch (error) {
    log.error("mail.delivery_failed", errorFields(error));
  }
};

/**
 * Waits for `promise`, whatever became of it: for the brain's work after
 * it, which runs all the same. Whoever started it heard how it went.
 */
const whatever = async (promise: Promise<unknown>): Promise<void> => {
  try {
    await promise;
  } catch {
    // Its caller was told.
  }
};

/**
 * Who a brain record rests on (`brain_sent`) when their interview went
 * while it was given to the brain: nobody who agrees, so it is taken out.
 */
const gonePrefix = "gone:";

/** How long after a purge of the brain failed it is tried again. */
const purgeRetryMs = 60 * 1000;

/**
 * Someone's latest mail, when it failed for good, for staff: which, why
 * and when, from their mails, the newest first. A mail sent or still
 * queued since means it isn't, unless it is their link that failed: the
 * company's admin is told of that (`#linkMailFailed`) until it goes, so
 * staff see it too, to send it again, though a reminder reached them since.
 */
const failedMailIn = (mails: readonly MailState[]): FailedMail | null => {
  const [latest] = mails;
  const link = mails.find(({ key }) => key.startsWith("link/"));
  let failed: MailState | undefined;
  if (latest?.state === "failed") {
    failed = latest;
  } else if (link?.state === "failed") {
    failed = link;
  }
  if (failed === undefined) {
    return null;
  }
  const [kind] = failed.key.split("/");
  return {
    kind: kind === "reminder" ? "reminder" : "link",
    reason: failed.reason,
    at: failed.settledAt ?? failed.queuedAt,
  };
};

/** What the reminder rule (`owesReminder`) reads of one person. */
interface ReminderFacts {
  /** Their team isn't off and they aren't away (`takingPart`). */
  takingPart: boolean;
  email: string;
  /** Their link, once out. */
  link: { deletedAt: string | null } | undefined;
  /** Their interview is finished. */
  completed: boolean;
  /** They withdrew from it, for good. */
  withdrawn: boolean;
}

/**
 * The one rule for whether someone is owed their reminder: taking part
 * with an address, their link out and not deleted, their interview not
 * finished, and not withdrawn. The scheduled reminder (`#remindable`),
 * a failed one sent again and one about to go (`#reminderOwed`) all ask
 * it, each reading the facts as suits it.
 */
const owesReminder = ({
  takingPart: taking,
  email,
  link,
  completed,
  withdrawn,
}: ReminderFacts): boolean =>
  taking &&
  email !== "" &&
  link !== undefined &&
  link.deletedAt === null &&
  !completed &&
  !withdrawn;

/** The days of the week the admin's update goes out: Monday and Thursday. */
const updateWeekdays: ReadonlySet<number> = new Set([1, 4]);

/** What every onboarding mail is written with (`#mailContext`). */
interface MailContext {
  company: string;
  locale: InterviewLocale;
  /** The company's onboarding admin, whom replies reach. */
  replyTo: string | undefined;
  /** The deployment's address, where the mails' pictures are. */
  origin: string | undefined;
}

/** The agreements' fields in one order, to tell the same agreements apart from changed ones. */
const agreementsKey = (agreements: Agreements | null): string =>
  agreements === null
    ? ""
    : JSON.stringify([
        agreements.processing,
        agreements.processingOn ?? null,
        agreements.assessment,
        agreements.assessmentOn ?? null,
        agreements.council,
        agreements.councilOn ?? null,
      ]);

/** How long the alarm waits, at most, before it looks for due links again. */
const linkCheckMs = 60 * 60 * 1000;
/** How long after someone agrees before the alarm draws what they said. */
const drawAfterMs = 15_000;
/** Whether a person gave no count of their own in a drawing. */
const gaveNothing = ({ gave }: Pick<Told, "gave">): boolean =>
  gave.quiet === null && gave.busy === null;

/** As much of a drawing as keeping a person's numbers from the one before needs (`#withNumbersKept`). */
const keptNumbersSchema = z.object({
  drawn: z.object({
    per: z.enum(["week", "month"]),
    told: byIdSchema(
      z.object({
        volumeOf: z.enum(["me", "team", "unknown"]).optional(),
        volume: z.tuple([z.number(), z.number()]).nullable(),
        takes: z.tuple([z.number(), z.number(), z.number()]).nullable(),
        gave: z.object({
          quiet: z.number().nullable(),
          busy: z.number().nullable(),
          per: z.enum(["week", "month"]).nullable(),
          takes: z.tuple([
            z.number().nullable(),
            z.number().nullable(),
            z.number().nullable(),
          ]),
        }),
      })
    ),
  }),
  agreed: byIdSchema(z.string()),
});

/** A drawing's own counts as checked (`drawnWorks.counts`). */
const ownCountsSchema = z.array(
  z.object({ weekly: z.number(), minutes: z.number().nullable() })
);

/** What the admin opening a team's links is noted as (`openTeamLinks`), about the team. */
const teamOpenedEvent = "links.opened";

/** How long a drawing that failed waits before it's tried again, each time; then it's given up. */
const drawRetryMs = [60_000, 5 * 60_000, 30 * 60_000] as const;
/**
 * A team's map or a piece of work, past those: tried again this often, this many times more (two
 * days), before it is given up; a map's team gets its links meanwhile. An outage of the drawing model left teams
 * with no map at all (a simulated run, 2026-11-28).
 */
const mapRetryLaterMs = 6 * 60 * 60_000;
const mapRetriesLater = 8;
/** How long a team's intake is claimed (`#intakeDue`): past the 15 minutes an alarm may run. */
const intakeClaimMs = 20 * 60_000;
/**
 * How long a team's intake waits after its `tries`-th try failed, as a
 * map does (`drawNext`): soon at first, then every few hours for two
 * days; none once they are used, and it is given up until the team agrees
 * to something new. An outage of the provider longer than half an hour
 * dropped every team's intake.
 */
const intakeRetryMs = (tries: number): number | undefined =>
  drawRetryMs[tries - 1] ??
  (tries <= drawRetryMs.length + mapRetriesLater ? mapRetryLaterMs : undefined);
/** Most tries a team's intake, or an interview's review, gets (`intakeRetryMs`), cut off or failed. */
const intakeTriesMax = drawRetryMs.length + mapRetriesLater + 1;
/** How long a proposal asked is claimed: past the 3 minutes the gateway gives a call. */
const proposeClaimMs = 5 * 60_000;
/** When a proposal given up is due: never. */
const givenUpAt = "9999-12-31T00:00:00.000Z";
/**
 * Whose interview may be reviewed (GRA-2604, interview-review.ts), over
 * `interview_states` joined with `participations`: one that counts
 * (`agreedAt`), of someone taking part who hasn't withdrawn, who agreed
 * to take part under a notice that tells them of the review
 * (`reviewedFromNotice`) before the interview began. One begun under an
 * older notice never is, though they agree to the new one later to add
 * something.
 */
const reviewable = and(
  isNotNull(interviewStates.agreedAt),
  isNull(participations.withdrawnAt),
  gte(participations.notice, reviewedFromNotice),
  isNotNull(interviewStates.startedAt),
  lte(participations.at, interviewStates.startedAt)
);
/** What a run of the company's opinions is noted as among the failures (`draw_failures`). */
const opinionsItem = "opinions";
/**
 * What arranging the Brain's teams into regions is noted as among the
 * failures (`draw_failures`): owed while its row stands, from the staff
 * list's save until arranged or given up (`arrangeNext`).
 */
const regionsItem = "regions";
/** And how soon the alarm goes on drawing the next thing. */
const drawNextMs = 500;
/** And how long before it retries delivering audit events, first and at most. */
const auditRetryMs = { first: 5000, most: 15 * 60 * 1000 };

/** What one model call took, to count for the onboarding. */
export interface Took {
  purpose: "reading" | "interviews" | "drawing" | "opinions";
  /** The model, or `voice` for Stephen's. */
  model: string;
  tokensIn?: number;
  tokensCached?: number;
  tokensOut?: number;
  seconds?: number;
}

/** The most words transcription is asked to listen out for. */
export const listeningTermsMax = 30;

/**
 * Words to listen out for, as transcription takes them: each once,
 * whatever its case, longer than two characters and shorter than forty,
 * the first `listeningTermsMax` of them, in the order given.
 */
const listenFor = (terms: readonly string[]): string[] => {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const term of terms) {
    const word = term.replaceAll(/\s+/gu, " ").trim();
    const key = word.toLowerCase();
    if (word.length > 2 && word.length < 40 && !seen.has(key)) {
      seen.add(key);
      kept.push(word);
    }
  }
  return kept.slice(0, listeningTermsMax);
};

/**
 * A live transcription of the onboarding's, as the onboarding notes it:
 * its ID, who it is for, and the person whose link it is on, if it is on
 * one. A member's dictation has none: it is no part of the onboarding.
 */
export interface TranscriptionSessionNote {
  id: string;
  by: AuditActor;
  person?: string;
}

/** How a line said on someone's link is counted: `link:<person>`. */
const linkWho = "link:";

/**
 * What an admin's voice counts and notes under (speech.ts): `admin:` and
 * their user ID.
 */
export const adminWho = "admin:";

/**
 * The key what is heard for `who` is counted under, beside what is said
 * for them, in the same daily table.
 */
const heardKey = (who: string): string => `${who}:heard`;

/** What one interview turn knows of who it is with, from the store (`turnContext`). */
/** What the drawing gets from one interview: only what its person agreed to. */
export interface DrawInput {
  person: string;
  kind: "own" | "lead";
  /** When they last agreed to something new. */
  agreedAt: string;
  /**
   * Their agreement's generation as it was drawn from (`agreedAt` and how
   * often something they approved stopped counting, `#drawGeneration`):
   * what `drawn` is told once it is drawn, so two take-backs in one
   * millisecond still differ.
   */
  generation: string;
  /**
   * Their admission's generation as it was drawn from (`#interviewsOf`:
   * when this interview began, and how often something they approved
   * stopped counting): what a map keeps as `mappedFrom`. It changes with
   * every take-back and with every interview begun anew, never with more
   * approved, so it never repeats for another interview's content.
   */
  admission: string;
  facts: { tag: FactTag; record: string }[];
}

/**
 * The pieces of a map drawn before that outlive a map drawn again, which
 * no longer names them: one someone was asked about, or one drawn already.
 * Only while the map they came from stands (`#mapTeam`).
 */
const outliving = <
  Piece extends { id: string; drawn: unknown; doers: string[] },
>(
  before: readonly Piece[],
  named: readonly { id: string }[],
  members: readonly { id: string }[],
  asked: ReadonlyMap<string, string>
): Piece[] =>
  before
    .filter(
      (old) =>
        !named.some(({ id }) => id === old.id) &&
        (old.drawn !== null ||
          members.some(({ id }) => asked.get(id) === old.id))
    )
    .map((old) => ({ ...old, doers: [...old.doers] }));

/** One of a team's pieces of work, and who is asked about it. */
export interface TeamWork {
  id: string;
  name: string;
  local: string;
  one: string;
  many: string;
  doers: string[];
  share: number;
  asked: string[];
  /** As drawn from what its people agreed to; null before it is. */
  drawn: DrawnWork | null;
  /** How far it is known, under the organization's rules. */
  known: WorkKnown;
}

/** A piece of work due to be drawn, with when it may be and how often it failed so far. */
interface WorkToDraw {
  id: string;
  team: string;
  /** Whose agreements it is drawn from, and when each last agreed. */
  agreed: Record<string, string>;
  /** Whose agreement it is drawn for: who agreed last. */
  about: string;
  after: number;
  tries: number;
}

// Bulk reads of drawings never need every team's cached verdicts.
const drawingColumns = {
  work: drawnWorks.work,
  drawn: drawnWorks.drawn,
  agreed: drawnWorks.agreed,
};

const agreedSchema = byIdSchema(z.string());

/**
 * Whose agreements a piece of work was drawn from, as the store keeps it.
 * Read who is in it with `Object.hasOwn` (`heldFor`), never `in`, which
 * also finds every object's `constructor` and its kin.
 */
const agreedOf = (stored: string): Record<string, string> =>
  agreedSchema.safeParse(JSON.parse(stored)).data ?? {};

/** An address as `links.sent_to_email` keeps it, and a sign-in's is compared. */
const foldedAddress = (email: string): string => email.trim().toLowerCase();

/** Whose interview a local stack opens when nobody signed in is on the list (`devInterviewFor`). */
const devPerson = {
  id: "dev-noor",
  team: "dev-finance",
  name: "Noor de Vries",
  email: "noor@acme.test",
} as const;

/**
 * An erasure the onboarding still owes the new Brain (`owedErasures`), for
 * core to do with `eraseSource` (onboarding/brain-bridge.ts): a source it
 * gave that no longer stands.
 */
/**
 * A team claim that stands now: not owed an erasure. The one rule, for
 * the hand-over (`claimToHand`) and the Brain page (`standingClaims`). A
 * claim that stops standing (someone it rests on no longer counts, its
 * team's work may no longer show, or it is no longer made) is marked in
 * the transaction of the change that drops it, before that change commits
 * (`#recountStanding`, `#noteClaims`, `#fallenFirst`), so it leaves both
 * before it is out of the Brain.
 */
const standingClaim = eq(brainClaims.erase, false);

/** A falling source's key among those an object saw taken out (`#takenOut`). */
const fallenKey = ({ producer, id }: FallingSource): string =>
  `${producer}:${id}`;

/** A drawing that stands now: not owed an erasure, as `standingClaim` for claims. */
const standingDrawing = eq(brainDrawings.erase, false);

/** A drawing standing now, as the Brain page shows it (`standingDrawings`). */
export interface StandingDrawing {
  /** Its id in the Brain (`drawing:<source>`). */
  source: string;
  /** The piece of work's id on the Brain page. */
  workflow: string;
  /** The staff list's team. */
  team: string;
  name: string;
  local?: string;
  drawing: WorkflowVersionRecord;
  /** The ISO week of the newest approval it rests on, as noted with it (`IntakeDrawing.heard`); none where not known. */
  heard?: string;
}

/** A drawing as the store keeps it (`brain_drawings.drawing`), or none when it no longer reads as one. */
const brainDrawingOf = (stored: string): WorkflowVersionRecord | null => {
  const parsed = brainRecordSchema.safeParse(JSON.parse(stored));
  return parsed.success && parsed.data.type === "workflowVersion"
    ? parsed.data
    : null;
};

/** A team claim standing now, as the Brain page shows it (`standingClaims`). */
export interface StandingClaim {
  /** Its id in the Brain (`claim:<source>`). */
  source: string;
  /** The staff list's team. */
  team: string;
  kind: StatementKind;
  text: string;
}

export type OwedErasure =
  | {
      kind: "interview";
      source: string;
      account: string;
      reason: "deleted" | "withdrawn";
    }
  | { kind: "claim" | "drawing"; source: string; team: string }
  | { kind: "opinion"; source: string };

/**
 * An opinion of the company's that stands now (GRA-1987): not owed an
 * erasure, as `standingClaim` for a team's claims.
 */
const standingOpinion = eq(brainOpinions.erase, false);

/**
 * An opinion of the company's standing now, as the Brain page shows it
 * (`standingOpinions`): its words alone, never a team, nor who or how
 * many back it.
 */
export interface StandingOpinion {
  /** Its id in the Brain (`opinion:<source>`). */
  source: string;
  kind: StatementKind;
  text: string;
  /** The day the company's opinions were put together, for the page's source. */
  at: string;
}

/**
 * The one rule for whether an opinion of the company's resting on
 * `backers` stands now (GRA-1987): the company has seven or more who may
 * back one (`companyMayHaveOpinions`, the store's `#opinionTellers`), and
 * five or more of `backers` are among them (`opinionBackersMin`). Noting
 * opinions (`#noteOpinions`) and the recount (`#opinionsFalling`) both
 * ask it.
 */
const opinionStands = (
  backers: readonly string[],
  tellers: ReadonlyMap<string, unknown>
): boolean =>
  companyMayHaveOpinions(tellers.size) &&
  backers.filter((person) => tellers.has(person)).length >= opinionBackersMin;

/** A hash of the lines `person` left only counted anonymously, with whose they are: what a run of the opinions compares (`opinion_people`). */
const linesMark = async (
  person: string,
  lines: readonly string[]
): Promise<string> =>
  await sha256Hex(canonicalJson([person, [...lines].toSorted()]));

/**
 * When what the new Brain holds of someone's interview is to be decided
 * again, as SQL over their link `l` (`links.brain_mark`): their account,
 * their link's version (every save, delete and new start moves it), their
 * withdrawal and their approvals. It says only when to
 * look again: which source stands is keyed on what they approved
 * (`#interviewWanted`), so a save that leaves that alone changes nothing.
 * NULL without an account or once core erased them.
 */
const interviewDueSql = `CASE WHEN l.user_id IS NULL OR l.erased_at IS NOT NULL THEN NULL ELSE
  l.user_id || '|' || l.version
  || '|' || coalesce((SELECT p.withdrawn_at FROM participations p WHERE p.person = l.person), '-')
  || '|' || (SELECT count(*) || ':' || coalesce(max(a.at), '') FROM approvals a WHERE a.person = l.person)
  END`;

/** A drawing as the store keeps it; null when there is none. */
const drawingOf = (stored: string | null): DrawnWork | null =>
  stored === null
    ? null
    : (drawnWorkSchema.safeParse(JSON.parse(stored)).data ?? null);

/**
 * What nobody who told a piece of work has said yet, each as a kind of
 * answer in words of the store's own (GRA-330): what its routine lacks,
 * as a drawing shows a part from the first person who told it (GRA-1749,
 * GRA-1987). The next interview asks
 * about these when they come up. Never the drawing's own open questions,
 * which its model writes from what as few as one colleague said. Beside it
 * the interviewer is told what the team already said of the work
 * (told-work.ts `toldAbout`): the Brain's standing drawing, which the team
 * reads already, once two people besides the listener told how it goes.
 * He started every interview blind and asked each person the same things
 * again. The interviewer knows what was said, never who said it: no line
 * is one known colleague's, no name goes with it, and he is told never to
 * hint at one.
 */
const unknownAnswers: readonly {
  missing: (told: Told[], routine: RoutineShows) => boolean;
  ask: string;
}[] = [
  // How often, until the team's routine shows it (GRA-1749): its standing
  // drawing shows only a count of the whole team's, in the drawing's own
  // period, as checked (brain-intake.ts `volumesOf`), so it is asked
  // whenever that drawing has none, whatever the lines say.
  {
    missing: (_told, { teamCount }) => !teamCount,
    ask: "how many the whole team does, in a week or a month",
  },
  {
    missing: (told) =>
      told.every(
        ({ takes, stepMinutes }) => takes === null && stepMinutes.length === 0
      ),
    ask: "how long one takes",
  },
  {
    missing: (told) => told.every(({ wrong }) => wrong === null),
    ask: "how many come in wrong or incomplete",
  },
  {
    missing: (told) => told.every((said) => said.waits.length === 0),
    ask: "where it waits, and for what",
  },
  {
    missing: (told) =>
      told.every(({ differently }) => differently.length === 0),
    ask: "what is done when a case is off the normal path",
  },
  {
    missing: (told) => told.every(({ decides }) => !decides),
    ask: "what they look at to decide",
  },
  {
    missing: (told) => told.every(({ next }) => !next),
    ask: "who gets it after them",
  },
  {
    missing: (told) => told.every(({ right }) => !right),
    ask: "what done right looks like",
  },
];

/** What the standing drawing of a piece of work shows: its routine as members read it. */
interface RoutineShows {
  /** Whether it shows how often, as the whole team's count. */
  teamCount: boolean;
}

/** What nobody has said yet of a piece of work, for Stephen to ask when it comes up. */
const stillUnknown = (
  drawn: DrawnWork | null,
  routine: RoutineShows
): string[] => {
  const told = Object.values(drawn?.told ?? {});
  if (told.length === 0) {
    return [];
  }
  return unknownAnswers
    .filter(({ missing }) => missing(told, routine))
    .map(({ ask }) => ask)
    .slice(0, 4);
};

const doersSchema = z.array(z.string());

/** Who does a piece of work, as the store keeps it. */
const doersOf = (stored: string): string[] =>
  doersSchema.safeParse(JSON.parse(stored)).data ?? [];

/**
 * The teams whose results a save may show again once their next intake
 * runs (GRA-1748), so they are given again: both teams of everyone who
 * moved, a move back too, each team whose lead or co-leads changed, and,
 * once the admin confirms it, each team switched from off to on. A team
 * that waits for confirmation is given again when it is confirmed
 * (`#confirmed`).
 */
const teamsBack = (
  before: Roster | null,
  roster: Roster,
  { confirmed }: { confirmed: boolean }
): string[] => {
  const was = new Map(before?.people.map(({ id, team }) => [id, team]));
  const moved = roster.people.flatMap(({ id, team }) => {
    const from = was.get(id);
    return from === undefined || from === team ? [] : [from, team];
  });
  // Who leads a team says whose facts count for it: a claim resting on
  // someone who comes to lead it falls, and one who no longer does tells
  // its work again, so it is given again either way.
  const ledBefore = new Map(
    before?.teams.map((team) => [team.id, leadsOfTeam(team).toSorted()])
  );
  const leadsChanged = roster.teams.flatMap((team) => {
    const led = ledBefore.get(team.id);
    const leading = leadsOfTeam(team).toSorted();
    return led === undefined ||
      (led.length === leading.length &&
        led.every((lead, at) => lead === leading[at]))
      ? []
      : [team.id];
  });
  const offBefore = new Set(
    before?.teams.flatMap(({ id, off }) => (off ? [id] : []))
  );
  const switchedOn = confirmed
    ? roster.teams.flatMap(({ id, off }) =>
        offBefore.has(id) && !off ? [id] : []
      )
    : [];
  return [...moved, ...switchedOn, ...leadsChanged];
};

/**
 * Who a piece of work is drawn from, and when each last agreed: who does
 * it and who was asked about it, as far as they agreed to something and
 * told it in its team, where they are now (`teamOf`, the store's
 * `#toldHere`): someone who moved to another team takes their part with
 * them (GRA-1748), and brings none to the team they moved to (GRA-1984). `agreedAt` says
 * when someone did; undefined when they didn't.
 */
const agreedAbout = (
  work: { id: string; team: string },
  doers: readonly string[],
  asked: readonly { person: string; work: string }[],
  teamOf: ReadonlyMap<string, string>,
  agreedAt: (person: string) => string | undefined
): [person: string, at: string][] =>
  [
    ...new Set([
      ...doers,
      ...asked
        .filter((each) => each.work === work.id)
        .map(({ person }) => person),
    ]),
  ].flatMap((person): [string, string][] => {
    const at = teamOf.get(person) === work.team ? agreedAt(person) : undefined;
    return at === undefined ? [] : [[person, at]];
  });

export interface TurnContext {
  kind: InterviewKind;
  /** Their first name, their team, and their lead's first name. */
  name: string;
  team: string;
  lead: string | null;
  /** Their job title, as the admin entered it: empty when none. */
  title: string;
  /** The piece of work Stephen learns about; empty until the team's map names it. */
  work: string;
  /**
   * A lead's team: everyone else in it who isn't away, by name and job, an
   * erased one with neither (`eraseEntries`). Empty in anyone else's.
   */
  members: { name: string; title: string }[];
  /**
   * What the team already told of how `work` goes (told-work.ts), never who
   * told it: none until two people besides them did.
   */
  told: string[];
  /** The work they said is theirs instead of `work`, as they said it: empty when they didn't. */
  instead: string;
  /**
   * What Stephen knows beforehand, as one brief: all of the above, what
   * nobody told yet of `work`, his setup, the kickoff and the documents.
   */
  known: string;
  /** Names and words to listen for. */
  terms: string[];
}

/** One interview as Grasp's admin reads it from the store: no word of it. */
export interface AdminInterviewFacts {
  person: string;
  kind: "own" | "lead";
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  /** Where they stand, as their page last said; null before it saved. */
  state: NonNullable<InterviewProgress["person"]> | null;
  phase: NonNullable<InterviewProgress["phase"]> | null;
  facts: number;
  out: number;
  confirmed: number;
  rating: number | null;
  /** What they wrote with their rating, about talking to Stephen; null when they wrote nothing. */
  feedback: string | null;
  typed: boolean;
  interviewer: NonNullable<InterviewProgress["interviewer"]> | null;
  /** Of the facts kept in, those they chose to share with their team (GRA-1987). */
  shared: number;
}

/** `text` as JSON, or undefined when it isn't JSON, for a schema to refuse. */
const parsedJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** Who did something, as the onboarding's log names them: never by name. */
const whoIs = (by: AuditActor): string => {
  if (by.type === "person" || by.type === "staff") {
    return `${by.type}:${by.userId}`;
  }
  return by.type === "system" ? "grasp" : by.type;
};

/** A shared document's row, as the admin reads it. */
const documentOf = (row: {
  id: string;
  name: string;
  at: string;
  reading: string;
}): OnboardingDocument => ({
  id: row.id,
  name: row.name,
  at: row.at,
  reading: storedDocumentReadingSchema.parse(JSON.parse(row.reading)),
});

/** How the log names someone who did something on their own interview link. */
const interviewee = "interviewee";

/** A count as given, when it is one: a number from nothing up. */
const counted = (value: number | undefined): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

/** How many people's links one query marks as taken. */
const takenPage = 90;

/** How many claims or drawings one query reads the age of (`heardOf`). */
const heardPage = 90;

/** How many interviews a snapshot read parses at once. */
const adminFactsPage = 100;

/** What the admin reads of one interview's progress: its numbers alone. */
interface InterviewCounts {
  state: NonNullable<InterviewProgress["person"]> | null;
  phase: NonNullable<InterviewProgress["phase"]> | null;
  facts: number;
  out: number;
  confirmed: number;
  rating: number | null;
  /** What they wrote with their rating, about talking to Stephen; null when they wrote nothing. */
  feedback: string | null;
  typed: boolean;
  interviewer: NonNullable<InterviewProgress["interviewer"]> | null;
  /** Of the facts kept in, those they marked as shared as how their team works (GRA-1987). */
  shared: number;
}

const noCounts: InterviewCounts = {
  state: null,
  phase: null,
  facts: 0,
  out: 0,
  confirmed: 0,
  rating: null,
  feedback: null,
  typed: false,
  interviewer: null,
  shared: 0,
};

/** What of a line a save may record: who said it, its words, and what was marked or shared with it. */
const lineWords = (line: InterviewLine | undefined): string =>
  line === undefined || line.removed === true
    ? ""
    : JSON.stringify([
        line.from,
        line.text,
        line.typed ?? null,
        line.file ?? null,
        line.tone ?? null,
        line.marks ?? [],
      ]);

/**
 * Whether `progress` records anything of theirs that `held` doesn't: a
 * line, or a line's words, marks or file; a fact's words; a line moved to
 * shared as how their team works; or how they rated it. Removing a line,
 * taking a fact out, erasing it, or moving a line to only counted
 * anonymously records nothing new.
 */
const recordsNew = (
  held: InterviewProgress | null,
  progress: InterviewProgress
): boolean => {
  const lines = held?.lines ?? [];
  const facts = new Map((held?.facts ?? []).map((fact) => [fact.id, fact]));
  return (
    (progress.rating !== undefined && progress.rating !== held?.rating) ||
    progress.lines.some(
      (line, at) =>
        line.removed !== true && lineWords(line) !== lineWords(lines[at])
    ) ||
    progress.facts.some((fact) => {
      if (isErased(fact)) {
        return false;
      }
      const was = facts.get(fact.id);
      return (
        was === undefined ||
        was.tag !== fact.tag ||
        was.text !== fact.text ||
        was.record !== fact.record ||
        (fact.share === "team" && was.share !== "team")
      );
    })
  );
};

/** The statements of `progress` taken out in the read-back and not erased yet. */
const takenOut = (progress: InterviewProgress): InterviewFact[] =>
  progress.facts.filter((fact) => fact.out === true && !isErased(fact));

/** `progress` with every statement taken out erased (`erasedFact`), each in its place. */
const withTakenOutErased = (
  progress: InterviewProgress
): InterviewProgress => ({
  ...progress,
  facts: progress.facts.map((fact) =>
    fact.out === true ? erasedFact(fact) : fact
  ),
});

/**
 * Whether `progress` brings back what `held` holds erased: a line they
 * removed, or the words of a statement erased (or the statement gone).
 */
const bringsBack = (
  held: InterviewProgress,
  progress: InterviewProgress
): boolean =>
  held.lines.some(
    (line, at) => line.removed === true && progress.lines[at]?.removed !== true
  ) ||
  held.facts.some(
    (fact) =>
      isErased(fact) &&
      !progress.facts.some((each) => each.id === fact.id && isErased(each))
  );

/**
 * What a save erases (GRA-1897): lines removed and statements erased
 * by the page or taken out at completion. Either takes everything the
 * voice said in the interview out of the cache (`#keepErased`).
 */
const erasedBy = (
  held: InterviewProgress | null,
  progress: InterviewProgress
): { lines: number; dropped: string[] } => {
  const removed = (held?.lines ?? []).filter(
    (line, at) => line.removed !== true && progress.lines[at]?.removed === true
  );
  // Erased now: taken out of an interview completed, or erased by the
  // page itself as it completed, each with its words as last held.
  const heldFacts = new Map((held?.facts ?? []).map((fact) => [fact.id, fact]));
  const out = [
    ...(progress.person === "completed" ? takenOut(progress) : []),
    ...progress.facts.flatMap((fact) => {
      const was = heldFacts.get(fact.id);
      return isErased(fact) && was !== undefined && !isErased(was) ? [was] : [];
    }),
  ];
  return {
    lines: removed.length,
    dropped: out.map(({ id }) => id),
  };
};

const countsOf = (
  progress: InterviewProgress,
  kind: InterviewKind,
  feedback: string | null
): InterviewCounts => ({
  state: progress.person,
  phase: progress.phase,
  facts: progress.facts.filter(({ out }) => out !== true).length,
  // By the one rule for what is shared (`sharedWithTeam`), as core uses it.
  shared: progress.facts.filter(
    (fact) => fact.out !== true && sharedWithTeam(fact, kind)
  ).length,
  // One erased counts nowhere.
  out: takenOut(progress).length,
  confirmed: progress.confirmed,
  rating: progress.rating ?? null,
  feedback,
  typed: progress.mode === "type",
  interviewer: progress.interviewer ?? null,
});

/** The page a save names: its id, and how many saves it sent with this one. */
interface SavingPage {
  id: string;
  save: number;
}

/**
 * Why a flow opens the company's Grasp by itself (gate.ts `GateOpening`):
 * its admin `finished` every screen, or there is `no_onboarding` at all.
 */
export type FlowOpensGate = "finished" | "no_onboarding";

/** Whether `flow` opens as its admin finishes, with the screens `done` finished: every one of its screens. */
const opensAsFinished = (
  flow: OnboardingFlow,
  done: readonly SetupStepId[]
): boolean =>
  flowOpening(flow) === "finished" &&
  flowScreens(flow).every((screen) => done.includes(screen));

/**
 * Whether staff setting `flow`, with the screens `done` finished, opens
 * the company's Grasp, and why: at once where there is nothing to go
 * through, and where its admin already finished every screen of a flow
 * that opens as they finish. Never in one that opens only on Grasp's go.
 */
const opensAsSet = (
  flow: OnboardingFlow,
  done: readonly SetupStepId[]
): FlowOpensGate | null => {
  if (flowOpening(flow) === "at_once") {
    return "no_onboarding";
  }
  return opensAsFinished(flow, done) ? "finished" : null;
};

/**
 * Whether a save over `version` goes on from the version `link` keeps:
 * it is that version, or an earlier save of the same page made it, which
 * this one comes after, and nothing moved it since (a delete, another
 * tab). A page's later save holds all its earlier ones did.
 */
const goesOnFromKept = (
  link: {
    version: number;
    savedByPage: string | null;
    savedPageSave: number | null;
    savedVersion: number | null;
  },
  version: number,
  page: SavingPage | undefined
): boolean =>
  version === link.version ||
  (page !== undefined &&
    link.savedByPage === page.id &&
    link.savedPageSave !== null &&
    page.save > link.savedPageSave &&
    link.savedVersion === link.version);

export class Onboarding extends CoreObject {
  readonly #db = drizzle(this.ctx.storage);
  #auditRetryMs = auditRetryMs.first;
  /** Calls per link in the current minute: the store counts per link, never per address. */
  readonly #calls = new Map<string, { minute: string; count: number }>();
  /** The delivery of mail running now: the next waits for it. */
  #mailing: Promise<unknown> = Promise.resolve();
  /**
   * What the store is doing with the brain now, giving it a team or
   * taking records or drawings out of it: the next waits for it, so none loses
   * track of what the other wrote.
   */
  #braining: Promise<unknown> = Promise.resolve();

  /**
   * Team claims and drawings this object saw taken out of use in the Brain
   * (`#fallenFirst`) and still owed their erasure, by `fallenKey`: the
   * recount takes the rest of those owed out again first. Lost with the
   * object: after a restart, each owed is taken out once more.
   */
  readonly #takenOut = new Set<string>();

  /** Whether arming the alarm is asked for already, once the change that asked is done (`#armSoon`). */
  #arming = false;

  /**
   * How claims and drawings that stop standing are taken out of use in the
   * Brain (`#fallenFirst`): given by core's subclass, the object the
   * Worker runs (onboarding/object.ts). Without one, a change that drops
   * one fails, with nothing of it made.
   */
  readonly #removeFallen: SourceRemover | undefined;

  /**
   * How what Grasp proposes for a routine is asked (proposals.ts): given
   * by the Worker (onboarding/object.ts); without one, nothing is asked.
   */
  readonly #proposer: Proposer | undefined;

  /**
   * How the Brain's teams in no region are arranged into regions
   * (core's brain-team-groups.ts, `arrangeTeams`), throwing when it
   * can't be done: given by the Worker (onboarding/object.ts); without
   * one, nothing is arranged.
   */
  readonly #arrange: (() => Promise<void>) | undefined;

  /**
   * How the opportunity deck is put together for the staff member who
   * asked, by email (core's onboarding/opportunity-deck.ts): given by the
   * Worker (onboarding/object.ts); without one, an ask stays owed.
   */
  readonly #makeDeck: DeckMaker | undefined;
  readonly #settleConversation:
    | OnboardingHooks["settleConversation"]
    | undefined;

  constructor(
    ctx: DurableObjectState,
    env: Env,
    hooksOf?: (own: Env) => OnboardingHooks
  ) {
    super(ctx, env);
    // Made with the env of the object's own work, in which the store is
    // the object itself (`onboardingStore`): what they read of it back is
    // read in process, never through a stub into it.
    const hooks = hooksOf?.(withOwnObject(this.env, ctx, this));
    this.#removeFallen = hooks?.removeFallen;
    this.#proposer = hooks?.proposer;
    this.#arrange = hooks?.arrange;
    this.#makeDeck = hooks?.makeDeck;
    this.#settleConversation = hooks?.settleConversation;
    migrateOnWake(ctx, migrations);
    // The one row everything else updates, there before anything asks. As
    // it is first made it takes the flow staff chose when they added the
    // company (`ONBOARDING_START`), so that is in place before anyone
    // signs in; from then on the flow is only what staff set (`setFlow`).
    const start = startingFlowOf(this.env.ONBOARDING_START);
    this.#db
      .insert(onboarding)
      .values({ id: 1, flow: start === null ? null : JSON.stringify(start) })
      .onConflictDoNothing()
      .run();
    // Woken with work due and no alarm set (a migration made a team due,
    // say, on an onboarding long finished): the alarm is set for it.
    void ctx.blockConcurrencyWhile(async () => {
      if ((await ctx.storage.getAlarm()) === null) {
        await this.#armDrawing();
      }
    });
  }

  /**
   * Today's voice given back to everyone, on a local stack only
   * (`DEV_SKIP_ROUTER_SECRET`), so the live interview can be tried again
   * the same day. Anywhere else it does nothing.
   */
  clearVoiceUseLocally(): boolean {
    if (import.meta.env.DEV && this.env.DEV_SKIP_ROUTER_SECRET === "true") {
      this.#db.delete(voiceUse).run();
      this.#db.delete(voiceConversations).run();
      return true;
    }
    return false;
  }

  /**
   * On a local stack only (`vp run dev`): everything this onboarding kept,
   * wiped, so its admin can walk the setup and an interview again from the
   * start without stopping the stack (dev-reset.ts). Its tables are made
   * again at once and its one row as it is first made, so the next request
   * finds it as new. Anywhere else it does nothing.
   */
  async startOverLocally(): Promise<boolean> {
    if (import.meta.env.DEV && this.env.DEV_SKIP_ROUTER_SECRET === "true") {
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      migrateOnWake(this.ctx, migrations);
      const start = startingFlowOf(this.env.ONBOARDING_START);
      this.#db
        .insert(onboarding)
        .values({ id: 1, flow: start === null ? null : JSON.stringify(start) })
        .onConflictDoNothing()
        .run();
      return true;
    }
    return false;
  }

  /** The onboarding as its admin sees it. */
  view(now: string = new Date().toISOString()): OnboardingView {
    const roster = this.#roster();
    const row = this.#row();
    return {
      roster,
      plan: row.plan,
      progress:
        roster === null
          ? null
          : progressOf(roster, this.#interviews(), this.#counts(), now),
      agreed: this.#flowAgreed(row.agreements),
      paused: row.pausedAt !== null,
      kickoff: this.#kickoffState(),
      teamsInBrain: this.#teamsInBrain(),
      sponsor: this.#sponsor(),
      context: this.#context(),
      waiting: roster === null ? 0 : this.#waiting(roster),
      mailSends: mailSends(this.env),
      mailDomain: mailDomain(this.env),
      mailHeld: this.#mailHeld(Date.parse(now)),
    };
  }

  /**
   * What holds the deployment's mail back: staff stopped it, before all
   * else; or a day's limit, with the limit when the gateway said it.
   */
  #mailHeld(now: number): MailHeld | null {
    if (this.ctx.storage.kv.get(mailStoppedKey) === true) {
      return { kind: "stopped" };
    }
    if (!mailWaitsForLimit(this.ctx.storage.sql, now)) {
      return null;
    }
    const limit: unknown = this.ctx.storage.kv.get(mailLimitKey);
    return { kind: "limit", limit: typeof limit === "number" ? limit : null };
  }

  /**
   * Notes whether the deployment's mail goes out, as a send just said
   * (mail.ts, `mailFlowOf`): the outbox's, and a guest's sign-in code,
   * which core sends at once.
   */
  noteMailFlow(flowing: boolean): void {
    if (flowing) {
      this.ctx.storage.kv.delete(mailStoppedKey);
    } else {
      this.ctx.storage.kv.put(mailStoppedKey, true);
    }
  }

  /** How many who take part have no link out and wait for the admin to confirm the organization. */
  #waiting(roster: Roster): number {
    const { sent, unconfirmed } = this.#linkFacts();
    return roster.people.filter(
      (person) =>
        takingPart(roster, person) &&
        !sent.has(person.id) &&
        (unconfirmed.people.has(person.id) ||
          unconfirmed.teams.has(person.team))
    ).length;
  }

  /** Whether the kickoff is kept, or deleted with its source in the new Brain still being erased (`kickoffErasuresOwed`). */
  #kickoffState(): OnboardingView["kickoff"] {
    const [row] = this.#db.select({ id: kickoff.id }).from(kickoff).all();
    if (row !== undefined) {
      return "in";
    }
    return this.kickoffErasuresOwed().length === 0 ? null : "erasing";
  }

  /** What the admin's onboarding knows of the company from the kickoff: read without its transcript. */
  #context(): OnboardingContext {
    const [row] = this.#db
      .select({ reading: kickoff.reading, answers: kickoff.answers })
      .from(kickoff)
      .all();
    return row === undefined
      ? contextOf(null, {})
      : contextOf(
          storedReadingSchema.parse(JSON.parse(row.reading)),
          storedAnswersSchema.parse(JSON.parse(row.answers))
        );
  }

  /** The sponsor's first name, when the kickoff named them: read without its transcript. */
  #sponsor(): string | null {
    const [row] = this.#db
      .select({ reading: kickoff.reading })
      .from(kickoff)
      .all();
    return row === undefined
      ? null
      : (storedReadingSchema.parse(JSON.parse(row.reading)).sponsor ?? null);
  }

  /**
   * When who works where was last saved (ISO 8601), from the log; null
   * before it was. The brain dates the teams' sizes by it.
   */
  rosterSavedAt(): string | null {
    const [row] = this.#db
      .select({ at: events.at })
      .from(events)
      .where(eq(events.what, "onboarding.roster.saved"))
      .orderBy(desc(events.seq))
      .limit(1)
      .all();
    return row?.at ?? null;
  }

  /**
   * The day each team's lead finished their interview, for the teams the
   * admin's view already counts as talked (rules.ts, `leadsTalked`): the
   * brain's stakeholder interviews, without anything said in them.
   */
  leadsTalked(
    now: string = new Date().toISOString()
  ): { team: string; person: string; day: string }[] {
    const roster = this.#roster();
    return roster === null
      ? []
      : [...leadsTalked(roster, this.#interviews(), now)].map(
          ([team, { person, day }]) => ({ team, person, day })
        );
  }

  /**
   * Whether interviews may happen now: they are not paused, and the flow
   * has them with the agreements it asks for in (`#interviewsAgreed`).
   */
  isOpen(): boolean {
    const row = this.#row();
    return row.pausedAt === null && this.#interviewsAgreed(row.agreements);
  }

  /**
   * Whether the flow has the interviews and the agreements it asks for are
   * in: the one rule for `isOpen` and a link's use (`#onLink`), which
   * says a pause apart. A flow without them asks for no agreements
   * (`flowAgreementsOf`), so that alone never opens them, and one that
   * can't be read has none.
   */
  #interviewsAgreed(agreements: Agreements | null): boolean {
    const kept = this.#storedFlow();
    return (
      kept !== null &&
      flowInterviews(kept.flow) &&
      this.#flowAgreed(agreements, kept.flow)
    );
  }

  /** Whether the agreements the flow asks for are in: none of one that can't be read. */
  #flowAgreed(
    agreements: Agreements | null,
    flow: OnboardingFlow | undefined = this.#storedFlow()?.flow
  ): boolean {
    return (
      flow !== undefined && agreementsIn(agreements, flowAgreementsOf(flow))
    );
  }

  /**
   * Replaces who works where. People who are no longer in it keep nothing
   * here: their link, what they said and where their interview stood go
   * with them. Everyone new gets a link of their own. A list the admin
   * saves on its own (`confirmed: false`, rpc.ts) sends no link to the
   * teams and people new on it while a plan is set: they wait until the
   * admin confirms the organization.
   */
  async saveRoster(
    roster: Roster,
    by: AuditActor,
    {
      confirmed = true,
      minted = new Set(),
    }: {
      confirmed?: boolean;
      /** The ids of `roster`'s teams core made for the list (`teams.minted`). */
      minted?: ReadonlySet<string>;
    } = {}
  ): Promise<OnboardingView> {
    return await this.#fallenFirst(
      async () => await this.#saveRosterOnce(roster, by, { confirmed, minted })
    );
  }

  /** `saveRoster`, once: made again by `#fallenFirst` while claims fall. */
  async #saveRosterOnce(
    roster: Roster,
    by: AuditActor,
    { confirmed, minted }: { confirmed: boolean; minted: ReadonlySet<string> }
  ): Promise<OnboardingView> {
    // Hashed first (a transaction can't wait on one): the addresses it
    // brings, and those the store holds, for an entry leaving the list
    // (`#writeRoster`). One that came into the store meanwhile has it
    // made again.
    const hashes = await this.#hashesOf([
      ...roster.people.map(({ email }) => email),
      ...this.#addressesHeld(),
    ]);
    const said = this.ctx.storage.transactionSync(() => {
      if (
        this.#addressesHeld().some(
          (address) => !hashes.has(normalizedEmail(address))
        )
      ) {
        return null;
      }
      const before = this.#roster();
      const { removed, erased, forgetting } = this.#writeRoster(roster, {
        late: false,
        minted,
        hashes,
      });
      this.#dueAgain(teamsBack(before, roster, { confirmed }));
      if (confirmed) {
        this.#confirmed(before, roster);
        this.#rosterConfirmed(new Date().toISOString());
        this.#keepConfirmedTeams(
          roster.teams.map(({ id, name }) => ({ id, name }))
        );
      } else {
        this.#holdNew(before, roster);
      }
      this.#changed(by, "onboarding.roster.saved", {
        teams: roster.teams.length,
        people: roster.people.length,
        removed,
        confirmed,
      });
      this.#arrangeOwed();
      return { erased, forgetting };
    });
    if (said === null) {
      return await this.#saveRosterOnce(roster, by, { confirmed, minted });
    }
    this.#deliverAudit();
    this.ctx.waitUntil(this.#armLinks());
    // Arranging the Brain's teams waits for the alarm (`arrangeNext`).
    await this.#armDrawing();
    if (said.erased.length > 0) {
      await this.#afterForget(said.forgetting);
    }
    return this.view();
  }

  /**
   * Keeps the teams and people new on `roster`, while a plan is set, as
   * waiting for the admin to confirm the organization, with those that
   * waited already and are still on it; and a team switched from off to
   * on, so nothing of it shows again before the admin confirms it
   * (GRA-1748: a team's results follow the stricter of what the admin
   * confirmed and what they saved). Details of everyone else change at
   * once; their ids and links stay.
   */
  #holdNew(before: Roster | null, roster: Roster): void {
    if (this.#row().plan === null) {
      return;
    }
    const was = this.#unconfirmed();
    const teamsBefore = new Set(before?.teams.map(({ id }) => id));
    const peopleBefore = new Set(before?.people.map(({ id }) => id));
    const offBefore = new Set(
      before?.teams.flatMap(({ id, off }) => (off ? [id] : []))
    );
    this.#keepUnconfirmed({
      teams: roster.teams
        .filter(
          ({ id, off }) =>
            waits(id, teamsBefore, was.teams) || (offBefore.has(id) && !off)
        )
        .map(({ id }) => id),
      people: roster.people
        .map(({ id }) => id)
        .filter((id) => waits(id, peopleBefore, was.people)),
    });
  }

  /**
   * The admin confirmed the organization: nothing waits for it any more,
   * and a team that takes part only now, the ones that waited or were
   * switched on, starts as a late one, its lead first (`#lateTeams`), and
   * is due to be given to the Brain again.
   */
  #confirmed(before: Roster | null, roster: Roster): void {
    const { teams: waited } = this.#unconfirmed();
    // Its results may be shown now: an intake that ran while it waited
    // noted none of them (`#teamShowsResults`), so it is given again.
    this.#dueAgain([...waited]);
    this.#lateTeams(
      before === null
        ? roster
        : {
            ...before,
            teams: before.teams.filter(({ id }) => !waited.has(id)),
          },
      roster,
      new Date().toISOString()
    );
    this.#keepUnconfirmed({ teams: [], people: [] });
  }

  /** The teams and people waiting for the admin to confirm the organization. */
  #unconfirmed(): { teams: Set<string>; people: Set<string> } {
    const [row] = this.#db
      .select({ unconfirmed: onboarding.unconfirmed })
      .from(onboarding)
      .where(eq(onboarding.id, 1))
      .all();
    const stored = row?.unconfirmed ?? null;
    const { teams: waitingTeams, people: waitingPeople } =
      stored === null
        ? { teams: [], people: [] }
        : unconfirmedSchema.parse(JSON.parse(stored));
    return { teams: new Set(waitingTeams), people: new Set(waitingPeople) };
  }

  #keepUnconfirmed(unconfirmed: z.infer<typeof unconfirmedSchema>): void {
    const none =
      unconfirmed.teams.length === 0 && unconfirmed.people.length === 0;
    this.#db
      .update(onboarding)
      .set({ unconfirmed: none ? null : JSON.stringify(unconfirmed) })
      .where(eq(onboarding.id, 1))
      .run();
  }

  /** Writes who else leads each team of `roster` (`teamCoLeads`), in place of every one kept, in the caller's transaction. */
  #writeCoLeads(roster: Roster): void {
    this.#db.delete(teamCoLeads).run();
    for (const team of roster.teams) {
      for (const [position, person] of (team.coLeads ?? []).entries()) {
        this.#db
          .insert(teamCoLeads)
          .values({ team: team.id, person, position })
          .run();
      }
    }
  }

  /**
   * Writes who works where, in the caller's transaction. Whoever left the
   * list keeps nothing; with `late`, as staff put the list right, a team
   * that takes part only now, once the team is told and its moment has
   * passed, starts now, its lead first (`#lateTeams`). The company's admin
   * replaces the whole list, so for them no team is new that way;
   * whoever moved, or is new, in a team with a map is asked about its work
   * (`#askNewcomers`). Returns how many left, and whose interviews it
   * erased (`#erase`), for `#afterForget`. An address kept out goes on
   * no entry, and an entry newly given one is erased as its person was
   * (`#keptOff`, GRA-2189).
   */

  #writeRoster(
    roster: Roster,
    {
      late,
      minted,
      hashes,
    }: {
      late: boolean;
      minted: ReadonlySet<string>;
      /** The keyed hash of each address on `roster`, made before the transaction (`#hashesOf`). */
      hashes: ReadonlyMap<string, string>;
    },
    now: string = new Date().toISOString()
  ): { removed: number; erased: string[]; forgetting: string[] } {
    const kept = new Set(roster.people.map((person) => person.id));
    const before = this.#roster();
    const gone = this.#db
      .select({ id: people.id })
      .from(people)
      .all()
      .filter(({ id }) => !kept.has(id))
      .map(({ id }) => id);
    const mapped = new Map(
      this.#db
        .select({
          id: teams.id,
          lead: teams.lead,
          mappedAt: teams.mappedAt,
          mappedFrom: teams.mappedFrom,
          mappedDoes: teams.mappedDoes,
        })
        .from(teams)
        .all()
        .map((row) => [row.id, row])
    );
    // A save of the list gives nobody a second nudge the same day.
    const nudged = new Map(
      this.#db
        .select({ id: teams.id, nudgedOn: teams.nudgedOn })
        .from(teams)
        .all()
        .map(({ id, nudgedOn }) => [id, { nudgedOn }])
    );
    this.#db.delete(teams).run();
    this.#db.delete(people).run();
    this.#writeCoLeads(roster);
    for (const [
      position,
      { coLeads: _apart, ...team },
    ] of roster.teams.entries()) {
      const was = mapped.get(team.id);
      this.#db
        .insert(teams)
        .values({
          ...team,
          position,
          minted: minted.has(team.id),
          mappedAt: was?.mappedAt ?? null,
          // What its map drew, kept apart from what the admin wrote (GRA-1748).
          mappedDoes: was?.mappedDoes ?? null,
          // A map stands on the lead it was drawn from, and no other.
          mappedFrom:
            was?.lead === team.lead ? (was?.mappedFrom ?? null) : null,
          ...nudged.get(team.id),
        })
        .run();
    }
    const written = this.#writePeople(roster.people, hashes, now);
    // A piece of work goes with its team, and who is asked about it goes
    // with them, or when they move to another team.
    const teamOf = new Map(roster.people.map(({ id, team }) => [id, team]));
    this.#pruneVerifications(before, roster, teamOf);
    const teamIds = new Set(roster.teams.map(({ id }) => id));
    const workTeam = new Map(
      this.#db
        .select({ id: works.id, team: works.team })
        .from(works)
        .all()
        .map(({ id, team }) => [id, team])
    );
    for (const [id, team] of workTeam) {
      if (!teamIds.has(team)) {
        this.#db.delete(works).where(eq(works.id, id)).run();
        this.#db.delete(moreVoices).where(eq(moreVoices.work, id)).run();
      }
    }
    this.#dropOrphanDrawings();
    for (const { person, work } of this.#db.select().from(askedAbout).all()) {
      if (teamOf.get(person) !== workTeam.get(work)) {
        this.#db.delete(askedAbout).where(eq(askedAbout.person, person)).run();
      }
    }
    const erased: string[] = [...written.closed];
    const forgetting: string[] = [...written.forgetting];
    // Whoever left keeps nothing: no link, nothing said, no state.
    for (const person of gone) {
      const was = before?.people.find(({ id }) => id === person);
      this.#keepLeftAddresses(person, was?.email, hashes);
      this.#bumpDueIfPending(was?.team, now);
      forgetting.push(...this.#erase(person, now));
      erased.push(person);
      // Off the list, they take part in nothing: no mark of theirs stays,
      // their withdrawal's neither.
      this.#db
        .delete(participations)
        .where(eq(participations.person, person))
        .run();
      this.#db.delete(links).where(eq(links.person, person)).run();
      dropMailAbout(this.ctx.storage.sql, person);
    }
    this.#lateTeams(late ? before : roster, roster, now);
    this.#askNewcomers(before, roster);
    // Someone in a team switched off no longer counts for the company's
    // opinions: nothing of theirs is kept for them, before the recount.
    this.#forgetOpinionsOfTeamsOut(roster);
    // Someone moved out, made a lead or taken off takes down every claim
    // and drawing resting on them, and may leave a team with nobody who
    // told its work: those are out of use in the Brain before this
    // transaction commits (`#recountStanding`).
    this.#recountStanding("all");
    return { removed: gone.length, erased, forgetting };
  }

  /** A move or change of role can take evidence out without deleting the drawing. */
  #pruneVerifications(
    before: Roster | null,
    roster: Roster,
    teamOf: ReadonlyMap<string, string>
  ): void {
    if (before === null) {
      return;
    }
    const now = new Map(roster.teams.map((team) => [team.id, team]));
    const changed = new Set(
      before.people.flatMap(({ id, team }) =>
        teamOf.get(id) === team ? [] : [id]
      )
    );
    const teamsChanged = new Set<string>();
    for (const team of before.teams) {
      const current = now.get(team.id);
      if (current === undefined || current.off || current.lead !== team.lead) {
        teamsChanged.add(team.id);
      } else {
        const was = leadsOfTeam(team);
        const leading = leadsOfTeam(current);
        for (const person of [...was, ...leading]) {
          if (was.includes(person) !== leading.includes(person)) {
            changed.add(person);
          }
        }
      }
    }
    if (changed.size === 0 && teamsChanged.size === 0) {
      return;
    }
    this.#db
      .update(drawnWorks)
      .set({ verification: null })
      .where(
        or(
          inArray(
            drawnWorks.work,
            this.#db
              .select({ id: works.id })
              .from(works)
              .where(inList(works.team, [...teamsChanged]))
          ),
          sql`exists (select 1 from json_each(${drawnWorks.agreed}) where ${inList(sql`key`, [...changed])})`
        )
      )
      .run();
    // A claim batch may include lines from any teller, even when the
    // checker rejected them. Invalidate the previous team's batch too.
    for (const { id, team } of before.people) {
      if (changed.has(id)) {
        teamsChanged.add(team);
      }
    }
    this.#db
      .update(brainTeams)
      .set({ verification: null })
      .where(inList(brainTeams.team, [...teamsChanged]))
      .run();
  }

  /**
   * Writes `listed` as the list's people, in the caller's transaction:
   * without an address kept out (`#keptOff`), and, given one, closed as
   * their erasure closes an entry (`#eraseEntry`), so nothing of it goes
   * to anyone, a model included, unless another account opened its link
   * (GRA-1790). Whose interviews that took, and the voice's lines it
   * queued to go, for `#afterForget`.
   */
  #writePeople(
    listed: Roster["people"],
    hashes: ReadonlyMap<string, string>,
    now: string
  ): { closed: string[]; forgetting: string[] } {
    const keptOff = this.#keptOff(listed, hashes);
    const closedBefore = this.#erasedPeople();
    for (const [position, person] of listed.entries()) {
      this.#db
        .insert(people)
        .values({
          ...person,
          email: keptOff.has(person.id) ? "" : person.email,
          position,
        })
        .run();
    }
    const closed: string[] = [];
    const forgetting: string[] = [];
    for (const id of keptOff) {
      if (!closedBefore.has(id)) {
        const entry = this.#eraseEntry(id, null, now);
        forgetting.push(...entry.forgetting);
        if (entry.erased === "closed") {
          closed.push(id);
        }
      }
    }
    return { closed, forgetting };
  }

  /**
   * A team that takes part only now (added, or asked in again) once the
   * team is told and its moment has passed starts now, as a team of its
   * own in the plan: its lead's link goes out first, and everyone else's
   * waits for the lead, `leadWaitWorkingDays` at most from today. A team
   * no longer on the list leaves the plan's moments with it.
   */
  #lateTeams(before: Roster | null, roster: Roster, now: string): void {
    const [row] = this.#db
      .select({ toldAt: onboarding.toldAt })
      .from(onboarding)
      .where(eq(onboarding.id, 1))
      .all();
    const { plan } = this.#row();
    if (plan === null) {
      return;
    }
    // A team no longer on the list has no moment of its own any more.
    const listed = new Set(roster.teams.map(({ id }) => id));
    const later = Object.fromEntries(
      Object.entries(plan.later ?? {}).filter(([team]) => listed.has(team))
    );
    const took = new Set(
      (before?.teams ?? []).filter(({ off }) => !off).map(({ id }) => id)
    );
    const told = (row?.toldAt ?? null) !== null;
    for (const { id, off } of roster.teams) {
      const from = sendsFrom(plan, id);
      if (told && !off && !took.has(id) && from !== null && from <= now) {
        later[id] = now;
      }
    }
    const kept = Object.keys(plan.later ?? {});
    const same =
      kept.length === Object.keys(later).length &&
      kept.every((team) => later[team] === plan.later?.[team]);
    if (!same) {
      this.#db
        .update(onboarding)
        .set({ plan: JSON.stringify({ ...plan, later }) })
        .where(eq(onboarding.id, 1))
        .run();
    }
  }

  /**
   * Whoever moved to another team, or is new on the list, in a team whose
   * map is drawn, is asked about a piece of its work, weighed by who is
   * asked about each already. Whoever is asked about a piece also does it;
   * whoever left a team no longer does its work, unless they talked: what
   * they agreed to stays with the work it was about.
   */
  #askNewcomers(before: Roster | null, roster: Roster): void {
    const wasIn = new Map(
      (before?.people ?? []).map(({ id, team }) => [id, team])
    );
    const teamOf = new Map(roster.people.map(({ id, team }) => [id, team]));
    const talked = new Set(
      [...this.#interviews().values()]
        .filter(({ completedAt }) => completedAt !== null)
        .map(({ person }) => person)
    );
    const asked = new Map(
      this.#db
        .select()
        .from(askedAbout)
        .all()
        .map(({ person, work }) => [person, work])
    );
    for (const team of roster.teams) {
      const mine = this.#worksStanding(team.id);
      if (mine.length === 0) {
        continue;
      }
      const members = roster.people.filter((person) => person.team === team.id);
      const newcomers = members.filter(
        (person) =>
          !leadsOfTeam(team).includes(person.id) &&
          !person.away &&
          wasIn.get(person.id) !== team.id &&
          !asked.has(person.id)
      );
      const wanted = this.#moreVoicesWanted();
      // A piece of work the company asked to hear more people about is
      // asked about first, ahead of any other.
      const heard = new Map(
        mine.map(({ id, asked: of }) => [id, wanted.has(id) ? -1 : of.length])
      );
      for (const [person, work] of assignWork(
        newcomers,
        mine,
        members,
        heard
      )) {
        if (work !== null) {
          asked.set(person, work);
          this.#db.insert(askedAbout).values({ person, work }).run();
        }
      }
      for (const work of mine) {
        const doers = work.doers.filter(
          (person) => teamOf.get(person) === team.id || talked.has(person)
        );
        for (const { id } of members) {
          if (asked.get(id) === work.id && !doers.includes(id)) {
            doers.push(id);
          }
        }
        if (doers.join(",") !== work.doers.join(",")) {
          this.#db
            .update(works)
            .set({ doers: JSON.stringify(doers) })
            .where(eq(works.id, work.id))
            .run();
        }
      }
    }
  }

  /** Sets when the interviews run. Links go out by it, once the interviews are open. */
  savePlan(plan: Plan, by: AuditActor): OnboardingView {
    this.ctx.storage.transactionSync(() => {
      this.#db
        .update(onboarding)
        .set({ plan: JSON.stringify(plan) })
        .where(eq(onboarding.id, 1))
        .run();
      this.#changed(by, "onboarding.plan.saved", {
        start: plan.start,
        days: plan.days,
      });
    });
    this.#deliverAudit();
    this.ctx.waitUntil(this.#armLinks());
    return this.view();
  }

  /** Pauses the interviews, or lets them run again. */
  setPaused(paused: boolean, by: AuditActor): OnboardingView {
    const was = this.#row().pausedAt !== null;
    if (was !== paused) {
      this.ctx.storage.transactionSync(() => {
        this.#db
          .update(onboarding)
          .set({ pausedAt: paused ? new Date().toISOString() : null })
          .where(eq(onboarding.id, 1))
          .run();
        this.#changed(
          by,
          paused ? "onboarding.paused" : "onboarding.resumed",
          {}
        );
      });
      this.#deliverAudit();
      this.ctx.waitUntil(this.#armLinks());
    }
    return this.view();
  }

  /**
   * Records where the agreements stand; false, changing nothing, once the
   * team is told and they differ from what was agreed. They are the record
   * of what was agreed before the first interview: checked and saved in
   * one transaction, so no link can go out between the two. Saving them
   * again unchanged still applies.
   */
  setAgreements(agreements: Agreements, by: AuditActor): boolean {
    const { processing, assessment, council } = agreements;
    const saved = this.ctx.storage.transactionSync(() => {
      if (
        this.#told() &&
        agreementsKey(this.#row().agreements) !== agreementsKey(agreements)
      ) {
        return false;
      }
      this.#db
        .update(onboarding)
        .set({ agreements: JSON.stringify(agreements) })
        .where(eq(onboarding.id, 1))
        .run();
      this.#changed(by, "onboarding.agreements.set", {
        processing,
        assessment,
        council,
        processingOn: agreements.processingOn ?? null,
        assessmentOn: agreements.assessmentOn ?? null,
        councilOn: agreements.councilOn ?? null,
      });
      return true;
    });
    if (saved) {
      this.#deliverAudit();
      this.ctx.waitUntil(this.#armLinks());
    }
    return saved;
  }

  /**
   * Records where someone's interview stands, without anything said in it:
   * the interviews (GRA-289, GRA-290) report each change here.
   */
  noteInterview(state: {
    person: string;
    kind: "own" | "lead";
    startedAt: string | null;
    completedAt: string | null;
  }): void {
    this.ctx.storage.transactionSync(() => {
      this.#noteState(state);
    });
  }

  /** Whoever core erased whose entry is still on the list (`eraseEntries`). */
  #erasedPeople(): Set<string> {
    return new Set(
      this.#db
        .select({ person: links.person })
        .from(links)
        .where(isNotNull(links.erasedAt))
        .all()
        .map(({ person }) => person)
    );
  }

  /** Whether core erased `person`, and their link is closed for good. */
  #erased(person: string): boolean {
    return (
      this.#db
        .select({ person: links.person })
        .from(links)
        .where(and(eq(links.person, person), isNotNull(links.erasedAt)))
        .all().length > 0
    );
  }

  /**
   * The path of someone's link: the interviews' page, where they sign in
   * and their interview opens for their account (GRA-1790). None for
   * anyone not on the roster, or erased.
   */
  linkOf(person: string): string | null {
    return this.#onRoster(person) && !this.#erased(person)
      ? interviewPagePath
      : null;
  }

  /**
   * On a local stack only (`vp run dev`): the interview of whoever has
   * `caller`'s address on the list, or else of noor@acme.test, made ready
   * to open whatever state the onboarding is in and given to `caller`'s
   * account, whichever account held it (dev-reset.ts
   * `devInterviewResponse`). What is missing for that is put in place:
   * Noor in a team on the list, a plan running from today, the agreements
   * in, the interviews not paused, and her link sent. False anywhere else.
   * All of it sits behind the build-time `import.meta.env.DEV`, so a
   * release holds none of it (dev-shortcuts.bundle.node.test.ts).
   */
  devInterviewFor(
    caller: LinkCaller,
    now: string = new Date().toISOString()
  ): boolean {
    if (import.meta.env.DEV && this.env.DEV_SKIP_ROUTER_SECRET === "true") {
      const listed = this.#roster()?.people ?? [];
      const named = (to: string) =>
        listed.find(({ email }) => foldedAddress(email) === foldedAddress(to));
      const person = named(caller.address) ?? named(devPerson.email);
      const id = person?.id ?? devPerson.id;
      this.ctx.storage.transactionSync(() => {
        if (person === undefined) {
          // Noor on the list, in a team of her own when there is none.
          const team =
            this.#db
              .select({ id: teams.id })
              .from(teams)
              .orderBy(asc(teams.position))
              .all()[0]?.id ?? devPerson.team;
          if (team === devPerson.team) {
            this.#db
              .insert(teams)
              .values({
                id: devPerson.team,
                position: 0,
                name: "Finance",
                lead: null,
                does: "Pays the suppliers and closes the books.",
                off: false,
              })
              .onConflictDoNothing()
              .run();
          }
          const position = this.#db
            .select({ id: people.id })
            .from(people)
            .all().length;
          this.#db
            .insert(people)
            .values({
              id: devPerson.id,
              position,
              name: devPerson.name,
              email: devPerson.email,
              team,
              title: "Accounts payable",
              away: false,
            })
            .onConflictDoNothing()
            .run();
        }
        // A flow with the interviews, a plan running today, the agreements
        // in, and not paused.
        const start = startingFlowOf(this.env.ONBOARDING_START);
        this.#db
          .insert(onboarding)
          .values({
            id: 1,
            flow: start === null ? null : JSON.stringify(start),
          })
          .onConflictDoNothing()
          .run();
        const row = this.#row();
        const kept = this.#storedFlow();
        const today = dayOf(now);
        const plan =
          row.plan !== null &&
          today >= row.plan.start &&
          today <= closesOn(row.plan)
            ? row.plan
            : { start: today, days: planDays.usual };
        const agreements: Agreements = {
          processing: true,
          assessment: true,
          council: "none",
        };
        this.#db
          .update(onboarding)
          .set({
            // One that starts without them (`none`, `setup`), or can't be
            // read, has all of it.
            ...(kept !== null && flowInterviews(kept.flow)
              ? {}
              : { flow: null }),
            plan: JSON.stringify(plan),
            agreements: JSON.stringify(agreements),
            pausedAt: null,
            toldAt: sql`coalesce(${onboarding.toldAt}, ${now})`,
          })
          .where(eq(onboarding.id, 1))
          .run();
        const [link] = this.#db
          .select({ erasedAt: links.erasedAt })
          .from(links)
          .where(eq(links.person, id))
          .all();
        if (link?.erasedAt !== null && link !== undefined) {
          // Erased for good: a new start, as staff would give one.
          this.#db.delete(links).where(eq(links.person, id)).run();
        }
        this.#db
          .insert(links)
          .values({ person: id, sentAt: now })
          .onConflictDoNothing()
          .run();
      });
      return this.ctx.storage.transactionSync(() => {
        const roster = this.#roster();
        if (roster === null) {
          return false;
        }
        this.#letGoElsewhere(id, caller.account, roster, true);
        this.#db
          .update(links)
          .set({ account: caller.account })
          .where(eq(links.person, id))
          .run();
        return true;
      });
    }
    return false;
  }

  /**
   * The interview of the signed-in `caller` (interview-rpc.ts): the one
   * their account holds, or, before any account holds it, the one sent to
   * the address the company's sign-in verified for them (`#heldAt`). The
   * first such opening makes the interview that account's, for good
   * (`links.account`, GRA-1790): from then on that account alone opens it,
   * whatever the list says. Anyone else is told they have no interview.
   */
  openInterview(
    caller: LinkCaller,
    now: string = new Date().toISOString()
  ): LinkAnswer<InterviewSession> {
    const found = this.ctx.storage.transactionSync(() => {
      const opened = this.#onLink(caller, now, "open");
      if (!opened.ok) {
        return opened;
      }
      const taken = this.#takeLink(opened.value, caller, now);
      return taken ?? opened;
    });
    if (!found.ok) {
      return found;
    }
    const { person, link, roster, plan } = found.value;
    const team = roster.teams.find(({ id }) => id === person.team);
    const lead = roster.people.find(
      // An erased lead has no name to give (`eraseEntries`): as if none.
      ({ id, name }) => id === team?.lead && id !== person.id && name !== ""
    );
    const closes = closesOn(plan);
    return answered({
      state: "open",
      name: firstName(person.name),
      team: team?.name ?? "",
      lead: lead === undefined ? null : firstName(lead.name),
      kind: this.#kindOf(person.id, roster),
      closes,
      closed: dayOf(now) > closes,
      reminds: mailSends(this.env) && person.email !== "",
      readOnly: this.#pastItsDays(person.id, now),
      progress: this.#forSpeaker(person.id, this.#held(person.id)),
      feedback: this.#feedbackOf(person.id),
      version: link.version,
      withdrawn: this.#withdrawnAt(person.id) !== null,
      // What the Brain kept of theirs, or of their team's claims, is still
      // owed its erasure (a withdrawal's or a delete's that didn't land
      // yet): the page says so until it lands.
      removing: this.owedErasures({ person: person.id }).length > 0,
    });
  }

  /**
   * For `openInterview`, in its transaction: makes `link` the caller's
   * when this opening is what takes it, and notes its first opening. A
   * refusal when the caller's account holds the interview of someone
   * still listed; null otherwise.
   */
  #takeLink(
    {
      person,
      link,
      roster,
    }: {
      person: Roster["people"][number];
      link: typeof links.$inferSelect;
      roster: Roster;
    },
    caller: LinkCaller,
    now: string
  ): LinkAnswer<never> | null {
    if (link.account !== null && link.openedAt !== null) {
      return null;
    }
    if (!this.#letGoElsewhere(person.id, caller.account, roster, false)) {
      return refused("interview.not_found");
    }
    // Theirs from this moment, in the same transaction that found the
    // address theirs (`#holds`). The address it was opened under stays
    // its address.
    this.#db
      .update(links)
      .set({
        openedAt: link.openedAt ?? now,
        account: caller.account,
        sentTo: link.sentTo ?? foldedAddress(caller.address ?? ""),
      })
      .where(eq(links.person, person.id))
      .run();
    if (link.openedAt === null) {
      this.#noted(person.id, "interview.opened", now);
    }
    return null;
  }

  /**
   * For `#takeLink`, in its transaction: lets go of any other interview
   * `account` holds, so it holds `person`'s alone; false, letting go of
   * nothing, when one of them is still listed, unless it is taken
   * `anyway` (on a local stack).
   */
  #letGoElsewhere(
    person: string,
    account: string,
    roster: Roster,
    anyway: boolean
  ): boolean {
    // An account has one interview. One it still holds under someone
    // the list no longer has (a list made again gave them a new entry)
    // is let go: that link opens nothing any more. One under someone
    // still listed stays theirs, and this link opens nothing for it;
    // on a local stack, the newest opening takes it.
    const elsewhere = this.#db
      .select({ person: links.person })
      .from(links)
      .where(and(eq(links.account, account), ne(links.person, person)))
      .all();
    if (
      !anyway &&
      elsewhere.some((other) =>
        roster.people.some(({ id }) => id === other.person)
      )
    ) {
      return false;
    }
    if (elsewhere.length > 0) {
      this.#db
        .update(links)
        .set({ account: null })
        .where(
          inArray(
            links.person,
            elsewhere.map((other) => other.person)
          )
        )
        .run();
    }
    return true;
  }

  /** Whose interviews are kept. */
  #interviewPeople(): string[] {
    return this.#db
      .select({ person: interviews.person })
      .from(interviews)
      .all()
      .map(({ person }) => person);
  }

  /**
   * `person`'s interview as kept: read as an interview, or, one that no
   * longer reads as one, as stored (its words are still in it); null when
   * none is kept. Never served otherwise.
   */
  #interviewStored(
    person: string
  ): { progress: InterviewProgress } | { unreadable: string } | null {
    const [row] = this.#db
      .select({ progress: interviews.progress })
      .from(interviews)
      .where(eq(interviews.person, person))
      .all();
    if (row === undefined) {
      return null;
    }
    const parsed = interviewProgressSchema.safeParse(parsedJson(row.progress));
    return parsed.success
      ? { progress: parsed.data }
      : { unreadable: row.progress };
  }

  /**
   * Keeps where someone's interview is, for the account it belongs to. A save
   * from an older copy than the one kept is refused with the one kept, so
   * two tabs never quietly overwrite each other. Deleting moves the version
   * on too: only a copy opened since the delete saves again. One save goes
   * on from the version before: the one a page sent as it closed, `after`
   * its own save that made the version kept now, whose answer never
   * reached it. It holds all that one did and what changed since.
   */
  async saveInterview(
    account: string,
    version: number,
    progress: InterviewProgress,
    page?: SavingPage,
    now: string = new Date().toISOString()
  ): Promise<LinkActed<InterviewSaved>> {
    const first = this.#onLink({ account }, now, "save");
    if (!first.ok) {
      return first;
    }
    // Hash only what the page sent. A pause, a change of account, a
    // withdrawal or another save can land while these hashes are made.
    const keeping =
      progress.person === "completed" ? withTakenOutErased(progress) : progress;
    const revisions = new Map(
      await Promise.all(
        keeping.facts.map(
          async (fact) => [fact.id, await factRevision(fact)] as const
        )
      )
    );
    const result = await this.#fallenFirst(() =>
      this.ctx.storage.transactionSync(() => {
        const found = this.#onLink({ account }, now, "save", false);
        if (!found.ok) {
          return found;
        }
        const { person, roster, link } = found.value;
        if (person.id !== first.value.person.id) {
          return refused("interview.not_found");
        }
        const work = this.#linkWork(person.id);
        const held = this.#held(person.id);
        // A copy bringing a line back is stale even at the current version.
        if (
          !goesOnFromKept(link, version, page) ||
          (held !== null && bringsBack(held, progress))
        ) {
          if (held === null && link.deletedAt !== null) {
            return acted<InterviewSaved>(work, refused("interview.deleted"));
          }
          return acted<InterviewSaved>(
            work,
            answered({
              saved: false,
              version: link.version,
              progress: this.#forSpeaker(person.id, held),
            })
          );
        }
        // Nothing they say is recorded unless they take part, to the notice as
        // it is now (GRA-329): a save that holds anything new of theirs is
        // refused as a turn is, though it came from a page still open on an
        // older notice. One that only takes out, removes or erases, or moves a
        // line to only counted anonymously, records nothing new: never kept
        // from them, as withdrawing and deleting aren't (GRA-1987).
        const taking = this.#participating(person.id);
        if (taking !== null && recordsNew(held, progress)) {
          return acted<InterviewSaved>(work, refused(taking));
        }
        const next = link.version + 1;
        const erasing = erasedBy(held, progress);
        // What counts is what they approved, at the revision they approved
        // (GRA-329), never what the page says it agreed to: an edit, or a fact
        // taken out, stops counting until it is approved as it is now.
        const before = this.#admittedKeys(person.id, held);
        const after = this.#admittedKeys(person.id, keeping, revisions);
        const lost = before.some((key) => !after.includes(key));
        const changed = admissionKey(before) !== admissionKey(after);
        this.#db
          .update(links)
          .set({
            version: next,
            savedByPage: page?.id ?? null,
            savedPageSave: page?.save ?? null,
            savedVersion: next,
          })
          .where(eq(links.person, person.id))
          .run();
        const kept = {
          progress: JSON.stringify(keeping),
          updatedAt: now,
          revisions: JSON.stringify(Object.fromEntries(revisions)),
        };
        this.#db
          .insert(interviews)
          .values({ person: person.id, ...kept })
          .onConflictDoUpdate({ target: interviews.person, set: kept })
          .run();
        this.#noteSavedState(person.id, roster, progress, now);
        if (changed) {
          this.#admissionChanged(person, after.length > 0, lost, now);
        }
        // A reopened interview keeps completedAt. Only a completed save
        // can release a team's links without a map.
        const opened =
          keeping.person === "completed" &&
          this.#openWithoutMap(person.id, keeping, roster, now);
        const forgetting = this.#keepErased(person.id, erasing, now);
        return { work, next, forgetting, lost, changed, opened };
      })
    );
    if ("ok" in result) {
      return result;
    }
    const { work, next, forgetting, lost, changed, opened } = result;
    // The lines it queued go from the cache before it answers, so the
    // voice serves none of what they erased once they see it gone; what
    // the cache doesn't take waits for the alarm. Only its own: after a
    // staff-list save or an erasure thousands of lines may wait, and every
    // save waited on their R2 calls, whoever they were said for.
    await this.forgetLinesNow(forgetting);
    if (lost) {
      // What rested on a revision that no longer counts leaves the brain
      // now, or from the alarm until it does.
      this.ctx.waitUntil(this.#afterForget([]));
    }
    // One alarm, as an approval sets it: what they agreed to is drawn, and
    // a team their save opened gets its links, from it.
    if (opened || (!lost && changed)) {
      await this.#alarmBy(Date.parse(now) + drawAfterMs);
    }
    return acted(work, answered({ saved: true, version: next }));
  }

  /** Records the first start and completion in the transaction that saves them. */
  #noteSavedState(
    person: string,
    roster: Roster,
    progress: InterviewProgress,
    now: string
  ): void {
    const [state] = this.#db
      .select()
      .from(interviewStates)
      .where(eq(interviewStates.person, person))
      .all();
    const startedAt =
      state?.startedAt ?? (progress.startedAt === null ? null : now);
    const completedAt =
      state?.completedAt ?? (progress.person === "completed" ? now : null);
    this.#noteState(
      {
        person,
        kind: leads(roster, person) ? "lead" : "own",
        startedAt,
        completedAt,
      },
      now
    );
    if (startedAt !== null && (state?.startedAt ?? null) === null) {
      this.#noted(person, "interview.started", now);
    }
    if (completedAt !== null && (state?.completedAt ?? null) === null) {
      this.#noted(person, "interview.completed", now);
    }
  }

  /**
   * They read what the interview is for (`participationNotice`) and agree
   * to take part: nothing they say is recorded or read by a model before
   * (GRA-329). The same notice agreed to again answers as the first time;
   * someone who withdrew can't take part again in this interview.
   */
  participate(
    account: string,
    notice: number,
    now: string = new Date().toISOString()
  ): LinkAnswer<InterviewParticipation> {
    const found = this.#onLink({ account }, now, "save");
    if (!found.ok) {
      return found;
    }
    const { person } = found.value;
    const [held] = this.#db
      .select()
      .from(participations)
      .where(eq(participations.person, person.id))
      .all();
    if (held !== undefined && held.withdrawnAt !== null) {
      return refused("interview.withdrawn");
    }
    if (notice !== participationNotice.version) {
      return refused("interview.notice_changed");
    }
    if (held?.notice === notice) {
      return answered({ notice, at: held.at });
    }
    const agreed = {
      notice,
      purpose: participationNotice.purpose,
      audience: participationNotice.audience,
      at: now,
    };
    this.ctx.storage.transactionSync(() => {
      this.#db
        .insert(participations)
        .values({ person: person.id, ...agreed })
        .onConflictDoUpdate({ target: participations.person, set: agreed })
        .run();
      this.#noted(person.id, "interview.participated", now);
    });
    return answered({ notice, at: now });
  }

  /**
   * "Not now" on their own link: they ask to be reminded at `at`, a moment
   * the page picked on their own clock, and Grasp's reminder goes to them
   * then (`remindAsked`), once. One ask stands at a time: asking again
   * moves it. Apart from the one reminder Grasp sends by itself, so
   * neither leaves them without the other. Refused once they finished or
   * withdrew, for a moment that isn't ahead or is past the interviews'
   * last day, for someone the list has no address for, and where the
   * deployment sends no mail. Only the
   * onboarding's own log has that they asked, as everything someone does
   * on their link.
   */
  remindLater(
    account: string,
    at: string,
    now: string = new Date().toISOString()
  ): LinkAnswer<InterviewLater> {
    const found = this.#onLink({ account }, now, "save");
    if (!found.ok) {
      return found;
    }
    const { person, plan } = found.value;
    if (this.#withdrawnAt(person.id) !== null) {
      return refused("interview.withdrawn");
    }
    const [state] = this.#db
      .select({ completedAt: interviewStates.completedAt })
      .from(interviewStates)
      .where(eq(interviewStates.person, person.id))
      .all();
    if ((state?.completedAt ?? null) !== null) {
      return refused("interview.finished");
    }
    if (person.email === "") {
      return refused("interview.no_address");
    }
    if (!mailSends(this.env)) {
      return refused("interview.no_mail");
    }
    // As core writes its own moments, so one compares with another as text.
    const moment = new Date(at).toISOString();
    if (moment <= now || dayOf(moment) > closesOn(plan)) {
      return refused("interview.invalid");
    }
    this.ctx.storage.transactionSync(() => {
      this.#db
        .update(links)
        .set({ laterAt: moment })
        .where(eq(links.person, person.id))
        .run();
      this.#noted(person.id, "interview.remind_asked", now);
    });
    this.ctx.waitUntil(this.#alarmBy(Date.parse(moment)));
    return answered({ at: moment });
  }

  /**
   * What they write with their rating, on their own link once they
   * finished: kept beside their interview (`interviews.feedback`), never in
   * what the page saves, so a release that doesn't know it still reads
   * their interview. Empty takes it away. It goes with their interview.
   */
  giveFeedback(
    account: string,
    feedback: string,
    now: string = new Date().toISOString()
  ): LinkAnswer<InterviewFeedback> {
    const found = this.#onLink({ account }, now, "save");
    if (!found.ok) {
      return found;
    }
    const { person } = found.value;
    const taking = this.#participating(person.id);
    if (taking !== null) {
      return refused(taking);
    }
    const words = feedback.trim() === "" ? null : feedback.trim();
    // Checked and written in one transaction: only a finished interview
    // that is still kept takes it.
    const kept = this.ctx.storage.transactionSync(() => {
      const [state] = this.#db
        .select({ completedAt: interviewStates.completedAt })
        .from(interviewStates)
        .where(eq(interviewStates.person, person.id))
        .all();
      if ((state?.completedAt ?? null) === null) {
        return false;
      }
      return (
        this.#db
          .update(interviews)
          .set({ feedback: words })
          .where(eq(interviews.person, person.id))
          .returning({ person: interviews.person })
          .all().length > 0
      );
    });
    return kept ? answered({ feedback: words }) : refused("interview.invalid");
  }

  /** What `person` wrote with their rating; null when nothing. */
  #feedbackOf(person: string): string | null {
    const [row] = this.#db
      .select({ feedback: interviews.feedback })
      .from(interviews)
      .where(eq(interviews.person, person))
      .all();
    return row?.feedback ?? null;
  }

  /**
   * They approve the facts read back to them, each at the revision they
   * saw: from now on those, exactly as they are, count (GRA-329). A
   * revision that isn't the one kept, read back from an older copy or
   * changed since, is refused with the copy kept, so they read it again.
   * The same approval asked again answers its first receipt.
   */
  async approve(
    account: string,
    facts: readonly ApprovedFact[],
    now: string = new Date().toISOString()
  ): Promise<LinkActed<InterviewApproval>> {
    // From the request alone, before anything here is read.
    const receipt = await receiptOf(facts);
    const found = this.#onLink({ account }, now, "save");
    if (!found.ok) {
      return found;
    }
    const { person, link } = found.value;
    const work = this.#linkWork(person.id);
    const taking = this.#participating(person.id);
    if (taking !== null) {
      return acted(work, refused(taking));
    }
    const progress = this.#held(person.id);
    const revisions = this.#revisionsOf(person.id);
    const standing = new Set(
      (progress?.facts ?? [])
        .filter(({ out }) => out !== true)
        .map(({ id }) => id)
    );
    const stale = facts.some(
      ({ id, revision }) => !standing.has(id) || revisions.get(id) !== revision
    );
    if (progress === null || stale) {
      return acted(
        work,
        answered({
          approved: false,
          version: link.version,
          progress: this.#forSpeaker(person.id, progress),
        })
      );
    }
    const [kept] = this.#db
      .select({ at: readbacks.at })
      .from(readbacks)
      .where(
        and(eq(readbacks.person, person.id), eq(readbacks.receipt, receipt))
      )
      .all();
    if (kept !== undefined) {
      return acted(work, answered({ approved: true, receipt, at: kept.at }));
    }
    const changed = this.ctx.storage.transactionSync(() => {
      const before = admissionKey(this.#admittedKeys(person.id));
      this.#db
        .insert(readbacks)
        .values({ person: person.id, receipt, at: now })
        .run();
      for (const { id, revision } of facts) {
        this.#db
          .insert(approvals)
          .values({ person: person.id, fact: id, revision, receipt, at: now })
          .onConflictDoNothing()
          .run();
      }
      this.#noted(person.id, "interview.approved", now);
      this.#queueReferral(person.id, now);
      const moved = admissionKey(this.#admittedKeys(person.id)) !== before;
      if (moved) {
        this.#admissionChanged(person, true, false, now);
      }
      return moved;
    });
    if (changed) {
      await this.#alarmBy(Date.parse(now) + drawAfterMs);
      this.#decideInterviews();
    }
    return acted(work, answered({ approved: true, receipt, at: now }));
  }

  /**
   * They withdraw (GRA-329), for good: from now on nothing they said is
   * recorded, read by a model, drawn or given to the brain; what the brain
   * has that rests on them is taken out now, or from the alarm until it
   * is, every drawing they were in is drawn again without them, and the
   * interviewer's lines that read it back are forgotten. What they said
   * stays theirs to read and delete. Works whenever deleting does;
   * withdrawing again answers as the first time.
   */
  async withdraw(
    account: string,
    now: string = new Date().toISOString()
  ): Promise<LinkActed<InterviewWithdrawal>> {
    return await this.#fallenFirst(
      async (again) => await this.#withdrawOnce(account, now, !again)
    );
  }

  /**
   * `withdraw`, once: made again by `#fallenFirst` while claims fall, then
   * not counted (`asCall`) against the link's calls a second time.
   */
  async #withdrawOnce(
    account: string,
    now: string,
    asCall: boolean
  ): Promise<LinkActed<InterviewWithdrawal>> {
    const found = this.#onLink({ account }, now, "delete", asCall);
    if (!found.ok) {
      return found;
    }
    const { person } = found.value;
    const work = this.#linkWork(person.id);
    const [held] = this.#db
      .select({ withdrawnAt: participations.withdrawnAt })
      .from(participations)
      .where(eq(participations.person, person.id))
      .all();
    if (held === undefined) {
      return acted(work, refused("interview.not_participating"));
    }
    if (held.withdrawnAt !== null) {
      return acted(work, answered({ withdrawn: true, at: held.withdrawnAt }));
    }
    // A team whose links this withdrawal opened (`#openTeamsOf`).
    let opened = false;
    const forgetting = this.ctx.storage.transactionSync(() => {
      const queued = this.#queueSpokenOf(person.id);
      this.#db
        .update(participations)
        .set({ withdrawnAt: now })
        .where(eq(participations.person, person.id))
        .run();
      // Its review goes too (`#admissionChanged`): nothing of theirs is
      // used from now on.
      this.#admissionChanged(person, false, true, now);
      this.#noted(person.id, "interview.withdrawn", now);
      // The deck may hold what they told: put together again without them.
      this.#forgetDeck();
      // A lead whose interview was completed, withdrawn before their team's map was drawn: nothing
      // of theirs can draw it now, so their team's links go as a map's would.
      const [state] = this.#db
        .select({ completedAt: interviewStates.completedAt })
        .from(interviewStates)
        .where(eq(interviewStates.person, person.id))
        .all();
      opened =
        (state?.completedAt ?? null) !== null &&
        this.#openTeamsOf(person.id, now);
      return queued;
    });
    // Final, with no undo (GRA-329): every output it was in is erased, the
    // brain's records now or from the alarm until they are, and everything
    // the interviewer's voice said in it.
    await this.#afterForget(forgetting);
    if (opened) {
      // The team's links go out from the alarm, as a map's open them.
      await this.#alarmBy(Date.parse(now) + drawAfterMs);
    }
    return acted(work, answered({ withdrawn: true, at: now }));
  }

  /**
   * What one turn of someone's interview may know, for the account it
   * belongs to, while the interviews run: who they are, their team and lead, and
   * what Stephen knows of the company beforehand, and what earlier
   * interviews about their work left open. Never from the page,
   * which could say anything. `work` stays empty until the team's map
   * names their piece of work: Stephen then asks which one it is.
   */
  async turnContext(
    account: string,
    now: string = new Date().toISOString(),
    opening?: {
      person: string;
      participatedAt: string;
      hold: string;
      conversation: string;
    }
  ): Promise<LinkAnswer<TurnContext>> {
    // An opening was already counted by transcriptionOnLink. Read the
    // briefing only after the provider answered: the team may have changed.
    const first = this.#onLink({ account }, now, "save", opening === undefined);
    if (!first.ok) {
      return first;
    }
    const routine = await this.#routineAskedOf(first.value.person.id);
    if (opening) {
      // Arm before the write so eviction cannot strand a named call.
      // A refused opening leaves no work for the alarm.
      await this.#alarmBy(settleBy(now));
    }
    return this.ctx.storage.transactionSync(() => {
      const found = this.#onLink({ account }, now, "save", false);
      if (!found.ok) {
        return found;
      }
      const { person, roster } = found.value;
      if (
        person.id !== first.value.person.id ||
        (opening && person.id !== opening.person)
      ) {
        return refused("interview.not_found");
      }
      const taking = this.#participation(person.id);
      if (
        opening &&
        (taking.ok
          ? taking.value !== opening.participatedAt
          : taking.code === "interview.not_participating")
      ) {
        // Deleting ends that participation, even if they already started again.
        return refused("interview.deleted");
      }
      if (!taking.ok) {
        return taking;
      }
      if (opening) {
        const opened = this.conversationOpened(
          heardKey(`${linkWho}${person.id}`),
          opening.hold,
          opening.conversation,
          now
        );
        if (!opened) {
          return refused("interview.voice_not_started");
        }
      }
      return answered(this.#contextOf(person, roster, routine));
    });
  }

  /**
   * What a turn of someone's interview would know, by their roster ID,
   * whether their link is out or not. Null for someone not on the roster.
   */
  async contextOf(id: string): Promise<TurnContext | null> {
    const routine = await this.#routineAskedOf(id);
    const roster = this.#roster();
    const person = roster?.people.find((each) => each.id === id);
    return roster === null || person === undefined
      ? null
      : this.#contextOf(person, roster, routine);
  }

  /**
   * The Brain's id (`intakeIds.workflow`) of the piece of work `person`
   * is asked about, when they are asked about one: its routine's.
   */
  async #routineAskedOf(person: string): Promise<string | null> {
    const [row] = this.#db
      .select({ work: works.id, team: works.team })
      .from(askedAbout)
      .innerJoin(works, eq(works.id, askedAbout.work))
      .where(eq(askedAbout.person, person))
      .all();
    return row === undefined
      ? null
      : await intakeIds.workflow(row.team, row.work);
  }

  /**
   * The standing drawing of the piece of work `routine`, as its team reads
   * it in the Brain: none when none stands. Only that drawing is read, by
   * its work's id.
   */
  #standingRoutine(routine: string | null): WorkflowVersionRecord | null {
    const [row] =
      routine === null
        ? []
        : this.#db
            .select({ drawing: brainDrawings.drawing })
            .from(brainDrawings)
            .where(and(eq(brainDrawings.workflow, routine), standingDrawing))
            .limit(1)
            .all();
    return row === undefined ? null : brainDrawingOf(row.drawing);
  }

  /**
   * What the team already told about the work `listener` is asked about,
   * for their interviewer (told-work.ts). Only of work that is named to
   * them (`#workOf`), and only once two people besides them told how it
   * goes: with one, every line would be that one colleague's, and their
   * teammate would know whose. What is told is the Brain's standing
   * drawing, the parts a check backed and their team reads already, never
   * the drawing as its model wrote it.
   */
  #toldTo(
    listener: string,
    roster: Roster,
    {
      work,
      drawn,
      standing,
    }: {
      work: string;
      drawn: DrawnWork | null;
      standing: WorkflowVersionRecord | null;
    }
  ): string[] {
    return work !== "" &&
      drawn !== null &&
      standing !== null &&
      this.#toldByOthers(drawn, listener)
      ? toldAbout(
          standing,
          roster.people.map(({ name }) => name)
        )
      : [];
  }

  /**
   * Whether enough people besides `listener` told how the work they are
   * asked about goes, the work of `drawn`, for it to be told on
   * (`toldByEnough`). Counted by the host: among those it was drawn from,
   * the ones asked about this same work (`askedAbout`: someone's lines are
   * of the work their interview was about, and a doer of this work who
   * was asked about another told that one), whose own agreed, shared lines
   * (`drawInput`) say how work goes. Never from who the drawing's model
   * says told a part (`told`): a line someone approved can steer it into
   * naming everyone. It stops reading at the second.
   *
   * What is told on is the Brain's standing drawing, which every member of
   * the team can read in the Brain already. This rule is about how it
   * sounds when the interviewer says it to a teammate: "I've heard that…"
   * of what one colleague alone told is that colleague, quoted.
   */
  #toldByOthers(drawn: DrawnWork, listener: string): boolean {
    const [own] = this.#db
      .select({ work: askedAbout.work })
      .from(askedAbout)
      .where(eq(askedAbout.person, listener))
      .all();
    if (own === undefined) {
      return false;
    }
    const aboutIt = new Set(
      this.#db
        .select({ person: askedAbout.person })
        .from(askedAbout)
        .where(eq(askedAbout.work, own.work))
        .all()
        .map(({ person }) => person)
    );
    let tellers = 0;
    for (const teller of drawn.from) {
      if (
        teller !== listener &&
        aboutIt.has(teller) &&
        tellsHowItGoes(this.drawInput(teller)?.facts ?? [])
      ) {
        tellers += 1;
        if (tellers >= toldByEnough) {
          return true;
        }
      }
    }
    return false;
  }

  #contextOf(
    person: Roster["people"][number],
    roster: Roster,
    routine: string | null
  ): TurnContext {
    const team = roster.teams.find(({ id }) => id === person.team);
    const lead = roster.people.find(
      // An erased lead has no name to give (`eraseEntries`): as if none.
      ({ id, name }) => id === team?.lead && id !== person.id && name !== ""
    );
    const kind = leads(roster, person.id) ? "lead" : "own";
    const members =
      kind === "lead"
        ? roster.people.filter(
            (each) =>
              each.team === person.team && each.id !== person.id && !each.away
          )
        : [];
    const teamName = team?.name ?? "";
    const work = kind === "lead" ? "" : this.#workOf(person.id);
    const drawn = kind === "lead" ? null : this.#drawingAskedOf(person.id);
    const standing = kind === "lead" ? null : this.#standingRoutine(routine);
    const told = this.#toldTo(person.id, roster, { work, drawn, standing });
    const open =
      kind === "lead"
        ? []
        : stillUnknown(drawn, {
            teamCount:
              standing?.volumes.some(({ of }) => of === "team") ?? false,
          });
    const instead = kind === "lead" ? "" : this.#insteadOf(person.id);
    const known = [
      ...(kind === "lead" ? teamKnown(person.name, teamName, members) : []),
      ...(told.length === 0
        ? []
        : [
            [
              `What the team already told about ${work} (how it goes, no names):`,
              ...told.map((line) => `- ${line}`),
            ].join("\n"),
          ]),
      ...(open.length === 0
        ? []
        : [
            `Nobody has said yet, so ask when it comes up: ${open.join("; ")}.`,
          ]),
      ...(instead === ""
        ? []
        : [
            `${firstName(person.name)} said the work they were asked about is not theirs. From here on, learn about their own: ${instead}`,
          ]),
      this.interviewBrief(),
      this.documentsBrief(teamName),
    ].filter((part) => part !== "");
    const terms = [
      ...(lead === undefined ? [] : [firstName(lead.name)]),
      ...members
        .filter(({ name }) => name !== "")
        .map((each) => firstName(each.name)),
      ...(this.#stephen()?.terms ?? []),
      ...this.documents().flatMap(({ reading }) => reading.tools),
    ];
    return {
      kind,
      name: firstName(person.name),
      team: teamName,
      lead: lead === undefined ? null : firstName(lead.name),
      title: person.title,
      work,
      members: members.map(({ name, title }) => ({ name, title })),
      told,
      instead,
      known: known.join("\n\n"),
      terms: [...new Set(terms)],
    };
  }

  /**
   * The words to listen out for when someone talks (`listenFor`): the
   * company's name, the names of `person`'s team and its lead, the
   * company's own words from Stephen's setup, and the tools the shared
   * documents name. Without `person`, as for someone signed in, the team's names
   * are left out.
   */
  async listeningTerms(person?: string): Promise<string[]> {
    const roster = this.#roster();
    const own = roster?.people.find(({ id }) => id === person);
    const team = roster?.teams.find(({ id }) => id === own?.team);
    const names = (roster?.people ?? [])
      .filter(
        (each) =>
          own !== undefined &&
          (each.team === own.team ||
            (team !== undefined && leadsOfTeam(team).includes(each.id))) &&
          !each.away
      )
      .map(({ name }) => firstName(name));
    return listenFor([
      await companyName(this.env),
      ...(own === undefined ? [] : [firstName(own.name)]),
      ...(team === undefined ? [] : [team.name]),
      ...names,
      ...this.stephen().setup.terms,
      ...this.documents().flatMap(({ reading }) => reading.tools),
    ]);
  }

  /**
   * Whose interviews have something agreed to that wasn't drawn yet, the
   * longest waiting first: the drawing of what each was about (GRA-366)
   * takes them from here.
   */
  drawsDue(): string[] {
    return this.#db
      .select({ person: interviewStates.person })
      .from(interviewStates)
      .where(
        and(
          isNotNull(interviewStates.agreedAt),
          // Drawn from another generation than theirs now: a later
          // agreement, or a take-back, however close in time.
          or(
            isNull(interviewStates.drawnAt),
            sql`${interviewStates.drawnAt} IS NOT ${interviewStates.agreedAt} || '|' || ${interviewStates.revocations}`
          )
        )
      )
      .orderBy(asc(interviewStates.agreedAt), asc(interviewStates.person))
      .all()
      .map(({ person }) => person);
  }

  /**
   * What the drawing gets from someone's interview: only the facts they
   * agreed to, as the record keeps them. Nothing before they agreed, and
   * nothing they added after until they agreed to that too. Only the lines
   * they chose to share as how their team works (GRA-1987): one
   * only counted anonymously never reaches the team's map, its drawings or
   * its claims, and someone with none to share tells their team nothing.
   * This is the one way facts leave the store for any of those.
   */
  drawInput(person: string): DrawInput | null {
    return this.#drawInputOf(person)?.input ?? null;
  }

  /**
   * `drawInput`, with when each fact it holds was approved as it stands
   * (`dated`, read with what counts of it): for the store alone, never
   * for a model.
   */
  #drawInputOf(person: string): {
    input: DrawInput;
    dated: TeamIntake["tellers"][number]["facts"];
  } | null {
    const [state] = this.#db
      .select()
      .from(interviewStates)
      .where(eq(interviewStates.person, person))
      .all();
    if (state === undefined) {
      return null;
    }
    const revisions = this.#revisionsOf(person);
    const approved = this.#approvedOf(person);
    const facts = this.#admitted(
      person,
      this.#held(person),
      revisions,
      approved
    ).filter((fact) => sharedWithTeam(fact, state.kind));
    if (state.agreedAt === null || facts.length === 0) {
      return null;
    }
    return {
      input: {
        person,
        kind: state.kind,
        agreedAt: state.agreedAt,
        generation: `${state.agreedAt}|${state.revocations}`,
        admission: `${state.startedAt ?? ""}|${state.revocations}`,
        // Who does the work they were asked about, and the work someone
        // says they do instead, are for putting right who is asked what
        // (`#referOne`), never shared (`sharedWithTeam` leaves them out).
        facts: facts.map(({ tag, record }) => ({ tag, record })),
      },
      dated: facts.map(({ id, tag, record }) => ({
        tag,
        record,
        at: approved.get(revisionKey(id, revisions.get(id) ?? "")),
      })),
    };
  }

  /**
   * Notes that what someone agreed to, as of their agreement's generation
   * `generation` (`DrawInput.generation`), was drawn: what they agree to
   * or take back after that is due again.
   */
  drawn(person: string, generation: string): void {
    this.#db
      .update(interviewStates)
      .set({ drawnAt: generation })
      .where(eq(interviewStates.person, person))
      .run();
  }

  /**
   * Draws the next thing due, one at a time, so a failure leaves the rest
   * for the next go: the map of a team whose lead agreed to something new,
   * then a piece of work someone agreed to more about, so it is drawn from
   * who does it. What fails is tried again after a minute, five and
   * thirty; then it's given up and logged until something new is agreed:
   * a team then gets its links as a team without a lead does, until staff
   * draw it again. Returns what it drew, or null.
   */
  async drawNext(now: number = Date.now()): Promise<string | null> {
    const due = this.#dueToDraw(now).find(({ after }) => after <= now);
    if (due === undefined) {
      return null;
    }
    const { item, about } = due;
    const at = new Date(now).toISOString();
    let what = due.work === undefined ? "map" : "work";
    if (due.referral === true) {
      what = "referral";
    }
    try {
      if (due.referral === true) {
        await this.#referOne(due.id, at);
      } else if (due.work === undefined) {
        await this.#mapTeam(due.id, at);
      } else {
        await this.#drawWork(due.work, at);
      }
      this.#db.delete(drawFailures).where(eq(drawFailures.item, item)).run();
    } catch (error) {
      const tries = due.tries + 1;
      log.error("onboarding.draw_failed", {
        item,
        tries,
        error: error instanceof Error ? error.name : "unknown",
      });
      let wait: number | undefined = drawRetryMs[tries - 1];
      const map = due.work === undefined && due.referral !== true;
      // A map or a piece of work is tried again later too, not given up after half an hour:
      // 11 of 33 pieces of work stood undrawn after an outage (a simulated run, 2026-11-29).
      if (
        wait === undefined &&
        due.referral !== true &&
        tries <= drawRetryMs.length + mapRetriesLater
      ) {
        wait = mapRetryLaterMs;
        // A map's team gets its links now, as a team's without a lead does.
        if (map && tries === drawRetryMs.length + 1) {
          this.#openUnmapped(due.id, about, at);
        }
      }
      if (wait === undefined) {
        if (due.referral === true) {
          // Who does what stays as it was: the work is drawn all the same.
          this.#db.delete(referrals).where(eq(referrals.person, due.id)).run();
          this.#db
            .delete(drawFailures)
            .where(eq(drawFailures.item, item))
            .run();
          this.#noted(about, "referral.gave_up", at, "grasp");
        } else if (due.work === undefined) {
          this.#giveUp(due.id, about, at);
        } else {
          this.#giveUpWork(due.work, at);
        }
      } else {
        const after = new Date(now + wait).toISOString();
        this.#db
          .insert(drawFailures)
          .values({ item, tries, after })
          .onConflictDoUpdate({
            target: drawFailures.item,
            set: { tries, after },
          })
          .run();
        this.#noted(about, `${what}.failed`, at, "grasp");
      }
    }
    return item;
  }

  /**
   * Gives the brain what the next team waiting for it learned (GRA-367):
   * one whose drawings are all done, so what its people agreed to goes in
   * together. What fails, or is cut off with the alarm, is tried again
   * after a minute, five and thirty, then every six hours for two days
   * (`intakeRetryMs`); then it's given up and logged until something new
   * is agreed. Returns what it gave (`brain:<team>`), or null.
   */
  async intakeNext(now: number = Date.now()): Promise<string | null> {
    return await this.#withBrain(async () => await this.#intakeDue(now));
  }

  /**
   * Asks what Grasp proposes for each drawing that stands with none kept
   * (proposals.ts), one at a time: each claimed first (its row in
   * `draw_failures` says not before a while from now, so no second run asks
   * it meanwhile), then asked. What fails is tried again after a minute,
   * five and thirty, as a drawing is; then it's given up and logged, until
   * its evidence changes (a drawing drawn anew is another) or an admin
   * lists (`proposalsWanted`). First, a row whose drawing fell erases what
   * may have been written for it (`#proposalsSwept`). Returns how many it
   * asked.
   */
  async proposeNext(now: number = Date.now()): Promise<number> {
    const proposer = this.#proposer;
    if (proposer === undefined) {
      return 0;
    }
    // The time from `now` on, read again at each step, as a call may take
    // minutes: what is claimed, and when a failure is tried again, count
    // from when that happens. `now` is a test's to move.
    const started = Date.now();
    const clock = (): number => now + Date.now() - started;
    const owed = await proposer.owed(
      this.standingDrawings().map(({ source }) => source)
    );
    await this.#proposalsSwept(proposer, new Set(owed), clock);
    let asked = 0;
    for (const source of owed) {
      const item = `propose:${source}`;
      const [failed] = this.#db
        .select()
        .from(drawFailures)
        .where(eq(drawFailures.item, item))
        .all();
      const claiming = clock();
      const due =
        failed === undefined ||
        failed.after <= new Date(claiming).toISOString();
      const drawing = this.drawingToHand(source);
      if (!due || drawing === null) {
        continue;
      }
      // Claimed before it is asked, past the longest a model call takes:
      // stored before the call goes out, so a store stopped meanwhile finds
      // it claimed, and once the claim runs out asks it again, or erases
      // what it wrote when its drawing fell (`#proposalsSwept`).
      const claimed = new Date(claiming + proposeClaimMs).toISOString();
      this.#db
        .insert(drawFailures)
        .values({ item, tries: failed?.tries ?? 0, after: claimed })
        .onConflictDoUpdate({
          target: drawFailures.item,
          set: { after: claimed },
        })
        .run();
      asked += 1;
      try {
        // oxlint-disable-next-line no-await-in-loop -- one call at a time
        await proposer.propose(drawing, () => this.#isStanding(source));
        this.#db.delete(drawFailures).where(eq(drawFailures.item, item)).run();
      } catch (error) {
        this.#proposeFailed(source, failed?.tries ?? 0, error, clock());
      }
    }
    return asked;
  }

  /**
   * Of the proposals asked (`propose:` rows in `draw_failures`), those due
   * and no longer owed: kept since (a store stopped before the row went),
   * or their drawing fell, perhaps after the answer was written. The
   * proposal lives in core's D1 and the drawing here, so no transaction
   * holds both: what was written for a fallen drawing is erased here, its
   * row kept until that succeeds, as nothing derived from a withdrawn
   * interview may stay.
   */
  async #proposalsSwept(
    proposer: Proposer,
    owed: ReadonlySet<string>,
    clock: () => number
  ): Promise<void> {
    const due = this.#db
      .select({ item: drawFailures.item, tries: drawFailures.tries })
      .from(drawFailures)
      .where(
        and(
          like(drawFailures.item, "propose:%"),
          lte(drawFailures.after, new Date(clock()).toISOString())
        )
      )
      .all();
    for (const { item, tries } of due) {
      const source = item.slice("propose:".length);
      if (!owed.has(source)) {
        try {
          if (!this.#isStanding(source)) {
            // oxlint-disable-next-line no-await-in-loop -- one at a time
            await proposer.forget(source);
          }
          this.#db
            .delete(drawFailures)
            .where(eq(drawFailures.item, item))
            .run();
        } catch (error) {
          this.#proposeFailed(source, tries, error, clock());
        }
      }
    }
  }

  /**
   * Notes that asking `source`'s proposal, or erasing it, failed for the
   * `tries`+1st time, `at` the time it failed: tried again after a minute,
   * five and thirty from then. Then given up while its drawing stands; one
   * fallen never is, as what was written for it must go, however long
   * that takes.
   */
  #proposeFailed(
    source: string,
    tries: number,
    error: unknown,
    at: number
  ): void {
    const failures = tries + 1;
    log.error("onboarding.propose_failed", {
      tries: failures,
      error: error instanceof Error ? error.name : "unknown",
    });
    const wait =
      drawRetryMs[failures - 1] ??
      (this.#isStanding(source) ? undefined : drawRetryMs[2]);
    const after =
      wait === undefined ? givenUpAt : new Date(at + wait).toISOString();
    this.#db
      .insert(drawFailures)
      .values({ item: `propose:${source}`, tries: failures, after })
      .onConflictDoUpdate({
        target: drawFailures.item,
        set: { tries: failures, after },
      })
      .run();
  }

  /** Whether the drawing `source` stands (`standingDrawing`). */
  #isStanding(source: string): boolean {
    return (
      this.#db
        .select({ source: brainDrawings.source })
        .from(brainDrawings)
        .where(and(eq(brainDrawings.source, source), standingDrawing))
        .limit(1)
        .all().length > 0
    );
  }

  /**
   * Notes, in the caller's transaction, that the Brain's teams are to be
   * arranged into regions (`arrangeNext`): due now, its tries counted from
   * none, as a saved staff list may name new teams.
   */
  #arrangeOwed(): void {
    if (this.#arrange === undefined) {
      return;
    }
    const after = new Date().toISOString();
    this.#db
      .insert(drawFailures)
      .values({ item: regionsItem, tries: 0, after })
      .onConflictDoUpdate({
        target: drawFailures.item,
        set: { tries: 0, after },
      })
      .run();
  }

  /**
   * Arranges the Brain's teams in no region into regions, when a save of
   * the staff list owes it (`#arrangeOwed`): claimed first, past the
   * longest the model may take, so no second run asks meanwhile, then
   * asked. What fails (no model, or none answered) is tried again after a
   * minute, five and thirty, as a drawing is; then it's given up and
   * logged until the staff list is saved again, the teams waiting in no
   * region. A save while it runs owes it again, which this run leaves in
   * place. Returns whether it asked.
   */
  async arrangeNext(now: number = Date.now()): Promise<boolean> {
    const arrange = this.#arrange;
    if (arrange === undefined) {
      return false;
    }
    const [owed] = this.#db
      .select()
      .from(drawFailures)
      .where(eq(drawFailures.item, regionsItem))
      .all();
    if (owed === undefined || Date.parse(owed.after) > now) {
      return false;
    }
    // Read again at each step, as the call may take a minute: `now` is a
    // test's to move.
    const started = Date.now();
    const clock = (): number => now + Date.now() - started;
    const claimed = new Date(clock() + proposeClaimMs).toISOString();
    this.#db
      .update(drawFailures)
      .set({ after: claimed })
      .where(eq(drawFailures.item, regionsItem))
      .run();
    // Only this run's claim: a save meanwhile owes it again.
    const ours = and(
      eq(drawFailures.item, regionsItem),
      eq(drawFailures.after, claimed)
    );
    try {
      await arrange();
      this.#db.delete(drawFailures).where(ours).run();
    } catch (error) {
      const tries = owed.tries + 1;
      log.error("onboarding.arrange_failed", {
        tries,
        error: error instanceof Error ? error.name : "unknown",
      });
      const wait = drawRetryMs[tries - 1];
      if (wait === undefined) {
        this.#db.delete(drawFailures).where(ours).run();
      } else {
        this.#db
          .update(drawFailures)
          .set({ tries, after: new Date(clock() + wait).toISOString() })
          .where(ours)
          .run();
      }
    }
    return true;
  }

  /**
   * For an admin opening the opportunities: makes every proposal given up
   * (`proposeNext`) owed again, as a provider that was down when routines
   * were noted may answer now, and sets the alarm when any standing
   * drawing is owed one, given up or never asked. Asked with the same
   * back-off as before, by the alarm, never by the caller.
   */
  async proposalsWanted(): Promise<void> {
    const proposer = this.#proposer;
    if (proposer === undefined) {
      return;
    }
    this.#db
      .delete(drawFailures)
      .where(
        and(
          like(drawFailures.item, "propose:%"),
          eq(drawFailures.after, givenUpAt)
        )
      )
      .run();
    const owed = await proposer.owed(
      this.standingDrawings().map(({ source }) => source)
    );
    if (owed.length > 0) {
      await this.#alarmBy(Date.now() + drawNextMs);
    }
  }

  /**
   * Whose agreed interviews are owed a review (`reviewNext`), the longest
   * waiting first, with when each is due: someone taking part, not
   * withdrawn, whose interview counts (`agreedAt`, as every step that
   * reads what was said goes by) and has no review yet. One asked or
   * failed is due once its row in `draw_failures` says so; one given up
   * never is.
   */
  #reviewsDue(): { person: string; after: number }[] {
    return this.#db
      .select({
        person: interviewStates.person,
        after: drawFailures.after,
      })
      .from(interviewStates)
      .innerJoin(
        participations,
        eq(participations.person, interviewStates.person)
      )
      .leftJoin(
        interviewReviews,
        eq(interviewReviews.person, interviewStates.person)
      )
      .leftJoin(
        drawFailures,
        eq(drawFailures.item, sql`'review:' || ${interviewStates.person}`)
      )
      .where(
        and(
          reviewable,
          isNull(interviewReviews.person),
          or(isNull(drawFailures.after), ne(drawFailures.after, givenUpAt))
        )
      )
      .orderBy(asc(interviewStates.agreedAt), asc(interviewStates.person))
      .all()
      .map(({ person, after }) => ({
        person,
        after: after === null ? 0 : Date.parse(after),
      }));
  }

  /**
   * Which of `person`'s interviews a review would be of: its start, its
   * agreement, how often something they approved stopped counting, and
   * the version of what is kept of it, which every save and every erasure
   * in it moves on (`links.version`); or null when none may be reviewed
   * (`reviewable`). A review written while it
   * changed (a delete, a new start, a withdrawal, a line taken out, a
   * fact edited or revoked) is of another, and is thrown away.
   */
  #reviewMark(person: string): string | null {
    const [row] = this.#db
      .select({
        startedAt: interviewStates.startedAt,
        agreedAt: interviewStates.agreedAt,
        revocations: interviewStates.revocations,
        version: links.version,
      })
      .from(interviewStates)
      .innerJoin(
        participations,
        eq(participations.person, interviewStates.person)
      )
      .leftJoin(links, eq(links.person, interviewStates.person))
      .where(and(eq(interviewStates.person, person), reviewable))
      .all();
    if (row === undefined) {
      return null;
    }
    return `${row.startedAt ?? ""}|${row.agreedAt}|${row.revocations}|${String(row.version ?? "")}`;
  }

  /** Takes out `person`'s review, and its tries, in the caller's transaction. */
  #forgetReview(person: string): void {
    this.#db
      .delete(interviewReviews)
      .where(eq(interviewReviews.person, person))
      .run();
    this.#db
      .delete(drawFailures)
      .where(eq(drawFailures.item, `review:${person}`))
      .run();
  }

  /**
   * Reviews the next agreed interview owed one (GRA-2604,
   * interview-review.ts), for Grasp's staff: claimed first, past the
   * longest a model call takes (its row in `draw_failures`), so no second
   * run asks it meanwhile and a run cut off asks again once the claim runs
   * out; then asked, from the lines they kept. Kept only while the same
   * interview stands (`#reviewMark`). Each claim counts as a try, as a
   * team's intake does (`#intakeDue`), so a run cut off is tried again on
   * the same back-off (`intakeRetryMs`) rather than at once, ahead of
   * everything behind it; what fails, is cut off or doesn't fit the
   * review's schema is given up after the same most tries
   * (`intakeTriesMax`): that interview stays without a review, and
   * nothing waits on it. Returns whose it reviewed or tried, or null.
   */
  async reviewNext(now: number = Date.now()): Promise<string | null> {
    const due = this.#reviewsDue().find(({ after }) => after <= now);
    if (due === undefined) {
      return null;
    }
    const { person } = due;
    const item = `review:${person}`;
    // Read again at each step, as the call may take a minute: `now` is a
    // test's to move.
    const started = Date.now();
    const clock = (): number => now + Date.now() - started;
    const [failed] = this.#db
      .select({ tries: drawFailures.tries })
      .from(drawFailures)
      .where(eq(drawFailures.item, item))
      .all();
    const tried = failed?.tries ?? 0;
    const mark = this.#reviewMark(person);
    const [state] = this.#db
      .select({ kind: interviewStates.kind })
      .from(interviewStates)
      .where(eq(interviewStates.person, person))
      .all();
    const progress = this.#storedProgress(person);
    if (
      mark === null ||
      state === undefined ||
      progress === null ||
      tried >= intakeTriesMax
    ) {
      // Nothing it could be written from, as the interview is kept, or
      // every try used, the last ones cut off before any could fail: given
      // up, so it isn't due again and again.
      if (tried >= intakeTriesMax) {
        log.error("onboarding.review_failed", {
          tries: tried,
          error: "cut_off",
        });
      }
      this.#db
        .insert(drawFailures)
        .values({ item, tries: tried, after: givenUpAt })
        .onConflictDoUpdate({
          target: drawFailures.item,
          set: { after: givenUpAt },
        })
        .run();
      return person;
    }
    // Claimed before the model is asked, and counted as a try.
    const tries = tried + 1;
    const wait = intakeRetryMs(tries);
    const claimed = new Date(
      clock() + Math.max(proposeClaimMs, wait ?? 0)
    ).toISOString();
    this.#db
      .insert(drawFailures)
      .values({ item, tries, after: claimed })
      .onConflictDoUpdate({
        target: drawFailures.item,
        set: { tries, after: claimed },
      })
      .run();
    const at = new Date(clock()).toISOString();
    try {
      const review = await reviewInterview(
        this.env,
        {
          kind: state.kind,
          lines: progress.lines
            .filter((line) => line.removed !== true)
            .map(({ from, text }) => ({ from, text })),
          phase: progress.phase,
          // As the admin counts them: kept, and taken out (erased too).
          facts: progress.facts.filter((fact) => fact.out !== true).length,
          out: progress.facts.filter((fact) => fact.out === true).length,
        },
        (took) => {
          this.meter(took, at);
        }
      );
      this.ctx.storage.transactionSync(() => {
        // Deleted, begun anew, withdrawn or edited meanwhile: kept for
        // none of it. Whatever stands now is due again, or not at all.
        // Only this run's own claim goes: the change may have taken it
        // already (`#forgetReview`), and a later run claimed it anew.
        if (this.#reviewMark(person) !== mark) {
          this.#db
            .delete(drawFailures)
            .where(
              and(
                eq(drawFailures.item, item),
                eq(drawFailures.tries, tries),
                eq(drawFailures.after, claimed)
              )
            )
            .run();
          return;
        }
        this.#db
          .insert(interviewReviews)
          .values({
            person,
            review: JSON.stringify(review),
            at: new Date(clock()).toISOString(),
          })
          .onConflictDoNothing()
          .run();
        this.#db.delete(drawFailures).where(eq(drawFailures.item, item)).run();
      });
    } catch (error) {
      log.error("onboarding.review_failed", {
        tries,
        error: error instanceof Error ? error.name : "unknown",
      });
      const after =
        wait === undefined ? givenUpAt : new Date(clock() + wait).toISOString();
      this.ctx.storage.transactionSync(() => {
        // Only while that interview stands: one gone meanwhile took its
        // row with it, and a new start begins its tries afresh.
        if (this.#reviewMark(person) === mark) {
          this.#db
            .insert(drawFailures)
            .values({ item, tries, after })
            .onConflictDoUpdate({
              target: drawFailures.item,
              set: { tries, after },
            })
            .run();
        }
      });
    }
    return person;
  }

  async #intakeDue(now: number): Promise<string | null> {
    const drawing = new Set(
      this.#dueToDraw(now).map(({ id, work }) => work?.team ?? id)
    );
    const due = this.#brainDueAt(now).find(
      ({ team, after }) => after <= now && !drawing.has(team)
    );
    if (due === undefined) {
      return null;
    }
    const item = `brain:${due.team}`;
    // Read again after the call, as an intake may take minutes: `now` is
    // a test's to move.
    const started = Date.now();
    const clock = (): number => now + Date.now() - started;
    const tries = due.tries + 1;
    const wait = intakeRetryMs(tries);
    if (due.tries >= intakeTriesMax) {
      // Every try used, the last ones cut off with the alarm (15 minutes)
      // before any could fail: given up as a failed one is, never asked again.
      log.error("onboarding.brain_failed", {
        item,
        tries: due.tries,
        error: "cut_off",
      });
      this.ctx.storage.transactionSync(() => {
        this.#db.delete(drawFailures).where(eq(drawFailures.item, item)).run();
        this.#brainSettled(due.team, due.dueAt);
      });
      return item;
    }
    // Claimed before the model is asked, and counted as a try: an alarm
    // cut off mid-intake leaves its claim, so the team is tried again once
    // it runs out, on the same back-off and within the same tries, rather
    // than at the head of the queue at once, ahead of every other team,
    // for ever.
    const claimed = new Date(
      now + Math.max(intakeClaimMs, wait ?? 0)
    ).toISOString();
    this.#db
      .insert(drawFailures)
      .values({ item, tries, after: claimed })
      .onConflictDoUpdate({
        target: drawFailures.item,
        set: { tries, after: claimed },
      })
      .run();
    // Why this try gave nothing, or null where it gave the team: an intake
    // something it was made from moved under (`#intakeTeam`) is tried
    // again as a failed one is, on the same back-off and within the same
    // tries, so the other teams due go first meanwhile.
    let failed: string | null;
    try {
      const given = await this.#intakeTeam(
        due.team,
        due.dueAt,
        new Date(now).toISOString()
      );
      failed = given ? null : "moved";
    } catch (error) {
      failed = error instanceof Error ? error.name : "unknown";
    }
    if (failed === null) {
      this.#db.delete(drawFailures).where(eq(drawFailures.item, item)).run();
    } else {
      log.error("onboarding.brain_failed", { item, tries, error: failed });
      this.ctx.storage.transactionSync(() => {
        if (wait === undefined) {
          this.#db
            .delete(drawFailures)
            .where(eq(drawFailures.item, item))
            .run();
          this.#brainSettled(due.team, due.dueAt);
          return;
        }
        const after = new Date(clock() + wait).toISOString();
        this.#db
          .insert(drawFailures)
          .values({ item, tries, after })
          .onConflictDoUpdate({
            target: drawFailures.item,
            set: { tries, after },
          })
          .run();
      });
    }
    return item;
  }

  /**
   * The team claims and drawings that rest on someone's interview
   * (brain-intake.ts): what deleting it takes down (GRA-368). For staff and
   * the store alone; the Brain never names anyone.
   */
  sentFor(person: string): { record: string; type: string; team: string }[] {
    return this.#db
      .select({
        record: brainSent.record,
        type: brainSent.type,
        team: brainSent.team,
      })
      .from(brainSent)
      .where(eq(brainSent.person, person))
      .orderBy(asc(brainSent.type), asc(brainSent.record))
      .all();
  }

  /**
   * The interviews of the people who agreed to what was read back and
   * still take part: someone who withdrew is never counted again
   * (GRA-329), in a source's people or in a week's interviews.
   */
  #agreedInterviews(): { person: string; completedAt: string | null }[] {
    return this.#db
      .select({
        person: interviewStates.person,
        completedAt: interviewStates.completedAt,
      })
      .from(interviewStates)
      .leftJoin(
        participations,
        eq(participations.person, interviewStates.person)
      )
      .where(
        and(
          isNotNull(interviewStates.agreedAt),
          isNull(participations.withdrawnAt)
        )
      )
      .all();
  }

  /**
   * The teams whose results may be shown (`#teamShowsResults`, the one
   * rule a team's claims and drawings stand by too): on the list, taking
   * part, and someone in it told its work (GRA-1748, GRA-1987).
   */
  #teamsShowingResults(roster: Roster | null): string[] {
    const mayClaim = new Map<string, boolean>();
    return (roster?.teams ?? []).flatMap(({ id }) =>
      this.#teamShowsResults(id, { roster, mayClaim }) ? [id] : []
    );
  }

  /**
   * Each team whose interviews its claims and drawings cite: one source
   * for all of them (brain-intake.ts), with the day the first of its
   * people agreed, never who nor how many. Only while its results
   * may be shown (`#teamsShowingResults`), in the order of that day.
   */
  interviewSources(): {
    team: string;
    name: string;
    since: string;
  }[] {
    const roster = this.#roster();
    const states = this.#agreedInterviews();
    return this.#teamsShowingResults(roster)
      .flatMap((id) => {
        const team = roster?.teams.find((each) => each.id === id);
        const members = new Set(
          roster?.people
            .filter((person) => person.team === id)
            .map((person) => person.id)
        );
        const agreed = states.filter(({ person }) => members.has(person));
        const [since] = agreed
          .flatMap(({ completedAt }) =>
            completedAt === null ? [] : [dayOf(completedAt)]
          )
          .toSorted();
        return team === undefined || since === undefined
          ? []
          : [{ team: id, name: team.name, since }];
      })
      .toSorted(
        (a, b) => a.since.localeCompare(b.since) || a.team.localeCompare(b.team)
      );
  }

  /**
   * How many interviews the brain learned from, week by week, never who
   * gave them or on which day (GRA-1278): the interviews of the people who
   * agreed and still take part, in teams whose results may be shown
   * (`#teamsShowingResults`), by the Monday of the week each finished in.
   * A week of fewer than `minTeamShown` is left out, never added to
   * another week: no line stands for fewer people than a team's claim
   * needs, and a week a withdrawal takes below it goes without its rest
   * showing up elsewhere, where the difference would tell how many were
   * left.
   */
  interviewWeeks(): { week: string; interviews: number }[] {
    const roster = this.#roster();
    const showing = new Set(this.#teamsShowingResults(roster));
    const inShowing = new Set(
      (roster?.people ?? [])
        .filter((person) => showing.has(person.team))
        .map(({ id }) => id)
    );
    const byWeek = new Map<string, number>();
    for (const { person, completedAt } of this.#agreedInterviews()) {
      if (completedAt !== null && inShowing.has(person)) {
        const week = mondayOf(dayOf(completedAt));
        byWeek.set(week, (byWeek.get(week) ?? 0) + 1);
      }
    }
    return [...byWeek]
      .filter(([, count]) => count >= minTeamShown)
      .map(([week, count]) => ({ week, interviews: count }))
      .toSorted((a, b) => a.week.localeCompare(b.week));
  }

  /**
   * A team's pieces of work, as its map holds them, who is asked about
   * each, each as drawn from what its people agreed to, and how far it is
   * known: for staff, and for the drawing of each piece.
   */
  /** The pieces of work asked for more voices, by their onboarding ids. */
  #moreVoicesWanted(): Set<string> {
    return new Set(
      this.#db
        .select({ work: moreVoices.work })
        .from(moreVoices)
        .all()
        .map(({ work }) => work)
    );
  }

  /** The brain's id (`intakeIds.workflow`) of each piece of work, by its own id. */
  async #brainIdsOfWorks(): Promise<Map<string, string>> {
    const rows = this.#db
      .select({ id: works.id, team: works.team })
      .from(works)
      .all();
    return new Map(
      await Promise.all(
        rows.map(
          async ({ id, team }) =>
            [id, await intakeIds.workflow(team, id)] as const
        )
      )
    );
  }

  /**
   * Asks to hear more people about the piece of work the brain knows as
   * `brainWork`: whoever is asked about one of its team's work next is
   * asked about it first (`#askNewcomers`, a team's map drawn again).
   * The piece of work's own id, or null for one the onboarding has no
   * longer. Asking twice changes nothing.
   */
  async askMoreVoices(brainWork: string): Promise<string | null> {
    const ids = await this.#brainIdsOfWorks();
    const work = [...ids].find(([, brainId]) => brainId === brainWork)?.[0];
    if (work === undefined) {
      return null;
    }
    this.#db
      .insert(moreVoices)
      .values({ work, at: new Date().toISOString() })
      .onConflictDoNothing()
      .run();
    return work;
  }

  /**
   * The pieces of work more voices may be asked about, by the brain's ids:
   * those the onboarding holds (`held`), the only ones `askMoreVoices`
   * puts before the next newcomers, and of them those asked about
   * (`asked`). Read together, so what may be asked and what was are one.
   */
  async moreVoices(): Promise<{ held: string[]; asked: string[] }> {
    const wanted = this.#moreVoicesWanted();
    const ids = [...(await this.#brainIdsOfWorks())];
    return {
      held: ids.map(([, brainId]) => brainId),
      asked: ids.flatMap(([work, brainId]) =>
        wanted.has(work) ? [brainId] : []
      ),
    };
  }

  teamWorks(team: string): TeamWork[] {
    return this.#teamWorksOf(team).map(({ work }) => work);
  }

  /**
   * `teamWorks`, each with when each person it was drawn from had last
   * agreed as it was drawn (`agreed`): for the store alone.
   */
  #teamWorksOf(
    team: string
  ): { work: TeamWork; agreed: Record<string, string> }[] {
    const asked = this.#db.select().from(askedAbout).all();
    const rules = this.#rules();
    const byHand = this.#countedWorks();
    const roster = this.#roster();
    const lead = roster?.teams.find(({ id }) => id === team)?.lead ?? null;
    const away = new Set(
      roster?.people.filter((person) => person.away).map(({ id }) => id)
    );
    const drawings = new Map(
      this.#db
        .select(drawingColumns)
        .from(drawnWorks)
        .all()
        .map((row) => [row.work, row])
    );
    const settled = this.#settled();
    return this.#db
      .select()
      .from(works)
      .where(eq(works.team, team))
      .orderBy(asc(works.position))
      .all()
      .map((row) => {
        const doers = doersOf(row.doers);
        const stored = drawings.get(row.id);
        const drawn = drawingOf(stored?.drawn ?? null);
        const agreed = agreedOf(stored?.agreed ?? "{}");
        // Who it was drawn from, in the order they agreed.
        const told = (drawn?.from ?? []).toSorted((a, b) =>
          (heldFor(agreed, a) ?? "").localeCompare(heldFor(agreed, b) ?? "")
        );
        return {
          work: {
            id: row.id,
            name: row.name,
            local: row.local,
            one: row.one,
            many: row.many,
            doers,
            share: row.share,
            asked: asked
              .filter(({ work }) => work === row.id)
              .map(({ person }) => person),
            drawn,
            known: knownOf(
              drawn,
              {
                id: row.id,
                team,
                told,
                doers: doers.filter((id) => !away.has(id)),
                lead,
                holds: settled.get(row.id) ?? null,
                counted: byHand.has(row.id),
              },
              rules
            ),
          },
          agreed,
        };
      });
  }

  /** How the admin settled each piece of work told two ways, by its id. */
  #settled(): Map<string, SettleChoice> {
    return new Map(
      this.#db
        .select()
        .from(settledWorks)
        .all()
        .map(({ work, holds }) => [work, holds])
    );
  }

  /**
   * The pieces of work of the teams that take part, as drawn, with the
   * differences nobody could explain among them: what the review, and how
   * much of it is known, are read from.
   */
  async #reviewed(): Promise<{
    differences: Difference[];
    mapped: number;
    works: number;
    known: number;
  }> {
    // The Brain's id of each piece of work first, a hash of its own: what
    // follows reads the store in one go, with nothing awaited between.
    const brainIds = await this.#brainIdsOfWorks();
    const settled = this.#settled();
    // A difference shows only while the drawing it was checked in stands
    // (GRA-1987): one that fell (someone it rests on moved, went or took a
    // line back), or was never noted, shows none.
    const standing = new Set(
      this.#db
        .select({ workflow: brainDrawings.workflow })
        .from(brainDrawings)
        .where(standingDrawing)
        .all()
        .map(({ workflow }) => workflow)
    );
    const checked = new Map(
      this.#db
        .select()
        .from(checkedDifferences)
        .all()
        .map((row) => [row.work, row])
    );
    const differences: Difference[] = [];
    let mapped = 0;
    let all = 0;
    let known = 0;
    const roster = this.#roster();
    const showing = new Set(this.#teamsShowingResults(roster));
    for (const team of roster?.teams ?? []) {
      if (team.off) {
        continue;
      }
      // A team whose results may not be shown shows no difference either:
      // its intake checks none (`#teamIntake`), and one checked before
      // stays out until it may again (GRA-1084, GRA-1748).
      const heard = showing.has(team.id);
      for (const work of this.#worksStanding(team.id)) {
        all += 1;
        if (
          work.known.state === "complete" ||
          work.known.state === "variants"
        ) {
          known += 1;
        }
        const { drawn } = work;
        if (drawn === null || drawn.steps.length === 0) {
          continue;
        }
        mapped += 1;
        const { differs } = drawn;
        // Shown only when the brain's intake checked someone behind each
        // way, in this drawing, with nothing but how the work runs and
        // without a name in either (GRA-1084, GRA-1987), never who told
        // which.
        const check = checked.get(work.id);
        if (
          differs?.why === "conflict" &&
          heard &&
          standing.has(brainIds.get(work.id) ?? "") &&
          check?.drawnAt === drawn.at
        ) {
          differences.push({
            work: work.id,
            name: work.local === "" ? work.name : work.local,
            team: team.name,
            way: check.way,
            other: check.other,
            holds: settled.get(work.id) ?? null,
          });
        }
      }
    }
    return { differences, mapped, works: all, known };
  }

  /**
   * What needs the company's admin at the end: the steps people told two
   * ways and nobody could say why, settled or not, and how many pieces of
   * work are mapped. Never who told which way.
   */
  async review(): Promise<OnboardingReview> {
    const { differences, mapped } = await this.#reviewed();
    return { differences, mapped };
  }

  /**
   * How much of the review is in, 0 to 1, for what Grasp knows: half how
   * much of what needs the admin is settled, half how much of the work is
   * known. Nothing counts before any piece of work is drawn.
   */
  async reviewKnown(): Promise<number> {
    const { differences, mapped, works: all, known } = await this.#reviewed();
    if (mapped === 0) {
      return 0;
    }
    const settled = differences.filter(({ holds }) => holds !== null).length;
    return (
      0.5 * (differences.length === 0 ? 1 : settled / differences.length) +
      0.5 * (known / all)
    );
  }

  /**
   * Settles a piece of work told two ways that nobody could explain: both
   * ways kept, or which way holds. It can be settled again another way.
   * Null when nothing about it needs settling.
   */
  async settle(
    work: string,
    holds: SettleChoice,
    by: AuditActor
  ): Promise<OnboardingReview | null> {
    const { differences } = await this.#reviewed();
    const open = differences.some((difference) => difference.work === work);
    if (!open) {
      return null;
    }
    const at = new Date().toISOString();
    this.ctx.storage.transactionSync(() => {
      this.#db
        .insert(settledWorks)
        .values({ work, holds, at })
        .onConflictDoUpdate({ target: settledWorks.work, set: { holds, at } })
        .run();
      this.#changed(by, "onboarding.work.settled", { holds });
    });
    this.#deliverAudit();
    return await this.review();
  }

  /** The list after `change`, held to the roster's rules; or why it can't be. */

  /**
   * Every piece of work, team by team in the roster's order, as staff see
   * it (GRA-377): as its team's map holds it, with its drawing, whether
   * someone agreed to more since, this organization's rules and the
   * pieces Grasp counts as known by hand.
   */
  staffWorks(): StaffWorks {
    const roster = this.#roster();
    const order = new Map(roster?.teams.map(({ id }, index) => [id, index]));
    const due = new Set(this.#worksToDraw(Date.now()).map(({ id }) => id));
    const drawings = new Map(
      this.#db
        .select({ work: drawnWorks.work, drawn: drawnWorks.drawn })
        .from(drawnWorks)
        .all()
        .map(({ work, drawn }) => [work, drawingOf(drawn)])
    );
    const all = this.#db
      .select()
      .from(works)
      .all()
      .filter(({ team }) => order.has(team))
      .toSorted(
        (a, b) =>
          (order.get(a.team) ?? 0) - (order.get(b.team) ?? 0) ||
          a.position - b.position
      )
      .map((row): WorkRecord => ({
        id: row.id,
        team: row.team,
        name: row.name,
        local: row.local,
        item: [row.one, row.many],
        doers: doersOf(row.doers),
        share: row.share,
        from: "lead",
        drawn: drawings.get(row.id) ?? null,
        stale: due.has(row.id),
      }));
    const ids = new Set(all.map(({ id }) => id));
    return {
      works: all,
      rules: this.#rules(),
      counted: [...this.#countedWorks()].filter((id) => ids.has(id)),
    };
  }

  /**
   * Sets when a piece of work counts as known here; null takes the
   * starting values back. In the log and the audit log with the values.
   */
  setRules(rules: OrgRules | null, by: AuditActor): void {
    this.ctx.storage.transactionSync(() => {
      this.#db
        .update(onboarding)
        .set({ rules: rules === null ? null : JSON.stringify(rules) })
        .where(eq(onboarding.id, 1))
        .run();
      this.#changed(
        by,
        rules === null ? "onboarding.rules.reset" : "onboarding.rules.set",
        rules === null ? {} : { ...rules }
      );
    });
    this.#deliverAudit();
  }

  /**
   * Counts a piece of work as known by hand, or leaves it to the rules
   * again. False when there is no such piece of work.
   */
  countAsKnown(work: string, known: boolean, by: AuditActor): boolean {
    return this.ctx.storage.transactionSync(() => {
      const [row] = this.#db
        .select({ id: works.id })
        .from(works)
        .where(eq(works.id, work))
        .all();
      if (row === undefined) {
        return false;
      }
      if (known) {
        this.#db
          .insert(countedWorks)
          .values({ work, at: new Date().toISOString(), by: whoIs(by) })
          .onConflictDoNothing()
          .run();
      } else {
        this.#db.delete(countedWorks).where(eq(countedWorks.work, work)).run();
      }
      this.#changed(
        by,
        known ? "onboarding.work.counted" : "onboarding.work.uncounted",
        { work }
      );
      return true;
    });
  }

  /**
   * Draws a piece of work again from everything its people agreed to, as
   * though none of it was drawn yet, at the next alarm: what was drawn
   * stays until the new drawing replaces it, and one that kept failing is
   * tried again at once. Says when there is no such piece of work, or
   * nothing it could be drawn from.
   */
  async drawWorkAgain(
    work: string,
    by: AuditActor
  ): Promise<"drawing" | "no_work" | "nothing"> {
    const due = this.ctx.storage.transactionSync(() => {
      const known = this.#db
        .select({ id: works.id })
        .from(works)
        .where(eq(works.id, work))
        .all();
      if (known.length === 0) {
        return "no_work";
      }
      const [row] = this.#db
        .select({
          agreed: drawnWorks.agreed,
          verification: drawnWorks.verification,
        })
        .from(drawnWorks)
        .where(eq(drawnWorks.work, work))
        .all();
      if (row !== undefined) {
        this.#db
          .update(drawnWorks)
          .set({ agreed: "{}", verification: null })
          .where(eq(drawnWorks.work, work))
          .run();
      }
      this.#db
        .delete(drawFailures)
        .where(eq(drawFailures.item, `work:${work}`))
        .run();
      const isDue = this.#worksToDraw(Date.now()).some(({ id }) => id === work);
      if (!isDue) {
        // Nothing to draw it from: as it was.
        if (row !== undefined) {
          this.#db
            .update(drawnWorks)
            .set(row)
            .where(eq(drawnWorks.work, work))
            .run();
        }
        return "nothing";
      }
      this.#changed(by, "onboarding.work.redraw", { work });
      return "drawing";
    });
    if (due === "drawing") {
      this.#deliverAudit();
      await this.#armDrawing();
    }
    return due;
  }

  /**
   * Deletes someone's interview, for the account it belongs to, at any
   * time their link opens for it: what they said, and everything drawn from it,
   * is gone at once (`#forget`), and a copy left open elsewhere can't save
   * it back. Only the onboarding's own log has it (`#forget`), never the
   * audit log: its moment would tell the admin whose it was.
   */
  async deleteInterview(
    account: string,
    now: string = new Date().toISOString()
  ): Promise<LinkActed<{ deleted: true }>> {
    return await this.#fallenFirst(
      async (again) => await this.#deleteInterviewOnce(account, now, !again)
    );
  }

  /**
   * `deleteInterview`, once: made again by `#fallenFirst` while claims
   * fall, then not counted (`asCall`) against the link's calls a second time.
   */
  async #deleteInterviewOnce(
    account: string,
    now: string,
    asCall: boolean
  ): Promise<LinkActed<{ deleted: true }>> {
    const found = this.#onLink({ account }, now, "delete", asCall);
    if (!found.ok) {
      return found;
    }
    const { person, link } = found.value;
    const work = this.#linkWork(person.id);
    const forgetting = this.ctx.storage.transactionSync(() => {
      const queued = this.#forget(
        person.id,
        now,
        "interview.deleted",
        interviewee
      );
      this.#db
        .update(links)
        .set({ deletedAt: now, version: link.version + 1 })
        .where(eq(links.person, person.id))
        .run();
      return queued;
    });
    await this.#afterForget(forgetting);
    return acted(work, answered({ deleted: true }));
  }

  /**
   * A new start for someone whose interview went wrong: what they said
   * goes, and the link belongs to no account again, nor to the address it
   * went to: the next account whose address is the list's now opens it
   * (`#heldAt`), so a link that went to a wrong address, and was opened
   * there, is theirs again once the list is put right. Staff do it, as the
   * person asks; the audit log has that they did, not for whom.
   */
  async newStart(person: string, by: AuditActor): Promise<boolean> {
    return await this.#fallenFirst(
      async () => await this.#newStartOnce(person, by)
    );
  }

  /** `newStart`, once: made again by `#fallenFirst` while claims fall. */
  async #newStartOnce(person: string, by: AuditActor): Promise<boolean> {
    const link = this.#unerasedLink(person);
    if (link === undefined) {
      return false;
    }
    const now = new Date().toISOString();
    const forgetting = this.ctx.storage.transactionSync(() => {
      const queued = this.#forget(
        person,
        now,
        "interview.new_start",
        whoIs(by)
      );
      this.#db
        .update(links)
        .set({
          account: null,
          sentTo: null,
          deletedAt: null,
          version: link.version + 1,
        })
        .where(eq(links.person, person))
        .run();
      this.#changed(by, "onboarding.interview.restarted", {});
      return queued;
    });
    this.#deliverAudit();
    // The new start is made: failing it now would have the same command,
    // given again, start anew a second time and take what was said since.
    try {
      await this.#afterForget(forgetting);
    } catch (error) {
      log.error("onboarding.after_forget_failed", {
        error: error instanceof Error ? error.name : "unknown",
      });
    }
    return true;
  }

  /**
   * Sends every mail of someone's that failed again, from its first try,
   * to their address as the roster has it now: staff do it once what
   * stopped it is put right, an address the admin corrected among it.
   * Their link with the reminder, when both failed: the link is what the
   * company's admin is told failed (`#linkMailFailed`), so it must go too.
   * A reminder only while it is still owed (`#reminderOwed`): never to
   * someone who finished, withdrew or deleted their interview since it
   * failed. The audit log has that staff did, never for whom nor which
   * mail: the admin reads it, and a reminder goes only to whoever hasn't
   * finished. Says why when nothing goes: none failed, they have no
   * address now, or what failed was a reminder no longer owed.
   */
  sendAgain(
    person: string,
    by: AuditActor
  ): "sent" | "none_failed" | "no_address" | "not_owed" {
    const failed = mailAbout(this.ctx.storage.sql, person).filter(
      ({ state }) => state === "failed"
    );
    // Where the deployment sends no mail, there is nothing to send again.
    if (failed.length === 0 || !mailSends(this.env)) {
      return "none_failed";
    }
    const to = this.#roster()?.people.find(({ id }) => id === person)?.email;
    if (to === undefined || to === "") {
      return "no_address";
    }
    const owed = this.#reminderOwed(person);
    const again = failed.filter(
      ({ key }) => owed || !key.startsWith("reminder/")
    );
    if (again.length === 0) {
      return "not_owed";
    }
    this.ctx.storage.transactionSync(() => {
      this.#queueFailedAgain(person, again, to, by);
      this.#changed(by, "onboarding.mail.resent", {});
    });
    this.#deliverAudit();
    this.#deliverMailSoon();
    // A send-again to a second address ended a link: owed at once.
    this.#decideInterviews();
    return "sent";
  }

  /**
   * Queues `person`'s `failed` mails again, from their first try, to `to`,
   * in the caller's transaction: all due at once, so they go in the order
   * they were first queued. The onboarding's own log has each.
   */
  #queueFailedAgain(
    person: string,
    failed: readonly { key: string }[],
    to: string,
    by: AuditActor
  ): void {
    // None where the deployment sends no mail: the mail stays as it is.
    if (!mailSends(this.env)) {
      return;
    }
    const now = new Date().toISOString();
    for (const { key } of failed) {
      const [kind = "mail"] = key.split("/");
      if (kind === "link" || kind === "reminder") {
        this.#linkWentTo(person, to);
      }
      queueAgain(this.ctx.storage.sql, key, to, Date.parse(now));
      this.#noted(person, `mail.${kind}.again`, now, whoIs(by));
    }
  }

  /**
   * The company's admin corrects the address of someone whose link mail
   * failed for good (`LinkToSend.mailFailed`), theirs alone, and their
   * mail goes again to it at once: what the admin otherwise does by saving
   * the whole list and asking Grasp's staff to send again. Only for
   * someone the admin is told of already: anyone else's address changes
   * with the list. An address kept out (an erased person's, `#keptOff`)
   * goes on no entry, here as in a save. The audit log has whose, never
   * the address.
   */
  async correctAddress(
    person: string,
    email: string,
    by: AuditActor
  ): Promise<"sent" | "not_found" | "none_failed" | "kept_out"> {
    // Hashed first: a transaction can't wait on one; and what a link mail says.
    const hashes = await this.#hashesOf([email]);
    const said = await this.#mailContext();
    const done = this.ctx.storage.transactionSync(() => {
      if (!this.#onRoster(person) || this.#erased(person)) {
        return "not_found";
      }
      const before = this.#roster();
      const { plan } = this.#row();
      // Someone on the list without an address (none, or one that wasn't one) gets theirs too:
      // their link otherwise only ever reached them by hand (a simulated run, 2026-11-28).
      const missing =
        before?.people.find(({ id }) => id === person)?.email === "";
      const failed = this.#linkMailFailed(person);
      // A link out that no mail carried and the admin never took: Grasp
      // emails it now, where it sends mail (a sender that came after it
      // went out), never by itself.
      const unsent = mailSends(this.env) && this.#linkUnsent(person);
      if (!failed && !missing && !unsent) {
        return "none_failed";
      }
      if (this.#keptOff([{ id: person, email }], hashes).has(person)) {
        return "kept_out";
      }
      this.#db.update(people).set({ email }).where(eq(people.id, person)).run();
      if (failed && !mailSends(this.env)) {
        // Failed while a sender was there, which is gone: Grasp sends it
        // no more, so the mail that failed goes, and the link, no mail
        // having carried it, is the admin's to send to the address now on
        // the list (`#unsent`).
        this.ctx.storage.sql.exec(
          "DELETE FROM mail_outbox WHERE about = ? AND state = 'failed'",
          person
        );
        this.#unsent(person);
      } else if (failed) {
        const owed = this.#reminderOwed(person);
        this.#queueFailedAgain(
          person,
          mailAbout(this.ctx.storage.sql, person).filter(
            ({ key, state }) =>
              state === "failed" && (owed || !key.startsWith("reminder/"))
          ),
          email,
          by
        );
      } else {
        // Their link, if it is out already, goes to the address now.
        const [out] = this.#db
          .select({ sentAt: links.sentAt })
          .from(links)
          .where(eq(links.person, person))
          .all();
        const roster = this.#roster();
        if (out !== undefined && roster !== null && plan !== null) {
          // Queued now, marked as the link it carries: a mail waits a day
          // at most from when it is queued (mail-outbox.ts).
          this.#queuePersonMail(
            { roster, plan, said, person, sentAt: out.sentAt },
            "link",
            new Date().toISOString()
          );
        }
      }
      this.#changed(by, "onboarding.address.corrected", { person }, person);
      return "sent";
    });
    if (done === "sent") {
      this.#deliverAudit();
      this.#deliverMailSoon();
      // A mail to a second address ended a link: owed at once.
      this.#decideInterviews();
    }
    return done;
  }

  /**
   * The company's admin nudges a team: Grasp's reminder goes, now, to
   * everyone in it who is owed one (`owesReminder`: asked, with an
   * address, not finished, not withdrawn). The admin's own doing, apart
   * from the one reminder Grasp sends by itself: it neither uses that up
   * (`links.remindedAt`) nor waits for it. So nobody is mailed over and
   * over, a team takes one nudge a day. The audit log has the team and
   * how many. None where the deployment sends no mail (`mailSends`).
   */
  async nudge(
    team: string,
    by: AuditActor,
    now: string = new Date().toISOString()
  ): Promise<
    | { mailed: number }
    | "no_team"
    | "not_now"
    | "nudged_today"
    | "nobody"
    | "no_mail"
  > {
    const said = await this.#mailContext();
    const roster = this.#roster();
    const { plan } = this.#row();
    if (roster?.teams.some(({ id, off }) => id === team && !off) !== true) {
      return "no_team";
    }
    if (!mailSends(this.env)) {
      return "no_mail";
    }
    if (plan === null || !this.isOpen() || dayOf(now) > closesOn(plan)) {
      return "not_now";
    }
    const day = dayOf(now);
    const [row] = this.#db
      .select({ nudgedOn: teams.nudgedOn })
      .from(teams)
      .where(eq(teams.id, team))
      .all();
    if (row?.nudgedOn === day) {
      return "nudged_today";
    }
    const due = this.#owedReminders(roster).filter(
      ({ person }) =>
        roster.people.find(({ id }) => id === person)?.team === team
    );
    if (due.length === 0) {
      return "nobody";
    }
    this.ctx.storage.transactionSync(() => {
      for (const { person, sentAt } of due) {
        this.#queuePersonMail(
          { roster, plan, said, person, sentAt },
          "reminder",
          now,
          `nudge-${day}`
        );
        this.#noted(person, "interview.nudged", now, whoIs(by));
      }
      this.#db
        .update(teams)
        .set({ nudgedOn: day })
        .where(eq(teams.id, team))
        .run();
      this.#changed(by, "onboarding.team.nudged", {
        team,
        count: due.length,
      });
    });
    this.#deliverAudit();
    this.#deliverMailSoon();
    // A reminder to a second address ended a link: owed at once.
    this.#decideInterviews();
    return { mailed: due.length };
  }

  /**
   * How the interviews are going, for the page the company's admin watches
   * them on: what `view()` tells them of each team that takes part
   * (`progressOf`, as of the start of today), and beside it how many are under way,
   * the talks finished day by day, which team is quiet, and whose link
   * mail failed (`linksToSend`). Null before the list and the plan are in.
   */
  campaign(
    now: string = new Date().toISOString()
  ): Omit<Campaign, "known" | "threshold" | "ready"> | null {
    const roster = this.#roster();
    const { plan } = this.#row();
    if (roster === null || plan === null) {
      return null;
    }
    const today = dayOf(now);
    const states = this.#interviews();
    const counts = this.#counts();
    const progress = progressOf(roster, states, counts, now);
    const everAsked = this.#db.select().from(countedPeople).all();
    const nudged = new Map(
      this.#db
        .select({ id: teams.id, nudgedOn: teams.nudgedOn })
        .from(teams)
        .all()
        .map(({ id, nudgedOn }) => [id, nudgedOn])
    );
    const running = this.isOpen() && today <= closesOn(plan);
    const led = new Set(
      roster.teams.filter(({ lead }) => lead !== null).map(({ id }) => id)
    );
    // Whose links wait for their lead now, as `releaseDue` decides it: none
    // goes out at all while the interviews are paused or the agreements
    // aren't in, and the admin can't send them once the interviews closed
    // (`openTeamLinks`).
    const facts = this.#linkFacts();
    const open = this.isOpen();
    const holdOfTeam = (team: string): TeamHold | null => {
      const hold =
        today > closesOn(plan)
          ? null
          : teamHold(roster, plan, facts, team, now);
      return hold === null || open ? hold : { why: "stopped" };
    };
    const shown = progress.teams
      .filter(({ off }) => !off)
      .map((team): CampaignTeam => {
        const before = counts.filter(
          (count) => count.team === team.id && count.day < today
        );
        // Under way as the day began: started before today, and not finished before it.
        const inProgress = everAsked.filter(({ person, team: asked }) => {
          const state = states.get(person);
          const started = state?.startedAt ?? null;
          const completed = state?.completedAt ?? null;
          return (
            asked === team.id &&
            started !== null &&
            dayOf(started) < today &&
            (completed === null || dayOf(completed) >= today)
          );
        }).length;
        const finished = before.reduce((sum, { talked }) => sum + talked, 0);
        const byDay = Array.from({ length: plan.days }, () => 0);
        for (const { day, talked } of before) {
          const at = Math.min(
            Math.max(daysBetween(plan.start, day), 0),
            plan.days - 1
          );
          byDay[at] = (byDay[at] ?? 0) + talked;
        }
        const [first] = before
          .filter(({ asked }) => asked > 0)
          .map(({ day }) => day)
          .toSorted();
        // A team that takes part has its numbers (`progressOf`).
        const asked = team.asked ?? 0;
        const talked = team.talked ?? 0;
        return {
          id: team.id,
          name: team.name,
          led: led.has(team.id),
          leadTalked: team.leadTalked,
          asked,
          talked,
          inProgress,
          notStarted: Math.max(asked - talked - inProgress, 0),
          byDay,
          // The reminder's own wait: by then whoever meant to start has.
          quiet:
            running &&
            first !== undefined &&
            today >= addWorkingDays(first, remindAfterWorkingDays) &&
            finished === 0 &&
            inProgress === 0,
          held: holdOfTeam(team.id),
        };
      });
    const teamName = new Map(roster.teams.map(({ id, name }) => [id, name]));
    const erased = this.#erasedPeople();
    // Everyone's link mail read once.
    const linkMails = this.#linkMails();
    return {
      start: plan.start,
      days: plan.days,
      closes: closesOn(plan),
      today,
      asked: progress.asked,
      talked: progress.talked,
      leads: progress.leads,
      leadsTalked: progress.leadsTalked,
      teams: shown,
      asks: [
        // A quiet team's one press is Grasp's reminder: none to ask for
        // where the deployment sends no mail.
        ...shown
          .filter(({ quiet }) => quiet && mailSends(this.env))
          .map((team): CampaignAsk => ({
            kind: "quiet",
            team: team.id,
            name: team.name,
            waiting: team.asked,
            nudged: nudged.get(team.id) === today,
          })),
        ...roster.people
          .filter(
            (person) =>
              !erased.has(person.id) && linkMails.get(person.id) === "failed"
          )
          .map((person): CampaignAsk => ({
            kind: "mail",
            person: person.id,
            name: person.name,
            team: teamName.get(person.team) ?? "",
            email: person.email,
          })),
      ],
    };
  }

  /**
   * Whether `person` is still owed their reminder now (`owesReminder`),
   * reading only what the rule needs of them: when a failed reminder is
   * sent again, and again as it goes (`#mailWanted`), since they may have
   * finished in between.
   */
  #reminderOwed(person: string): boolean {
    const [one] = this.#db
      .select()
      .from(people)
      .where(eq(people.id, person))
      .all();
    if (one === undefined) {
      return false;
    }
    // Their team alone: all `takingPart` reads of the roster.
    const theirs = this.#db
      .select()
      .from(teams)
      .where(eq(teams.id, one.team))
      .all();
    const [link] = this.#db
      .select({ deletedAt: links.deletedAt })
      .from(links)
      .where(eq(links.person, person))
      .all();
    const [state] = this.#db
      .select({ completedAt: interviewStates.completedAt })
      .from(interviewStates)
      .where(eq(interviewStates.person, person))
      .all();
    return owesReminder({
      takingPart: takingPart({ teams: theirs, people: [one] }, one),
      email: one.email,
      link,
      completed: (state?.completedAt ?? null) !== null,
      withdrawn: this.#withdrawnAt(person) !== null,
    });
  }

  /** Whether a mail about to go still should: a reminder only while it is owed. */
  #mailWanted({ key, about }: { key: string; about: string | null }): boolean {
    return (
      !key.startsWith("reminder/") ||
      (about !== null && this.#reminderOwed(about))
    );
  }

  /**
   * People whose link went out, and when: for the links themselves
   * (GRA-287) and the admin's list. Not an erased link, nor the one
   * erasure wrote for someone never sent one; `#linkFacts` still counts
   * both as sent, so neither goes again.
   */
  sentLinks(): { person: string; sentAt: string }[] {
    return this.#db
      .select({ person: links.person, sentAt: links.sentAt })
      .from(links)
      .where(isNull(links.erasedAt))
      .orderBy(asc(links.sentAt), asc(links.person))
      .all();
  }

  /**
   * Everyone who takes part, or whose link is out, in the roster's order,
   * with their link once it is out: for the company's admin to send
   * themselves. A link is new to them until they take it. Not whoever
   * core erased: their link is closed for good (`#erasedPeople`).
   */
  linksToSend(): LinkToSend[] {
    const roster = this.#roster();
    if (roster === null) {
      return [];
    }
    const out = new Map(
      this.#db
        .select({ person: links.person, takenAt: links.takenAt })
        .from(links)
        .all()
        .map(({ person, takenAt }) => [person, takenAt])
    );
    const teamName = new Map(roster.teams.map(({ id, name }) => [id, name]));
    const erased = this.#erasedPeople();
    const listed = roster.people.filter(
      (person) =>
        !erased.has(person.id) &&
        (takingPart(roster, person) || out.has(person.id))
    );
    // Everyone's link mail read once: the list can be thousands.
    const mails = this.#linkMails();
    return listed.map((person) => {
      const taken = out.get(person.id);
      const mail = mails.get(person.id);
      return {
        person: person.id,
        name: person.name,
        team: teamName.get(person.team) ?? "",
        email: person.email,
        path: taken === undefined ? null : interviewPagePath,
        fresh: taken !== undefined && Onboarding.#unsentLink(taken, mail),
        mailFailed: mail === "failed",
      };
    });
  }

  /**
   * The admin took these people's links to send: those out and new are
   * new no more. The audit log has how many, never whose. Returns how
   * many were new.
   */
  linksTaken(persons: readonly string[], by: AuditActor): number {
    if (persons.length === 0) {
      return 0;
    }
    const now = new Date().toISOString();
    const taken = this.ctx.storage.transactionSync(() => {
      let count = 0;
      // A few at a time: a query binds a hundred values at most.
      for (let at = 0; at < persons.length; at += takenPage) {
        count += this.#db
          .update(links)
          .set({ takenAt: now })
          .where(
            and(
              inArray(links.person, persons.slice(at, at + takenPage)),
              isNull(links.takenAt),
              isNull(links.erasedAt)
            )
          )
          .returning({ person: links.person })
          .all().length;
      }
      if (count > 0) {
        this.#changed(by, "onboarding.links.taken", { count });
      }
      return count;
    });
    if (taken > 0) {
      this.#deliverAudit();
    }
    return taken;
  }

  /** Counts one model call for the day it ends on. */
  meter(took: Took, at: string = new Date().toISOString()): void {
    const day = at.slice(0, 10);
    const add = {
      calls: 1,
      tokensIn: counted(took.tokensIn),
      tokensCached: counted(took.tokensCached),
      tokensOut: counted(took.tokensOut),
      seconds: counted(took.seconds),
    };
    this.#db
      .insert(usage)
      .values({ day, purpose: took.purpose, model: took.model, ...add })
      .onConflictDoUpdate({
        target: [usage.day, usage.purpose, usage.model],
        set: {
          calls: sql`${usage.calls} + 1`,
          tokensIn: sql`${usage.tokensIn} + ${add.tokensIn}`,
          tokensCached: sql`${usage.tokensCached} + ${add.tokensCached}`,
          tokensOut: sql`${usage.tokensOut} + ${add.tokensOut}`,
          seconds: sql`${usage.seconds} + ${add.seconds}`,
        },
      })
      .run();
  }

  /**
   * Whom a line said on someone's link is for, for the account it belongs
   * to, while their interview may be saved: `link:<person>`, the key its
   * voice is counted under (`countVoice`), and the seconds said under it
   * today. Counted within the link's limit, as every call on it. The
   * line asked for is noted by its cache key (`stored`) in this same call,
   * so no erasure lands between finding the link open and the note
   * (`#noteSpoken`).
   */
  speechOnLink(
    account: string,
    stored: string,
    budget: number,
    now: string = new Date().toISOString()
  ): LinkAnswer<{ who: string; said: number }> {
    const found = this.#voiceOnLink(account, now);
    if (found.ok) {
      const { who, said } = found.value;
      this.#noteSpoken(who, stored, said < budget);
    }
    return found;
  }

  /** `speechOnLink`'s checks, noting nothing: whom the link's voice is for, and what was said under it today. */
  #voiceOnLink(
    account: string,
    now: string
  ): LinkAnswer<{ who: string; said: number }> {
    const found = this.#onLink({ account }, now, "save");
    if (!found.ok) {
      return found;
    }
    const { person } = found.value;
    // The interviewer's voice reads what this is before they agree to take
    // part, so it doesn't wait for that; once they withdrew it says nothing.
    if (this.#withdrawnAt(person.id) !== null) {
      return refused("interview.withdrawn");
    }
    const who = `${linkWho}${person.id}`;
    return answered({ who, said: this.voiceSaid(who, now) });
  }

  /**
   * The seconds of voice said for the admin `who` today, noting the line
   * asked for, by its cache key (`stored`), as it is (`#noteSpoken`).
   */
  speechForAdmin(who: string, stored: string, budget: number): number {
    const said = this.voiceSaid(who);
    this.#noteSpoken(who, stored, said < budget);
    return said;
  }

  /**
   * Notes that the voice was asked to say, for `who`, the text whose cache
   * key is `stored` (speech-cache.ts `storedKeyOf`: a hash, never the
   * words): what erasing anything of theirs takes out of the cache, as
   * said, a sentence or a story at a time (GRA-1897). Only for a line
   * that may be said (`sayable`): one past the day's budget is said only
   * from the cache, where a line said before, and noted then, is kept.
   */
  #noteSpoken(who: string, stored: string, sayable: boolean): void {
    if (sayable) {
      this.#db
        .insert(spokenKeys)
        .values({ who, key: stored })
        .onConflictDoNothing()
        .run();
    }
  }

  /**
   * Whether the line `stored` is still noted as said for `who`: false once
   * something of theirs was erased since it was asked for, so a line the
   * voice said meanwhile is taken out again (speech.ts).
   */
  stillNoted(who: string, stored: string): boolean {
    return (
      this.#db
        .select({ key: spokenKeys.key })
        .from(spokenKeys)
        .where(and(eq(spokenKeys.who, who), eq(spokenKeys.key, stored)))
        .all().length > 0
    );
  }

  /**
   * Takes everything the voice said for the admin `user` out of the cache,
   * as erasing them as a person does (person-erasure.ts). Otherwise their
   * notes are bounded by their voice budget (an hour of new speech a
   * day) and go with the kickoff's deletion.
   */
  async forgetSpokenForAdmin(user: string): Promise<void> {
    const forgetting = this.ctx.storage.transactionSync(() =>
      this.#queueSpokenBy(eq(spokenKeys.who, `${adminWho}${user}`))
    );
    // Armed first, as `#afterForget` is: the alarm takes whatever this
    // call doesn't, though the object goes before it is done.
    if (forgetting.length > 0) {
      await this.#armDrawing();
    }
    await this.forgetLinesNow(forgetting);
  }

  /** Seconds of voice said for `who` today. */
  voiceSaid(who: string, now: string = new Date().toISOString()): number {
    const [row] = this.#db
      .select({ seconds: voiceUse.seconds })
      .from(voiceUse)
      .where(and(eq(voiceUse.who, who), eq(voiceUse.day, now.slice(0, 10))))
      .all();
    return row?.seconds ?? 0;
  }

  /**
   * Counts a line said for `who`: its seconds today, which its budget
   * goes by, and the onboarding's use of voice by purpose (`meter`).
   * The days before today go.
   */
  countVoice(
    who: string,
    purpose: Took["purpose"],
    seconds: number,
    now: string = new Date().toISOString()
  ): void {
    this.ctx.storage.transactionSync(() => {
      this.#countSeconds(who, { purpose, model: "voice", seconds }, now);
    });
  }

  /**
   * Whom a live transcription on someone's link is for, for the account
   * it belongs to, while their interview may be saved, as a line said is
   * (`speechOnLink`): the key what is heard is counted under, the seconds
   * heard under it today, and the person, for the onboarding's own log.
   */
  transcriptionOnLink(
    account: string,
    now: string = new Date().toISOString()
  ): LinkAnswer<{
    who: string;
    heard: number;
    person: string;
    participatedAt: string;
  }> {
    const found = this.#voiceOnLink(account, now);
    if (!found.ok) {
      return found;
    }
    const who = heardKey(found.value.who);
    const person = found.value.who.slice(linkWho.length);
    // Nothing they say is heard before they agreed to take part.
    const taking = this.#participation(person);
    if (!taking.ok) {
      return taking;
    }
    return answered({
      who,
      heard: this.voiceSaid(who, now),
      person,
      participatedAt: taking.value,
    });
  }

  /**
   * Whether a live transcription open on someone's link may go on, as it
   * might open (`transcriptionOnLink`): checked again while it is open,
   * so it doesn't count as a call on the link.
   */
  transcriptionStill(
    account: string,
    now: string = new Date().toISOString()
  ): LinkAnswer<null> {
    const found = this.#onLink({ account }, now, "save", false);
    if (!found.ok) {
      return found;
    }
    const { person } = found.value;
    // Withdrawing stops what is being heard, too.
    const taking = this.#participating(person.id);
    if (taking !== null) {
      return refused(taking);
    }
    return answered(null);
  }

  /**
   * Seconds heard by live transcription today for someone signed in, by
   * their user ID alone: one count a person, whatever their role and
   * whatever it was heard for.
   */
  heardForUser(
    userId: string,
    now: string = new Date().toISOString()
  ): { who: string; heard: number } {
    const who = heardKey(`user:${userId}`);
    return { who, heard: this.voiceSaid(who, now) };
  }

  /**
   * Opens a live transcription for `who`: holds the seconds it may hear
   * against `who`'s budget for today, at once, so sockets opened side by
   * side share one budget rather than each finding it untouched, and a
   * socket whose close is never counted keeps what it held. With a
   * `note`, the onboarding's own: on someone's link it is noted in the
   * onboarding's own log, which only staff read, never in the audit log;
   * for Grasp's staff
   * in the audit log, with the session's ID and nothing heard. Without
   * one, a member's dictation, only the seconds are held. The seconds
   * held, and the day they are held on; none, and nothing noted, when the
   * budget is spent.
   */
  transcriptionOpened(
    session: {
      who: string;
      budget: number;
      most: number;
      note?: TranscriptionSessionNote;
    },
    now: string = new Date().toISOString()
  ): { held: number; day: string } {
    const day = now.slice(0, 10);
    const { note } = session;
    const audited = note !== undefined && note.person === undefined;
    const held = this.ctx.storage.transactionSync(() => {
      const left = session.budget - this.voiceSaid(session.who, now);
      const most = Math.floor(Math.min(left, session.most));
      if (most <= 0) {
        return 0;
      }
      this.#db.delete(voiceUse).where(lt(voiceUse.day, day)).run();
      this.#db
        .insert(voiceUse)
        .values({ who: session.who, day, seconds: most })
        .onConflictDoUpdate({
          target: [voiceUse.who, voiceUse.day],
          set: { seconds: sql`${voiceUse.seconds} + ${most}` },
        })
        .run();
      if (note?.person !== undefined) {
        this.#noted(note.person, "transcription.opened", now);
      } else if (note !== undefined) {
        this.#changed(note.by, "onboarding.transcription.opened", {
          session: note.id,
        });
      }
      return most;
    });
    if (held > 0 && audited) {
      this.#deliverAudit();
    }
    return { held, day };
  }

  /**
   * Counts a live transcription once it closed: what it held and isn't
   * charged given back to `who`'s budget on the day it was held
   * (`transcriptionOpened`). Charged is what it heard in whole seconds,
   * rounded up, as the model gateway charges and audits each socket
   * (models.ts `chargedSeconds`), and a second at least: every socket
   * opened may be an upstream session and a model call in the audit log
   * however little it heard, so opening and closing them runs out of the
   * day's budget too, after as many sockets as it has seconds. The
   * onboarding's own (`noted`) has the
   * seconds of audio it heard counted in the onboarding's use, and is
   * noted as it was opened, with how it ended; a member's dictation is
   * neither. Never anything heard.
   */
  transcriptionClosed(
    session: {
      who: string;
      seconds: number;
      held: number;
      day: string;
      noted?: {
        note: TranscriptionSessionNote;
        purpose: Took["purpose"];
        ended: string;
      };
    },
    now: string = new Date().toISOString()
  ): void {
    const seconds = Math.min(counted(session.seconds), session.held);
    const charged = Math.min(Math.max(Math.ceil(seconds), 1), session.held);
    const back = session.held - charged;
    const { noted } = session;
    const audited = noted !== undefined && noted.note.person === undefined;
    this.ctx.storage.transactionSync(() => {
      if (back > 0) {
        this.#db
          .update(voiceUse)
          .set({ seconds: sql`max(${voiceUse.seconds} - ${back}, 0)` })
          .where(
            and(eq(voiceUse.who, session.who), eq(voiceUse.day, session.day))
          )
          .run();
      }
      if (noted === undefined) {
        return;
      }
      const { note, purpose, ended } = noted;
      this.meter({ purpose, model: "transcription", seconds }, now);
      if (note.person === undefined) {
        this.#changed(note.by, "onboarding.transcription.closed", {
          session: note.id,
          seconds: Math.round(seconds),
          ended,
        });
      } else {
        this.#noted(note.person, "transcription.closed", now);
      }
    });
    if (audited) {
      this.#deliverAudit();
    }
  }

  /**
   * Holds `seconds` for a live conversation (voice.ts) against `who`'s
   * listening today, in one write with every check, so conversations
   * opened side by side each find what the others held:
   *
   * - `elsewhere`: one of the link's is still live, as a link has one at a
   *   time: a hold that may still run (`liveSeconds`), not in `over`
   *   (those ElevenLabs reported over as this one was asked for), and
   *   named, or still opening (`openingSeconds`) when unnamed.
   * - `busy`: the deployment holds `deploymentConversations` already,
   *   counted alike across every link.
   * - `closing`: they don't fit `budget`, but would once the link's holds
   *   not yet settled are.
   * - `spent`: they don't fit `budget`, whatever is settled.
   *
   * A call from before midnight counts as live after it. Its reservation
   * belongs to the original day, even when the provider reports the
   * duration later. A page saying it left gives nothing back.
   */
  reserveListening(
    who: string,
    {
      hold,
      seconds,
      budget,
      over = [],
      unjoined = [],
    }: {
      hold: string;
      seconds: number;
      budget: number;
      over?: readonly string[];
      unjoined?: readonly string[];
    },
    now: string = new Date().toISOString()
  ): { day: string } | { refused: ListeningRefusal } {
    return this.ctx.storage.transactionSync(() => {
      const day = now.slice(0, 10);
      const time = Date.parse(now);
      const mayRun = secondsBefore(time, liveSeconds);
      this.#db.delete(voiceUse).where(lt(voiceUse.day, day)).run();
      // Only unnamed holds expire here. Named calls still need to
      // settle the onboarding's use even after the day's budget resets.
      this.#db
        .delete(voiceConversations)
        .where(
          and(
            isNull(voiceConversations.conversation),
            lt(voiceConversations.day, day),
            lt(voiceConversations.at, mayRun)
          )
        )
        .run();
      const opening = secondsBefore(time, openingSeconds);
      const live = this.#db
        .select()
        .from(voiceConversations)
        .where(gt(voiceConversations.at, mayRun))
        .all()
        .filter((row) => row.endedAt === null && !over.includes(row.hold));
      if (
        live.some(
          (row) =>
            row.who === who &&
            !unjoined.includes(row.hold) &&
            (row.conversation !== null || row.at > opening)
        )
      ) {
        return { refused: "elsewhere" as const };
      }
      if (live.length >= platformAi.agent.deploymentConversations) {
        return { refused: "busy" as const };
      }
      const said = this.voiceSaid(who, now);
      if (said + seconds > budget) {
        const unsettled = this.#db
          .select({ seconds: voiceConversations.seconds })
          .from(voiceConversations)
          .where(
            and(
              eq(voiceConversations.who, who),
              eq(voiceConversations.day, day)
            )
          )
          .all()
          .reduce((sum, row) => sum + row.seconds, 0);
        return {
          refused:
            said - unsettled + seconds > budget
              ? ("spent" as const)
              : ("closing" as const),
        };
      }
      this.#db
        .insert(voiceUse)
        .values({ who, day, seconds })
        .onConflictDoUpdate({
          target: [voiceUse.who, voiceUse.day],
          set: { seconds: sql`${voiceUse.seconds} + ${seconds}` },
        })
        .run();
      this.#db
        .insert(voiceConversations)
        .values({ hold, who, day, seconds, at: now })
        .run();
      return { day };
    });
  }

  /**
   * The conversation `hold` opened at ElevenLabs: named by its ID there,
   * which it is asked how long it ran by, and counted in the onboarding's
   * use at what it holds,
   * in the same write, until it is settled. Once: a name it has stands.
   */
  conversationOpened(
    who: string,
    hold: string,
    conversation: string,
    now: string = new Date().toISOString()
  ): boolean {
    return this.ctx.storage.transactionSync(() => {
      // A repeated provider reply must not send another person into an
      // existing conversation, even when both opens arrived together.
      const [other] = this.#db
        .select({ hold: voiceConversations.hold })
        .from(voiceConversations)
        .where(eq(voiceConversations.conversation, conversation))
        .limit(1)
        .all();
      if (other !== undefined) {
        return false;
      }
      const [held] = this.#db
        .update(voiceConversations)
        .set({ conversation })
        .where(
          and(
            eq(voiceConversations.hold, hold),
            eq(voiceConversations.who, who),
            isNull(voiceConversations.conversation)
          )
        )
        .returning()
        .all();
      if (held === undefined) {
        return false;
      }
      // Settle even without a close or a return visit. Both the charge
      // and the eventual credit belong to the day of the reservation.
      this.ctx.storage.kv.put(closingPrefix + hold, settleBy(now));
      this.meter({ ...conversationTook, seconds: held.seconds }, held.at);
      return true;
    });
  }

  /**
   * The conversation `hold` is no longer live at ElevenLabs: ended there,
   * `processing` or over. From now on it holds none of the deployment's
   * conversations (`reserveListening`), though what it held of the day
   * stays held until ElevenLabs reports how long it ran
   * (`settleListening`). Right after a hang-up ElevenLabs reports
   * `processing` for a while: counted as live, every finished interview
   * kept its slot for up to `maxConversationSeconds`.
   */
  conversationEnded(
    who: string,
    hold: string,
    now: string = new Date().toISOString()
  ): void {
    this.#db
      .update(voiceConversations)
      .set({ endedAt: now })
      .where(
        and(
          eq(voiceConversations.hold, hold),
          eq(voiceConversations.who, who),
          isNull(voiceConversations.endedAt)
        )
      )
      .run();
  }

  /**
   * Gives back all of what `reserveListening` held for the conversation
   * `hold` that never opened: ElevenLabs refused it, so nothing was
   * listened to.
   */
  releaseListening(who: string, hold: string): void {
    this.#settle(who, hold, 0);
  }

  /**
   * A missing call stays held while its token can still join it. After
   * that, only a call that could still run and was never reported ended
   * can be refunded as a failed join. Otherwise keep its full charge.
   * Returns whether the hold was settled.
   */
  settleMissing(
    who: string,
    hold: string,
    now: string = new Date().toISOString()
  ): boolean {
    const time = Date.parse(now);
    return this.#settle(
      who,
      hold,
      (held) =>
        held.endedAt === null && time < settleBy(held.at) ? 0 : held.seconds,
      and(
        isNotNull(voiceConversations.conversation),
        lt(voiceConversations.at, secondsBefore(time, unjoinedSeconds))
      )
    );
  }

  /**
   * The conversations held for `who` that ElevenLabs named, today's and a
   * day before's that may still run (`reserveListening`), so it can be
   * asked how each stands (voice.ts); only `hold`, when named.
   */
  heldConversations(
    who: string,
    hold?: string,
    now: string = new Date().toISOString()
  ): { hold: string; conversation: string }[] {
    return this.#db
      .select({
        hold: voiceConversations.hold,
        conversation: voiceConversations.conversation,
      })
      .from(voiceConversations)
      .where(
        and(
          eq(voiceConversations.who, who),
          isNotNull(voiceConversations.conversation),
          // A new join need not wait for old accounting. The alarm
          // owns calls that can no longer affect the slot or today's use.
          hold === undefined
            ? or(
                gte(voiceConversations.day, now.slice(0, 10)),
                gte(
                  voiceConversations.at,
                  secondsBefore(Date.parse(now), liveSeconds)
                )
              )
            : eq(voiceConversations.hold, hold)
        )
      )
      .all()
      .flatMap(({ hold: named, conversation }) =>
        conversation === null ? [] : [{ hold: named, conversation }]
      );
  }

  /**
   * Bring the scheduled check forward on close in case the duration
   * is not available yet. A repeated close cannot postpone it.
   */
  async closingConversation(
    who: string,
    hold: string
  ): Promise<{ hold: string; conversation: string }[]> {
    const next = Date.now() + checkCloseMs;
    const held = this.ctx.storage.transactionSync(() => {
      const found = this.heldConversations(who, hold);
      const key = closingPrefix + hold;
      const due = this.ctx.storage.kv.get<number>(key);
      if (found.length > 0 && (due === undefined || next < due)) {
        this.ctx.storage.kv.put(key, next);
      }
      return found;
    });
    if (held.length > 0) {
      await this.#alarmBy(next);
    }
    return held;
  }

  /** One provider read per alarm, oldest due first. A failed read waits
   * its turn again. A parallel close settles the same hold only once. */
  async settleNextClose(now: number = Date.now()): Promise<void> {
    if (!this.#settleConversation) {
      return;
    }
    const { call, next } = this.ctx.storage.transactionSync(() => {
      const [first, second] = [
        ...this.ctx.storage.kv.list<number>({ prefix: closingPrefix }),
      ].toSorted(([, a], [, b]) => a - b);
      if (first === undefined || first[1] > now) {
        return { next: first?.[1] };
      }
      const [key] = first;
      const hold = key.slice(closingPrefix.length);
      const [held] = this.#db
        .select()
        .from(voiceConversations)
        .where(eq(voiceConversations.hold, hold))
        .all();
      if (held === undefined || held.conversation === null) {
        this.ctx.storage.kv.delete(key);
        return { next: second?.[1] };
      }
      // Give the provider one more call lifetime to report the duration.
      // After that, keep the full charge and stop asking.
      const due = settleBy(held.at);
      const expires = due + liveSeconds * 1000;
      if (now >= expires) {
        this.#settle(held.who, hold, held.seconds);
        return { next: second?.[1] };
      }
      const check = Math.min(expires, now + Math.max(checkCloseMs, now - due));
      this.ctx.storage.kv.put(key, check);
      return {
        next: Math.min(second?.[1] ?? check, check),
        call: { who: held.who, hold, conversation: held.conversation },
      };
    });
    if (next !== undefined) {
      await this.#alarmBy(Math.max(now, next));
    }
    if (call !== undefined) {
      await this.#settleConversation(
        call.who,
        { hold: call.hold, conversation: call.conversation },
        new Date(now).toISOString()
      );
    }
  }

  /**
   * Who `person`'s link listens as, whatever its state, as a close is
   * taken on a pass core signed for them (voice.ts), counted as a call on
   * the link (`#withinLimit`): null when they have no link, `limited`
   * past the link's calls a minute.
   */
  listenerOf(
    person: string,
    now: string = new Date().toISOString()
  ): { who: string } | "limited" | null {
    const [link] = this.#db
      .select({ person: links.person })
      .from(links)
      .where(eq(links.person, person))
      .all();
    if (link === undefined) {
      return null;
    }
    return this.#withinLimit(person, now)
      ? { who: heardKey(`${linkWho}${person}`) }
      : "limited";
  }

  /**
   * Settles the conversation `hold` of `who` at `used` seconds, as
   * ElevenLabs reported it ran: what was held for it and it didn't use is
   * given back on the day it was held, in its listening and in the
   * onboarding's use. Once: the hold goes in the same statement that finds
   * it, so settling it again, side by side or later, gives nothing more
   * back.
   */
  settleListening(who: string, hold: string, used: number): void {
    this.#settle(who, hold, used);
  }

  /** Settles `hold` (`settleListening`), only when it also meets `when`. */
  #settle(
    who: string,
    hold: string,
    charge: number | ((held: typeof voiceConversations.$inferSelect) => number),
    when?: SQL
  ): boolean {
    return this.ctx.storage.transactionSync(() => {
      const [held] = this.#db
        .delete(voiceConversations)
        .where(
          and(
            eq(voiceConversations.hold, hold),
            eq(voiceConversations.who, who),
            when
          )
        )
        .returning()
        .all();
      if (held === undefined) {
        return false;
      }
      this.ctx.storage.kv.delete(closingPrefix + hold);
      const used = typeof charge === "number" ? charge : charge(held);
      const back =
        held.seconds - Math.min(held.seconds, Math.max(Math.ceil(used), 0));
      if (back <= 0) {
        return true;
      }
      this.#db
        .update(voiceUse)
        .set({ seconds: sql`max(0, ${voiceUse.seconds} - ${back})` })
        .where(and(eq(voiceUse.who, who), eq(voiceUse.day, held.day)))
        .run();
      // Only a named one was counted in the use as it opened (`conversationOpened`).
      if (held.conversation !== null) {
        this.#db
          .update(usage)
          .set({ seconds: sql`max(0, ${usage.seconds} - ${back})` })
          .where(
            and(
              eq(usage.day, held.day),
              eq(usage.purpose, conversationTook.purpose),
              eq(usage.model, conversationTook.model)
            )
          )
          .run();
      }
      return true;
    });
  }

  /**
   * Counts a recording written down for `who` (hear.ts): its seconds,
   * against the same budget as live transcription's, and in the
   * onboarding's use. Never anything heard.
   */
  countHeard(
    who: string,
    purpose: Took["purpose"],
    seconds: number,
    now: string = new Date().toISOString()
  ): void {
    this.ctx.storage.transactionSync(() => {
      this.#countSeconds(
        who,
        { purpose, model: "transcription", seconds },
        now
      );
    });
  }

  /** Adds `took`'s seconds to `who`'s today, and to the onboarding's use; the days before today go. */
  #countSeconds(
    who: string,
    took: Took & { seconds: number },
    now: string
  ): void {
    const day = now.slice(0, 10);
    const add = counted(took.seconds);
    this.#db.delete(voiceUse).where(lt(voiceUse.day, day)).run();
    this.#db
      .insert(voiceUse)
      .values({ who, day, seconds: add })
      .onConflictDoUpdate({
        target: [voiceUse.who, voiceUse.day],
        set: { seconds: sql`${voiceUse.seconds} + ${add}` },
      })
      .run();
    this.meter({ ...took, seconds: add }, now);
  }

  /** The AI used, by day, purpose and model. */
  usage(): (typeof usage.$inferSelect)[] {
    return this.#db
      .select()
      .from(usage)
      .orderBy(asc(usage.day), asc(usage.purpose), asc(usage.model))
      .all();
  }

  /** Where the agreements stand, as staff last said; none before they did. */
  agreements(): Agreements | null {
    return this.#row().agreements;
  }

  /** Whether the team is told: a link ever went out, even to someone since taken off the roster. */
  #told(): boolean {
    const [row] = this.#db
      .select({ toldAt: onboarding.toldAt })
      .from(onboarding)
      .where(eq(onboarding.id, 1))
      .all();
    return (row?.toldAt ?? null) !== null;
  }

  /** Where the company's admin is in their onboarding: the screens they finished. */
  place(): SetupPlace {
    const [row] = this.#db
      .select({ place: onboarding.place })
      .from(onboarding)
      .where(eq(onboarding.id, 1))
      .all();
    const stored = row?.place ?? null;
    if (stored === null) {
      return { done: [] };
    }
    return setupPlaceSchema.parse(JSON.parse(stored));
  }

  /**
   * Notes that the admin finished `steps`: added to what they finished
   * before, never taken away, so going back a screen loses nothing. In
   * the log and the audit log by the screens' names, only when one is new.
   * With whether the company's Grasp now opens as its admin finishes
   * (`opens`): its flow opens so, and every screen of it is finished.
   * Decided in the same transaction as the place is kept, by the flow as
   * it stands then (gate.ts `openAsFinished` makes the opening).
   */
  finishSteps(
    steps: readonly SetupStepId[],
    by: AuditActor
  ): { place: SetupPlace; opens: boolean } {
    const { changed, place, opens } = this.ctx.storage.transactionSync(() => {
      const before = this.place();
      const next = withDone(before, steps);
      const kept = next.done.length === before.done.length ? before : next;
      const finishing = {
        place: kept,
        opens: opensAsFinished(this.#flow().flow, kept.done),
      };
      if (kept === before) {
        return { ...finishing, changed: false };
      }
      this.#db
        .update(onboarding)
        .set({ place: JSON.stringify(next) })
        .where(eq(onboarding.id, 1))
        .run();
      this.#changed(by, "onboarding.place.set", {
        finished: next.done
          .filter((step) => !before.done.includes(step))
          .join(" "),
      });
      return { ...finishing, changed: true };
    });
    if (changed) {
      this.#deliverAudit();
    }
    return { place, opens };
  }

  /**
   * Whether the company's Grasp opens as its admin finishes, now: its
   * flow opens so, and every screen of it is finished. Flow and place
   * read together.
   */
  opensAsFinished(): boolean {
    return opensAsFinished(this.#flow().flow, this.place().done);
  }

  /**
   * How much onboarding the company goes through, and whether staff set
   * it, as staff and the gate read it: never refused, and null while the
   * one kept can't be read, so staff can see that and set it again
   * (`setFlow`). Nothing stands in for it.
   */
  keptFlow(): { flow: OnboardingFlow | null; changed: boolean } {
    const kept = this.#storedFlow();
    return kept === null
      ? { flow: null, changed: true }
      : { flow: kept.flow, changed: kept.set };
  }

  /**
   * How much onboarding the company goes through, and whether staff set
   * it: refused, clearly, while the one kept can't be read.
   */
  flow(): { flow: OnboardingFlow; changed: boolean } {
    const { flow, set } = this.#flow();
    return { flow, changed: set };
  }

  /**
   * Sets how much onboarding the company goes through; null takes all of
   * it back. Not saved, changing nothing, once the team is told and the flow
   * would take the interviews out: people were told they'd be heard, and
   * what they said is part of what Grasp knows. Checked and saved in one
   * transaction, so no link can go out between the two. Nothing a step
   * kept is removed when it is switched off. In the log and the audit log
   * by which steps are on, in order, which of Grasp's own, and how its
   * Grasp opens. Saved, with whether the company's Grasp opens now as the
   * new flow says (`opens`), decided in the same transaction by the
   * screens its admin finished then (gate.ts `openGate` makes it).
   */
  async setFlow(
    flow: OnboardingFlow | null,
    by: AuditActor
  ): Promise<{ saved: boolean; opens: FlowOpensGate | null }> {
    const next = flow ?? defaultFlow;
    const { saved, opens } = this.ctx.storage.transactionSync(() => {
      // One that can't be read is replaced, but once the team is told,
      // only by one that keeps the interviews it may have had.
      if (this.#told() && this.#interviewsIn() && !flowInterviews(next)) {
        return { saved: false, opens: null };
      }
      this.#db
        .update(onboarding)
        .set({ flow: flow === null ? null : JSON.stringify(flow) })
        .where(eq(onboarding.id, 1))
        .run();
      this.#changed(
        by,
        flow === null ? "onboarding.flow.reset" : "onboarding.flow.set",
        flow === null
          ? {}
          : {
              on: flow.on,
              steps: flow.steps
                .filter(({ on }) => on)
                .map(({ id }) => id)
                .join(" "),
              kickoff: flow.grasp.kickoff,
              agreements: flowAgreements
                .filter((agreement) => flow.grasp.agreements[agreement])
                .join(" "),
              opens: flow.opens,
            }
      );
      return { saved: true, opens: opensAsSet(next, this.place().done) };
    });
    if (saved) {
      this.#deliverAudit();
      // A flow that has the interviews again sets the alarm for links of a
      // plan still to come: the one that ran while it had none set none.
      await this.#armLinks();
    }
    return { saved, opens };
  }

  /** How Stephen is set up, and what the kickoff suggests. */
  stephen(): StephenSetupView {
    return setupView(this.#stephen(), this.kickoff());
  }

  /**
   * Sets how Stephen is set up, from the next turn on; null takes him back
   * to what the kickoff suggests. In the log and the audit log by how
   * many lines, never their words.
   */
  saveStephen(setup: StephenSetup | null, by: AuditActor): StephenSetupView {
    this.ctx.storage.transactionSync(() => {
      this.#db
        .update(onboarding)
        .set({ stephen: setup === null ? null : JSON.stringify(setup) })
        .where(eq(onboarding.id, 1))
        .run();
      this.#changed(
        by,
        setup === null ? "onboarding.stephen.reset" : "onboarding.stephen.set",
        setup === null
          ? {}
          : {
              languages: setup.languages.join(" "),
              limits: setup.limits.length,
              terms: setup.terms.length,
            }
      );
    });
    this.#deliverAudit();
    return this.stephen();
  }

  /**
   * What every interview turn's context holds of the company: how Stephen
   * is set up, and what the kickoff brought (stephen-setup.ts).
   */
  interviewBrief(): string {
    return interviewBrief(this.#stephen(), this.kickoff());
  }

  /** What the admin chose about what Grasp may connect. */
  choices(): SetupChoices {
    const [row] = this.#db
      .select({ choices: onboarding.choices })
      .from(onboarding)
      .where(eq(onboarding.id, 1))
      .all();
    const stored = row?.choices ?? null;
    if (stored === null) {
      return noChoices;
    }
    return setupChoicesSchema.parse(JSON.parse(stored));
  }

  /**
   * Keeps what the admin chose. In the log and the audit log by which
   * places and what of the HR platform, never what they typed.
   */
  saveChoices(choices: SetupChoices, by: AuditActor): SetupChoices {
    this.ctx.storage.transactionSync(() => {
      this.#db
        .update(onboarding)
        .set({ choices: JSON.stringify(choices) })
        .where(eq(onboarding.id, 1))
        .run();
      this.#changed(by, "onboarding.choices.saved", {
        sources: choices.sources.join(" "),
        asked: choices.sourcesWanted.length,
        hr: choices.hr?.kind ?? "",
      });
    });
    this.#deliverAudit();
    return this.choices();
  }

  /** The documents the admin shared, the newest first. */
  documents(): OnboardingDocument[] {
    return this.#db
      .select()
      .from(documents)
      .orderBy(desc(documents.at))
      .all()
      .map(documentOf);
  }

  /** Keeps a shared document's reading; in the log and the audit log without its words. */
  addDocument(
    kept: { id: string; name: string; reading: DocumentReading },
    by: AuditActor
  ): OnboardingDocument {
    const row = {
      id: kept.id,
      name: kept.name,
      at: new Date().toISOString(),
      by: whoIs(by),
      reading: JSON.stringify(kept.reading),
    };
    this.ctx.storage.transactionSync(() => {
      this.#db.insert(documents).values(row).run();
      this.#changed(by, "onboarding.document.read", {
        document: kept.id,
      });
    });
    this.#deliverAudit();
    return documentOf(row);
  }

  /**
   * Forgets shared documents' readings for good, as removing them does
   * (documents.ts): each reading, so neither Stephen's context nor the
   * brain's sources and tools (brain-rpc.ts) show them again; every
   * drawing made since the first of them was shared, which may have had
   * it for context, to be drawn again without it; and every drawing the
   * Brain and its page were given since, each of which is given again once
   * drawn again. Those are out of use in the Brain first (`#fallenFirst`):
   * when that fails, nothing here has changed, and removing them again
   * finds the readings still here. In the audit log by counts alone. Within
   * `#withBrain`, so no intake lands between; answered 0 at once, without
   * waiting for one, when none of `ids` is a shared document's. With
   * `sharedBy`, only the documents that person shared: their file's
   * upload deleted (brain-uploads.ts). Returns how many readings it
   * forgot.
   */
  async forgetDocuments(
    ids: readonly string[],
    by: AuditActor,
    sharedBy?: string
  ): Promise<number> {
    if (this.#documentsAmong(ids, sharedBy).length === 0) {
      return 0;
    }
    return await this.#withBrain(async () => {
      const rows = this.#documentsAmong(ids, sharedBy);
      const [first] = rows.map(({ at }) => at).toSorted();
      if (first === undefined) {
        return 0;
      }
      // Every drawing given since, to be given again once drawn again: out
      // of use in the Brain before the readings go (`#fallenFirst`).
      const given = this.#db
        .select({ record: brainDrawings.record, team: brainDrawings.team })
        .from(brainDrawings)
        .where(gte(brainDrawings.at, first))
        .all();
      const purged = [...new Set(given.map(({ record }) => record))];
      const now = new Date().toISOString();
      await this.#fallenFirst(() => {
        this.ctx.storage.transactionSync(() => {
          // Each standing, and each marked that this object hasn't seen
          // taken out (a removal that failed, a restart): it may be in use
          // still, so it is taken out before the reading goes.
          const inUse = this.#db
            .select({
              source: brainDrawings.source,
              erase: brainDrawings.erase,
            })
            .from(brainDrawings)
            .where(gte(brainDrawings.at, first))
            .all()
            .flatMap(({ source, erase }) => {
              const fallen = { producer: "drawing" as const, id: source };
              return this.#mayBeInUse(fallen, erase) ? [fallen] : [];
            });
          if (inUse.length > 0) {
            throw new SourcesFallError(inUse);
          }
          // The deck's drawings may rest on what the documents said.
          this.#forgetDeck();
          this.#db
            .delete(documents)
            .where(
              inList(
                documents.id,
                rows.map(({ id }) => id)
              )
            )
            .run();
          const forgotten = this.#db
            .select({ work: drawnWorks.work })
            .from(drawnWorks)
            .where(gte(drawnWorks.at, first))
            .all()
            .map(({ work }) => work);
          this.#db
            .delete(drawnWorks)
            .where(inList(drawnWorks.work, forgotten))
            .run();
          // And the ways of a difference checked in them: words of theirs.
          this.#db
            .delete(checkedDifferences)
            .where(inList(checkedDifferences.work, forgotten))
            .run();
          this.#db
            .delete(drawFailures)
            .where(
              inList(
                drawFailures.item,
                forgotten.map((work) => `work:${work}`)
              )
            )
            .run();
          // A drawing given since but drawn before is given again as it is.
          this.#db
            .delete(brainSent)
            .where(inList(brainSent.record, purged))
            .run();
          for (const team of new Set(given.map(({ team: of }) => of))) {
            this.#brainDue(team, now);
          }
          this.#changed(by, "onboarding.document.purged", {
            documents: rows.length,
            drawings: forgotten.length,
            records: purged.length,
          });
        });
      });
      this.#deliverAudit();
      await this.#armDrawing();
      return rows.length;
    });
  }

  /** Which of `ids` are shared documents, of `sharedBy` when given, and when each was shared. */
  #documentsAmong(
    ids: readonly string[],
    sharedBy: string | undefined
  ): { id: string; at: string }[] {
    return this.#db
      .select({ id: documents.id, at: documents.at })
      .from(documents)
      .where(
        and(
          inList(documents.id, ids),
          sharedBy === undefined
            ? undefined
            : inList(documents.by, [
                whoIs({ type: "person", userId: sharedBy }),
                whoIs({ type: "staff", userId: sharedBy }),
              ])
        )
      )
      .all();
  }

  /** The shared documents' ids: what a drawing has for context as it starts. */
  #sharedIds(): string[] {
    return this.#db
      .select({ id: documents.id })
      .from(documents)
      .all()
      .map(({ id }) => id);
  }

  /** Whether any of `ids` (`#sharedIds`) was forgotten since (`forgetDocuments`). */
  #anyForgotten(ids: readonly string[]): boolean {
    if (ids.length === 0) {
      return false;
    }
    const left = this.#db
      .select({ id: documents.id })
      .from(documents)
      .where(inList(documents.id, ids))
      .all();
    return left.length < ids.length;
  }

  /**
   * What the documents give Stephen's context for an interview with
   * `team` (by its name): each document about it, or about no team in
   * particular, with what it leaves open.
   */
  documentsBrief(team: string): string {
    const about = this.documents().filter(
      ({ reading }) =>
        reading.teams.length === 0 ||
        reading.teams.some((each) => each.toLowerCase() === team.toLowerCase())
    );
    if (about.length === 0) {
      return "";
    }
    const parts = about.map(({ name, reading }) =>
      [
        `## ${name}`,
        reading.about,
        ...(reading.tools.length === 0
          ? []
          : [`Tools it names: ${reading.tools.join(", ")}.`]),
        ...(reading.unclear.length === 0
          ? []
          : [
              "What it leaves open, to ask the people who do the work:",
              ...reading.unclear.map((each) => `- ${each}`),
            ]),
      ].join("\n")
    );
    return `# Documents the company shared\n\n${parts.join("\n\n")}`;
  }

  /** The kickoff as staff see it: when it came in, its reading, the answers. */
  kickoff(): KickoffView {
    const [row] = this.#db.select().from(kickoff).all();
    if (row === undefined) {
      return { transcript: null, reading: null, answers: {} };
    }
    return {
      transcript: {
        at: row.at,
        fileName: row.fileName,
        characters: row.transcript.length,
      },
      reading: storedReadingSchema.parse(JSON.parse(row.reading)),
      answers: storedAnswersSchema.parse(JSON.parse(row.answers)),
    };
  }

  /**
   * The kickoff's transcript and what its reading brought, for the
   * opportunity map alone (opportunity-map.ts), which Grasp's staff ask
   * for: its quotes are checked against these words. Null before it is in.
   */
  kickoffForMap(): {
    transcript: string;
    fields: { field: string; text: string }[];
  } | null {
    const [row] = this.#db.select().from(kickoff).all();
    if (row === undefined) {
      return null;
    }
    const { fields } = storedReadingSchema.parse(JSON.parse(row.reading));
    return {
      transcript: row.transcript,
      fields: Object.entries(fields).flatMap(([field, said]) =>
        said === undefined ? [] : [{ field, text: said.text }]
      ),
    };
  }

  /**
   * When the kickoff the brain names as a source came in. Null when there
   * is none.
   */
  kickoffSourceAt(): string | null {
    const [row] = this.#db.select({ at: kickoff.at }).from(kickoff).all();
    return row?.at ?? null;
  }

  /**
   * The kickoff's id in the new Brain (`kickoff:<id>`, onboarding/
   * brain-bridge.ts): one a kickoff, from how often one was deleted
   * (`purgeMark`), so a kickoff brought in after a delete is a source of
   * its own, never under the key that delete's erasure closed.
   */
  kickoffBrainId(): string {
    return `company-${this.purgeMark()}`;
  }

  /** What every member reads of the kickoff (kickoff-company.ts); null before it is in. */
  companyKickoff(): CompanyKickoff | null {
    return companyKickoffOf(this.kickoff());
  }

  /**
   * The kickoff `id` as the hand-over gives the new Brain now: its text
   * for every member as it stands (kickoff-company.ts), under the count of
   * changes so far (`kickoffChangesKey`). Changes since the last hand-over
   * are in this one text, one version. Null when `id` is not the kickoff
   * kept now (deleted since).
   */
  kickoffToHand(id: string): { change: string; text: string } | null {
    const company = this.companyKickoff();
    if (company === null || id !== this.kickoffBrainId()) {
      return null;
    }
    const text = companyKickoffText(company);
    const changes = this.ctx.storage.kv.get(kickoffChangesKey);
    return { change: String(typeof changes === "number" ? changes : 0), text };
  }

  /**
   * In the transaction of a change of the kickoff (a save or an answer):
   * counts it (`kickoffChangesKey`) and notes the kickoff for the
   * hand-over, which reads its text here when it runs (`kickoffToHand`).
   * A noting replaces one not yet handed over, and a hand-over that ends
   * removes only its own noting, so a change after its read is handed
   * over again.
   */
  #kickoffChanged(): void {
    const changes = this.ctx.storage.kv.get(kickoffChangesKey);
    this.ctx.storage.kv.put(
      kickoffChangesKey,
      (typeof changes === "number" ? changes : 0) + 1
    );
    this.#noteHandOver("kickoff", this.kickoffBrainId());
  }

  /**
   * The company's teams as the admin confirmed them (GRA-1748): each team
   * taking part, its name, the admin's own description and how many
   * people the roster has in it, in the admin's order. Only what the admin
   * gave: never what a lead's map says a team does (`mappedDoes`, from
   * their own interview), who is in a team, their titles or its lead;
   * never a team switched off, nor a team or person still waiting for the
   * admin to confirm the organization.
   */
  #confirmedTeams(): CompanyTeam[] {
    const roster = this.#roster();
    const waiting = this.#unconfirmed();
    const confirmed = (roster?.people ?? []).filter(
      ({ id }) => !waiting.people.has(id)
    );
    return (roster?.teams ?? [])
      .filter(({ id, off }) => !off && !waiting.teams.has(id))
      .map(({ id, name, does }) => ({
        id,
        name,
        does,
        people: confirmed.filter(({ team }) => team === id).length,
      }));
  }

  /**
   * The company's teams as every member reads them (GRA-1748): as the admin
   * last confirmed them (`rosterConfirmedKey`), and when. Null before any
   * confirmed save.
   */
  companyTeams(): z.infer<typeof rosterConfirmedSchema> | null {
    const held = this.ctx.storage.kv.get(rosterConfirmedKey);
    return held === undefined ? null : rosterConfirmedSchema.parse(held);
  }

  /**
   * A team renamed in Settings › Members (GRA-2055): the staff list names
   * the members' teams, so its name there follows at once, and so does
   * what every member reads of the company's teams, given to the Brain
   * anew (`#keepConfirmed`). Its name changes there alone: core never
   * renames a members' team, and the list's next save takes the name from
   * there again if this copy was lost. Nothing when the list has no such
   * team.
   */
  renameTeam(id: string, name: string): void {
    this.ctx.storage.transactionSync(() => {
      this.#db.update(teams).set({ name }).where(eq(teams.id, id)).run();
      const confirmed = this.confirmedTeams();
      if (confirmed !== null) {
        this.ctx.storage.kv.put(confirmedTeamsKey, {
          ...confirmed,
          teams: confirmed.teams.map((team) =>
            team.id === id ? { ...team, name } : team
          ),
        });
      }
      const held = this.companyTeams();
      if (held === null || !held.teams.some((team) => team.id === id)) {
        return;
      }
      this.#keepConfirmed(
        held.at,
        held.teams.map((team) => (team.id === id ? { ...team, name } : team))
      );
    });
    this.#deliverAudit();
  }

  /**
   * The staff list's teams as the store holds them (GRA-2055): their ids,
   * names, and whether core made each id for the list (`teams.minted`).
   */
  heldTeams(): { id: string; name: string; minted: boolean }[] {
    return this.#db
      .select({ id: teams.id, name: teams.name, minted: teams.minted })
      .from(teams)
      .all();
  }

  /**
   * The teams of the list the admin last confirmed, with its version
   * (GRA-2055): null before any confirm.
   */
  confirmedTeams(): ConfirmedTeams | null {
    const held = this.ctx.storage.kv.get(confirmedTeamsKey);
    return held === undefined ? null : confirmedTeamsSchema.parse(held);
  }

  /** In a transaction: `confirmed` as the confirmed list's teams, under the next version. */
  #keepConfirmedTeams(confirmed: ConfirmedTeams["teams"]): void {
    this.ctx.storage.kv.put(confirmedTeamsKey, {
      version: (this.confirmedTeams()?.version ?? 0) + 1,
      teams: confirmed,
    });
  }

  /**
   * Whether the staff list has the members' team `id` (GRA-2055): the list
   * as saved, or as last confirmed, whose teams core makes and names.
   */
  listsTeam(id: string): boolean {
    return (
      this.#db
        .select({ id: teams.id })
        .from(teams)
        .where(eq(teams.id, id))
        .all().length > 0 ||
      this.confirmedTeams()?.teams.some((team) => team.id === id) === true
    );
  }

  /**
   * The roster as Grasp's staff read it: what each team does as its lead's
   * map drew it, where it did (`mappedDoes`), else as the admin described
   * it. Staff's alone (admin-snapshot.ts); never a member's, never the
   * Brain's (GRA-1748).
   */
  rosterAsMapped(): Roster | null {
    const roster = this.#roster();
    if (roster === null) {
      return null;
    }
    const mapped = new Map(
      this.#db
        .select({ id: teams.id, mappedDoes: teams.mappedDoes })
        .from(teams)
        .all()
        .flatMap(({ id, mappedDoes }) =>
          mappedDoes === null ? [] : [[id, mappedDoes] as const]
        )
    );
    return {
      ...roster,
      teams: roster.teams.map((team) => ({
        ...team,
        does: mapped.get(team.id) ?? team.does,
      })),
    };
  }

  /** The company's teams' id in the new Brain now: `teams-<erases>` (`rosterErasesKey`). */
  rosterBrainId(): string {
    const erases = this.ctx.storage.kv.get(rosterErasesKey);
    return `teams-${typeof erases === "number" ? erases : 0}`;
  }

  /** What the new Brain was last given of the company's teams (`rosterHandedKey`); null before any, or since the admin erased it. */
  #rosterHanded(): z.infer<typeof rosterHandedSchema> | null {
    const held = this.ctx.storage.kv.get(rosterHandedKey);
    return held === undefined ? null : rosterHandedSchema.parse(held);
  }

  /**
   * The company's teams as the hand-over gives the new Brain now: as the
   * admin last confirmed them, under the key of that change, so confirmed
   * changes since the last hand-over are one version. Null for any
   * id but the one they were given under, or once the admin erased them.
   */
  rosterToHand(id: string): { change: string; text: string } | null {
    const handed = this.#rosterHanded();
    return handed === null || id !== handed.id
      ? null
      : { change: String(handed.change), text: handed.text };
  }

  /**
   * In the transaction of a save the admin confirmed: the company's teams
   * as they stand now (`#confirmedTeams`), kept as what every member reads
   * (`companyTeams`) and, when their text differs from what the Brain was
   * last given, given to it under its id now, noted for the hand-over,
   * which reads them when it runs (`rosterToHand`). The same text changes
   * nothing in the Brain and notes nothing: no version, and no event in
   * the audit log. No team taking part is given only once the Brain holds
   * teams, as a version saying so, so it never keeps listing them.
   */
  #rosterConfirmed(at: string): void {
    this.#keepConfirmed(at, this.#confirmedTeams());
  }

  /** `#rosterConfirmed`'s keeping of `confirmed`, as confirmed at `at`. */
  #keepConfirmed(at: string, confirmed: CompanyTeam[]): void {
    this.ctx.storage.kv.put(rosterConfirmedKey, { at, teams: confirmed });
    const before = this.#rosterHanded();
    if (confirmed.length === 0 && before === null) {
      return;
    }
    const text = companyTeamsText(confirmed);
    if (text === before?.text) {
      return;
    }
    const id = this.rosterBrainId();
    this.ctx.storage.kv.put(rosterHandedKey, {
      id,
      change: (before?.change ?? 0) + 1,
      text,
    });
    this.#noteHandOver("roster", id);
  }

  /**
   * The admin erases the company's teams from the Brain (GRA-1748): every
   * version, through the Brain's ledger, owed from this transaction
   * (`rosterErasuresOwed`) until core's erasure of it returned
   * (onboarding/brain-bridge.ts `eraseOwedRosters`). What members read of
   * them on the Brain page goes in the same transaction; the roster itself
   * stays as it is. The next confirmed save gives both the teams afresh,
   * the Brain under a new id
   * (`rosterBrainId`). One audit event, never a word of them. False, with
   * nothing recorded, when the Brain was given nothing of them.
   */
  eraseTeamsFromBrain(by: AuditActor): boolean {
    const handed = this.#rosterHanded();
    if (handed === null) {
      return false;
    }
    this.ctx.storage.transactionSync(() => {
      // The deck rests on what the Brain held of the teams.
      this.#forgetDeck();
      this.ctx.storage.kv.put(`${rosterErasurePrefix}${handed.id}`, true);
      const erases = this.ctx.storage.kv.get(rosterErasesKey);
      this.ctx.storage.kv.put(
        rosterErasesKey,
        (typeof erases === "number" ? erases : 0) + 1
      );
      this.ctx.storage.kv.delete(rosterHandedKey);
      this.ctx.storage.kv.delete(rosterConfirmedKey);
      this.#changed(by, "onboarding.roster.brain_erased", {});
    });
    this.#deliverAudit();
    return true;
  }

  /** The ids of the company's teams the admin erased that the Brain may still hold (`rosterErasurePrefix`). */
  rosterErasuresOwed(): string[] {
    return [...this.ctx.storage.kv.list({ prefix: rosterErasurePrefix })].map(
      ([key]) => key.slice(rosterErasurePrefix.length)
    );
  }

  /** Notes that core erased the company's teams `id` from the new Brain: nothing of them is owed. */
  rosterErased(id: string): void {
    this.ctx.storage.kv.delete(`${rosterErasurePrefix}${id}`);
  }

  /** Whether the Brain holds the company's teams, or they are still being erased from it. */
  #teamsInBrain(): OnboardingView["teamsInBrain"] {
    if (this.rosterErasuresOwed().length > 0) {
      return "erasing";
    }
    return this.#rosterHanded() === null ? null : "in";
  }

  /** The ids of the deleted kickoffs whose source the new Brain still holds (`kickoffErasurePrefix`). */
  kickoffErasuresOwed(): string[] {
    return [...this.ctx.storage.kv.list({ prefix: kickoffErasurePrefix })].map(
      ([key]) => key.slice(kickoffErasurePrefix.length)
    );
  }

  /** Notes that core erased the deleted kickoff `id` from the new Brain: nothing of it is owed. */
  kickoffErased(id: string): void {
    this.ctx.storage.kv.delete(`${kickoffErasurePrefix}${id}`);
  }

  /** Notes that the kickoff was deleted from what the onboarding holds (`purgesKey`). */
  #purged(): void {
    this.ctx.storage.kv.put(purgesKey, this.purgeMark() + 1);
    this.#forgetDeck();
  }

  /**
   * Forgets the opportunity deck, the ask owed and why the last was held
   * back: what it was put together from was erased or taken back (the
   * kickoff, someone's interview or a fact of it, the Brain's teams or a
   * shared document), and must not stay
   * kept though nobody reads it again. Any other change to what it rests
   * on takes it out of use as it is read (`deckView`). A deck being put
   * together now is kept by nobody (`deckNext`). Staff ask again.
   */
  #forgetDeck(): void {
    this.ctx.storage.kv.delete(deckKey);
    this.ctx.storage.kv.delete(deckSourcesKey);
    this.ctx.storage.kv.delete(deckOwedKey);
    this.ctx.storage.kv.delete(deckHeldKey);
  }

  /** Keeps why the deck asked for was held back (`deckHeldKey`). */
  #deckHeld(reasons: readonly string[]): void {
    this.ctx.storage.kv.put(deckHeldKey, {
      at: new Date().toISOString(),
      reasons: reasons.slice(0, 12).map((one) => one.slice(0, 800)),
    });
  }

  /**
   * Where the opportunity deck stands, as the admin shows it. Given what a
   * deck would be made from now (`sources`, core's opportunity-deck.ts
   * `deckSourcesFor`), the deck kept is shown only when it was made from
   * that: otherwise it is forgotten here, held back as `changed`.
   */
  deckView(sources?: string): AdminDeckView {
    if (
      sources !== undefined &&
      this.ctx.storage.kv.get(deckKey) !== undefined &&
      this.ctx.storage.kv.get(deckSourcesKey) !== sources
    ) {
      this.ctx.storage.transactionSync(() => {
        this.ctx.storage.kv.delete(deckKey);
        this.ctx.storage.kv.delete(deckSourcesKey);
        this.#deckHeld(["changed"]);
      });
    }
    const owed = deckOwedSchema.safeParse(this.ctx.storage.kv.get(deckOwedKey));
    const kept = opportunityDeckSchema.safeParse(
      this.ctx.storage.kv.get(deckKey)
    );
    const held = deckHeldSchema.safeParse(this.ctx.storage.kv.get(deckHeldKey));
    return {
      making: owed.success ? owed.data.since : null,
      madeAt: kept.success ? kept.data.at : null,
      deck: kept.success ? kept.data : null,
      heldBack: held.success ? held.data : null,
    };
  }

  /**
   * Owes the opportunity deck to the staff member `email`, for the alarm,
   * which puts it together (`deckNext`): an ask while one is owed changes
   * nothing, and one past `decksPerDay` today is held back as
   * `daily_limit`. One audit event.
   */
  async askDeck(
    email: string,
    by: AuditActor,
    now: string = new Date().toISOString()
  ): Promise<AdminDeckView> {
    if (
      !deckOwedSchema.safeParse(this.ctx.storage.kv.get(deckOwedKey)).success
    ) {
      const day = now.slice(0, 10);
      const asks = deckAsksSchema.safeParse(
        this.ctx.storage.kv.get(deckAsksKey)
      );
      const count = asks.success && asks.data.day === day ? asks.data.count : 0;
      if (count >= decksPerDay) {
        this.#deckHeld(["daily_limit"]);
        return this.deckView();
      }
      this.ctx.storage.transactionSync(() => {
        this.ctx.storage.kv.put(deckOwedKey, {
          email,
          since: now,
          mark: this.purgeMark(),
          started: null,
        });
        this.ctx.storage.kv.put(deckAsksKey, { day, count: count + 1 });
        this.#changed(by, "onboarding.opportunity_deck.asked", {});
      });
      this.#deliverAudit();
      await this.#alarmBy(Date.now());
    }
    return this.deckView();
  }

  /**
   * Puts the deck owed together, if one is (`askDeck`), and keeps it, or
   * why it was held back. Tried once: the ask notes when it began
   * (`started`), so one cut off on its way (an alarm out of time, a
   * restart) is held back as `cut_off` when the next alarm finds it, never
   * put together again on Grasp's key; a failure is held back too. A later
   * alarm is set for when it can't still run, so one cut off is found
   * though nothing else is due. Kept only while nothing was purged or
   * erased since it was asked. Staff ask again.
   */
  async deckNext(): Promise<void> {
    const owed = deckOwedSchema.safeParse(this.ctx.storage.kv.get(deckOwedKey));
    if (!owed.success || this.#makeDeck === undefined) {
      return;
    }
    if (owed.data.started !== null) {
      this.ctx.storage.transactionSync(() => {
        this.ctx.storage.kv.delete(deckOwedKey);
        this.#deckHeld(["cut_off"]);
      });
      return;
    }
    const started = new Date().toISOString();
    this.ctx.storage.kv.put(deckOwedKey, { ...owed.data, started });
    await this.#alarmBy(Date.parse(started) + deckAttemptMs);
    let outcome: Awaited<ReturnType<DeckMaker>>;
    try {
      outcome = await this.#makeDeck(owed.data.email);
    } catch (error) {
      log.error("onboarding.opportunity_deck_failed", {
        error: error instanceof Error ? error.name : "unknown",
      });
      outcome = { heldBack: ["failed"] };
    }
    this.ctx.storage.transactionSync(() => {
      const still = deckOwedSchema.safeParse(
        this.ctx.storage.kv.get(deckOwedKey)
      );
      if (
        !still.success ||
        still.data.started !== started ||
        still.data.mark !== this.purgeMark()
      ) {
        return;
      }
      this.ctx.storage.kv.delete(deckOwedKey);
      if ("deck" in outcome) {
        this.ctx.storage.kv.put(deckKey, outcome.deck);
        this.ctx.storage.kv.put(deckSourcesKey, outcome.sources);
        this.ctx.storage.kv.delete(deckHeldKey);
      } else {
        this.#deckHeld(outcome.heldBack);
      }
    });
  }

  /**
   * How often the kickoff was deleted (`purgesKey`): what a save of the kickoff, or a drawing, takes as it
   * begins reading, and must still find as it keeps what it made.
   */
  purgeMark(): number {
    const held = this.ctx.storage.kv.get(purgesKey);
    return typeof held === "number" ? held : 0;
  }

  /**
   * Keeps the kickoff's transcript and its reading, replacing any before
   * them; the sponsor's answers stay, for they answer the company, not one
   * transcript. What every member reads of it goes to the new Brain at the
   * next hand-over, as a version of the kickoff's source
   * (`#kickoffChanged`). A save whose
   * reading began before the kickoff was deleted (`mark`, `purgeMark` as
   * it began) is refused, `kickoff.purged`, so the erased words never come
   * back with it. In the log and the audit log without its words.
   */
  saveKickoff(
    kept: {
      transcript: string;
      fileName: string | null;
      reading: KickoffReading;
    },
    by: AuditActor,
    mark: number
  ): KickoffView {
    if (this.purgeMark() !== mark) {
      throw kickoffErrors.create("kickoff.purged");
    }
    const at = new Date().toISOString();
    const values = {
      at,
      by: whoIs(by),
      fileName: kept.fileName,
      transcript: kept.transcript,
      reading: JSON.stringify(kept.reading),
    };
    this.ctx.storage.transactionSync(() => {
      this.#db
        .insert(kickoff)
        .values({ id: 1, ...values })
        .onConflictDoUpdate({ target: kickoff.id, set: values })
        .run();
      this.#changed(by, "onboarding.kickoff.saved", {
        characters: kept.transcript.length,
        said: Object.keys(kept.reading.fields).length,
      });
      this.#kickoffChanged();
    });
    this.#deliverAudit();
    return this.kickoff();
  }

  /**
   * The admin deletes the kickoff for good (GRA-1897): its transcript,
   * its file's name, its reading and the sponsor's answers. Whatever reads
   * it reads nothing of it from then on: the admin's onboarding, Stephen's
   * setup, every interview turn's brief and the Brain page. Its source in
   * the new Brain is owed an erasure in the same transaction
   * (`kickoffErasuresOwed`), which core does right after and on its clock
   * until done (onboarding/brain-bridge.ts `eraseOwedKickoffs`); the purge
   * mark moves on, so a staff save whose reading began before is refused
   * (`saveKickoff`), and a kickoff brought in later is a source of its own
   * (`kickoffBrainId`). One audit event, never a word of it. Asked again
   * with nothing left, it changes nothing and records nothing. Whether
   * there was anything to delete.
   */
  async deleteKickoff(by: AuditActor): Promise<boolean> {
    const [row] = this.#db.select({ id: kickoff.id }).from(kickoff).all();
    if (row === undefined) {
      return false;
    }
    const forgetting = this.ctx.storage.transactionSync(() => {
      this.ctx.storage.kv.put(
        `${kickoffErasurePrefix}${this.kickoffBrainId()}`,
        true
      );
      this.#purged();
      this.#db.delete(kickoff).run();
      // What the voice said on the admins' onboarding may have quoted it
      // (the sponsor, what the company does): all of it goes from the
      // cache, said anew when asked.
      const queued = this.#queueSpokenBy(like(spokenKeys.who, `${adminWho}%`));
      this.#changed(by, "onboarding.kickoff.deleted", {});
      return queued;
    });
    this.#deliverAudit();
    // Whatever the cache doesn't take now waits for the alarm.
    await this.forgetLinesNow(forgetting);
    return true;
  }

  /**
   * Keeps the sponsor's answer to what the kickoff left open about
   * `field`; an empty one takes it back. An answer about the vision, what
   * every member reads of the kickoff, goes to the new Brain at the
   * next hand-over (`#kickoffChanged`). False before
   * the kickoff is in, or after its delete: there is nothing to answer.
   */
  answerKickoff(field: VisionField, text: string, by: AuditActor): boolean {
    const [row] = this.#db.select().from(kickoff).all();
    if (row === undefined) {
      return false;
    }
    const trimmed = text.trim();
    const kept = storedAnswersSchema.parse(JSON.parse(row.answers));
    const answers: Partial<Record<VisionField, string>> = {};
    for (const each of visionFields) {
      const answer = each === field ? trimmed : (kept[each] ?? "");
      if (answer !== "") {
        answers[each] = answer;
      }
    }
    this.ctx.storage.transactionSync(() => {
      this.#db
        .update(kickoff)
        .set({ answers: JSON.stringify(answers) })
        .where(eq(kickoff.id, 1))
        .run();
      this.#changed(by, "onboarding.kickoff.answered", { field });
      // Only the vision's answers are what every member reads of it.
      if (isVisionShared(field)) {
        this.#kickoffChanged();
      }
    });
    this.#deliverAudit();
    return true;
  }

  /**
   * How much of what Stephen needs from the kickoff is in, 0 to 1: the
   * fields it said, or the sponsor answered, of the ten.
   */
  kickoffKnown(): number {
    const { reading, answers } = this.kickoff();
    const known = visionFields.filter(
      (field) =>
        reading?.fields[field] !== undefined || answers[field] !== undefined
    );
    return known.length / visionFields.length;
  }

  /**
   * When the kickoff came in and how much of it is known, for Grasp's
   * admin (admin-snapshot.ts): null before it is in. No word of it, nor its
   * file's name, leaves the store.
   */
  kickoffFacts(): { at: string; known: number } | null {
    const [row] = this.#db.select({ at: kickoff.at }).from(kickoff).all();
    return row === undefined
      ? null
      : { at: row.at, known: this.kickoffKnown() };
  }

  /** What the kickoff gives Stephen's context: empty before it is in. */
  kickoffBrief(): string {
    const { reading, answers } = this.kickoff();
    return kickoffBrief(reading, answers);
  }

  /**
   * Everyone on the roster whose latest mail failed for good, by id: for
   * Grasp's admin snapshot (staff), never the company's admin, as it says
   * which mail.
   */
  failedMails(): Map<string, FailedMail> {
    const failed = new Map<string, FailedMail>();
    const mails = mailsByAbout(this.ctx.storage.sql);
    for (const { id } of this.#roster()?.people ?? []) {
      const mail = failedMailIn(mails.get(id) ?? []);
      if (mail !== null) {
        failed.set(id, mail);
      }
    }
    return failed;
  }

  /**
   * Whether someone's latest link mail failed for good, and wasn't sent
   * since: what the company's admin is told, to put their address right
   * or hand them their link. Only the link, which everyone taking part
   * gets on their day whatever they do after: a reminder goes only to
   * whoever hasn't finished, so its failing, its kind, its date, or a
   * notice that appears once it fails, would tell the admin that of
   * someone they can name.
   */
  #linkMailFailed(person: string): boolean {
    return this.#linkMails(person).get(person) === "failed";
  }

  /**
   * Each person's link mail's state, by person, read in one statement:
   * `person`'s alone, or everyone's for a list. Only the mail of the link
   * they have now, keyed by when it went out (`link/<person>/<sentAt>`):
   * one of a link they had before they left the list is none of it.
   */
  #linkMails(person?: string): Map<string, MailState["state"]> {
    const current = `SELECT mail_outbox.about AS about, mail_outbox.state AS state FROM mail_outbox JOIN links ON mail_outbox.key = 'link/' || links.person || '/' || links.sent_at`;
    const rows = this.ctx.storage.sql
      .exec<{ about: string; state: string }>(
        person === undefined
          ? `${current} ORDER BY mail_outbox.rowid DESC`
          : `${current} WHERE links.person = ? ORDER BY mail_outbox.rowid DESC`,
        ...(person === undefined ? [] : [person])
      )
      .toArray();
    const states = new Map<string, MailState["state"]>();
    for (const { about, state } of rows) {
      if (!states.has(about)) {
        states.set(
          about,
          state === "sent" || state === "failed" ? state : "queued"
        );
      }
    }
    return states;
  }

  /**
   * Whether a link out is still the admin's to send: no mail carried it
   * or is about to (`mail`, its latest link mail's state: none queued or
   * sent), and the admin never marked it sent (`takenAt`). What a link
   * handed over where no mail was sent stays, once a sender came: Grasp
   * sends none by itself.
   */
  static #unsentLink(
    takenAt: string | null,
    mail: MailState["state"] | undefined
  ): boolean {
    return takenAt === null && mail !== "queued" && mail !== "sent";
  }

  /** Whether `person`'s link is out and still the admin's to send (`#unsentLink`). */
  #linkUnsent(person: string): boolean {
    const [out] = this.#db
      .select({ takenAt: links.takenAt })
      .from(links)
      .where(eq(links.person, person))
      .all();
    return (
      out !== undefined &&
      Onboarding.#unsentLink(out.takenAt, this.#linkMails(person).get(person))
    );
  }

  /**
   * Notes the one reminder as sent by hand, by Grasp's staff, to each of
   * `whom` whose link is out, who hasn't agreed to their interview and
   * wasn't reminded before: once, ever. Returns who it was noted for. The
   * audit log has how many, never who.
   */
  remind(
    whom: readonly string[],
    by: AuditActor,
    now: string = new Date().toISOString()
  ): string[] {
    const wanted = new Set(whom);
    const talked = this.#interviews();
    const due = this.#db
      .select({ person: links.person })
      .from(links)
      .where(and(isNull(links.remindedAt), isNull(links.erasedAt)))
      .all()
      .map(({ person }) => person)
      .filter(
        (person) =>
          wanted.has(person) &&
          (talked.get(person)?.completedAt ?? null) === null
      );
    if (due.length === 0) {
      return [];
    }
    this.ctx.storage.transactionSync(() => {
      for (const person of due) {
        this.#db
          .update(links)
          .set({ remindedAt: now })
          .where(eq(links.person, person))
          .run();
        this.#noted(person, "interview.reminded", now, whoIs(by));
      }
      this.#changed(by, "onboarding.reminded", { count: due.length });
    });
    this.#deliverAudit();
    return due;
  }

  /**
   * A team that didn't take part takes part from now on, as the company's
   * list then says: its lead's link goes out first, by the plan. False for
   * a team not on the list.
   */
  askIn(team: string, by: AuditActor): boolean {
    const [row] = this.#db
      .select({ off: teams.off })
      .from(teams)
      .where(eq(teams.id, team))
      .all();
    if (row === undefined) {
      return false;
    }
    if (row.off) {
      this.ctx.storage.transactionSync(() => {
        this.#db
          .update(teams)
          .set({ off: false })
          .where(eq(teams.id, team))
          .run();
        this.#changed(by, "onboarding.team.asked_in", {});
      });
      this.#deliverAudit();
    }
    return true;
  }

  /**
   * Moves the interview that belongs to `from` to `to`: as `from` turned out
   * to be the member the directory made (`to`), at their first sign-in once
   * the gate opened (auth.ts `adoptDirectoryMember`), while their interview
   * was opened under the account their sign-in made before. Its copy in the
   * new Brain is replaced under `to` (`#decideInterview`: the mark names the
   * account), erased under `from` by core's clock. Nothing when `from` holds
   * none, or `to` holds one already.
   */
  accountMoved(from: string, to: string): void {
    this.ctx.storage.transactionSync(() => {
      // The addresses kept for `from` from entries that left the list
      // (`leftAddresses`) are `to`'s: whoever erases `to` finds them.
      this.#db
        .insert(leftAddresses)
        .select(
          this.#db
            .select({
              userId: sql`${to}`.as("user_id"),
              hash: leftAddresses.hash,
            })
            .from(leftAddresses)
            .where(sql`${leftAddresses.userId} = ${from}`)
        )
        .onConflictDoNothing()
        .run();
      this.#db
        .delete(leftAddresses)
        .where(eq(leftAddresses.userId, from))
        .run();
      const [held] = this.#db
        .select({ person: links.person })
        .from(links)
        .where(eq(links.account, to))
        .all();
      if (held !== undefined) {
        return;
      }
      this.#db
        .update(links)
        .set({ account: to })
        .where(eq(links.account, from))
        .run();
    });
    this.#decideInterviews();
  }

  /**
   * Whose interview belongs to `account` now (`links.account`, GRA-1790):
   * for core's erasure of that account, which finds it so whatever address
   * the list has for them now. Null when none does. What the Brain still
   * holds under the account, from a link it no longer holds, is erased by
   * the account (`owedErasures` with `account`), never through this.
   */
  personOfAccount(account: string): string | null {
    const [link] = this.#db
      .select({ person: links.person })
      .from(links)
      .where(eq(links.account, account))
      .all();
    return link?.person ?? null;
  }

  /**
   * Takes whoever core erases as `account` (person-erasure.ts) off the
   * list's addresses, in one transaction (GRA-2111): their entries, found
   * by the account their link belongs to (GRA-1790) and, with `hash`, by
   * every address that hashes to it (erased-people.ts `emailHashOf`),
   * whatever the list has since. Their addresses the store still has
   * (`hash`, and those of the entry and link their account holds; not one
   * on an entry taken off the list before, GRA-2194) go from the store:
   * from their entries, from mail to it and from any link's record of
   * having gone to it. Each entry stays, the company's (D5), without its
   * address; its link is closed for good (`links.erased_at`, a closed one
   * made where none went out), its interview goes, and so do its code,
   * what it was asked about and every mail about it, sent or not. An
   * entry whose link another account opened only loses the address: the
   * interview is that account's (GRA-1790). Each address stays out
   * (`erasedAddresses`, under `account`), so no save writes it again
   * until an admin releases it (GRA-2189). One an admin released for this
   * erasure already was released after this attempt began: it writes
   * nothing by it. How many entries it found.
   */
  async eraseEntries(account: string, hash: string | null): Promise<number> {
    return await this.#fallenFirst(
      async () => await this.#eraseEntriesOnce(account, hash)
    );
  }

  /** `eraseEntries`, once: made again by `#fallenFirst` while claims fall. */
  async #eraseEntriesOnce(
    account: string,
    hash: string | null
  ): Promise<number> {
    // A transaction can't wait on a hash: they are made first, and made
    // again when an address came into the store meanwhile, so the erasure
    // misses nothing written as it hashed.
    const hashes = await this.#hashesOf(this.#addressesHeld());
    const hashOf = (address: string | null | undefined): string | undefined =>
      address === null || address === undefined
        ? undefined
        : hashes.get(normalizedEmail(address));
    const now = new Date().toISOString();
    const done = this.ctx.storage.transactionSync(() => {
      if (
        this.#addressesHeld().some(
          (address) => !hashes.has(normalizedEmail(address))
        )
      ) {
        return null;
      }
      const owned = this.personOfAccount(account);
      const listed = this.#db
        .select({ id: people.id, email: people.email })
        .from(people)
        .all();
      const [ownedLink] = this.#db
        .select({ sentTo: links.sentTo })
        .from(links)
        .where(eq(links.account, account))
        .all();
      // With those of entries that left the list after its link was
      // opened (`#keepLeftAddresses`): moved into the ones kept out, and
      // gone from where they waited.
      const left = this.#db
        .delete(leftAddresses)
        .where(eq(leftAddresses.userId, account))
        .returning({ hash: leftAddresses.hash })
        .all()
        .map(({ hash: each }) => each);
      const erasing = this.#keepOut(
        [
          hash ?? undefined,
          hashOf(listed.find(({ id }) => id === owned)?.email),
          hashOf(ownedLink?.sentTo),
          ...left,
        ].filter((each) => each !== undefined),
        account
      );
      const theirs = (address: string): boolean => {
        const each = hashOf(address);
        return each !== undefined && erasing.has(each);
      };
      let found = 0;
      let closed = 0;
      const forgetting: string[] = [];
      for (const { id, email } of listed) {
        if (id === owned || theirs(email)) {
          found += 1;
          // Their erasure takes their name and job off the entry too; it
          // stays in its team, so the counts stay right. Only here: an
          // entry a save gives an address kept out (`#keptOff`) keeps the
          // name the list gave it.
          this.#db
            .update(people)
            .set({ name: "", title: "" })
            .where(eq(people.id, id))
            .run();
          const entry = this.#eraseEntry(id, account, now);
          closed += entry.erased === "closed" ? 1 : 0;
          forgetting.push(...entry.forgetting);
        }
      }
      this.#forgetAddresses(theirs);
      if (found > 0 && hash !== null) {
        this.#db
          .update(erasedAddresses)
          .set({ matched: true })
          .where(
            and(
              eq(erasedAddresses.hash, hash),
              eq(erasedAddresses.userId, account)
            )
          )
          .run();
      }
      return { found, closed, forgetting };
    });
    if (done === null) {
      return await this.#eraseEntriesOnce(account, hash);
    }
    if (done.closed > 0) {
      this.#deliverAudit();
      await this.#afterForget(done.forgetting);
    }
    return done.found;
  }

  /**
   * Erases entry `person`, in the caller's transaction, for `eraseEntries`
   * or a save that brings an address kept out (`#keptOff`): without its
   * address, and, unless an account other than `account` (any, for null)
   * holds its link, that link closed for good (one made closed where none
   * went out), its interview, code, what it was asked about and mail
   * about it gone. Every link on it went to an address of the erased
   * person's: none is released while their erasure's step is still to
   * run (person-erasure.ts `releaseAddress`). Whether it took only the
   * address, or closed a link that held an interview.
   */
  #eraseEntry(
    person: string,
    account: string | null,
    now: string
  ): { erased: "address" | "closed"; forgetting: string[] } {
    const [link] = this.#db
      .select()
      .from(links)
      .where(eq(links.person, person))
      .all();
    this.#db
      .update(people)
      .set({ email: "" })
      .where(eq(people.id, person))
      .run();
    // A link someone else's account opened is theirs (GRA-1790), and so is
    // its interview: only the address that was the erased person's goes.
    if (
      link !== undefined &&
      link.account !== null &&
      link.account !== account
    ) {
      return { erased: "address", forgetting: [] };
    }
    let erased: "address" | "closed" = "address";
    let forgetting: string[] = [];
    if (link === undefined) {
      // No link went out to them: one closed for good, as an erased link
      // is (deleted and erased), so no link, reminder or mail goes.
      this.#db
        .insert(links)
        .values({ person, sentAt: now, deletedAt: now, erasedAt: now })
        .run();
    } else if (link.erasedAt === null) {
      this.#db
        .update(links)
        .set({ account: null, sentTo: null, erasedAt: now })
        .where(eq(links.person, person))
        .run();
      forgetting = this.#deleteRows(person, { type: "system" }, now);
      erased = "closed";
    }
    this.#db.delete(askedAbout).where(eq(askedAbout.person, person)).run();
    this.#db.delete(mailOutbox).where(eq(mailOutbox.about, person)).run();
    return { erased, forgetting };
  }

  /**
   * For `eraseEntries`, in its transaction: mail to an address that is
   * `theirs`, and any link's record of having gone to one.
   */
  #forgetAddresses(theirs: (address: string) => boolean): void {
    for (const { key, to } of this.#db
      .select({ key: mailOutbox.key, to: mailOutbox.to })
      .from(mailOutbox)
      .all()) {
      if (theirs(to)) {
        this.#db.delete(mailOutbox).where(eq(mailOutbox.key, key)).run();
      }
    }
    for (const { person, sentTo } of this.#db
      .select({ person: links.person, sentTo: links.sentTo })
      .from(links)
      .where(isNotNull(links.sentTo))
      .all()) {
      if (sentTo !== null && theirs(sentTo)) {
        this.#db
          .update(links)
          .set({ sentTo: null })
          .where(eq(links.person, person))
          .run();
      }
    }
  }

  /**
   * Keeps the addresses of `person`, an entry leaving the list, under the
   * account that opened its link (`leftAddresses`, GRA-2194), in the
   * caller's transaction, by the hashes made before it: the entry's
   * (`email`, as the list had it) and the one its link went to. Leaving
   * deletes the link, the one tie between them and the account, so an
   * erasure of the account later still finds them (`eraseEntries`). None
   * for a link no account opened: nothing shows whose address it was.
   */
  #keepLeftAddresses(
    person: string,
    email: string | undefined,
    hashes: ReadonlyMap<string, string>
  ): void {
    const [link] = this.#db
      .select({ account: links.account, sentTo: links.sentTo })
      .from(links)
      .where(eq(links.person, person))
      .all();
    if (link === undefined || link.account === null) {
      return;
    }
    for (const address of [email, link.sentTo]) {
      const folded = normalizedEmail(address ?? "");
      if (folded === "") {
        continue;
      }
      const hash = hashes.get(folded);
      if (hash === undefined) {
        throw new Error(
          "An address of an entry leaving the list was not hashed"
        );
      }
      this.#db
        .insert(leftAddresses)
        .values({ userId: link.account, hash })
        .onConflictDoNothing()
        .run();
    }
  }

  /**
   * Keeps out each of `hashes`, the addresses of the person core erases as
   * `userId`, in the caller's transaction (`erasedAddresses`): which of
   * them this attempt erases by. One kept out for them that an admin
   * released was released after this attempt began (a release waits for
   * their erasure's step, person-erasure.ts `releaseAddress`): it is
   * left released, and nothing is erased by it. One released for someone
   * else is kept out for them now, the address having come to them since.
   */
  #keepOut(hashes: readonly string[], userId: string): Set<string> {
    const erasing = new Set<string>();
    for (const hash of hashes) {
      const [row] = this.#db
        .select()
        .from(erasedAddresses)
        .where(eq(erasedAddresses.hash, hash))
        .all();
      if (row?.released === true && row.userId === userId) {
        continue;
      }
      if (row === undefined || row.released) {
        this.#db
          .insert(erasedAddresses)
          .values({ hash, userId, released: false })
          .onConflictDoUpdate({
            target: erasedAddresses.hash,
            // Kept out for someone else now: whether an entry was found by
            // it was the one before's (`matchedBefore`).
            set: { userId, released: false, matched: false },
          })
          .run();
      }
      erasing.add(hash);
    }
    return erasing;
  }

  /**
   * Whether an erasure of `userId` found an entry on the list by the
   * address that hashes to `hash` (`eraseEntries`): once it did, a later
   * attempt finds none, as that one closed it.
   */
  matchedBefore(hash: string, userId: string): boolean {
    return (
      this.#db
        .select({ hash: erasedAddresses.hash })
        .from(erasedAddresses)
        .where(
          and(
            eq(erasedAddresses.hash, hash),
            eq(erasedAddresses.userId, userId),
            eq(erasedAddresses.matched, true)
          )
        )
        .all().length > 0
    );
  }

  /**
   * Whom the address that hashes to `hash` is kept out for, by their ID
   * (`erasedAddresses`): for core to hold a release of it while their
   * erasure's step is still to finish (person-erasure.ts). Null when it
   * isn't kept out.
   */
  keptOutFor(hash: string): string | null {
    const [row] = this.#db
      .select({ userId: erasedAddresses.userId })
      .from(erasedAddresses)
      .where(
        and(eq(erasedAddresses.hash, hash), eq(erasedAddresses.released, false))
      )
      .all();
    return row?.userId ?? null;
  }

  /**
   * Lets the address that hashes to `hash` onto the list again, as core
   * asks once an admin released it (person-erasure.ts `releaseAddress`):
   * kept as released, so an attempt of the erasure it was kept out for
   * still under way writes nothing by it (`#keepOut`). A release waits for
   * that erasure's step, which keeps the hash, so the row is there for
   * every address core releases. Recorded as `by`'s when given: for an
   * address only the store kept out, whose release core's own record
   * doesn't cover. Only while it is still kept out for `of`, the erased
   * person core checked the release against, never for anyone else.
   * Entries an erasure closed stay as they are until an admin takes them
   * off the list. Whether the store kept it out.
   */
  releaseAddress(hash: string, of: string, by: AuditActor | null): boolean {
    const held = this.ctx.storage.transactionSync(() => {
      const released =
        this.#db
          .update(erasedAddresses)
          .set({ released: true })
          .where(
            and(
              eq(erasedAddresses.hash, hash),
              eq(erasedAddresses.released, false),
              eq(erasedAddresses.userId, of)
            )
          )
          .returning({ hash: erasedAddresses.hash })
          .all().length > 0;
      if (released && by !== null) {
        this.#changed(by, "onboarding.address.released", {});
      }
      return released;
    });
    if (held && by !== null) {
      this.#deliverAudit();
    }
    return held;
  }

  /**
   * Which of `listed` a save writes without an address, in the caller's
   * transaction, by the hashes made before it (`#hashesOf`): an entry an
   * erasure closed (`links.erased_at`), whatever address the save brings
   * it (a page opened before the erasure, GRA-2107), and one whose address
   * is kept out and not released (a staff file uploaded again).
   */
  #keptOff(
    listed: readonly { id: string; email: string }[],
    hashes: ReadonlyMap<string, string>
  ): Set<string> {
    const closed = this.#erasedPeople();
    const kept = new Set(
      this.#db
        .select({ hash: erasedAddresses.hash })
        .from(erasedAddresses)
        .where(eq(erasedAddresses.released, false))
        .all()
        .map(({ hash }) => hash)
    );
    const off = new Set<string>();
    for (const { id, email } of listed) {
      const address = normalizedEmail(email);
      const hash = hashes.get(address);
      if (address !== "" && hash === undefined) {
        throw new Error("An address on the list was not hashed");
      }
      if (closed.has(id) || (hash !== undefined && kept.has(hash))) {
        off.add(id);
      }
    }
    return off;
  }

  /** Every address the store holds: on the list, on links and in mail. */
  #addressesHeld(): string[] {
    return [
      ...this.#db
        .select({ email: people.email })
        .from(people)
        .all()
        .map(({ email }) => email),
      ...this.#db
        .select({ sentTo: links.sentTo })
        .from(links)
        .where(isNotNull(links.sentTo))
        .all()
        .flatMap(({ sentTo }) => (sentTo === null ? [] : [sentTo])),
      ...this.#db
        .selectDistinct({ to: mailOutbox.to })
        .from(mailOutbox)
        .all()
        .map(({ to }) => to),
    ].filter((address) => normalizedEmail(address) !== "");
  }

  /**
   * The keyed hash erasure keeps of each address in `addresses`
   * (erased-people.ts `emailHashOf`), by the address as it compares them
   * (`normalizedEmail`): made before a transaction, which can't wait on one.
   */
  async #hashesOf(addresses: readonly string[]): Promise<Map<string, string>> {
    const folded = new Set(
      addresses.map(normalizedEmail).filter((address) => address !== "")
    );
    return new Map(
      await Promise.all(
        [...folded].map(
          async (address) =>
            [address, await emailHashOf(this.env, address)] as const
        )
      )
    );
  }

  /**
   * Deletes someone's interview because they asked Grasp to: what they
   * said is gone at once, a copy left open can't save it back, and their
   * link opens a new one for the account it belongs to. False when no link of
   * theirs went out. The audit log has that staff did, not for whom.
   */
  async deleteOnRequest(
    person: string,
    by: AuditActor,
    now: string = new Date().toISOString()
  ): Promise<boolean> {
    return await this.#fallenFirst(
      async () => await this.#deleteOnRequestOnce(person, by, now)
    );
  }

  /** `deleteOnRequest`, once: made again by `#fallenFirst` while claims fall. */
  async #deleteOnRequestOnce(
    person: string,
    by: AuditActor,
    now: string = new Date().toISOString()
  ): Promise<boolean> {
    if (this.#unerasedLink(person) === undefined) {
      return false;
    }
    const forgetting = this.ctx.storage.transactionSync(() =>
      this.#deleteRows(person, by, now)
    );
    this.#deliverAudit();
    await this.#afterForget(forgetting);
    return true;
  }

  /**
   * Someone's link, unless it was erased: an erased one is closed for
   * good, and one erasure wrote for someone never sent a link is no link
   * at all (`#eraseEntry`). Neither is started anew, deleted again or
   * reminded of.
   */
  #unerasedLink(person: string): typeof links.$inferSelect | undefined {
    const [link] = this.#db
      .select()
      .from(links)
      .where(and(eq(links.person, person), isNull(links.erasedAt)))
      .all();
    return link;
  }

  /**
   * Deletes `person`'s interview, in the caller's transaction, as `by`
   * asked (`deleteOnRequest`, and core's erasure, `eraseEntries`):
   * what they said goes, a copy left open can't save it back (the link's
   * version moves on), and the audit log has that it was done, not for
   * whom.
   */
  #deleteRows(person: string, by: AuditActor, now: string): string[] {
    const forgetting = this.#forget(
      person,
      now,
      "interview.deleted",
      whoIs(by)
    );
    this.#db
      .update(links)
      .set({ deletedAt: now, version: sql`${links.version} + 1` })
      .where(eq(links.person, person))
      .run();
    this.#changed(by, "onboarding.interview.deleted", {});
    return forgetting;
  }

  /**
   * What Grasp's admin reads of the links and interviews (admin-snapshot.ts),
   * by person: each link's times, and each interview as numbers. What was
   * said is read here, inside the store, and only its counts leave it.
   */
  adminFacts(): {
    told: boolean;
    mapped: string[];
    links: Omit<
      typeof links.$inferSelect,
      | "version"
      | "ledTeam"
      | "takenAt"
      | "erasedAt"
      | "account"
      | "sentTo"
      | "brainMark"
      | "savedByPage"
      | "savedPageSave"
      | "savedVersion"
      | "laterAt"
    >[];
    interviews: AdminInterviewFacts[];
    /** What the reviews come to, for staff: totals only, none while too few (`#reviewTotals`). */
    reviews: ReviewTotals | null;
  } {
    // Only the counts are kept, read a page of interviews at a time, so a
    // read of a large roster never holds every conversation at once. One
    // interview's progress this core can't read leaves that interview with
    // no counts, not the whole read failing; the log names the person by
    // id alone, never what was kept.
    const countsBy = new Map<string, InterviewCounts>();
    // Whose interview each is, as core counts what of it is shared; one
    // not kept yet as anyone's counts as their own, the stricter.
    const kinds = new Map(
      this.#db
        .select({ person: interviewStates.person, kind: interviewStates.kind })
        .from(interviewStates)
        .all()
        .map(({ person, kind }) => [person, kind])
    );
    let after = "";
    for (;;) {
      const page = this.#db
        .select({
          person: interviews.person,
          progress: interviews.progress,
          feedback: interviews.feedback,
        })
        .from(interviews)
        .where(gt(interviews.person, after))
        .orderBy(asc(interviews.person))
        .limit(adminFactsPage)
        .all();
      for (const row of page) {
        const progress = interviewProgressSchema.safeParse(
          parsedJson(row.progress)
        );
        if (progress.success) {
          countsBy.set(
            row.person,
            countsOf(
              progress.data,
              kinds.get(row.person) ?? "own",
              row.feedback
            )
          );
        } else {
          log.warn("onboarding.admin_facts.unreadable", { person: row.person });
        }
      }
      const last = page.at(-1);
      if (last === undefined || page.length < adminFactsPage) {
        break;
      }
      after = last.person;
    }
    const [row] = this.#db
      .select({ toldAt: onboarding.toldAt })
      .from(onboarding)
      .where(eq(onboarding.id, 1))
      .all();
    const sent = this.#db
      .select({
        person: links.person,
        sentAt: links.sentAt,
        openedAt: links.openedAt,
        remindedAt: links.remindedAt,
        deletedAt: links.deletedAt,
      })
      .from(links)
      // An erased link's times are no longer staff's to read, and the one
      // erasure wrote for someone never sent a link holds none of theirs.
      .where(isNull(links.erasedAt))
      .all();
    return {
      told: (row?.toldAt ?? null) !== null,
      mapped: this.#db
        .select({ id: teams.id })
        .from(teams)
        .where(isNotNull(teams.mappedAt))
        .all()
        .map(({ id }) => id),
      links: sent,
      interviews: this.#db
        .select()
        .from(interviewStates)
        .all()
        .map((state) => ({
          ...state,
          ...(countsBy.get(state.person) ?? noCounts),
        })),
      reviews: this.#reviewTotals(),
    };
  }

  /**
   * What the interviews' reviews come to, for Grasp's staff (GRA-2604):
   * totals only, never whose, and none while too few are reviewed
   * (`reviewTotalsOf`). Each review as its schema reads it; one this core
   * can't read counts as none.
   */
  #reviewTotals(): ReviewTotals | null {
    return reviewTotalsOf(
      this.#db
        .select({ review: interviewReviews.review })
        .from(interviewReviews)
        .all()
        .flatMap(({ review }) => {
          const read = interviewReviewSchema.safeParse(parsedJson(review));
          return read.success ? [read.data] : [];
        })
    );
  }

  /**
   * Delivers audit events the log didn't take yet, and releases every link
   * that is due while the interviews are open; then sets itself again for
   * the next.
   */
  override async alarm(): Promise<void> {
    /** What failed first: thrown once every step ran, so the alarm is retried as Cloudflare retries one. */
    let failed: unknown;
    /**
     * Runs one step of the alarm on its own: one that throws is logged and
     * the rest still run, so a row that always fails can't hold up mail,
     * reminders or anyone's intake for good.
     */
    const step = async (name: string, run: () => unknown): Promise<void> => {
      try {
        await run();
      } catch (error) {
        failed ??= error;
        log.error("onboarding.alarm_step_failed", {
          step: name,
          error: error instanceof Error ? error.name : "unknown",
        });
      }
    };
    try {
      // Erasure first (GRA-329): nothing else that fails holds it up.
      await step("decide", () => {
        this.#decideInterviews();
      });
      await step("forget_fallen", () => {
        this.#forgetFallen();
      });
      await step("forget_lines", async () => {
        await this.forgetLinesNow();
      });
      try {
        await this.eraseTakenOutAfterClose();
      } catch (error) {
        log.error("onboarding.taken_out_unerased", {
          error: error instanceof Error ? error.name : "unknown",
        });
        await this.#alarmBy(Date.now() + purgeRetryMs);
      }
      await step("audit", async () => {
        await this.#drainAudit();
      });
      await step("release", async () => {
        await this.releaseDue();
      });
      // A team's map opens its links.
      await step("draw", async () => {
        if ((await this.drawNext()) !== null) {
          await this.releaseDue();
        }
      });
      await step("remind", async () => {
        await this.remindDue();
      });
      await step("remind_asked", async () => {
        await this.remindAsked();
      });
      await step("update", async () => {
        await this.sendUpdate();
      });
      await step("mail", async () => {
        await this.deliverMail();
      });
      await step("close_conversation", async () => {
        await this.settleNextClose();
      });
      // The Brain's teams into regions after a save of the staff list
      // (GRA-1993): one model call, before the intake's many.
      await step("arrange", async () => {
        await this.arrangeNext();
      });
      // Last: a team's intake makes the most model calls of anything here,
      // and an alarm that runs out of time (15 minutes of wall time for an
      // alarm handler) is cut off where it is. Reminders, the update and
      // mail never wait behind it, and read nothing it writes. The
      // company's opinions follow it: one team's step or the merge a run.
      await step("intake", async () => {
        await this.intakeNext();
      });
      // What Grasp proposes for each routine standing with none yet
      // (GRA-1750): after the intake that notes it, never in a request.
      await step("propose", async () => {
        await this.proposeNext();
      });
      await step("opinions", async () => {
        await this.opinionsNext();
      });
      // How each agreed interview did its job, for Grasp's staff
      // (GRA-2604): one a run, last, as nobody waits for it.
      await step("review", async () => {
        await this.reviewNext();
      });
    } finally {
      // Set again whatever failed above, so what is left is tried again.
      await this.#armLinks();
      await this.#armDrawing();
      await this.#armOpinions();
    }
    // The deck staff asked for from the admin (#2930's map and every
    // drawing): a dozen model calls, which may outrun the alarm, so only
    // once everything people wait on is done and the alarm is set again.
    await step("deck", async () => {
      await this.deckNext();
    });
    if (failed !== undefined) {
      throw failed instanceof Error
        ? failed
        : new Error("An onboarding alarm step failed.");
    }
  }

  /**
   * Queues a mail (mail-outbox.ts) and sends it in the background: once
   * by its key, which starts with its kind (`link/…`), so queuing it again
   * sends nothing. False when its key was queued already, and where the
   * deployment sends no mail: nothing is queued then.
   */
  sendMail(mail: MailToQueue): boolean {
    if (!mailSends(this.env)) {
      return false;
    }
    const queued = this.ctx.storage.transactionSync(() =>
      queueMail(this.ctx.storage.sql, mail)
    );
    this.#deliverMailSoon();
    return queued;
  }

  /**
   * Sends now the mail a day's limit holds, as the admin asks once staff
   * changed the organization's limit or started its mail again.
   */
  async deliverHeldMail(now: number = Date.now()): Promise<void> {
    releaseHeld(this.ctx.storage.sql, now);
    await this.deliverMail(now);
  }

  /** What became of the mail `key`; null for none queued. */
  mailOf(key: string): MailState | null {
    return mailState(this.ctx.storage.sql, key);
  }

  /**
   * Sends the mail due by `now`, after any delivery already running, and
   * sets the alarm for the next mail due. Returns when that is, or null.
   * Where the deployment has no sender (any more), nothing stays queued
   * (`#dropQueued`): none goes once a sender comes back, however late.
   */
  async deliverMail(now: number = Date.now()): Promise<number | null> {
    const before = this.#mailing;
    const run = (async () => {
      // After any delivery already running, the drop too.
      await before;
      if (!mailSends(this.env)) {
        this.ctx.storage.transactionSync(() => {
          this.#dropQueued();
        });
        return null;
      }
      return await deliverMail(this.ctx.storage.sql, {
        send: async (mail) => {
          const sent = await sendMail(this.env, mail);
          const flowing = mailFlowOf(sent);
          if (flowing !== undefined) {
            this.noteMailFlow(flowing);
          }
          if (sent.outcome === "capped") {
            if (sent.limit === null) {
              this.ctx.storage.kv.delete(mailLimitKey);
            } else {
              this.ctx.storage.kv.put(mailLimitKey, sent.limit);
            }
          }
          return sent;
        },
        fill: (person) => this.#linkFill(person),
        wanted: (mail) => this.#mailWanted(mail),
        settled: (state) => {
          this.#mailSettled(state, now);
        },
        now,
      });
    })();
    this.#mailing = quietly(run);
    const next = await run;
    if (next !== null) {
      await this.#alarmBy(next);
    }
    return next;
  }

  /**
   * Releases every link due by `now`, while the interviews are open, and
   * emails each to whoever has an address (the others' are handed to them).
   * Returns whose.
   */
  async releaseDue(now: string = new Date().toISOString()): Promise<string[]> {
    // First: no other call comes in between what is read below and the
    // transaction that sends.
    const said = await this.#mailContext();
    const roster = this.#roster();
    const { plan } = this.#row();
    if (roster === null || plan === null || !this.isOpen()) {
      return [];
    }
    const due = dueLinks(roster, plan, this.#linkFacts(), now);
    if (due.length === 0) {
      return [];
    }
    this.ctx.storage.transactionSync(() => {
      for (const person of due) {
        this.#send({ roster, plan, said }, person, now);
      }
      this.#changed({ type: "system" }, "onboarding.links.sent", {
        count: due.length,
      });
    });
    this.#deliverAudit();
    this.#deliverMailSoon();
    return due;
  }

  /**
   * Sends the one reminder to everyone who hasn't finished
   * `remindAfterWorkingDays` after their link went out, while the
   * interviews run: never to someone who deleted their interview, and
   * never twice. None where the deployment sends no mail (`mailSends`):
   * nobody is noted as reminded, so staff can remind them by hand
   * (`remind`). Returns whom.
   */
  async remindDue(now: string = new Date().toISOString()): Promise<string[]> {
    const said = await this.#mailContext();
    const roster = this.#roster();
    const { plan } = this.#row();
    if (
      !mailSends(this.env) ||
      roster === null ||
      plan === null ||
      !this.isOpen() ||
      dayOf(now) > closesOn(plan)
    ) {
      return [];
    }
    const due = this.#remindable(now);
    if (due.length === 0) {
      return [];
    }
    this.ctx.storage.transactionSync(() => {
      for (const { person, sentAt } of due) {
        this.#db
          .update(links)
          .set({ remindedAt: now })
          .where(eq(links.person, person))
          .run();
        this.#queuePersonMail(
          { roster, plan, said, person, sentAt },
          "reminder",
          now
        );
      }
    });
    this.#deliverMailSoon();
    // A reminder to a second address ended a link: owed at once.
    this.#decideInterviews();
    return due.map(({ person }) => person);
  }

  /**
   * Sends the reminder to everyone who asked for one themselves and whose
   * moment has come (`remindLater`), while the interviews run: once for
   * each ask. Apart from the one reminder Grasp sends by itself, which it
   * neither uses up nor waits for (`links.remindedAt`). Someone no longer
   * owed one (they finished or withdrew since) gets none, and their ask
   * is over all the same. None where the deployment sends no mail
   * (`mailSends`). Returns whom it went to.
   */
  async remindAsked(now: string = new Date().toISOString()): Promise<string[]> {
    const said = await this.#mailContext();
    const roster = this.#roster();
    const { plan } = this.#row();
    if (
      !mailSends(this.env) ||
      roster === null ||
      plan === null ||
      !this.isOpen() ||
      dayOf(now) > closesOn(plan)
    ) {
      return [];
    }
    const due = this.#db
      .select({ person: links.person, laterAt: links.laterAt })
      .from(links)
      .where(and(isNotNull(links.laterAt), lte(links.laterAt, now)))
      .orderBy(asc(links.laterAt), asc(links.person))
      .all();
    if (due.length === 0) {
      return [];
    }
    const owed = new Map(
      this.#owedReminders(roster).map((link) => [link.person, link])
    );
    const sent: string[] = [];
    this.ctx.storage.transactionSync(() => {
      for (const { person, laterAt } of due) {
        this.#db
          .update(links)
          .set({ laterAt: null })
          .where(eq(links.person, person))
          .run();
        const link = owed.get(person);
        if (link !== undefined) {
          this.#queuePersonMail(
            { roster, plan, said, person, sentAt: link.sentAt },
            "reminder",
            now,
            `asked-${laterAt}`
          );
          sent.push(person);
        }
      }
    });
    this.#deliverMailSoon();
    // A reminder to a second address ended a link: owed at once.
    this.#decideInterviews();
    return sent;
  }

  /**
   * Sends the company's onboarding admin their update, on a Monday or a
   * Thursday after the interviews started and until they close, once a
   * day: the numbers they see themselves (`view()`), nothing more. False
   * when none goes, or it went already, and where the deployment sends no
   * mail (`mailSends`): they read the same numbers under Settings ›
   * Interviews.
   */
  async sendUpdate(now: string = new Date().toISOString()): Promise<boolean> {
    const { replyTo: to, ...said } = await this.#mailContext();
    const { plan } = this.#row();
    const day = dayOf(now);
    const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
    if (
      !mailSends(this.env) ||
      plan === null ||
      !this.isOpen() ||
      !updateWeekdays.has(weekday) ||
      day <= plan.start ||
      day > closesOn(plan)
    ) {
      return false;
    }
    const { progress } = this.view(now);
    if (progress === null || to === undefined) {
      return false;
    }
    const queued = this.ctx.storage.transactionSync(() =>
      queueMail(
        this.ctx.storage.sql,
        {
          key: `update/${day}`,
          to,
          about: null,
          fill: null,
          mail: updateMail({
            ...said,
            closes: closesOn(plan),
            numbers: progress,
          }),
        },
        Date.parse(now)
      )
    );
    this.#deliverMailSoon();
    return queued;
  }

  /**
   * What every onboarding mail is written with: the company's name (its
   * sign-in domain while it has none), the language Stephen interviews in
   * first, and the company's onboarding admin, the first admin its
   * sign-in names. The roster has no language of each person's own: they
   * choose theirs once their link opens.
   */
  async #mailContext(): Promise<MailContext> {
    const config = signInConfig(this.env);
    // The deployment's one organization (organization.ts), read here
    // without it: its module reaches sign-in, which reaches this store.
    const [row] = await drizzleD1(this.env.DB)
      .select({ name: organizations.name })
      .from(organizations)
      .limit(1);
    const domains = config?.domains ?? [];
    return {
      company: companyNameIn(this.env, row?.name ?? "") ?? domains[0] ?? "",
      locale: this.stephen().setup.languages[0] ?? "en",
      replyTo: config?.admins[0],
      origin: config?.origin,
    };
  }

  /**
   * Whose reminder is due by `now`: not reminded yet, still owed one
   * (`#owedReminders`), and their link out the working days before. A
   * link handed over on paper is the admin's to remind about.
   */
  #remindable(now: string): { person: string; sentAt: string }[] {
    const roster = this.#roster();
    if (roster === null) {
      return [];
    }
    // Only to whom their link reached: a link mail of Grasp's went, or the
    // admin marked it sent. A link still the admin's to send, or whose
    // mail bounced, gets none by itself: never to an address known to
    // bounce. Once the admin corrects it and the link mail goes, the next
    // run reminds them.
    const mails = this.#linkMails();
    return this.#owedReminders(roster)
      .filter(
        (link) =>
          link.remindedAt === null &&
          dayOf(now) >=
            addWorkingDays(dayOf(link.sentAt), remindAfterWorkingDays) &&
          (link.takenAt !== null || mails.get(link.person) === "sent")
      )
      .map(({ person, sentAt }) => ({ person, sentAt }));
  }

  /**
   * Everyone owed a reminder now (`owesReminder`: never someone who
   * finished, withdrew or deleted their interview, or has no address),
   * with their link, in the order the links went out: for the reminder
   * Grasp sends by itself (`#remindable`), the one someone asked for
   * (`remindAsked`) and the admin's nudge (`nudge`).
   */
  #owedReminders(roster: Roster): (typeof links.$inferSelect)[] {
    // Each read once for everyone: the roster can be thousands of people.
    const byId = new Map(roster.people.map((person) => [person.id, person]));
    const states = this.#interviews();
    const withdrawn = new Set(
      this.#db
        .select({ person: participations.person })
        .from(participations)
        .where(isNotNull(participations.withdrawnAt))
        .all()
        .map(({ person }) => person)
    );
    return this.#db
      .select()
      .from(links)
      .orderBy(asc(links.sentAt), asc(links.person))
      .all()
      .filter((link) => {
        const one = byId.get(link.person);
        return (
          one !== undefined &&
          owesReminder({
            takingPart: takingPart(roster, one),
            email: one.email,
            link,
            completed: (states.get(link.person)?.completedAt ?? null) !== null,
            withdrawn: withdrawn.has(link.person),
          })
        );
      });
  }

  /**
   * Queues someone's link mail or reminder, keyed by when their link went
   * out, in the transaction that sends it; none for someone without an
   * address, and none where the deployment sends no mail (`mailSends`):
   * the admin hands each link over, and nothing reads as a mail that
   * failed. Their link fills in as it is sent.
   */
  #queuePersonMail(
    {
      roster,
      plan,
      said,
      person: id,
      sentAt,
    }: {
      roster: Roster;
      plan: Plan;
      said: MailContext;
      person: string;
      sentAt: string;
    },
    kind: "link" | "reminder",
    now: string = sentAt,
    /**
     * What tells this mail from another of its kind to the same person:
     * when their link went out, for the one link mail and the one reminder
     * Grasp sends by itself.
     */
    mark: string = sentAt
  ): void {
    const person = roster.people.find((each) => each.id === id);
    if (person === undefined || person.email === "") {
      return;
    }
    const words = {
      ...said,
      name: firstName(person.name),
      closes: closesOn(plan),
    };
    // Handed over by the admin where the deployment sends no mail: it
    // went to no address, so it opens for the list's address as it is
    // now (`#heldAt`), one the admin corrects by saving the list.
    if (!mailSends(this.env)) {
      return;
    }
    // A link and a reminder both carry the link: until an account opened
    // it, the one whose address this is opens it (`#holds`).
    this.#linkWentTo(person.id, person.email);
    queueMail(
      this.ctx.storage.sql,
      {
        key: `${kind}/${person.id}/${mark}`,
        to: person.email,
        about: person.id,
        fill: person.id,
        mail:
          kind === "link"
            ? linkMail({
                ...words,
                kind: leads(roster, person.id) ? "lead" : "own",
              })
            : reminderMail(words),
      },
      Date.parse(now)
    );
  }

  /**
   * Drops every mail still queued, where the deployment has no sender, in
   * the caller's transaction, and undoes what each marked: a link mail's
   * address, and a reminder's, so the link follows the list's address
   * unless a mail carried it (`#unsent`); Grasp's own reminder's mark, so
   * it, or one by hand, can go later; an update goes with nothing to
   * undo.
   */
  #dropQueued(): void {
    const queued = this.ctx.storage.sql
      .exec<{ key: string; about: string | null }>(
        "DELETE FROM mail_outbox WHERE state = 'queued' RETURNING key, about"
      )
      .toArray();
    for (const { key, about } of queued) {
      const [kind = "", person = "", mark = ""] = key.split("/");
      if (about === null || person !== about) {
        continue;
      }
      if (kind === "link" || kind === "reminder") {
        this.#unsent(person);
      }
      if (kind === "reminder") {
        // Grasp's own reminder is keyed by when the link went out.
        this.#db
          .update(links)
          .set({ remindedAt: null })
          .where(and(eq(links.person, person), eq(links.sentAt, mark)))
          .run();
      }
    }
  }

  /**
   * `person`'s link follows the list's address while no account opened
   * it (`#heldAt`), unless a mail of Grasp's carried this link (its link
   * mail or a reminder that went): the address a mail that never went
   * would have reached is no longer its own.
   */
  #unsent(person: string): void {
    // A mail of the link they have now: its link mail, keyed by when it
    // went out, or a reminder queued since; never one of a link they had
    // before they left the list.
    const [carried] = this.ctx.storage.sql
      .exec(
        "SELECT 1 FROM mail_outbox JOIN links ON links.person = mail_outbox.about WHERE links.person = ? AND mail_outbox.state = 'sent' AND (mail_outbox.key = 'link/' || links.person || '/' || links.sent_at OR (mail_outbox.key LIKE 'reminder/%' AND mail_outbox.queued_at >= links.sent_at)) LIMIT 1",
        person
      )
      .toArray();
    if (carried !== undefined) {
      return;
    }
    this.#db
      .update(links)
      .set({ sentTo: null })
      .where(and(eq(links.person, person), isNull(links.account)))
      .run();
  }

  /** Sends the mail due now in the background; the alarm retries what is left. */
  #deliverMailSoon(): void {
    this.ctx.waitUntil(this.deliverMail());
  }

  /**
   * What fills the `{{link}}` slot of a mail with someone's link: the
   * link, read as the mail goes. Null once it can't be: they are off the
   * roster, or their link isn't out; or the deployment has no address.
   */
  #linkFill(person: string): Record<string, string> | null {
    const origin = signInConfig(this.env)?.origin;
    const [sent] = this.#db
      .select({ person: links.person })
      .from(links)
      .where(eq(links.person, person))
      .all();
    if (origin === undefined || sent === undefined) {
      return null;
    }
    const path = this.linkOf(person);
    return path === null ? null : { link: `${origin}${path}` };
  }

  /**
   * Records in the log that a mail was sent or ended failed, and why, by
   * its kind: `mail.link.sent`, `mail.link.failed.recipient_suppressed`.
   * Never its words or its address.
   */
  #mailSettled(state: MailState, now: number): void {
    const [kind = "mail"] = state.key.split("/");
    const reason = (state.reason ?? "unknown")
      .replace(/^E_|^mail\./u, "")
      .toLowerCase();
    const what =
      state.state === "sent"
        ? `mail.${kind}.sent`
        : `mail.${kind}.failed.${reason}`;
    this.#db
      .insert(events)
      .values({
        at: new Date(now).toISOString(),
        by: whoIs({ type: "system" }),
        what,
        about: state.about,
      })
      .run();
  }

  /**
   * Sends someone's link, in the caller's transaction: the first link out
   * tells the team, for good; it is emailed to whoever has an address; and
   * everyone but a lead is counted as asked, once ever, so a person taken
   * off and on again isn't asked twice. Whether they lead a team is kept
   * as it is now: a lead named later never makes theirs a lead's interview.
   */
  #send(
    { roster, plan, said }: { roster: Roster; plan: Plan; said: MailContext },
    person: string,
    now: string
  ): void {
    this.#db
      .update(onboarding)
      .set({ toldAt: sql`coalesce(${onboarding.toldAt}, ${now})` })
      .where(eq(onboarding.id, 1))
      .run();
    const ledTeam =
      roster.teams.find((team) => leadsOfTeam(team).includes(person))?.id ??
      null;
    this.#db.insert(links).values({ person, sentAt: now, ledTeam }).run();
    this.#queuePersonMail({ roster, plan, said, person, sentAt: now }, "link");
    const team = roster.people.find(({ id }) => id === person)?.team;
    if (team !== undefined && ledTeam === null) {
      const added = this.#db
        .insert(countedPeople)
        .values({ person, team, talked: false })
        .onConflictDoNothing()
        .returning()
        .all();
      if (added.length > 0) {
        this.#count(team, now, { asked: 1 });
      }
    }
  }

  #linkFacts() {
    return {
      sent: new Set(
        this.#db
          .select({ person: links.person })
          .from(links)
          .all()
          .map(({ person }) => person)
      ),
      interviews: this.#interviews(),
      mapped: new Set(
        this.#db
          .select({ id: teams.id })
          .from(teams)
          .where(isNotNull(teams.mappedAt))
          .all()
          .map(({ id }) => id)
      ),
      unconfirmed: this.#unconfirmed(),
      // Opened by the admin without waiting for the lead: noted as an event of the team's.
      opened: new Set(
        this.#db
          .select({ about: events.about })
          .from(events)
          .where(eq(events.what, teamOpenedEvent))
          .all()
          .flatMap(({ about }) => (about === null ? [] : [about]))
      ),
    };
  }

  /**
   * The admin sends a team's links now, without waiting for its lead's interview and map: its
   * lead never talks, or its map failed, and the team would wait days with nothing shown (a
   * simulated run, 2026-11-28). Stephen then asks each what work they do, as for a team without a
   * lead. The team is noted as opened, and whose of its links that makes due go out, in one
   * transaction with one audit event that counts them: an alarm's release meanwhile can neither
   * take them nor be counted as theirs. Asked again for a team opened already, with nobody due,
   * it does nothing. Returns whose links went out, or why none could.
   */
  async openTeamLinks(
    team: string,
    by: AuditActor,
    now: string = new Date().toISOString()
  ): Promise<string[] | "no_team" | "not_now"> {
    // First: no other call comes in between what is read below and the
    // transaction that sends.
    const said = await this.#mailContext();
    const roster = this.#roster();
    const { plan } = this.#row();
    if (roster?.teams.some(({ id, off }) => id === team && !off) !== true) {
      return "no_team";
    }
    if (plan === null || !this.isOpen() || dayOf(now) > closesOn(plan)) {
      return "not_now";
    }
    const sent = this.ctx.storage.transactionSync(() => {
      const facts = this.#linkFacts();
      const was = facts.opened.has(team);
      const due = dueLinks(
        roster,
        plan,
        { ...facts, opened: new Set([...facts.opened, team]) },
        now
      ).filter(
        (person) => roster.people.find(({ id }) => id === person)?.team === team
      );
      if (was && due.length === 0) {
        return [];
      }
      if (!was) {
        this.#noted(team, teamOpenedEvent, now, "admin");
      }
      for (const person of due) {
        this.#send({ roster, plan, said }, person, now);
      }
      this.#changed(by, "onboarding.team.opened", {
        team,
        count: due.length,
      });
      return due;
    });
    this.#deliverAudit();
    this.#deliverMailSoon();
    return sent;
  }

  /**
   * Sets the alarm for the next team moment still to come, and at most an
   * hour out while anyone's link is still to go, or the interviews run: a
   * lead's map can make a team's links due at any time, and reminders and
   * the admin's update fall due by the day.
   */
  async #armLinks(): Promise<void> {
    // Paused or not, links waiting or not: the erasure at the close runs.
    await this.#armErasure();
    const roster = this.#roster();
    const { plan } = this.#row();
    if (roster === null || plan === null || !this.isOpen()) {
      return;
    }
    const { sent } = this.#linkFacts();
    const waiting = roster.people.filter(
      (person) => takingPart(roster, person) && !sent.has(person.id)
    );
    // While the interviews run, reminders and the admin's update fall due.
    const running = dayOf(new Date().toISOString()) <= closesOn(plan);
    if (waiting.length === 0 && !running) {
      return;
    }
    const now = Date.now();
    // A reminder someone asked for goes at its own moment, as a team's links do.
    const asked = this.#db
      .select({ laterAt: links.laterAt })
      .from(links)
      .where(isNotNull(links.laterAt))
      .all()
      .map(({ laterAt }) => laterAt);
    const moments = [
      ...waiting.map((person) => sendsFrom(plan, person.team)),
      ...asked,
    ]
      .filter((moment) => moment !== null)
      .map((moment) => Date.parse(moment))
      .filter((moment) => moment > now);
    await this.#alarmBy(Math.min(now + linkCheckMs, ...moments));
  }

  /**
   * Sets the alarm for the erasure at the close (`eraseTakenOutAfterClose`)
   * while any interview kept still holds a statement taken out with its
   * words: for the start of the day after the close, or, past it, a
   * moment from now, so a run that failed or skipped one is tried again.
   * Nothing taken out left, nothing is set.
   */
  async #armErasure(): Promise<void> {
    const { plan } = this.#row();
    if (plan === null || !this.#anyTakenOut()) {
      return;
    }
    const closed = Date.parse(`${addDays(closesOn(plan), 1)}T00:00:00.000Z`);
    await this.#alarmBy(Math.max(closed, Date.now() + purgeRetryMs));
  }

  /** Whether any interview kept holds a statement taken out, with its words. */
  #anyTakenOut(): boolean {
    // Only those that hold one taken out at all are read.
    return this.#db
      .select({ person: interviews.person })
      .from(interviews)
      .where(sql`instr(${interviews.progress}, '"out":true') > 0`)
      .all()
      .some(({ person }) => {
        const held = this.#storedProgress(person);
        return held !== null && takenOut(held).length > 0;
      });
  }

  /**
   * The teams whose map is due: a lead who agreed to something not drawn
   * yet. With when each may be drawn, and how often it failed so far.
   */
  #teamsToMap(
    now: number
  ): { id: string; lead: string; after: number; tries: number }[] {
    const roster = this.#roster();
    if (roster === null) {
      return [];
    }
    const due = new Set(this.drawsDue());
    const failures = new Map(
      this.#db
        .select()
        .from(drawFailures)
        .all()
        .map((row) => [row.item, row])
    );
    return roster.teams.flatMap(({ id, lead, off }) => {
      if (off || lead === null || !due.has(lead)) {
        return [];
      }
      const failed = failures.get(`team:${id}`);
      return [
        {
          id,
          lead,
          after: failed === undefined ? now : Date.parse(failed.after),
          tries: failed?.tries ?? 0,
        },
      ];
    });
  }

  /**
   * Everything due to be drawn, in the order it's drawn in: the teams'
   * maps first, so a piece of work is drawn from who does it.
   */
  #dueToDraw(now: number): {
    item: string;
    id: string;
    about: string;
    after: number;
    tries: number;
    work?: WorkToDraw;
    referral?: true;
  }[] {
    return [
      ...this.#teamsToMap(now).map((team) => ({
        ...team,
        item: `team:${team.id}`,
        about: team.lead,
      })),
      // Who does what is put right before work is drawn, so it is drawn
      // from those who do it.
      ...this.#referralsDue(now),
      ...this.#worksToDraw(now).map((work) => ({
        item: `work:${work.id}`,
        id: work.id,
        about: work.about,
        after: work.after,
        tries: work.tries,
        work,
      })),
    ];
  }

  /**
   * The pieces of work due to be drawn: someone who does one, or who is
   * asked about it, agreed to something since it was last drawn. Not
   * before someone other than the lead agreed: the lead's interview was
   * about the whole team, so it tells a piece of work alone only when it
   * is the lead's own. The longest waiting first.
   */
  #worksToDraw(now: number): WorkToDraw[] {
    const roster = this.#roster();
    if (roster === null) {
      return [];
    }
    const agreedAt = new Map(
      this.#db
        .select({
          person: interviewStates.person,
          agreedAt: interviewStates.agreedAt,
        })
        .from(interviewStates)
        .where(isNotNull(interviewStates.agreedAt))
        .all()
        .map(({ person, agreedAt: at }) => [person, at ?? ""])
    );
    const asked = this.#db.select().from(askedAbout).all();
    const drawnFrom = new Map(
      this.#db
        .select({ work: drawnWorks.work, agreed: drawnWorks.agreed })
        .from(drawnWorks)
        .all()
        .map(({ work, agreed }) => [work, agreedOf(agreed)])
    );
    const failures = new Map(
      this.#db
        .select()
        .from(drawFailures)
        .all()
        .map((row) => [row.item, row])
    );
    const teamsOn = new Map(
      roster.teams.filter(({ off }) => !off).map((team) => [team.id, team])
    );
    const teamOf = this.#toldHere(roster);
    const stands = new Map<string, boolean>();
    const standing = (team: string): boolean => {
      const known = stands.get(team);
      if (known !== undefined) {
        return known;
      }
      const backed = this.#mapBacked(team);
      stands.set(team, backed);
      return backed;
    };
    const due = this.#db
      .select()
      .from(works)
      .all()
      .flatMap((row): (WorkToDraw & { since: string })[] => {
        const team = teamsOn.get(row.team);
        // A piece of a map that no longer stands is drawn from nobody
        // until the map is drawn again (GRA-1987).
        if (team === undefined || !standing(row.team)) {
          return [];
        }
        const doers = doersOf(row.doers);
        const told = agreedAbout(row, doers, asked, teamOf, (id) =>
          agreedAt.get(id)
        );
        const tellers = told.map(([id]) => id);
        const agreed = Object.fromEntries(told);
        const leading = leadsOfTeam(team);
        const leadsOwn =
          doers.length > 0 && doers.every((id) => leading.includes(id));
        const before = drawnFrom.get(row.id) ?? {};
        const since = tellers
          .filter((id) => heldFor(before, id) !== agreed[id])
          .map((id) => agreed[id] ?? "")
          .toSorted();
        // Someone it was drawn from who no longer counts for it (moved to
        // another team): drawn again without them.
        const left = Object.keys(before).some(
          (id) => !Object.hasOwn(agreed, id)
        );
        const [first = left ? "" : undefined] = since;
        const last = since.at(-1);
        if (
          first === undefined ||
          (!leadsOwn && tellers.every((id) => leading.includes(id)))
        ) {
          return [];
        }
        const failed = failures.get(`work:${row.id}`);
        return [
          {
            id: row.id,
            team: row.team,
            agreed,
            about:
              tellers.find((id) => agreed[id] === last) ?? tellers[0] ?? "",
            after: failed === undefined ? now : Date.parse(failed.after),
            tries: failed?.tries ?? 0,
            since: first,
          },
        ];
      });
    return due
      .toSorted((a, b) => a.since.localeCompare(b.since))
      .map(({ since: _since, ...work }) => work);
  }

  /**
   * Draws one piece of work from the agreed facts of everyone who does it
   * or is asked about it. The lead's interview was about the whole team,
   * so it tells a piece of work only when nobody else who does it has
   * talked: their own work, say. Otherwise what the lead agreed to is
   * there for context. Drawn, unless someone agreed to more meanwhile:
   * then it's drawn once more. Someone it rests on whose interview went
   * while it was drawn takes the drawing with them.
   */
  async #drawWork(due: WorkToDraw, at: string): Promise<void> {
    // When the drawing begins, before its brief is read, by the clock the
    // approvals it holds are noted by: what it says it was drawn at, so an
    // approval made while the model draws never dates it
    // (drawing-support.ts `asDrawn`).
    const begun = new Date().toISOString();
    // Before anything is read: whose interviews it may be drawn from, the
    // documents and the purge mark as they are now. Whatever changes from
    // here on, while the brief is read too, keeps nothing.
    const lead =
      this.#roster()?.teams.find(({ id }) => id === due.team)?.lead ?? null;
    // Only those with an interview agreed to now: the brief reads no one
    // else's, in the same turn.
    const began = new Map(
      [
        ...this.#interviewsOf([
          ...Object.keys(due.agreed),
          ...(lead === null ? [] : [lead]),
        ]),
      ].filter(([, held]) => held !== null)
    );
    const shared = this.#sharedIds();
    const purges = this.purgeMark();
    const briefed = await this.#briefOf(due);
    if (briefed === "gone") {
      return;
    }
    if (briefed === "nothing") {
      // Nothing agreed to draw from: noted as drawn as it is, so it isn't due again and again.
      this.#keepDrawing(due, null, at);
      return;
    }
    const { brief } = briefed;
    const drawn = await drawWork(
      this.env,
      brief,
      (took) => {
        this.meter(took, at);
      },
      begun
    );
    this.ctx.storage.transactionSync(() => {
      // Their interview deleted meanwhile, or deleted and begun anew; or
      // a document it had for context removed meanwhile; or the kickoff
      // deleted (`purgeMark`): drawn again without it, as the work is
      // still due.
      if (this.#stale(began, purges) || this.#anyForgotten(shared)) {
        return;
      }
      this.#keepDrawing(due, drawn, at);
    });
  }

  /**
   * What a piece of work is drawn from (`#drawWork`): "gone" when it or
   * its team isn't there any more, "nothing" when nobody it would be drawn
   * from agreed to anything. `lead` is the team's lead when what they
   * agreed to is there for context.
   */
  async #briefOf(
    due: Pick<WorkToDraw, "id" | "team" | "agreed">
  ): Promise<{ brief: WorkBrief; lead: string | null } | "gone" | "nothing"> {
    const roster = this.#roster();
    const team = roster?.teams.find(({ id }) => id === due.team);
    const work = this.#worksStanding(due.team).find(({ id }) => id === due.id);
    if (roster === null || team === undefined || work === undefined) {
      return "gone";
    }
    const inputs = Object.keys(due.agreed).flatMap((person) => {
      const input = this.drawInput(person);
      return input === null ? [] : [input];
    });
    // What a lead tells is of the whole team, each of its leads alike.
    const leading = leadsOfTeam(team);
    const others = inputs.filter(({ person }) => !leading.includes(person));
    const telling = others.length > 0 ? others : inputs;
    const leadInput =
      team.lead !== null && telling.every(({ person }) => person !== team.lead)
        ? this.drawInput(team.lead)
        : null;
    if (telling.length === 0) {
      return "nothing";
    }
    const asked = new Map(
      this.#db
        .select()
        .from(askedAbout)
        .all()
        .map(({ person, work: of }) => [person, of])
    );
    const names = new Map(
      this.#db
        .select({ id: works.id, name: works.name })
        .from(works)
        .all()
        .map(({ id, name }) => [id, name])
    );
    const tellers = telling.map(({ person, facts }) => {
      const who = roster.people.find(({ id }) => id === person);
      const of = asked.get(person);
      let about;
      if (leading.includes(person)) {
        about = "the work of the whole team";
      } else if (of !== undefined && of !== work.id) {
        about = names.get(of);
      }
      return {
        person,
        title: who?.title ?? "",
        facts,
        // A file's name is said in the conversation, never read back or
        // approved (GRA-329): only approved facts leave the store.
        example: null,
        ...(about === undefined ? {} : { about }),
      };
    });
    // Read in the same turn as the documents `#drawWork` checks against
    // (`#sharedIds`), before anything is awaited: one shared meanwhile is
    // in neither.
    const shown = this.documentsBrief(team.name);
    const brief: WorkBrief = {
      company: await companyName(this.env),
      team: team.name,
      teams: roster.teams
        .filter(({ id }) => id !== team.id)
        .map(({ name }) => name),
      work: { name: work.name, local: work.local, one: work.one },
      lead: leadInput?.facts.map(({ record }) => record) ?? [],
      tellers,
      documents: shown,
    };
    return { brief, lead: leadInput?.person ?? null };
  }

  /**
   * Which interview each of `people` holds now: when it began, or null for
   * none agreed to. A delete and a new start make it another.
   */
  #interviewsOf(whose: readonly string[]): Map<string, string | null> {
    const rows = this.#db
      .select({
        person: interviewStates.person,
        startedAt: interviewStates.startedAt,
        agreedAt: interviewStates.agreedAt,
        revocations: interviewStates.revocations,
      })
      .from(interviewStates)
      .where(inList(interviewStates.person, whose))
      .all();
    // Something they approved stopping counting (`revocations`, a count,
    // so two in one millisecond still differ) makes what was read before
    // it as gone as a delete does.
    return new Map(
      whose.map((person) => {
        const row = rows.find((each) => each.person === person);
        return [
          person,
          row === undefined || row.agreedAt === null
            ? null
            : `${row.startedAt ?? ""}|${row.revocations}`,
        ];
      })
    );
  }

  /** Who of `began` (`#interviewsOf`) no longer holds the interview they held then. */
  #goneSince(began: Map<string, string | null>): string[] {
    const now = this.#interviewsOf([...began.keys()]);
    return [...began].flatMap(([person, held]) =>
      held === null || now.get(person) !== held ? [person] : []
    );
  }

  /**
   * Whether what a drawing was drawn from changed since it `began` (an
   * interview went, or went and began anew) or the kickoff was deleted
   * since (`purges`, `purgeMark` as it began): then it keeps nothing.
   */
  #stale(began: Map<string, string | null>, purges: number): boolean {
    return this.#goneSince(began).length > 0 || this.purgeMark() !== purges;
  }

  /**
   * A new drawing, with the numbers each person gave in the one before kept where this one has
   * none of theirs and they agreed to nothing new since: what they said is still what they said,
   * and a drawing that missed it (the model leaves out a count now and then: two of three
   * people's at Northwind on a redraw, 2026-11-30) never takes it from the size.
   */
  #withNumbersKept(due: WorkToDraw, drawn: DrawnWork): DrawnWork {
    const [old] = this.#db
      .select({ drawn: drawnWorks.drawn, agreed: drawnWorks.agreed })
      .from(drawnWorks)
      .where(eq(drawnWorks.work, due.id))
      .all();
    if (old?.drawn === null || old?.drawn === undefined) {
      return drawn;
    }
    const oldDrawn: unknown = JSON.parse(old.drawn);
    const oldAgreed: unknown = JSON.parse(old.agreed);
    const before = keptNumbersSchema.safeParse({
      drawn: oldDrawn,
      agreed: oldAgreed,
    });
    if (!before.success || before.data.drawn.per !== drawn.per) {
      return drawn;
    }
    const told = Object.fromEntries(
      Object.entries(drawn.told).map(([person, now]) => {
        // Someone new to it has no telling before, whatever their id
        // (`constructor` too: never one the prototype gives).
        const was = heldFor(before.data.drawn.told, person);
        if (
          was === undefined ||
          gaveNothing(was) ||
          !gaveNothing(now) ||
          heldFor(before.data.agreed, person) !== heldFor(due.agreed, person)
        ) {
          return [person, now];
        }
        return [
          person,
          {
            ...now,
            gave: was.gave,
            volume: was.volume ?? now.volume,
            takes: was.takes ?? now.takes,
            ...(was.volumeOf === undefined ? {} : { volumeOf: was.volumeOf }),
          },
        ];
      })
    );
    return { ...drawn, told };
  }

  /**
   * Keeps a piece of work as drawn, from whose agreements, or as it was
   * when `drawn` is null; and notes as drawn whoever it was drawn for
   * that has nothing else waiting to be drawn. A new drawing replaces the
   * old one whole: the difference checked in the old one goes with it, so
   * a fresh drawing never carries an old one's words (it is checked anew
   * as it reaches the brain).
   */
  #keepDrawing(due: WorkToDraw, drawn: DrawnWork | null, at: string): void {
    const exists = this.#db
      .select({ id: works.id })
      .from(works)
      .where(eq(works.id, due.id))
      .all();
    if (exists.length === 0) {
      return;
    }
    if (drawn !== null) {
      this.#db
        .delete(checkedDifferences)
        .where(eq(checkedDifferences.work, due.id))
        .run();
    }
    const agreed = JSON.stringify(due.agreed);
    const kept = drawn === null ? null : this.#withNumbersKept(due, drawn);
    this.#db
      .insert(drawnWorks)
      .values({
        work: due.id,
        drawn: kept === null ? null : JSON.stringify(kept),
        agreed,
        at,
      })
      .onConflictDoUpdate({
        target: drawnWorks.work,
        set: {
          verification: null,
          // Drawn anew: its counts wait for the next check.
          ...(kept === null
            ? {}
            : { drawn: JSON.stringify(kept), counts: null }),
          agreed,
          at,
        },
      })
      .run();
    const lead = this.#roster()?.teams.find(({ id }) => id === due.team)?.lead;
    const waiting = this.#worksToDraw(Date.now());
    for (const [person, agreedAt] of Object.entries(due.agreed)) {
      // A lead's own drawing is the team's map.
      if (
        person !== lead &&
        !waiting.some((work) => Object.hasOwn(work.agreed, person)) &&
        this.#agreedAt(person) === agreedAt
      ) {
        // As of their generation now: a take-back since the drawing began
        // kept it from being kept (`#goneSince`).
        this.drawn(person, this.#drawGeneration(person) ?? agreedAt);
      }
    }
    if (drawn !== null) {
      this.#noted(due.about, "work.drawn", at, "grasp");
      this.#brainDue(due.team, at);
    }
  }

  /**
   * Notes that something new of a team waits to be given to the brain, at
   * `at` or, where the team was due as late already, a moment after: always
   * later than what an intake under way was due for, so it can't settle
   * the team with this unnoted (`#brainSettled`), though both came in the
   * same millisecond.
   */
  #brainDue(team: string, at: string): void {
    // A team whose every try was used, the last cut off with its claim
    // still standing, starts afresh with what is new: never given up for
    // the tries of before (`#intakeDue`).
    this.#db
      .delete(drawFailures)
      .where(
        and(
          eq(drawFailures.item, `brain:${team}`),
          gte(drawFailures.tries, intakeTriesMax)
        )
      )
      .run();
    const [was] = this.#db
      .select({ dueAt: brainTeams.dueAt })
      .from(brainTeams)
      .where(eq(brainTeams.team, team))
      .all();
    const current = was?.dueAt ?? null;
    const dueAt =
      current === null || at > current
        ? at
        : new Date(Date.parse(current) + 1).toISOString();
    this.#db
      .insert(brainTeams)
      .values({ team, dueAt })
      .onConflictDoUpdate({ target: brainTeams.team, set: { dueAt } })
      .run();
    this.#armSoon();
  }

  /**
   * Notes a team that waits to be given to the brain due again
   * (`#brainDue`), and nothing for one that doesn't: what someone took
   * away from it (off the list, withdrawn, deleted or taken back) brings
   * nothing new to give, but an intake under way may have been made from
   * it and give nothing, its last try too, which must not settle the team
   * with what the others brought unnoted.
   */
  #bumpDueIfPending(team: string | null | undefined, at: string): void {
    if (team === null || team === undefined) {
      return;
    }
    const [pending] = this.#db
      .select({ team: brainTeams.team })
      .from(brainTeams)
      .where(and(eq(brainTeams.team, team), isNotNull(brainTeams.dueAt)))
      .all();
    if (pending !== undefined) {
      this.#brainDue(team, at);
    }
  }

  /**
   * Arms the alarm that draws and gives teams to the brain
   * (`#armDrawing`), once the change that asked for it is done: its
   * transaction committed (or rolled back, which leaves nothing new to
   * arm for). Whatever marks a team due asks it (`#brainDue`), so no
   * caller can leave due work with no alarm to do it, as after the
   * onboarding closed and every link went out. Asked again before it ran,
   * it arms once.
   */
  #armSoon(): void {
    if (this.#arming) {
      return;
    }
    this.#arming = true;
    this.ctx.waitUntil(
      (async () => {
        await Promise.resolve();
        this.#arming = false;
        await this.#armDrawing();
        await this.#armOpinions();
      })()
    );
  }

  /** Notes a team given to the brain as it was at `dueAt`: unless something new came since. */
  #brainSettled(
    team: string,
    dueAt: string,
    verification: Verification | null = null
  ): boolean {
    return (
      this.#db
        .update(brainTeams)
        .set({ dueAt: null, verification })
        .where(and(eq(brainTeams.team, team), eq(brainTeams.dueAt, dueAt)))
        .returning({ team: brainTeams.team })
        .all().length > 0
    );
  }

  /** The teams waiting to be given to the brain, the longest first, with when each may be and how often it failed. */
  #brainDueAt(
    now: number
  ): { team: string; dueAt: string; after: number; tries: number }[] {
    const failures = new Map(
      this.#db
        .select()
        .from(drawFailures)
        .where(like(drawFailures.item, "brain:%"))
        .all()
        .map((row) => [row.item, row])
    );
    return this.#db
      .select({ team: brainTeams.team, dueAt: brainTeams.dueAt })
      .from(brainTeams)
      .where(isNotNull(brainTeams.dueAt))
      .orderBy(asc(brainTeams.dueAt), asc(brainTeams.team))
      .all()
      .flatMap(({ team, dueAt }) => {
        if (dueAt === null) {
          return [];
        }
        const failed = failures.get(`brain:${team}`);
        return [
          {
            team,
            dueAt,
            after: failed === undefined ? now : Date.parse(failed.after),
            tries: failed?.tries ?? 0,
          },
        ];
      });
  }

  /**
   * What a team gives the brain, from the store: its name, everyone's
   * names (for none to reach it), the facts each person who told their
   * own work agreed to, and its pieces of work as drawn. Never the lead's
   * facts, whose role alone says who they are, nor a piece of work drawn
   * from the lead alone. None while the team may not have its results
   * shown (`#teamShowsResults`: nobody in it told its work, switched off,
   * or waiting for the admin): nothing it could note would stand, so no
   * model is asked. It waits until a change makes the team due again.
   */
  #teamIntake(teamId: string): TeamIntake | null {
    const roster = this.#roster();
    const team = roster?.teams.find(({ id }) => id === teamId);
    if (
      roster === null ||
      team === undefined ||
      !this.#teamShowsResults(teamId, { roster })
    ) {
      return null;
    }
    const tellers = this.#tellers(teamId, roster);
    // Everyone who leads it: a co-lead's interview is a lead's too.
    const leading = leadsOfTeam(team);
    const leadAgreed = leading.filter((lead) => this.#agreedAt(lead) !== null);
    // The pieces of work are the lead's map: none reach the brain while
    // what it was drawn from no longer counts (`#mapBacked`, as
    // `#worksStanding`).
    const mapped = this.#mapBacked(teamId) ? this.#teamWorksOf(teamId) : [];
    return {
      team: { id: team.id, name: team.name },
      names: roster.people.map(({ name }) => name),
      tellers,
      works: mapped.flatMap(({ work, agreed }) => {
        const { drawn } = work;
        if (
          drawn === null ||
          drawn.from.length === 0 ||
          drawn.from.every((person) => leading.includes(person))
        ) {
          return [];
        }
        return [
          {
            id: work.id,
            name: work.name,
            local: work.local,
            one: work.one,
            drawn,
            agreed: new Map(Object.entries(agreed)),
            state: work.known.state,
            namedBy: leadAgreed,
            context: leadAgreed.filter((id) => !drawn.from.includes(id)),
          },
        ];
      }),
    };
  }

  /**
   * The people of a team whose facts reach the brain (GRA-329): on its
   * list, not its lead, whose role alone says who they are, who told it
   * in this team (`#toldHere`, GRA-1984), and with something they approved
   * and shared as how their team works that counts (`drawInput`). One of them is
   * enough for the team's work to show (`#teamShowsResults`, GRA-1987).
   */
  #tellers(
    teamId: string,
    /** The list as read once for many teams (a recount), else read here. */
    roster: Roster | null = this.#roster()
  ): TeamIntake["tellers"] {
    const team = roster?.teams.find(({ id }) => id === teamId);
    if (roster === null || team === undefined) {
      return [];
    }
    const toldHere = this.#toldHere(roster);
    const leading = leadsOfTeam(team);
    return roster.people.flatMap(({ id }) => {
      if (toldHere.get(id) !== teamId || leading.includes(id)) {
        return [];
      }
      // With when each was approved as it stands: how old what rests on
      // it is. A recount asks only whether there are any; the times come
      // with the rows it reads anyway, never in a read of their own.
      const drawn = this.#drawInputOf(id);
      return drawn === null || drawn.input.kind !== "own"
        ? []
        : [{ person: id, facts: drawn.dated }];
    });
  }

  /**
   * Whether each of `told`, tellers of the team as an intake read them
   * (`#tellers`), tells its work still, on the list as it is now: in it,
   * having told it there (`#toldHere`), and not leading it. Read in the
   * intake's own transaction, so what it notes rests only on people who
   * count for the team as it commits. Nothing of their facts is read
   * again: `#goneSince` says whether those changed.
   */
  #stillTell(teamId: string, told: readonly string[]): boolean {
    const roster = this.#roster();
    const team = roster?.teams.find(({ id }) => id === teamId);
    if (
      team === undefined ||
      team.off ||
      this.#unconfirmed().teams.has(teamId)
    ) {
      return false;
    }
    const toldHere = this.#toldHere(roster);
    const leading = leadsOfTeam(team);
    return told.every(
      (person) => toldHere.get(person) === teamId && !leading.includes(person)
    );
  }

  /**
   * A team's pieces of work, as anyone but Grasp's staff may meet them: an
   * interview asked about one, a drawing, the review, the team's results.
   * None while its map no longer stands on what its lead shares (GRA-1987,
   * `#mapBacked`): a map is drawn from the lead's shared lines alone, so
   * one drawn before a line it came from stopped counting as shared, or
   * from lines with no destination, names nothing until drawn again.
   */
  #worksStanding(teamId: string): TeamWork[] {
    return this.#mapBacked(teamId) ? this.teamWorks(teamId) : [];
  }

  /**
   * Whether a team's map stands on what its lead's facts are now: drawn
   * from their agreement, and nothing they approved stopped counting since
   * (an edit or a withdrawal, `revocations`). A team without a lead draws
   * no map, so none stands for it: what a former lead's map left behind
   * reaches nobody but staff (GRA-1987).
   */
  #mapBacked(teamId: string): boolean {
    const team = this.#roster()?.teams.find(({ id }) => id === teamId);
    if (team === undefined || team.lead === null) {
      return false;
    }
    const [row] = this.#db
      .select({ mappedFrom: teams.mappedFrom })
      .from(teams)
      .where(eq(teams.id, teamId))
      .all();
    const from = row?.mappedFrom ?? null;
    // Drawn from the lead's admission as it is now: this interview, and
    // every take-back of it there is. A take-back, however close in time,
    // or an interview begun anew, which counts its take-backs from nothing
    // again, leaves the map unbacked until it is drawn again.
    const now = this.#interviewsOf([team.lead]).get(team.lead) ?? null;
    return from !== null && now !== null && from === now;
  }

  /**
   * Notes what a team learned, as it was due at `dueAt` (brain-intake.ts):
   * its claims and the drawings of its work, which the onboarding keeps
   * and hands the new Brain itself (GRA-1748), and who each rests on, here
   * alone. Noting the same again adds nothing. Whether it gave the team:
   * not where something it was made from moved under it, when it notes
   * nothing it made and the team is tried again (`#intakeDue`).
   */
  async #intakeTeam(
    teamId: string,
    dueAt: string,
    at: string
  ): Promise<boolean> {
    const intake = this.#teamIntake(teamId);
    if (intake === null || this.rosterSavedAt() === null) {
      this.#brainSettled(teamId, dueAt);
      return true;
    }
    // Whom it is made from, as their interviews stand now, before anything
    // is awaited: whatever happens to them meanwhile is seen at the end.
    // Only those whose interview counts now and whose facts or drawings
    // it holds: its tellers, the people each drawing was drawn from and
    // its leads. Nothing of anyone else is in it, so someone else's
    // withdrawal or edit, in this team or another, never keeps it from
    // being noted. One who agrees meanwhile makes the team due again.
    const began = new Map(
      [
        ...this.#interviewsOf([
          ...new Set([
            ...intake.tellers.map(({ person }) => person),
            ...intake.works.flatMap(({ drawn, namedBy }) => [
              ...drawn.from,
              ...namedBy,
            ]),
          ]),
        ]),
      ].filter(([, held]) => held !== null)
    );
    const tellers = intake.tellers.map(({ person }) => person);
    // How its work runs, as its people told it, put together and checked
    // (GRA-1084, GRA-1987): never one person's fact as they said it, never
    // a judgment. A failing model throws, and the intake is
    // tried again, with nothing written.
    const checks = checksFor(this.env, (took) => {
      this.meter(took, at);
    });
    const [previous] = this.#db
      .select({ verification: brainTeams.verification })
      .from(brainTeams)
      .where(eq(brainTeams.team, teamId))
      .all();
    const cached = new Map(
      this.#db
        .select({
          work: drawnWorks.work,
          verification: drawnWorks.verification,
        })
        .from(drawnWorks)
        .where(
          inList(
            drawnWorks.work,
            intake.works.map(({ id }) => id)
          )
        )
        .all()
        .map(({ work, verification }) => [work, verification])
    );
    const { claims, verification } = await teamClaims(
      intake,
      checks,
      previous?.verification ?? null
    );
    // Who told each part of each drawing, checked, never the drawing
    // model's word (drawing-support.ts).
    const clean = withoutNames(intake.names);
    const factsOf = new Map(
      intake.tellers.map(({ person, facts }) => [
        person,
        facts.map(({ record, at: approved }) => ({
          text: clean(record),
          at: approved,
        })),
      ])
    );
    const supports = new Map<string, Support>();
    const updates: {
      work: TeamIntake["works"][number];
      support: Support;
      verification: Verification | null;
    }[] = [];
    for (const work of intake.works) {
      // oxlint-disable-next-line no-await-in-loop -- one drawing at a time
      const checked = await checkedSupport(
        checks,
        work,
        factsOf,
        clean,
        cached.get(work.id) ?? null
      );
      supports.set(work.id, checked.support);
      // A hit already has counts and verdicts committed together.
      if (
        checked.verification === null ||
        checked.verification !== cached.get(work.id)
      ) {
        updates.push({ work, ...checked });
      }
    }
    const {
      claims: made,
      drawings,
      rests,
    } = await intakeOf(intake, claims, supports);
    // The team's claims and drawings are these now: any noted before that
    // isn't one of them goes, so no earlier one outlives what it was put
    // together from (only the drawing checked now is the team's, GRA-1084,
    // never one drawn before with fewer than five behind a part of it),
    // found where it is noted whom each rests on. Read before anything is
    // written.
    const current = new Set([
      ...made.map(({ record }) => record),
      ...drawings.map(({ record }) => record),
    ]);
    const noted = this.#db
      .select({ record: brainSent.record, type: brainSent.type })
      .from(brainSent)
      .where(
        and(
          eq(brainSent.team, teamId),
          inList(brainSent.type, ["statement", "workflowVersion"])
        )
      )
      .all();
    const stale = [
      ...new Map(
        noted
          .filter(({ record }) => !current.has(record))
          .map((each) => [each.record, each])
      ).values(),
    ];
    const claimed = [
      ...new Set(
        rests.flatMap(({ record, type }) =>
          type === "statement" ? [record] : []
        )
      ),
    ];
    const restingOn = (record: string): string[] =>
      rests.flatMap(({ record: of, person }) =>
        of === record ? [person] : []
      );
    // A claim or drawing of the team the new backing leaves standing no
    // more, or a team it leaves with nobody who told its work, is out of use in the Brain
    // before this transaction commits (`#recountStanding`): made again
    // then, from what the intake gave, its model never asked twice.
    const { given, fell } = await this.#fallenFirst(() =>
      this.ctx.storage.transactionSync(() => {
        // One rule for whom a record rests on (GRA-1084): someone counts
        // only while what they approved is still exactly what the claims
        // and drawings were made from, read in this transaction against
        // when the intake began (`#goneSince`). Anyone whose interview
        // went since counts for nothing it rests on (the recount), and
        // what was made from them may hold what is gone: the intake then
        // writes nothing it made, neither whom anything rests on nor its
        // week, nor which claims and drawings it no longer makes, nor the
        // differences it checked. Each claim and drawing noted before
        // keeps the backers and the week it was noted with, together,
        // falls only by the recount, and the team stays due for another
        // intake. Past here, everyone it rests on holds the interview it
        // read, in this same transaction.
        // So does anyone whose facts it holds who no longer tells this
        // team's work now (`#stillTell`): moved to another team, off the
        // list, or come to lead it. A lead's role alone says who they
        // are, and a team's people tell only its work.
        if (
          this.#goneSince(began).length > 0 ||
          !this.#stillTell(teamId, tellers)
        ) {
          this.#recountStanding([teamId]);
          return { given: false, fell: true };
        }
        // A claim rests on exactly the people behind it now, and on nobody
        // else: whoever it rested on before, gone marks included, is
        // replaced, as its week is (`#noteClaims`). A gone mark of someone
        // who took back their part before is never kept beside five who
        // back it now, a claim that still stands, where it would never be
        // forgotten (`#forgetFallen` forgets only what falls).
        this.#db
          .delete(brainSent)
          .where(inList(brainSent.record, claimed))
          .run();
        // One row a record: within SQLite's bound parameters.
        for (const rest of rests) {
          this.#db
            .insert(brainSent)
            .values({ ...rest, team: teamId })
            .onConflictDoNothing()
            .run();
        }
        // Each earlier claim or drawing rests on nobody left, and is
        // forgotten here (`#forgetFallen`).
        for (const { record, type } of stale) {
          this.#db
            .update(brainSent)
            .set({ person: sql`${gonePrefix} || ${brainSent.person}` })
            .where(
              and(
                eq(brainSent.record, record),
                not(like(brainSent.person, `${gonePrefix}%`))
              )
            )
            .run();
          this.#db
            .insert(brainSent)
            .values({
              record,
              type,
              team: teamId,
              person: `${gonePrefix}${record}`,
            })
            .onConflictDoNothing()
            .run();
        }
        // Which differences the review may show: those whose two ways
        // someone was checked to tell, each, in the drawing as it stands.
        for (const work of intake.works) {
          const support = supports.get(work.id);
          const { differs } = work.drawn;
          const checked =
            support !== undefined &&
            differs !== null &&
            (support.steps[differs.step] ?? []).length > 0 &&
            support.other.length > 0;
          if (checked) {
            // As checked: each way with the roster's names taken out now,
            // never again with whatever names it has later.
            const shown = {
              drawnAt: work.drawn.at,
              way: clean(work.drawn.steps[differs.step]?.text ?? ""),
              other: clean(differs.other),
              at,
            };
            // In one statement, only while what it was checked from still
            // stands as the intake read it: the drawing it checked, and
            // everyone it rests on (whose interviews are as read, above)
            // told in this team and still in it now (`#toldHere`,
            // GRA-1984). One forgotten, redrawn or moved to another team
            // meanwhile leaves no copy of its words.
            const restsOn = [
              ...new Set([
                ...(support.steps[differs.step] ?? []),
                ...support.other,
              ]),
            ];
            const standing = and(
              sql`EXISTS (SELECT 1 FROM ${drawnWorks}
              WHERE ${drawnWorks.work} = ${work.id}
                AND json_extract(${drawnWorks.drawn}, '$.at') = ${work.drawn.at})`,
              ...restsOn.map(
                (person) => sql`EXISTS (SELECT 1 FROM ${people}
              JOIN ${interviewStates} ON ${interviewStates.person} = ${people.id}
              WHERE ${people.id} = ${person}
                AND ${people.team} = ${teamId}
                AND ${interviewStates.toldIn} = ${teamId})`
              )
            );
            insertWhere(
              this.#db,
              checkedDifferences,
              {
                work: work.id,
                drawnAt: shown.drawnAt,
                way: shown.way,
                other: shown.other,
                at: shown.at,
              },
              standing
            )
              .onConflictDoUpdate({
                target: checkedDifferences.work,
                set: shown,
              })
              .run();
          } else {
            this.#db
              .delete(checkedDifferences)
              .where(eq(checkedDifferences.work, work.id))
              .run();
          }
        }
        // The team's claims (GRA-1741) and drawings (GRA-1748), for the new
        // Brain and the Brain page, each standing as read.
        this.#noteClaims(
          teamId,
          made.map((claim) => ({ ...claim, people: restingOn(claim.record) }))
        );
        this.#noteDrawings(
          teamId,
          drawings.map((drawing) => ({
            ...drawing,
            people: restingOn(drawing.record),
          }))
        );
        const settled = this.#brainSettled(teamId, dueAt, verification);
        // Each drawing's own counts as checked, never as drawn: what an
        // opportunity is sized by (`ownCountsOfWorkflows`), while that
        // drawing stands.
        for (const update of updates) {
          const { work, support } = update;
          this.#db
            .update(drawnWorks)
            .set({
              // An approval during this check made the team due again.
              // Never restore a difference's invalidated verdict over it.
              verification:
                settled || work.drawn.differs === null
                  ? update.verification
                  : null,
              counts: JSON.stringify(
                checkedOwnCounts(work.drawn, support.numbers)
              ),
            })
            .where(
              and(
                eq(drawnWorks.work, work.id),
                eq(
                  drawnWorks.agreed,
                  JSON.stringify(Object.fromEntries(work.agreed))
                ),
                sql`json_extract(${drawnWorks.drawn}, '$.at') = ${work.drawn.at}`
              )
            )
            .run();
        }
        // What it noted no longer stands for its team, or what no longer
        // is the team's, is out of use before this commits.
        this.#recountStanding([teamId]);
        return { given: true, fell: stale.length > 0 };
      })
    );
    // The claims it noted reach the hand-over with their events.
    this.#deliverAudit();
    // Someone it rests on deleted their interview while it ran, or a claim
    // or drawing it noted before isn't the team's now: whom it rested on
    // is forgotten at once.
    if (fell) {
      this.#forgetFallen();
    }
    return given;
  }

  /**
   * Notes, in the caller's transaction, that `person`'s link was queued to
   * `email`: while no account opened it yet, that address alone opens it
   * (`#holds`). Once one did, a send changes nothing.
   */
  #linkWentTo(person: string, email: string): void {
    const address = foldedAddress(email);
    if (address === "") {
      return;
    }
    this.#db
      .update(links)
      .set({ sentTo: address })
      .where(and(eq(links.person, person), isNull(links.account)))
      .run();
  }

  /**
   * Whether someone signing in with `email`, which the company's sign-in
   * verified, may come in for their interview while the gate is closed
   * (auth.ts): a link that is out, not erased, may be opened under it
   * (`#holds`, by its address alone). Says nothing about whose.
   */
  interviewInvites(email: string): boolean {
    const address = foldedAddress(email);
    if (address === "") {
      return false;
    }
    const roster = this.#roster();
    const listed = new Map(
      (roster?.people ?? []).map(({ id, email: on }) => [id, foldedAddress(on)])
    );
    return this.#db
      .select({ person: links.person, sentTo: links.sentTo })
      .from(links)
      .where(isNull(links.erasedAt))
      .all()
      .some(
        ({ person, sentTo }) =>
          listed.has(person) && (sentTo ?? listed.get(person)) === address
      );
  }

  /**
   * People whose interview the new Brain may hold otherwise than the
   * store last decided: something it rests on moved (`interviewDueSql`),
   * or they left the list with a source of theirs still standing.
   */
  #interviewsDue(): string[] {
    return this.ctx.storage.sql
      .exec<{ person: string }>(
        `SELECT l.person AS person FROM links l
          WHERE (${interviewDueSql}) IS NOT l.brain_mark
        UNION
        SELECT b.person AS person FROM brain_interviews b
          WHERE b.erase = 0
            AND NOT EXISTS (SELECT 1 FROM links l WHERE l.person = b.person)`
      )
      .toArray()
      .map(({ person }) => person);
  }

  /** When `person`'s interview is to be decided again (`interviewDueSql`). */
  #interviewDue(person: string): string | null {
    const [row] = this.ctx.storage.sql
      .exec<{ due: string | null }>(
        `SELECT (${interviewDueSql}) AS due FROM links l WHERE l.person = ?`,
        person
      )
      .toArray();
    return row?.due ?? null;
  }

  /**
   * What the new Brain should hold of `person`'s interview now: the facts
   * they approved, readable by the account it belongs to, and its mark,
   * which names exactly that: the account and each approved fact at its
   * revision (`#admittedKeys`, a hash of what was read back and kept).
   * Null for nothing (no account, erased, withdrawn, or nothing approved).
   */
  #interviewWanted(
    person: string
  ): { account: string; text: string; mark: string } | null {
    const [link] = this.#db
      .select({ account: links.account, erasedAt: links.erasedAt })
      .from(links)
      .where(eq(links.person, person))
      .all();
    if (link === undefined || link.account === null || link.erasedAt !== null) {
      return null;
    }
    const text = this.#admitted(person)
      .map(({ record }) => record.trim())
      .filter((record) => record !== "")
      .join("\n");
    if (text === "") {
      return null;
    }
    const approved = this.#admittedKeys(person).toSorted().join(",");
    return { account: link.account, text, mark: `${link.account}|${approved}` };
  }

  /**
   * Decides, in the caller's transaction, what the new Brain is to hold
   * of `person`'s interview, from one read of the store: a source stands
   * for one mark of it (`#interviewWanted`), so one made for another mark
   * is marked to be erased at once, and a new one is noted
   * (`brain_interviews`, under an id minted here) before core adds it
   * (`interviewsToAdd`). Its row stays until the Brain's erasure of it
   * returned, so the Brain never holds an interview the store doesn't know
   * of. A new one is noted in the onboarding's own log alone, which only
   * staff read: nothing of anyone's interview reaches the audit log the
   * company reads, not even that it is in their Brain (GRA-1790).
   */
  #decideInterview(person: string, now: string): void {
    const wanted = this.#interviewWanted(person);
    const rows = this.#db
      .select()
      .from(brainInterviews)
      .where(eq(brainInterviews.person, person))
      .all();
    const standing = rows.find(
      (row) =>
        !row.erase &&
        wanted !== null &&
        row.mark === wanted.mark &&
        row.account === wanted.account
    );
    for (const row of rows) {
      if (row !== standing && !row.erase) {
        this.#db
          .update(brainInterviews)
          .set({ erase: true })
          .where(eq(brainInterviews.source, row.source))
          .run();
      }
    }
    if (wanted !== null && standing === undefined) {
      this.#db
        .insert(brainInterviews)
        .values({
          source: crypto.randomUUID(),
          person,
          account: wanted.account,
          mark: wanted.mark,
        })
        .run();
      this.#noted(person, "interview.in_brain", now);
    }
    this.#db
      .update(links)
      .set({ brainMark: this.#interviewDue(person) })
      .where(eq(links.person, person))
      .run();
  }

  /**
   * Notes, in the caller's transaction, that the new Brain is to take the
   * team claim `source`: an audit event naming it, which the outbox's
   * drain notes as a hand-over (brain-hand-overs.ts), in the same
   * transaction as the row that says it stands. What it holds is read when
   * the hand-over runs (`claimToHand`), never here.
   */
  #noteClaimSource(source: string): void {
    this.#noteHandOver("claim", source);
  }

  /**
   * Notes `producer`'s source `id` for core's hand-over to the new Brain,
   * in the transaction of the change that moved it: an event in the
   * onboarding's log, and its audit event in the outbox, whose drain
   * notes the hand-over (brain-hand-overs.ts). Names the source by its id
   * alone; what it holds is read when the hand-over runs.
   */
  #noteHandOver(
    producer: "claim" | "drawing" | "kickoff" | "opinion" | "roster",
    id: string
  ): void {
    const at = new Date().toISOString();
    const {
      actions: [action],
      target: targetType,
    } = handOverProducers[producer];
    this.#db
      .insert(events)
      .values({ at, by: whoIs({ type: "system" }), what: action, about: null })
      .run();
    const event = createAuditEvent(
      {
        actor: { type: "system" },
        action,
        target: { type: targetType, id },
        detail: {},
      },
      "core"
    );
    this.#db
      .insert(auditOutbox)
      .values({
        id: event.id,
        event: JSON.stringify(event),
        createdAt: new Date(),
      })
      .run();
  }

  /**
   * Decides, in one transaction, what the new Brain is to hold of every
   * interview whose decision is due (`#decideInterview`): at most everyone
   * on the list, which `onboardingPeopleMax` bounds. Each new source waits
   * for core to add it (`interviewsToAdd`); each that no longer stands is
   * owed an erasure (`owedErasures`). Run after every change that may move
   * one, and from core's clock.
   */
  #decideInterviews(now: string = new Date().toISOString()): void {
    this.ctx.storage.transactionSync(() => {
      for (const person of this.#interviewsDue()) {
        this.#decideInterview(person, now);
      }
    });
  }

  /** Interviews waiting to be added, before reading any of their text. */
  #pendingInterviews(person?: string) {
    return this.#db
      .select()
      .from(brainInterviews)
      .where(
        and(
          eq(brainInterviews.erase, false),
          eq(brainInterviews.added, false),
          person === undefined ? undefined : eq(brainInterviews.person, person)
        )
      );
  }

  /**
   * One check for the clock when the Brain is caught up. An interview due
   * a decision may create work even with every queue empty. Leave decisions
   * and the order of erasures and adds to the usual settlement.
   */
  brainWorkDue(): boolean {
    return (
      this.kickoffErasuresOwed().length > 0 ||
      this.rosterErasuresOwed().length > 0 ||
      this.#interviewsDue().length > 0 ||
      [
        this.#pendingInterviews(),
        ...Object.values(this.#erasureQueries()),
      ].some((query) => query.limit(1).all().length > 0)
    );
  }

  /**
   * The interview sources core is to add to the new Brain now: each the
   * store decided stands and core hasn't added yet, with the account that
   * reads it and the text it stands for, as they are now; only `person`'s
   * when given (after a request of theirs). Core adds each with
   * `addSource` and says so (`addedToBrain`); a source that stops standing
   * meanwhile is owed an erasure, and the erasure closes its key, so an
   * add that lands after it is refused.
   */
  interviewsToAdd(
    person?: string
  ): { source: string; account: string; text: string }[] {
    this.#decideInterviews();
    const rows = this.#pendingInterviews(person).all();
    return rows.flatMap((row) => {
      const wanted = this.#interviewWanted(row.person);
      return wanted === null ||
        wanted.mark !== row.mark ||
        wanted.account !== row.account
        ? []
        : [{ source: row.source, account: row.account, text: wanted.text }];
    });
  }

  /** Notes that core added the interview `source` to the new Brain: it is not added again. */
  addedToBrain(source: string): void {
    this.ctx.storage.transactionSync(() => {
      this.#db
        .update(brainInterviews)
        .set({ added: true })
        .where(eq(brainInterviews.source, source))
        .run();
    });
  }

  /**
   * The team claims standing now (`standingClaim`), as every member reads
   * them on the Brain page (GRA-1748), by the rule the hand-over adds them
   * by (`claimToHand`). Each with its kind, its team and its words; never
   * who backs it.
   */
  standingClaims(): StandingClaim[] {
    return this.#db
      .select({
        source: brainClaims.source,
        team: brainClaims.team,
        kind: brainClaims.kind,
        text: brainClaims.text,
      })
      .from(brainClaims)
      .where(and(standingClaim, isNotNull(brainClaims.kind)))
      .all()
      .flatMap(({ source, team, kind, text }) =>
        kind === null ? [] : [{ source, team, kind, text }]
      );
  }

  /**
   * The company's opinions standing now (`standingOpinion`, GRA-1987), as
   * every member reads them on the Brain page, by the rule the hand-over
   * adds them by (`opinionToHand`): each with its kind and words, in the
   * order of its words, never by when, and never with a team or who or
   * how many back it.
   */
  standingOpinions(): StandingOpinion[] {
    return this.#db
      .select({
        source: brainOpinions.source,
        kind: brainOpinions.kind,
        text: brainOpinions.text,
        at: brainOpinions.at,
      })
      .from(brainOpinions)
      .where(standingOpinion)
      .orderBy(asc(brainOpinions.text), asc(brainOpinions.source))
      .all();
  }

  /**
   * The opinion `source` as the hand-over adds it now: its sentence, only
   * while it stands (`standingOpinion`). Null otherwise.
   */
  opinionToHand(source: string): { text: string } | null {
    const [row] = this.#db
      .select({ text: brainOpinions.text })
      .from(brainOpinions)
      .where(and(eq(brainOpinions.source, source), standingOpinion))
      .all();
    return row ?? null;
  }

  /**
   * The lines `person` left only counted anonymously that count now
   * (GRA-1987): approved, in an interview they agree to, not shared as
   * how their team works, and never a line only used to know whom to ask
   * (`onlyForAsking`, the one guard). As the record keeps them.
   */
  #anonymousLines(person: string, agreed: ReadonlySet<string>): string[] {
    const [state] = this.#db
      .select({ kind: interviewStates.kind })
      .from(interviewStates)
      .where(eq(interviewStates.person, person))
      .all();
    if (state === undefined || !agreed.has(person)) {
      return [];
    }
    return this.#admitted(person).flatMap((fact) =>
      fact.share === "team" || onlyForAsking(fact.tag, state.kind)
        ? []
        : [fact.record]
    );
  }

  /**
   * Who may back the company's opinions now, with their lines only
   * counted anonymously, by team: everyone on the list with such a line
   * that counts, in a team taking part (not switched off, not waiting for
   * the admin), leads too: a role says nothing in a company's opinion.
   * The one rule for the company's floor and for whom an opinion rests on.
   */
  #opinionTellers(
    roster: Roster | null = this.#roster()
  ): Map<string, { team: string; lines: string[] }> {
    if (roster === null) {
      return new Map();
    }
    const waiting = this.#unconfirmed().teams;
    const teamsTakingPart = new Set(
      roster.teams.flatMap(({ id, off }) =>
        off || waiting.has(id) ? [] : [id]
      )
    );
    const agreed = this.#agreedPeople();
    return new Map(
      roster.people.flatMap(({ id, team }) => {
        if (team === null || !teamsTakingPart.has(team)) {
          return [];
        }
        const lines = this.#anonymousLines(id, agreed);
        return lines.length === 0 ? [] : [[id, { team, lines }]];
      })
    );
  }

  /**
   * The company's opinions that no longer stand (`opinionStands`) and
   * may still be in use in the Brain, or that are owed their erasure and
   * this object hasn't seen taken out: what any recount takes out before
   * its change commits (`#recountStanding`). Opinions have no team, so
   * every recount asks.
   */
  #opinionsFalling(): FallingSource[] {
    const held = this.#db
      .select({
        source: brainOpinions.source,
        record: brainOpinions.record,
        erase: brainOpinions.erase,
      })
      .from(brainOpinions)
      .all();
    if (held.length === 0) {
      return [];
    }
    const standing = held.filter(({ erase }) => !erase);
    const tellers = standing.length === 0 ? new Map() : this.#opinionTellers();
    return held.flatMap(({ source, record, erase }) => {
      const id = { producer: "opinion" as const, id: source };
      if (erase) {
        return this.#mayBeInUse(id, erase) ? [id] : [];
      }
      const backers = this.#db
        .select({ person: opinionBackers.person })
        .from(opinionBackers)
        .where(eq(opinionBackers.record, record))
        .all()
        .map(({ person }) => person);
      return opinionStands(backers, tellers) ? [] : [id];
    });
  }

  /**
   * Marks the opinions `sources` to be erased, in the caller's
   * transaction (`#fallenFirst`), and forgets whom those still standing
   * rested on. Nothing is made due: the opinions are put together again
   * once five more people's lines change (`#opinionsRun`).
   */
  #opinionsFell(sources: readonly string[]): void {
    if (sources.length === 0) {
      return;
    }
    const fell = this.#db
      .select({ record: brainOpinions.record })
      .from(brainOpinions)
      .where(and(inList(brainOpinions.source, sources), standingOpinion))
      .all()
      .map(({ record }) => record);
    this.#db
      .delete(opinionBackers)
      .where(inList(opinionBackers.record, fell))
      .run();
    this.#db
      .update(brainOpinions)
      .set({ erase: true })
      .where(inList(brainOpinions.source, sources))
      .run();
  }

  /**
   * Forgets, in the caller's transaction, every candidate and opinion
   * `person` was behind: what they approved stopped counting, or they are
   * erased. The recount of the change then takes out what that leaves
   * under five (`#recountStanding`).
   */
  #forgetOpinionsOf(person: string): void {
    // Every hash taken over their lines goes too: the teams their
    // candidates were of, the team they are in, and the merge's. So the
    // next run puts those teams together anew, and their lines count as
    // changed (no `opinion_people` row): a line moved away and back, an
    // edit undone or a new start with the same lines backs again.
    const teamsOf = new Set(
      this.#db
        .select({ team: opinionCandidates.team })
        .from(opinionCandidates)
        .where(eq(opinionCandidates.person, person))
        .all()
        .map(({ team }) => team)
    );
    const now = this.#teamOfPerson(person);
    if (now !== null) {
      teamsOf.add(now);
    }
    this.#db
      .delete(opinionInputs)
      .where(
        inList(opinionInputs.key, [
          "merge",
          ...[...teamsOf].map((team) => `team:${team}`),
        ])
      )
      .run();
    this.#db
      .delete(opinionCandidates)
      .where(eq(opinionCandidates.person, person))
      .run();
    this.#db
      .delete(opinionBackers)
      .where(eq(opinionBackers.person, person))
      .run();
    this.#db
      .delete(opinionPeople)
      .where(eq(opinionPeople.person, person))
      .run();
  }

  /**
   * Forgets, in the caller's transaction, every candidate, backing and
   * line mark of the company's opinions held for someone on `roster` whose
   * team doesn't take part (switched off, or waiting for the admin): they
   * back nothing (`#opinionTellers`), so nothing of theirs is kept.
   */
  #forgetOpinionsOfTeamsOut(roster: Roster): void {
    const waiting = this.#unconfirmed().teams;
    const out = new Set(
      roster.teams.flatMap(({ id, off }) =>
        off || waiting.has(id) ? [id] : []
      )
    );
    const held = new Set(
      [
        ...this.#db
          .select({ person: opinionPeople.person })
          .from(opinionPeople)
          .all(),
        ...this.#db
          .select({ person: opinionCandidates.person })
          .from(opinionCandidates)
          .all(),
        ...this.#db
          .select({ person: opinionBackers.person })
          .from(opinionBackers)
          .all(),
      ].map(({ person }) => person)
    );
    for (const { id, team } of roster.people) {
      if (held.has(id) && team !== null && out.has(team)) {
        this.#forgetOpinionsOf(id);
      }
    }
  }

  /**
   * Forgets, in a transaction of its own, everything the company's
   * opinions are put together from: every candidate, every hash of what
   * a model was given, and of anyone's lines. While fewer than seven may
   * back an opinion none stands (the recount took them out), and nothing
   * taken over people's lines is kept for a merge that can't happen.
   */
  #opinionsBelowFloor(): void {
    this.ctx.storage.transactionSync(() => {
      this.#db.delete(opinionCandidates).run();
      this.#db.delete(opinionInputs).run();
      this.#db.delete(opinionPeople).run();
    });
  }

  /**
   * Who of `tellers` (`#opinionTellers`) has lines only counted
   * anonymously other than when the opinions were last put together from
   * them, each with a hash of their lines now (`linesMark`), and the run
   * under way, if any: each person it took in, with the hash it took.
   */
  async #opinionsState(
    tellers: ReadonlyMap<string, { team: string; lines: string[] }>
  ): Promise<{
    marks: Map<string, string>;
    changed: string[];
    run: Map<string, string>;
  }> {
    const marks = new Map<string, string>();
    for (const [person, { lines }] of tellers) {
      // oxlint-disable-next-line no-await-in-loop -- a hash each
      marks.set(person, await linesMark(person, lines));
    }
    const rows = this.#db.select().from(opinionPeople).all();
    const merged = new Map(rows.map((row) => [row.person, row.mergedFrom]));
    const run = new Map(
      rows.flatMap(({ person, runFrom }) =>
        runFrom === null ? [] : [[person, runFrom] as const]
      )
    );
    return {
      marks,
      changed: [...marks].flatMap(([person, mark]) =>
        merged.get(person) === mark ? [] : [person]
      ),
      run,
    };
  }

  /**
   * Sets the alarm for the company's opinions (GRA-1987) when a run is
   * under way, or five or more people's lines only counted anonymously
   * changed since they were last put together: the same five that protect
   * whom an opinion rests on, so whatever tips one to standing hides among
   * five people's changes. While the company has fewer than seven who may
   * back one, nothing is armed and nothing is kept (`#opinionsBelowFloor`).
   */
  async #armOpinions(): Promise<void> {
    const tellers = this.#opinionTellers();
    if (!companyMayHaveOpinions(tellers.size)) {
      this.#opinionsBelowFloor();
      return;
    }
    const { changed, run } = await this.#opinionsState(tellers);
    if (run.size === 0 && changed.length < opinionBackersMin) {
      return;
    }
    const [failed] = this.#db
      .select()
      .from(drawFailures)
      .where(eq(drawFailures.item, opinionsItem))
      .all();
    const after = failed === undefined ? 0 : Date.parse(failed.after);
    await this.#alarmBy(Math.max(after, Date.now() + drawNextMs));
  }

  /**
   * Puts the company's opinions together (GRA-1987): a run starts once
   * five or more people's lines only counted anonymously changed since
   * they were last put together, and takes in only what was agreed as it
   * started (`opinion_people.run_from`): anyone whose lines change while it
   * runs counts towards the next five instead. Each run does one team
   * whose lines changed (`opinions:<team>`), then the company's merge
   * (`opinions`). A company with fewer than seven who may back one asks no
   * model. What fails is tried again after a minute, five and thirty, then
   * given up until five more change. Returns what it did, or null.
   */
  async opinionsNext(now: number = Date.now()): Promise<string | null> {
    return await this.#withBrain(async () => await this.#opinionsRun(now));
  }

  async #opinionsRun(now: number): Promise<string | null> {
    const roster = this.#roster();
    const tellers = this.#opinionTellers(roster);
    if (roster === null || !companyMayHaveOpinions(tellers.size)) {
      this.#opinionsBelowFloor();
      return null;
    }
    const [failed] = this.#db
      .select()
      .from(drawFailures)
      .where(eq(drawFailures.item, opinionsItem))
      .all();
    if (failed !== undefined && Date.parse(failed.after) > now) {
      return null;
    }
    const state = await this.#opinionsState(tellers);
    let { run } = state;
    if (run.size === 0) {
      if (state.changed.length < opinionBackersMin) {
        return null;
      }
      // The run starts: it takes in each teller as their lines are now.
      run = state.marks;
      this.ctx.storage.transactionSync(() => {
        for (const [person, mark] of run) {
          this.#db
            .insert(opinionPeople)
            .values({ person, runFrom: mark })
            .onConflictDoUpdate({
              target: opinionPeople.person,
              set: { runFrom: mark },
            })
            .run();
        }
      });
    }
    // Only who still holds the lines the run took them in with.
    const taken = new Map(
      [...tellers].filter(
        ([person]) => run.get(person) === state.marks.get(person)
      )
    );
    const at = new Date(now).toISOString();
    try {
      const team = await this.#formCandidates(at, roster, taken);
      if (team !== null) {
        return `${opinionsItem}:${team}`;
      }
      await this.#mergeOpinions(at, roster, taken);
      this.#opinionsRunEnded();
    } catch (error) {
      const tries = (failed?.tries ?? 0) + 1;
      log.error("onboarding.opinions_failed", {
        tries,
        error: error instanceof Error ? error.name : "unknown",
      });
      const wait = drawRetryMs[tries - 1];
      if (wait === undefined && error instanceof OpinionTeamError) {
        // One team given up on until its lines change: the run goes on
        // with the other teams and the merge, never held up by it.
        const { team, input } = error;
        this.ctx.storage.transactionSync(() => {
          this.#db
            .delete(drawFailures)
            .where(eq(drawFailures.item, opinionsItem))
            .run();
          this.#db
            .insert(opinionInputs)
            .values({ key: `team:${team}`, input: `${givenUpPrefix}${input}` })
            .onConflictDoUpdate({
              target: opinionInputs.key,
              set: { input: `${givenUpPrefix}${input}` },
            })
            .run();
        });
        return `${opinionsItem}:${team}`;
      }
      if (wait === undefined) {
        // The merge given up until five more change: what it took in
        // counts as merged, so the next run starts from them.
        this.#opinionsRunEnded();
        return opinionsItem;
      }
      const after = new Date(now + wait).toISOString();
      this.ctx.storage.transactionSync(() => {
        this.#db
          .insert(drawFailures)
          .values({ item: opinionsItem, tries, after })
          .onConflictDoUpdate({
            target: drawFailures.item,
            set: { tries, after },
          })
          .run();
      });
    }
    return opinionsItem;
  }

  /** Ends the run under way: what each person's lines were as it took them in is what was last merged. */
  #opinionsRunEnded(): void {
    this.ctx.storage.transactionSync(() => {
      this.#db
        .delete(drawFailures)
        .where(eq(drawFailures.item, opinionsItem))
        .run();
      this.#db
        .update(opinionPeople)
        .set({ mergedFrom: opinionPeople.runFrom, runFrom: null })
        .where(isNotNull(opinionPeople.runFrom))
        .run();
    });
  }

  /**
   * Puts the candidates of the first team whose lines, as the run took
   * them in (`taken`), changed since they were last put together
   * (`candidateInputOf`), and keeps them in this store alone: the team,
   * or null when every team's are current. A team that left the list
   * takes its candidates with it.
   */
  async #formCandidates(
    at: string,
    roster: Roster,
    taken: ReadonlyMap<string, { team: string; lines: string[] }>
  ): Promise<string | null> {
    const listed = new Set(roster.teams.map(({ id }) => `team:${id}`));
    this.ctx.storage.transactionSync(() => {
      for (const { key } of this.#db.select().from(opinionInputs).all()) {
        if (key.startsWith("team:") && !listed.has(key)) {
          this.#db
            .delete(opinionCandidates)
            .where(eq(opinionCandidates.team, key.slice("team:".length)))
            .run();
          this.#db
            .delete(opinionInputs)
            .where(eq(opinionInputs.key, key))
            .run();
        }
      }
    });
    const formed = new Map(
      this.#db
        .select()
        .from(opinionInputs)
        .all()
        .map(({ key, input }) => [key, input])
    );
    for (const { id: team } of roster.teams.toSorted((a, b) =>
      a.id.localeCompare(b.id)
    )) {
      const brief: CandidateBrief = {
        names: roster.people.map(({ name }) => name),
        teamNames: roster.teams.map(({ name }) => name),
        tellers: [...taken].flatMap(([person, told]) =>
          told.team === team ? [{ person, lines: told.lines }] : []
        ),
      };
      // oxlint-disable-next-line no-await-in-loop -- a hash a team, until one changed
      const input = await candidateInputOf(brief);
      const held = formed.get(`team:${team}`);
      // Put together from this input already, or given up on for it after
      // its tries: either way nothing to ask until its lines change.
      if (held === input || held === `${givenUpPrefix}${input}`) {
        continue;
      }
      // Whose interviews it is put together from, before anything is
      // awaited: anyone's that moves meanwhile counts for nothing of it.
      const began = this.#interviewsOf(
        brief.tellers.map(({ person }) => person)
      );
      let candidates: Awaited<ReturnType<typeof teamCandidates>>;
      try {
        // oxlint-disable-next-line no-await-in-loop -- one team a run
        candidates = await teamCandidates(
          brief,
          opinionChecks(this.env, (took) => {
            this.meter(took, at);
          })
        );
      } catch (error) {
        throw new OpinionTeamError(team, input, error);
      }
      // oxlint-disable-next-line no-await-in-loop -- one team a run
      const ids = await Promise.all(
        candidates.map(async ({ text }) => await candidateId(team, text))
      );
      this.ctx.storage.transactionSync(() => {
        const gone = new Set(this.#goneSince(began));
        // Nor anyone who may back none now (their team switched off while
        // the model was asked).
        const telling = this.#opinionTellers();
        for (const person of brief.tellers.map(({ person: of }) => of)) {
          if (!telling.has(person)) {
            gone.add(person);
          }
        }
        this.#db
          .delete(opinionCandidates)
          .where(eq(opinionCandidates.team, team))
          .run();
        for (const [index, { text, people: on }] of candidates.entries()) {
          for (const person of on.filter((each) => !gone.has(each))) {
            this.#db
              .insert(opinionCandidates)
              .values({ id: ids[index] ?? "", team, text, person })
              .onConflictDoNothing()
              .run();
          }
        }
        // Kept only while nobody it was taken over went meanwhile.
        if (gone.size === 0) {
          this.#db
            .insert(opinionInputs)
            .values({ key: `team:${team}`, input })
            .onConflictDoUpdate({
              target: opinionInputs.key,
              set: { input },
            })
            .run();
        }
      });
      return team;
    }
    return null;
  }

  /**
   * Merges every team's candidates of the people the run took in
   * (`taken`) into the company's opinions (company-opinions.ts) and notes
   * them (`#noteOpinions`): from the candidates' sentences alone, never a
   * person or a team. When what it would be given is what the opinions
   * standing were put together from (`opinion_inputs` `merge`), no model is
   * asked and nothing changes.
   */
  async #mergeOpinions(
    at: string,
    roster: Roster,
    taken: ReadonlyMap<string, { team: string; lines: string[] }>
  ): Promise<void> {
    const byId = new Map<
      string,
      { id: string; text: string; people: string[] }
    >();
    for (const { id, text, person } of this.#db
      .select()
      .from(opinionCandidates)
      .all()) {
      if (!taken.has(person)) {
        continue;
      }
      const held = byId.get(id) ?? { id, text, people: [] };
      held.people.push(person);
      byId.set(id, held);
    }
    const candidates = [...byId.values()];
    const brief = {
      candidates,
      names: roster.people.map(({ name }) => name),
      teamNames: roster.teams.map(({ name }) => name),
      lines: new Map([...taken].map(([person, { lines }]) => [person, lines])),
    };
    const input = await mergeInputOf(brief);
    const [held] = this.#db
      .select()
      .from(opinionInputs)
      .where(eq(opinionInputs.key, "merge"))
      .all();
    if (held?.input === input) {
      return;
    }
    const began = this.#interviewsOf([
      ...new Set(candidates.flatMap(({ people: on }) => on)),
    ]);
    const opinions = await companyOpinions(
      brief,
      opinionChecks(this.env, (took) => {
        this.meter(took, at);
      })
    );
    await this.#fallenFirst(() => {
      this.ctx.storage.transactionSync(() => {
        const gone = new Set(this.#goneSince(began));
        this.#noteOpinions(
          opinions.map((opinion) => ({
            ...opinion,
            people: opinion.people.filter((person) => !gone.has(person)),
          })),
          at
        );
        // Kept only while nobody it was taken over went meanwhile.
        if (gone.size === 0) {
          this.#db
            .insert(opinionInputs)
            .values({ key: "merge", input })
            .onConflictDoUpdate({
              target: opinionInputs.key,
              set: { input },
            })
            .run();
        }
      });
    });
    // The opinions it noted reach the hand-over with their events.
    this.#deliverAudit();
  }

  /**
   * Notes, in the caller's transaction, that `opinions` are the company's
   * opinions now (GRA-1987): each new one that stands (`opinionStands`)
   * is to be written to the new Brain under a change key minted here, and
   * whom it rests on is noted here alone. Each noted before that isn't one
   * of them any more (no longer made, or no longer backed by five) falls:
   * it is out of use in the Brain before this transaction commits
   * (`SourcesFallError`, `#fallenFirst`).
   */
  #noteOpinions(
    opinions: readonly {
      record: string;
      kind: StatementKind;
      text: string;
      people: readonly string[];
    }[],
    at: string
  ): void {
    const tellers = this.#opinionTellers();
    const shown = opinions.filter(({ people: on }) =>
      opinionStands(on, tellers)
    );
    const current = new Set(shown.map(({ record }) => record));
    const held = this.#db
      .select({ source: brainOpinions.source, record: brainOpinions.record })
      .from(brainOpinions)
      .where(standingOpinion)
      .all();
    const dropped = held.filter(({ record }) => !current.has(record));
    if (dropped.length > 0) {
      throw new SourcesFallError(
        dropped.map(({ source }) => ({ producer: "opinion", id: source }))
      );
    }
    const kept = new Set(held.map(({ record }) => record));
    for (const { record, kind, text, people: on } of shown) {
      // Whom it rests on is exactly who backs it now.
      this.#db
        .delete(opinionBackers)
        .where(eq(opinionBackers.record, record))
        .run();
      // Only who may back one now: someone whose team was switched off
      // while the run asked its model is never noted again.
      for (const person of on.filter((each) => tellers.has(each))) {
        this.#db
          .insert(opinionBackers)
          .values({ record, person })
          .onConflictDoNothing()
          .run();
      }
      if (!kept.has(record)) {
        const source = crypto.randomUUID();
        this.#db
          .insert(brainOpinions)
          .values({ source, record, kind, text, at: at.slice(0, 10) })
          .run();
        this.#noteHandOver("opinion", source);
      }
    }
  }

  /**
   * The drawings standing now (`standingDrawing`), as every member reads
   * them on the Brain page (GRA-1748), by the rule the hand-over adds them
   * by (`drawingToHand`): each piece of work's one drawing, with its team
   * and names. Never who told what.
   */
  standingDrawings(): StandingDrawing[] {
    return this.#db
      .select()
      .from(brainDrawings)
      .where(standingDrawing)
      .all()
      .flatMap((row) => {
        const drawing = brainDrawingOf(row.drawing);
        return drawing === null
          ? []
          : [
              {
                source: row.source,
                workflow: row.workflow,
                team: row.team,
                name: row.name,
                ...(row.local === null ? {} : { local: row.local }),
                drawing,
                ...(row.heard === null ? {} : { heard: row.heard }),
              },
            ];
      });
  }

  /**
   * The week each of `sources`, claims and drawings the onboarding gave the
   * Brain, rests on (`heard`, noted with it: brain-intake.ts `intakeOf`),
   * by `producer:id`, as a recall cites it, null where its week isn't
   * known: only those standing now, so one that is falling or fell, or
   * isn't the onboarding's, isn't in it, and is never handed over. For
   * what a chat's model is handed (brain-search.ts `toldStanding`): a few
   * reads by key, never every record, and never a day, a person or a
   * count.
   */
  heardOf(
    sources: readonly { producer: "claim" | "drawing"; id: string }[]
  ): Map<string, string | null> {
    const heard = new Map<string, string | null>();
    const asked = (producer: "claim" | "drawing"): string[] => [
      ...new Set(
        sources.flatMap((source) =>
          source.producer === producer ? [source.id] : []
        )
      ),
    ];
    const noted = (
      producer: "claim" | "drawing",
      rows: readonly { source: string; heard: string | null }[]
    ): void => {
      for (const { source, heard: week } of rows) {
        heard.set(`${producer}:${source}`, week);
      }
    };
    const claims = asked("claim");
    const drawings = asked("drawing");
    // A few at a time: a query binds a hundred values at most.
    for (let at = 0; at < claims.length; at += heardPage) {
      noted(
        "claim",
        this.#db
          .select({ source: brainClaims.source, heard: brainClaims.heard })
          .from(brainClaims)
          .where(
            and(
              inArray(brainClaims.source, claims.slice(at, at + heardPage)),
              standingClaim
            )
          )
          .all()
      );
    }
    for (let at = 0; at < drawings.length; at += heardPage) {
      noted(
        "drawing",
        this.#db
          .select({ source: brainDrawings.source, heard: brainDrawings.heard })
          .from(brainDrawings)
          .where(
            and(
              inArray(brainDrawings.source, drawings.slice(at, at + heardPage)),
              standingDrawing
            )
          )
          .all()
      );
    }
    return heard;
  }

  /**
   * How many people do each piece of work, by its Brain id (`intakeIds.workflow`), as the team's
   * map has it: what an opportunity counted from people's own counts is sized by. A count of
   * whoever does it, never of who told it.
   */
  /**
   * What each person gave as their own count of each piece of work, by its Brain id: how many a
   * week, and how many minutes one takes them when they said, as the brain's intake checked them
   * (brain-intake.ts `checkedOwnCounts`), never as drawn. For Grasp's admins alone, as a figure
   * over everyone who gave one (opportunities.ts), never as anyone's. A count someone gave as the
   * whole team's is not one of these.
   */
  async ownCountsOfWorkflows(): Promise<Record<string, OwnCount[]>> {
    const rows = this.#db
      .select({
        work: drawnWorks.work,
        counts: drawnWorks.counts,
        team: works.team,
      })
      .from(drawnWorks)
      .innerJoin(works, eq(works.id, drawnWorks.work))
      .all();
    const out: Record<string, OwnCount[]> = {};
    for (const row of rows) {
      const parsed = ownCountsSchema.safeParse(
        row.counts === null ? null : JSON.parse(row.counts)
      );
      if (parsed.success && parsed.data.length > 0) {
        // oxlint-disable-next-line no-await-in-loop -- a hash each
        out[await intakeIds.workflow(row.team, row.work)] = parsed.data;
      }
    }
    return out;
  }

  async doersOfWorkflows(): Promise<Record<string, number>> {
    const rows = this.#db
      .select({ id: works.id, team: works.team, doers: works.doers })
      .from(works)
      .all();
    // Whoever is asked about a piece of work does it too, also when the map named nobody for it
    // (customs declarations showed 0 doers, described by five, 2026-11-29).
    const asked = this.#db.select().from(askedAbout).all();
    const out: Record<string, number> = {};
    for (const row of rows) {
      const doers = z.array(z.string()).safeParse(JSON.parse(row.doers));
      const all = new Set([
        ...(doers.success ? doers.data : []),
        ...asked
          .filter(({ work }) => work === row.id)
          .map(({ person }) => person),
      ]);
      if (all.size > 0) {
        // oxlint-disable-next-line no-await-in-loop -- a hash each
        out[await intakeIds.workflow(row.team, row.id)] = all.size;
      }
    }
    return out;
  }

  /**
   * The drawing `source` as the hand-over adds it now: what it holds, for
   * its team, only while it stands (`standingDrawing`). Null otherwise.
   */
  drawingToHand(source: string): StandingDrawing | null {
    return (
      this.standingDrawings().find((each) => each.source === source) ?? null
    );
  }

  /**
   * The claim `source` as the hand-over adds it now: its sentence and its
   * team, only while it stands (`standingClaim`). Null otherwise.
   */
  claimToHand(source: string): { text: string; team: string } | null {
    const [row] = this.#db
      .select()
      .from(brainClaims)
      .where(and(eq(brainClaims.source, source), standingClaim))
      .all();
    return row === undefined ? null : { text: row.text, team: row.team };
  }

  /**
   * Every erasure the onboarding still owes the new Brain: each source it
   * noted that no longer stands, until core says it is erased
   * (`erasedFromBrain`). Interviews are decided first. Scoped to what a
   * request erases at once, the rest left to core's clock:
   *
   * - `person`: that person's interviews, and the claims now owed of
   *   their team and of `teams` (the teams whose claims they backed before
   *   their request, `claimTeamsOf`): what their withdrawal or delete
   *   takes out (every claim and drawing resting on them), never another
   *   team's;
   * - `claims`: every claim owed, after a roster save, which may take any
   *   team's down.
   */
  owedErasures(
    scope?:
      | { person: string; teams?: readonly string[] }
      | { claims: true }
      | { account: string }
  ): OwedErasure[] {
    this.#decideInterviews();
    const erasures = this.#allErasures();
    if (scope !== undefined && "account" in scope) {
      return erasures.filter(
        (owed) => owed.kind === "interview" && owed.account === scope.account
      );
    }
    if (scope !== undefined) {
      const ofTeams = new Set<string>();
      if ("person" in scope) {
        for (const team of scope.teams ?? []) {
          ofTeams.add(team);
        }
        const now = this.#teamOfPerson(scope.person);
        if (now !== null) {
          ofTeams.add(now);
        }
      }
      // The company's opinions have no team: any owed is every scope's.
      return erasures.filter((owed) =>
        "claims" in scope
          ? owed.kind !== "interview"
          : (owed.kind === "interview" &&
              this.#interviewPersonOf(owed.source) === scope.person) ||
            owed.kind === "opinion" ||
            ((owed.kind === "claim" || owed.kind === "drawing") &&
              ofTeams.has(owed.team))
      );
    }
    return erasures;
  }

  /** The clock checks for a single row. Only a drain needs every source and its erasure reason. */
  #erasureQueries() {
    return {
      interviews: this.#db
        .select({
          source: brainInterviews.source,
          person: brainInterviews.person,
          account: brainInterviews.account,
        })
        .from(brainInterviews)
        .where(eq(brainInterviews.erase, true)),
      claims: this.#db
        .select({ source: brainClaims.source, team: brainClaims.team })
        .from(brainClaims)
        .where(eq(brainClaims.erase, true)),
      drawings: this.#db
        .select({ source: brainDrawings.source, team: brainDrawings.team })
        .from(brainDrawings)
        .where(eq(brainDrawings.erase, true)),
      opinions: this.#db
        .select({ source: brainOpinions.source })
        .from(brainOpinions)
        .where(eq(brainOpinions.erase, true)),
    };
  }

  #allErasures(): OwedErasure[] {
    const pending = this.#erasureQueries();
    const owedInterviews: OwedErasure[] = pending.interviews
      .all()
      .map(({ source, person, account }) => ({
        kind: "interview",
        source,
        account,
        reason: this.#withdrawnAt(person) === null ? "deleted" : "withdrawn",
      }));
    const claims: OwedErasure[] = pending.claims
      .all()
      .map(({ source, team }) => ({ kind: "claim", source, team }));
    const drawings: OwedErasure[] = pending.drawings
      .all()
      .map(({ source, team }) => ({ kind: "drawing", source, team }));
    const opinions: OwedErasure[] = pending.opinions
      .all()
      .map(({ source }) => ({ kind: "opinion", source }));
    return [...owedInterviews, ...claims, ...drawings, ...opinions];
  }

  /**
   * The teams whose standing claims `person` backs now, from the rows the
   * intake keeps of who each claim rests on (`brain_sent`): asked before a
   * request of theirs that may drop them (onboarding/interview-rpc.ts), whose
   * recount forgets those rows. At most the claims they back.
   */
  claimTeamsOf(person: string): string[] {
    const backed = this.#backedRecords(person);
    return [
      ...new Set(
        this.#db
          .select({ team: brainClaims.team })
          .from(brainClaims)
          .where(inList(brainClaims.record, backed))
          .all()
          .map(({ team }) => team)
      ),
    ];
  }

  /**
   * Those of `candidates` who back a claim or drawing of `team` now: they
   * agree to what they said, and told it in that team and are in it on the
   * list now (`#toldHere`, GRA-1984), so someone moved away backs it no
   * more, nor anything of the team they moved to. The one rule, for the
   * recount (`#recountStanding`), for noting a claim (`#noteClaims`) and
   * for forgetting whom one rested on (`#toForget`).
   */
  #currentBackers(
    team: string,
    candidates: readonly string[],
    agreed: ReadonlySet<string> = new Set(
      this.#db
        .select({ person: interviewStates.person })
        .from(interviewStates)
        .where(isNotNull(interviewStates.agreedAt))
        .all()
        .map(({ person }) => person)
    ),
    /** The list as read once for many (a recount), else read here. */
    roster: Roster | null = this.#roster()
  ): string[] {
    const toldHere = this.#toldHere(roster);
    return candidates.filter(
      (person) => agreed.has(person) && toldHere.get(person) === team
    );
  }

  /**
   * The team each person's interview counts for now (GRA-1984): the one
   * they told it in (`told_in`), while they are in it on the list. Someone
   * moved since counts for neither team until they have a new interview;
   * one agreed to before the team was kept counts for none.
   */
  #toldHere(roster: Roster | null = this.#roster()): Map<string, string> {
    const toldIn = new Map(
      this.#db
        .select({
          person: interviewStates.person,
          team: interviewStates.toldIn,
        })
        .from(interviewStates)
        .where(isNotNull(interviewStates.toldIn))
        .all()
        .map(({ person, team }) => [person, team])
    );
    return new Map(
      (roster?.people ?? []).flatMap(({ id, team }) =>
        toldIn.get(id) === team ? [[id, team]] : []
      )
    );
  }

  /** The intake's statement records `person` is among the backers of (`brain_sent`). */
  #backedRecords(person: string): string[] {
    return this.#db
      .select({ record: brainSent.record })
      .from(brainSent)
      .where(and(eq(brainSent.person, person), eq(brainSent.type, "statement")))
      .all()
      .map(({ record }) => record);
  }

  /** The staff-list team `person` is in now; null when they aren't on the list. */
  #teamOfPerson(person: string): string | null {
    const [row] = this.#db
      .select({ team: people.team })
      .from(people)
      .where(eq(people.id, person))
      .all();
    return row?.team ?? null;
  }

  /** Whose interview the source `source` is; null for none. */
  #interviewPersonOf(source: string): string | null {
    const [row] = this.#db
      .select({ person: brainInterviews.person })
      .from(brainInterviews)
      .where(eq(brainInterviews.source, source))
      .all();
    return row?.person ?? null;
  }

  /**
   * What core settles with the new Brain once `person`'s own request on
   * their link is done (`LinkWork`), read before it changes anything.
   */
  #linkWork(person: string): LinkWork {
    return { person, backed: this.claimTeamsOf(person) };
  }

  /** Forgets the owed erasure of `source` of `kind`: core's `eraseSource` of it returned. */
  erasedFromBrain(kind: OwedErasure["kind"], source: string): void {
    this.ctx.storage.transactionSync(() => {
      if (kind === "interview") {
        this.#db
          .delete(brainInterviews)
          .where(
            and(
              eq(brainInterviews.source, source),
              eq(brainInterviews.erase, true)
            )
          )
          .run();
      } else if (kind === "claim") {
        this.#db
          .delete(brainClaims)
          .where(
            and(eq(brainClaims.source, source), eq(brainClaims.erase, true))
          )
          .run();
      } else if (kind === "opinion") {
        this.#db
          .delete(brainOpinions)
          .where(
            and(eq(brainOpinions.source, source), eq(brainOpinions.erase, true))
          )
          .run();
      } else {
        this.#db
          .delete(brainDrawings)
          .where(
            and(eq(brainDrawings.source, source), eq(brainDrawings.erase, true))
          )
          .run();
        // Its row of asking a proposal (`proposeNext`), if any, stays: a
        // call still out may write the answer after this, and the row
        // erases it once due (`#proposalsSwept`).
      }
    });
    if (kind !== "interview") {
      this.#takenOut.delete(fallenKey({ producer: kind, id: source }));
    }
  }

  /**
   * Notes, in the caller's transaction, that the statements `claims` of
   * `team` are the team's claims now: each new one is to be written to
   * the new Brain under a change key minted here. Each written before that
   * isn't one of them any more (no longer made, or no longer backed by
   * five) falls: it is out of use in the Brain before this transaction
   * commits (`SourcesFallError`, `#fallenFirst`), as for any change that
   * drops one.
   */
  #noteClaims(
    team: string,
    claims: readonly (IntakeClaim & { people: readonly string[] })[]
  ): void {
    // Noted only while it stands, by the recount's own rule
    // (`#claimStands`): one moved away while the claims were put together
    // doesn't count.
    const read = { roster: this.#roster(), mayClaim: new Map() };
    const shown = claims.filter(({ people: backing }) =>
      this.#claimStands(team, backing, read)
    );
    const current = new Set(shown.map(({ record }) => record));
    const held = this.#db
      .select({ source: brainClaims.source, record: brainClaims.record })
      .from(brainClaims)
      .where(and(eq(brainClaims.team, team), eq(brainClaims.erase, false)))
      .all();
    const dropped = held.filter(({ record }) => !current.has(record));
    if (dropped.length > 0) {
      throw new SourcesFallError(
        dropped.map(({ source }) => ({ producer: "claim", id: source }))
      );
    }
    const kept = new Set(held.map(({ record }) => record));
    for (const { record, kind, text, heard } of shown) {
      if (kept.has(record)) {
        // As old as what it rests on now.
        this.#db
          .update(brainClaims)
          .set({ heard: heard ?? null })
          .where(
            and(
              eq(brainClaims.team, team),
              eq(brainClaims.record, record),
              eq(brainClaims.erase, false)
            )
          )
          .run();
      } else {
        const source = crypto.randomUUID();
        this.#db
          .insert(brainClaims)
          .values({ source, record, team, kind, text, heard: heard ?? null })
          .run();
        this.#noteClaimSource(source);
      }
    }
  }

  /**
   * Notes, in the caller's transaction, that `drawings` of `team` are the
   * drawings of its pieces of work now (GRA-1748): each new one is to be
   * written to the new Brain under a change key minted here, and shown on
   * the Brain page. Each noted before that isn't one of them any more
   * (drawn anew, no longer drawn, or no longer standing) falls: it is out
   * of use in the Brain before this transaction commits
   * (`SourcesFallError`, `#fallenFirst`), as for any change that drops one.
   */
  #noteDrawings(
    team: string,
    drawings: readonly (IntakeDrawing & { people: readonly string[] })[]
  ): void {
    // Noted only while it stands, by the recount's own rule
    // (`#drawingStands`).
    const read = { roster: this.#roster(), agreed: this.#agreedPeople() };
    const shown = drawings.filter(({ people: resting }) =>
      this.#drawingStands(team, resting, read)
    );
    const current = new Set(shown.map(({ record }) => record));
    const held = this.#db
      .select({ source: brainDrawings.source, record: brainDrawings.record })
      .from(brainDrawings)
      .where(and(eq(brainDrawings.team, team), standingDrawing))
      .all();
    const dropped = held.filter(({ record }) => !current.has(record));
    if (dropped.length > 0) {
      throw new SourcesFallError(
        dropped.map(({ source }) => ({ producer: "drawing", id: source }))
      );
    }
    const kept = new Set(held.map(({ record }) => record));
    const at = new Date().toISOString();
    for (const { record, workflow, name, local, drawing, heard } of shown) {
      if (kept.has(record)) {
        // As old as what it rests on now.
        this.#db
          .update(brainDrawings)
          .set({ heard: heard ?? null })
          .where(
            and(
              eq(brainDrawings.team, team),
              eq(brainDrawings.record, record),
              standingDrawing
            )
          )
          .run();
      } else {
        const source = crypto.randomUUID();
        this.#db
          .insert(brainDrawings)
          .values({
            source,
            record,
            workflow,
            team,
            name,
            local: local ?? null,
            drawing: JSON.stringify(drawing),
            at,
            heard: heard ?? null,
          })
          .run();
        this.#noteHandOver("drawing", source);
      }
    }
  }

  /** Who agrees to what they said now: their interview counts (`agreedAt`). */
  #agreedPeople(): Set<string> {
    return new Set(
      this.#db
        .select({ person: interviewStates.person })
        .from(interviewStates)
        .where(isNotNull(interviewStates.agreedAt))
        .all()
        .map(({ person }) => person)
    );
  }

  /**
   * The one recount of the team claims (GRA-1741) and drawings (GRA-1748),
   * in the transaction of a change that may take one down: the standing
   * claims and drawings of the teams `of` (`all` for a roster save). A
   * claim or a drawing stands while its team's work may show and all it
   * rests on still count (`#claimStands`, `#drawingStands`). One that no longer stands must be out
   * of use in the Brain before the change commits (GRA-1946): the Brain
   * decides what is read, inside its own statement, so a read that runs
   * after the change finds nothing of it, also one whose reader was found
   * before. So, finding one, it throws `SourcesFallError`, which rolls the
   * whole change back: the change is made again once they are out
   * (`#fallenFirst`).
   */
  #recountStanding(of: readonly (string | null)[] | "all"): void {
    // The company's opinions have no team: every recount counts them
    // (`#opinionsFalling`), whatever teams it names.
    const opinions = this.#opinionsFalling();
    const named = of === "all" ? [] : of.filter((team) => team !== null);
    if (of !== "all" && named.length === 0) {
      if (opinions.length > 0) {
        throw new SourcesFallError(opinions);
      }
      return;
    }
    const claims = this.#db
      .select({
        source: brainClaims.source,
        record: brainClaims.record,
        team: brainClaims.team,
        erase: brainClaims.erase,
      })
      .from(brainClaims)
      .where(of === "all" ? undefined : inList(brainClaims.team, named))
      .all()
      .map((row) => ({ ...row, producer: "claim" as const }));
    const drawings = this.#db
      .select({
        source: brainDrawings.source,
        record: brainDrawings.record,
        team: brainDrawings.team,
        erase: brainDrawings.erase,
      })
      .from(brainDrawings)
      .where(of === "all" ? undefined : inList(brainDrawings.team, named))
      .all()
      .map((row) => ({ ...row, producer: "drawing" as const }));
    const held = [...claims, ...drawings];
    // One owed its erasure that this object hasn't seen taken out (it was
    // marked just before a removal that failed, or before a restart) may
    // still be in use: it is taken out again first.
    const owed = held.filter(
      ({ producer, source, erase }) =>
        erase && this.#mayBeInUse({ producer, id: source }, erase)
    );
    const standing = held.filter(({ erase }) => !erase);
    if (owed.length === 0 && standing.length === 0) {
      if (opinions.length > 0) {
        throw new SourcesFallError(opinions);
      }
      return;
    }
    const roster = this.#roster();
    const agreed = this.#agreedPeople();
    const mayClaim = new Map<string, boolean>();
    const falling = standing.filter(({ producer, record, team }) => {
      const resting = this.#db
        .select({ person: brainSent.person })
        .from(brainSent)
        .where(eq(brainSent.record, record))
        .all()
        .map(({ person }) => person);
      return producer === "claim"
        ? !this.#claimStands(team, resting, { roster, agreed, mayClaim })
        : !this.#drawingStands(team, resting, { roster, agreed, mayClaim });
    });
    const out = [
      ...[...owed, ...falling].map(({ producer, source }) => ({
        producer,
        id: source,
      })),
      ...opinions,
    ];
    if (out.length > 0) {
      throw new SourcesFallError(out);
    }
  }

  /**
   * The one rule for whether a drawing of `team` resting on `resting`
   * stands now (GRA-1084, GRA-1748): its team may have its results shown
   * (`#teamShowsResults`, as for a claim), everyone it rests on still
   * counts (`#restsWhole`: none gone, none who took back what they
   * approved, none moved to another team), and its
   * team's map stands on what its lead's facts are now (`#mapBacked`,
   * GRA-329). The
   * recount (`#recountStanding`), noting a drawing (`#noteDrawings`) and
   * forgetting whom one rested on (`#toForget`) ask it, so none keeps what
   * another drops.
   */
  #drawingStands(
    team: string,
    resting: readonly string[],
    {
      roster = this.#roster(),
      agreed,
      mayClaim = new Map<string, boolean>(),
    }: {
      roster?: Roster | null;
      agreed: ReadonlySet<string>;
      mayClaim?: Map<string, boolean>;
    }
  ): boolean {
    return (
      this.#teamShowsResults(team, { roster, mayClaim }) &&
      this.#restsWhole(team, resting, { roster, agreed }) &&
      this.#mapBacked(team)
    );
  }

  /**
   * Whether everyone a claim or drawing of `team` rests on (`resting`, as
   * `brain_sent` notes them) still counts for it (`#currentBackers`): each
   * still agrees, told it in this team and is in it now. One who went,
   * took back what they approved, moved a line to anonymous or moved to
   * another team takes the whole of it down with them, before that change
   * commits; the team's next intake makes it again from whoever is left.
   * Since a team's work shows from the first person who told it
   * (GRA-1987), this is the only floor: none resting on nobody.
   */
  #restsWhole(
    team: string,
    resting: readonly string[],
    { roster, agreed }: { roster: Roster | null; agreed?: ReadonlySet<string> }
  ): boolean {
    return (
      resting.length > 0 &&
      this.#currentBackers(team, resting, agreed, roster).length ===
        resting.length
    );
  }

  /**
   * The one rule for whether `team` may have its results (its claims and
   * the drawings of its work) read at all (GRA-1748): it is on the list,
   * it takes part (an admin may switch a team off: then nothing of it is
   * shown to members, #2344; one switched on again, or new, shows only
   * once the admin confirms it), and someone in it told its work
   * (`#tellers`): how the work runs shows from the first person who told
   * it, for a team of any size (the owner's decision of 17 November,
   * GRA-1987). Both `#claimStands` and `#drawingStands` ask it. A read of many passes the list read once, and
   * a map of each team's answer (`mayClaim`), filled as it goes.
   */
  #teamShowsResults(
    team: string,
    {
      roster = this.#roster(),
      mayClaim = new Map<string, boolean>(),
    }: { roster?: Roster | null; mayClaim?: Map<string, boolean> }
  ): boolean {
    const known = mayClaim.get(team);
    if (known !== undefined) {
      return known;
    }
    // Switched off, or switched on or new and still waiting for the admin
    // to confirm it (`#holdNew`): nothing of it is shown.
    const takesPart =
      roster?.teams.some(({ id, off }) => id === team && !off) === true &&
      !this.#unconfirmed().teams.has(team);
    const may = takesPart && this.#tellers(team, roster).length > 0;
    mayClaim.set(team, may);
    return may;
  }

  /**
   * The one rule for whether a claim of `team` resting on `backers` stands
   * now (GRA-1741): its team may have its results shown
   * (`#teamShowsResults`), and every one of `backers` backs it now
   * (`#restsWhole`, as for a drawing, GRA-1987), none of them one who
   * leads it, its lead or a co-lead (`leadsOfTeam`, as `#tellers` reads
   * them): a lead's facts make no claim, so one who comes to lead it,
   * while its intake runs or after, takes down what rests on them. Both noting
   * a claim (`#noteClaims`) and the recount (`#recountStanding`) ask it, so
   * neither keeps what the other drops. A recount over many claims passes
   * the list and the agreed people read once, and a map of what each team
   * may (`mayClaim`), filled as it goes.
   */
  #claimStands(
    team: string,
    backers: readonly string[],
    {
      roster = this.#roster(),
      agreed,
      mayClaim = new Map<string, boolean>(),
    }: {
      roster?: Roster | null;
      agreed?: ReadonlySet<string>;
      mayClaim?: Map<string, boolean>;
    } = {}
  ): boolean {
    const of = roster?.teams.find(({ id }) => id === team);
    const leading = of === undefined ? [] : leadsOfTeam(of);
    return (
      this.#teamShowsResults(team, { roster, mayClaim }) &&
      backers.every((backer) => !leading.includes(backer)) &&
      this.#restsWhole(team, backers, { roster, agreed })
    );
  }

  /** Notes, in a transaction of its own or the caller's, that the teams `due` are due to be given to the Brain again. */
  #dueAgain(due: readonly string[]): void {
    const at = new Date().toISOString();
    this.ctx.storage.transactionSync(() => {
      for (const team of new Set(due)) {
        this.#brainDue(team, at);
      }
    });
  }

  /** The teams of the claims and drawings `sources`. */
  #teamsOf(sources: readonly FallingSource[]): string[] {
    const of = (producer: FallingSource["producer"]): string[] =>
      sources.flatMap((source) =>
        source.producer === producer ? [source.id] : []
      );
    return [
      ...this.#db
        .select({ team: brainClaims.team })
        .from(brainClaims)
        .where(inList(brainClaims.source, of("claim")))
        .all(),
      ...this.#db
        .select({ team: brainDrawings.team })
        .from(brainDrawings)
        .where(inList(brainDrawings.source, of("drawing")))
        .all(),
    ].map(({ team }) => team);
  }

  /**
   * Whether `source`, marked to be erased or not (`erase`), may still be in
   * use in the Brain: standing, or marked but not seen taken out by this
   * object (`#takenOut`: a removal that failed after the mark, or a restart
   * since). The one rule for what a change takes out again before what
   * rests on it goes (`#recountStanding`, a document's removal).
   */
  #mayBeInUse(source: FallingSource, erase: boolean): boolean {
    return !erase || !this.#takenOut.has(fallenKey(source));
  }

  /**
   * Makes a change that may take team claims or drawings down
   * (`#recountStanding`, `#noteClaims`, `#noteDrawings`, a document's
   * removal). Each it finds falling (`SourcesFallError`) is first marked
   * here to be erased (`owedErasures`), in a transaction of its own, so
   * one the Brain may have taken out never reads as standing here, on the
   * Brain page or for the hand-over, whatever happens next. It is then
   * taken out of use in the shared store (the Brain's `removeSources`:
   * one transaction there, its key closed for good, also while its add is
   * in flight) and erased there, so the Brain's ledger keeps it out after
   * a restore too (an erasure that fails is left to core's clock: it is
   * out of use already). Then the change is made again from the start,
   * every check read afresh, with `again` (a link's call then isn't
   * counted twice). One found falling then too, as things moved
   * meanwhile, goes the same way; each round takes out at least one more,
   * so it ends. A Brain that can't take them out (out of reach, or
   * restoring) fails the change, with nothing of it made: nothing stays
   * readable past a change that drops it. One taken out by a change that
   * then fails stands again only through the team's next intake, under a
   * new key.
   */
  async #fallenFirst<T>(
    change: (again: boolean) => Promise<T> | T,
    again = false
  ): Promise<T> {
    try {
      return await change(again);
    } catch (error) {
      if (!(error instanceof SourcesFallError)) {
        throw error;
      }
      const { sources } = error;
      const ofProducer = (producer: FallingSource["producer"]): string[] =>
        sources.flatMap((source) =>
          source.producer === producer ? [source.id] : []
        );
      this.ctx.storage.transactionSync(() => {
        this.#db
          .update(brainClaims)
          .set({ erase: true })
          .where(inList(brainClaims.source, ofProducer("claim")))
          .run();
        this.#db
          .update(brainDrawings)
          .set({ erase: true })
          .where(inList(brainDrawings.source, ofProducer("drawing")))
          .run();
        // The differences the admin's review shows were checked in these
        // drawings (`#reviewed`): one that falls (someone it rests on
        // moved, went or took back a line) takes its team's differences
        // with it, here, before the change commits. Its team's next intake
        // checks them again from who still counts. Every work's of that
        // team goes, not only the fallen drawing's: on the safe side.
        const fallenTeams = this.#db
          .select({ team: brainDrawings.team })
          .from(brainDrawings)
          .where(inList(brainDrawings.source, ofProducer("drawing")))
          .all()
          .map(({ team }) => team);
        const fallenWorks = this.#db
          .select({ id: works.id })
          .from(works)
          .where(inList(works.team, [...new Set(fallenTeams)]))
          .all()
          .map(({ id }) => id);
        this.#db
          .delete(checkedDifferences)
          .where(inList(checkedDifferences.work, fallenWorks))
          .run();
        this.#opinionsFell(ofProducer("opinion"));
      });
      if (this.#removeFallen === undefined) {
        throw new Error("Nothing takes sources out of the Brain here.", {
          cause: error,
        });
      }
      const erased = await this.#takeOut(this.#removeFallen, sources);
      for (const source of sources) {
        this.#takenOut.add(fallenKey(source));
      }
      for (const { producer, id } of erased) {
        this.erasedFromBrain(producer, id);
      }
      return await this.#fallenFirst(change, true);
    }
  }

  /**
   * Takes `sources`, marked already, out of the Brain with `remove`: the
   * ones it erased. When the Brain can't, the change is refused, its
   * sources off the page: their teams are given again at their next
   * intake (`#dueAgain`), so what still stands comes back once the Brain
   * takes it.
   */
  async #takeOut(
    remove: SourceRemover,
    sources: readonly FallingSource[]
  ): Promise<readonly FallingSource[]> {
    try {
      return await remove(sources);
    } catch (error) {
      this.#dueAgain(this.#teamsOf(sources));
      throw error;
    }
  }

  /** Runs `work` with the brain once what it is doing with it now is done. */
  async #withBrain<T>(work: () => Promise<T>): Promise<T> {
    const before = this.#braining;
    const run = (async () => {
      await before;
      return await work();
    })();
    this.#braining = whatever(run);
    return await run;
  }

  /**
   * The claims and drawings whose backing is to be forgotten (`brain_sent`):
   * every one that stands no more, by the rules the recount asks
   * (`#claimStands`, `#drawingStands`). Whoever is gone goes with them:
   * one who withdrew, deleted their interview or took back what they
   * approved backs nothing that still stands, as a claim rests on exactly
   * the five whose facts were checked first (team-claims.ts `supported`)
   * and a drawing on everyone it was drawn from, so each fell as they went.
   * An intake that rebuilds such a claim while they go rests it on who
   * backs it now alone, their gone mark dropped (`#intakeTeam`), so no
   * standing claim keeps one.
   */
  #toForget(): string[] {
    const rows = this.#db
      .select({
        record: brainSent.record,
        type: brainSent.type,
        team: brainSent.team,
        person: brainSent.person,
      })
      .from(brainSent)
      .all();
    if (rows.length === 0) {
      return [];
    }
    const roster = this.#roster();
    const agreed = this.#agreedPeople();
    const mayClaim = new Map<string, boolean>();
    const resting = new Map<
      string,
      { type: string; team: string; people: string[] }
    >();
    for (const { record, type, team, person } of rows) {
      const held = resting.get(record) ?? { type, team, people: [] };
      held.people.push(person);
      resting.set(record, held);
    }
    return [...resting].flatMap(([record, { type, team, people: on }]) => {
      const stands =
        type === "statement"
          ? this.#claimStands(team, on, { roster, agreed, mayClaim })
          : this.#drawingStands(team, on, { roster, agreed, mayClaim });
      return stands ? [] : [record];
    });
  }

  /**
   * Forgets whom what `#toForget` finds rested on (GRA-368): what stays
   * rests on nobody who is gone. Nothing leaves the Brain here: a claim or
   * drawing that stops standing is out of use there before the change
   * that drops it commits (`#recountStanding`), and owed its erasure until
   * done. After an interview goes, after an intake, and from the alarm.
   */
  #forgetFallen(): void {
    const records = this.#toForget();
    if (records.length > 0) {
      this.#db.delete(brainSent).where(inList(brainSent.record, records)).run();
    }
  }

  /**
   * Stops drawing a piece of work that keeps failing, until someone agrees
   * to something new about it: what was drawn of it before stays.
   */
  /**
   * What Stephen learns from once someone said the work they were asked
   * about isn't theirs (GRA-1285): the work they do instead, as they said
   * it, from then on in their interview.
   */
  #insteadOf(person: string): string {
    return (
      this.#held(person)?.facts.findLast(
        ({ tag, out }) => tag === "work" && out !== true
      )?.record ?? ""
    );
  }

  /**
   * Queues putting right who does what (GRA-1285) when someone, not a
   * lead, agreed to having said the work they were asked about isn't
   * theirs: a `who` or `work` fact of theirs counts.
   */
  #queueReferral(person: string, now: string): void {
    const roster = this.#roster();
    if (roster === null || leads(roster, person)) {
      return;
    }
    const said = this.#admitted(person).some(
      ({ tag }) => tag === "who" || tag === "work"
    );
    if (!said) {
      return;
    }
    this.#db
      .insert(referrals)
      .values({ person, at: now })
      .onConflictDoNothing()
      .run();
  }

  /** The referrals due, the oldest first, as the drawing's queue takes them. */
  #referralsDue(now: number): {
    item: string;
    id: string;
    about: string;
    after: number;
    tries: number;
    referral: true;
  }[] {
    const failures = new Map(
      this.#db
        .select()
        .from(drawFailures)
        .all()
        .map((row) => [row.item, row])
    );
    return this.#db
      .select()
      .from(referrals)
      .orderBy(asc(referrals.at))
      .all()
      .map(({ person }) => {
        const failed = failures.get(`refer:${person}`);
        return {
          item: `refer:${person}`,
          id: person,
          about: person,
          after: failed === undefined ? now : Date.parse(failed.after),
          tries: failed?.tries ?? 0,
          referral: true as const,
        };
      });
  }

  /**
   * Someone said the work they were asked about isn't theirs: what they
   * agreed to says which work they do and who does that one (referral.ts).
   * The record is put right, whoever they named is asked about it next and
   * sent their link at once, so that work is told by those who do it.
   */
  /**
   * The piece of work `person` is asked about, and their team's
   * others, as a referral may name them: only pieces of a map that stands
   * (GRA-1987, `#worksStanding`). None when the piece asked about isn't
   * one: then nothing is referred.
   */
  #referralPieces(
    person: Roster["people"][number] | undefined
  ): { asked: TeamWork; others: TeamWork[] } | null {
    if (person === undefined) {
      return null;
    }
    const [row] = this.#db
      .select({ work: askedAbout.work })
      .from(askedAbout)
      .where(eq(askedAbout.person, person.id))
      .all();
    const pieces = this.#worksStanding(person.team);
    const asked = pieces.find(({ id }) => id === row?.work);
    return asked === undefined
      ? null
      : { asked, others: pieces.filter(({ id }) => id !== asked.id) };
  }

  /**
   * Whether core erased `person`: it recorded the erasure of the address
   * their entry has (erased-people.ts), or of the account their link
   * belongs to, whatever address the entry has (`#linkedToErased`), or its
   * interview area took the address off and closed their link already
   * (`eraseEntries`), read last, after the wait.
   */
  async #erasedNow(person: string): Promise<boolean> {
    const email = this.#roster()?.people.find(({ id }) => id === person)?.email;
    const byAddress =
      email !== undefined && (await isErasedEmail(this.env, email));
    const byAccount = await this.#linkedToErased([person]);
    return byAddress || byAccount.has(person) || this.#erased(person);
  }

  /**
   * Which of `persons` have a link that belongs to an account core
   * recorded an erasure of (`person_erasures`, GRA-1790): found so
   * whatever address their entry has, before the erasure's step for the
   * list ran, and after it, as the record keeps the account's ID after a
   * release too. One read of core's database.
   */
  async #linkedToErased(persons: readonly string[]): Promise<Set<string>> {
    const wanted = new Set(persons);
    const held = this.#db
      .select({ person: links.person, account: links.account })
      .from(links)
      .where(isNotNull(links.account))
      .all()
      .flatMap(({ person, account }) =>
        account !== null && wanted.has(person) ? [{ person, account }] : []
      );
    if (held.length === 0) {
      return new Set();
    }
    const rows = await drizzleD1(this.env.DB)
      .select({ userId: personErasures.userId })
      .from(personErasures)
      .where(
        inList(
          personErasures.userId,
          held.map(({ account }) => account)
        )
      );
    const erased = new Set(rows.map(({ userId }) => userId));
    return new Set(
      held.flatMap(({ person, account }) =>
        erased.has(account) ? [person] : []
      )
    );
  }

  async #referOne(personId: string, at: string): Promise<void> {
    const done = () => {
      this.#db.delete(referrals).where(eq(referrals.person, personId)).run();
    };
    const roster = this.#roster();
    const person = roster?.people.find(({ id }) => id === personId);
    const pieces = this.#referralPieces(person);
    const facts = this.#admitted(personId).filter(
      ({ tag }) => tag === "who" || tag === "work"
    );
    if (
      roster === null ||
      person === undefined ||
      pieces === null ||
      facts.length === 0
    ) {
      done();
      return;
    }
    const { asked, others } = pieces;
    const teamNames = new Map(roster.teams.map(({ id, name }) => [id, name]));
    // Someone erased stays on the list, the company's entry (D5), but is
    // never named again: found by the address that was theirs, as their
    // erasure keeps it (erased-people.ts), until an admin releases it, and
    // by the account their link belongs to, whatever address the entry has
    // (`#linkedToErased`); and, once their erasure took the address off
    // their entry, by its link, closed for good (`eraseEntries`). Core's
    // records first; all before the model is asked.
    const erased = await erasedEmailsAmong(
      this.env,
      roster.people.map(({ email }) => email)
    );
    const linkedToErased = await this.#linkedToErased(
      roster.people.map(({ id }) => id)
    );
    const closed = this.#erasedPeople();
    const found = await referralOf(
      this.env,
      {
        asked: asked.local === "" ? asked.name : asked.local,
        works: others.map(({ id, name, local }) => ({ id, name, local })),
        people: roster.people
          .filter(
            ({ id, away, email }) =>
              id !== personId &&
              !away &&
              !erased.has(normalizedEmail(email)) &&
              !linkedToErased.has(id) &&
              !closed.has(id)
          )
          .map(({ id, name, title, team }) => ({
            id,
            name,
            title,
            team: teamNames.get(team) ?? "",
          })),
        facts: facts.map(({ tag, record }) => ({ tag, record })),
      },
      (took) => {
        this.meter(took, at);
      }
    );
    // What changed while it was read stands: read again.
    const said = await this.#mailContext();
    // The person it names, erased while the model read (GRA-903): what it
    // found is dropped. The last read before the save, which is
    // synchronous from here on, so nothing of this object runs between
    // the two; an erasure core records after it comes after the save, and
    // its interview area takes what the save wrote (`eraseEntries`).
    if (found.who !== null && (await this.#erasedNow(found.who))) {
      done();
      return;
    }
    const now = this.#roster();
    const { plan } = this.#row();
    if (now === null) {
      done();
      return;
    }
    const talked = new Set(
      this.#db
        .select({ person: interviewStates.person })
        .from(interviewStates)
        .where(isNotNull(interviewStates.completedAt))
        .all()
        .map(({ person: id }) => id)
    );
    const change = referred(
      this.#db
        .select()
        .from(works)
        .all()
        .map(({ id, team, doers }) => ({ id, team, doers: doersOf(doers) })),
      { by: personId, asked: asked.id, ...found },
      now.people.map(({ id, team, away }) => ({
        id,
        team,
        away,
      })),
      (id) => talked.has(id)
    );
    const invite =
      change.invite === null
        ? undefined
        : now.people.find(({ id }) => id === change.invite);
    const sending =
      invite !== undefined &&
      plan !== null &&
      this.isOpen() &&
      takingPart(now, invite) &&
      !this.#linkFacts().sent.has(invite.id);
    const saved = this.ctx.storage.transactionSync(() => {
      // Its maker erased while the model read: their erasure deleted the
      // referral with their interview (`#erase`), so it saves nothing.
      const [still] = this.#db
        .select({ person: referrals.person })
        .from(referrals)
        .where(eq(referrals.person, personId))
        .all();
      if (still === undefined) {
        return false;
      }
      for (const work of change.works) {
        this.#db
          .update(works)
          .set({ doers: JSON.stringify(work.doers) })
          .where(eq(works.id, work.id))
          .run();
      }
      for (const { person: who, work } of change.asked) {
        this.#db
          .insert(askedAbout)
          .values({ person: who, work })
          .onConflictDoUpdate({ target: askedAbout.person, set: { work } })
          .run();
      }
      this.#db
        .insert(events)
        .values({
          at,
          by: interviewee,
          what: "interview.referred",
          about: personId,
          named: found.who,
        })
        .run();
      if (sending && plan !== null) {
        this.#send({ roster: now, plan, said }, invite.id, at);
        this.#noted(invite.id, "onboarding.link.sent_referred", at, "grasp");
      }
      done();
      return true;
    });
    if (saved && sending) {
      this.#deliverMailSoon();
    }
  }

  #giveUpWork(due: WorkToDraw, at: string): void {
    this.ctx.storage.transactionSync(() => {
      this.#db
        .delete(drawFailures)
        .where(eq(drawFailures.item, `work:${due.id}`))
        .run();
      this.#keepDrawing(due, null, at);
      this.#noted(due.about, "work.gave_up", at, "grasp");
    });
  }

  /** The drawing of the piece of work someone is asked about; null before it is drawn. */
  #drawingAskedOf(person: string): DrawnWork | null {
    const [row] = this.#db
      .select({ drawn: drawnWorks.drawn })
      .from(askedAbout)
      .innerJoin(drawnWorks, eq(drawnWorks.work, askedAbout.work))
      .where(eq(askedAbout.person, person))
      .all();
    return drawingOf(row?.drawn ?? null);
  }

  /** Forgets the drawings of pieces of work that are gone, how they were settled and whether they were counted. */
  #dropOrphanDrawings(): void {
    this.#db
      .delete(drawnWorks)
      .where(sql`${drawnWorks.work} not in (select ${works.id} from ${works})`)
      .run();
    this.#db
      .delete(settledWorks)
      .where(
        sql`${settledWorks.work} not in (select ${works.id} from ${works})`
      )
      .run();
    this.#db
      .delete(countedWorks)
      .where(
        sql`${countedWorks.work} not in (select ${works.id} from ${works})`
      )
      .run();
    this.#db
      .delete(checkedDifferences)
      .where(
        sql`${checkedDifferences.work} not in (select ${works.id} from ${works})`
      )
      .run();
  }

  /** Sets the alarm for the next thing to draw, when there is one. */
  async #armDrawing(): Promise<void> {
    const now = Date.now();
    const drawing = this.#dueToDraw(now);
    const drawn = new Set(drawing.map(({ id, work }) => work?.team ?? id));
    // A team still being drawn goes to the brain once it is drawn.
    const forgettable = this.#toForget().length > 0;
    // A proposal asked or failed, until it is given up (`proposeNext`).
    const proposing = this.#db
      .select({ after: drawFailures.after })
      .from(drawFailures)
      .where(
        and(
          like(drawFailures.item, "propose:%"),
          ne(drawFailures.after, givenUpAt)
        )
      )
      .all()
      .map(({ after }) => Date.parse(after));
    // Arranging the Brain's teams, while owed (`arrangeNext`).
    const arranging = this.#db
      .select({ after: drawFailures.after })
      .from(drawFailures)
      .where(eq(drawFailures.item, regionsItem))
      .all()
      .map(({ after }) => Date.parse(after));
    const afters = [
      ...drawing.map(({ after }) => after),
      ...proposing,
      ...arranging,
      ...this.#reviewsDue().map(({ after }) => after),
      ...this.#brainDueAt(now).flatMap(({ team, after }) =>
        drawn.has(team) ? [] : [after]
      ),
      // Whom what no longer stands rested on, and the voice's lines of an
      // interview that is gone still in the cache.
      ...(forgettable ||
      this.#db
        .select({ key: linesToForget.key })
        .from(linesToForget)
        .limit(1)
        .all().length > 0
        ? [now + purgeRetryMs]
        : []),
    ];
    if (afters.length > 0) {
      await this.#alarmBy(Math.max(Math.min(...afters), now + drawNextMs));
    }
  }

  /**
   * Draws a team's map from what its lead agreed to, then asks everyone in
   * it about a piece of work. Drawn again, a piece keeps its id while its
   * name stays, and one someone was asked about stays; whoever was asked
   * about one keeps it, and only who has none gets one. What changed while
   * it was drawn stands: the store is read again after, and only this
   * team's part changes. Mapped, unless the lead agreed to more meanwhile:
   * then it's drawn once more. A lead whose interview went while it was
   * drawn takes the map with them: nothing drawn from it is kept.
   */
  async #mapTeam(teamId: string, at: string): Promise<void> {
    // Before anything is read: whether the kickoff is deleted meanwhile.
    const purges = this.purgeMark();
    const roster = this.#roster();
    const team = roster?.teams.find(({ id }) => id === teamId);
    const input =
      team?.lead === null || team?.lead === undefined
        ? null
        : this.drawInput(team.lead);
    if (roster === null || team === undefined) {
      return;
    }
    if (input === null) {
      // Due with nothing agreed to draw from (agreed before facts were
      // marked agreed): drawn as it is, so it isn't due again and again.
      const generation =
        team.lead === null ? null : this.#drawGeneration(team.lead);
      if (team.lead !== null && generation !== null) {
        this.drawn(team.lead, generation);
      }
      return;
    }
    const began = this.#interviewsOf([input.person]);
    const company = await companyName(this.env);
    const map = await drawTeamMap(
      this.env,
      {
        company,
        team: team.name,
        locale: this.#teamLocale(),
        people: roster.people
          .filter(
            (person) =>
              person.team === team.id &&
              (person.id === team.lead || !person.away)
          )
          .map(({ id, name, title }) => ({
            id,
            name,
            title,
            lead: leadsOfTeam(team).includes(id),
          })),
        facts: input.facts,
        documents: this.documentsBrief(team.name),
      },
      (took) => {
        this.meter(took, at);
      }
    );
    this.ctx.storage.transactionSync(() => {
      const now = this.#roster();
      const still = now?.teams.find(({ id }) => id === teamId);
      // The lead's interview deleted meanwhile, or deleted and begun anew;
      // or the kickoff deleted meanwhile: drawn again.
      if (now === null || still === undefined || this.#stale(began, purges)) {
        return;
      }
      const members = now.people.filter(({ team: of }) => of === teamId);
      const before = this.teamWorks(teamId);
      // Whether the map drawn before still stands on what the lead
      // approved: once a line it was drawn from stopped counting as shared
      // (GRA-1987), no piece of it outlives this map unless it names it.
      const stood = this.#mapBacked(teamId);
      const asked = new Map(
        this.#db
          .select()
          .from(askedAbout)
          .all()
          .map(({ person, work }) => [person, work])
      );
      const drawn = map.works.map((work) => ({
        ...work,
        id:
          before.find(({ name }) => name.toLowerCase() === work.name)?.id ??
          `w-${crypto.randomUUID().slice(0, 8)}`,
        doers: [...work.doers],
      }));
      if (stood) {
        drawn.push(...outliving(before, drawn, members, asked));
      }
      const open = members.filter(
        ({ id, away }) =>
          id !== still.lead &&
          !away &&
          !drawn.some((work) => work.id === asked.get(id))
      );
      const wanted = this.#moreVoicesWanted();
      const assigned = assignWork(
        open,
        drawn,
        members,
        // Asked for more voices: asked about first.
        new Map(drawn.map(({ id }) => [id, wanted.has(id) ? -1 : 0]))
      );
      // Whoever is asked about a piece of work also does it, as far as the record goes.
      for (const work of drawn) {
        for (const { id } of members) {
          const theirs = assigned.has(id) ? assigned.get(id) : asked.get(id);
          if (theirs === work.id && !work.doers.includes(id)) {
            work.doers.push(id);
          }
        }
      }
      this.#db.delete(works).where(eq(works.team, teamId)).run();
      for (const [position, work] of drawn.entries()) {
        this.#db
          .insert(works)
          .values({
            id: work.id,
            team: teamId,
            position,
            name: work.name,
            local: work.local,
            one: work.one,
            many: work.many,
            doers: JSON.stringify(work.doers),
            share: work.share,
          })
          .run();
      }
      for (const [person, work] of assigned) {
        if (work !== null) {
          this.#db
            .insert(askedAbout)
            .values({ person, work })
            .onConflictDoUpdate({ target: askedAbout.person, set: { work } })
            .run();
        }
      }
      const generation = this.#drawGeneration(input.person);
      const admission = this.#interviewsOf([input.person]).get(input.person);
      this.drawn(input.person, input.generation);
      this.#db
        .update(teams)
        .set({
          // The lead's map is theirs, from their interview: kept apart from
          // what the admin wrote, never shown as theirs (GRA-1748). A map
          // saying nothing of it leaves nothing of an earlier one.
          mappedDoes: map.does === "" ? null : map.does,
          ...(generation === input.generation && admission === input.admission
            ? {
                mappedAt: sql`coalesce(${teams.mappedAt}, ${at})`,
                mappedFrom: input.admission,
              }
            : {}),
        })
        .where(eq(teams.id, teamId))
        .run();
      this.#dropOrphanDrawings();
      this.#noted(input.person, "map.drawn", at, "grasp");
    });
  }

  /**
   * A team's map keeps failing: its people get their links all the same, and Stephen asks each
   * what work they do, while the map is tried again later (`mapRetryLaterMs`).
   */
  #openUnmapped(teamId: string, lead: string, at: string): void {
    this.#db
      .update(teams)
      .set({ mappedAt: sql`coalesce(${teams.mappedAt}, ${at})` })
      .where(eq(teams.id, teamId))
      .run();
    this.#noted(lead, "map.links_opened", at, "grasp");
  }

  /**
   * A team's lead whose interview is over with nothing for a map: completed, which their page
   * says only once they said yes to what was read back to them (`approved` in the interview's
   * progress.ts), and no line they kept is shared
   * with their team (`sharedWithTeam`, by the kind settled for their interview, as `drawInput`
   * reads it). An approval takes only lines they kept (`approve`), so none of theirs can ever
   * give the map anything to be drawn from (`drawInput` stays null, `#mapTeam` draws nothing),
   * and the rest of the team would wait `leadWaitWorkingDays` for nothing: their links open now,
   * as a map's open them. Written in the save that makes it so, once (`mappedAt` stays as it
   * was where it is set), and only for a team that takes part whose first lead they are now.
   * Returns whether it opened one.
   */
  #openWithoutMap(
    lead: string,
    progress: InterviewProgress,
    roster: Roster,
    at: string
  ): boolean {
    const kind = this.#kindOf(lead, roster);
    if (
      progress.facts.some(
        (fact) => fact.out !== true && sharedWithTeam(fact, kind)
      )
    ) {
      return false;
    }
    return this.#openTeamsOf(lead, at);
  }

  /**
   * Opens the links of each team that takes part whose first lead `lead` is, where they still wait
   * for its map (`mappedAt`), noted once as there being nothing to draw it from. Returns whether
   * it opened any. Part of the write that makes it so (`#openWithoutMap`, a withdrawal).
   */
  #openTeamsOf(lead: string, at: string): boolean {
    const opened = this.#db
      .update(teams)
      .set({ mappedAt: at })
      .where(
        and(eq(teams.lead, lead), eq(teams.off, false), isNull(teams.mappedAt))
      )
      .returning({ id: teams.id })
      .all();
    if (opened.length === 0) {
      return false;
    }
    this.#noted(lead, "map.nothing_to_draw", at, "grasp");
    return true;
  }

  /**
   * Stops drawing a team's map that keeps failing, until its lead agrees to
   * something new or staff draw it again: its people get their links all
   * the same, and Stephen asks each what work they do.
   */
  #giveUp(teamId: string, lead: string, at: string): void {
    this.ctx.storage.transactionSync(() => {
      this.#db
        .delete(drawFailures)
        .where(eq(drawFailures.item, `team:${teamId}`))
        .run();
      const generation = this.#drawGeneration(lead);
      if (generation !== null) {
        this.drawn(lead, generation);
      }
      this.#db
        .update(teams)
        .set({ mappedAt: sql`coalesce(${teams.mappedAt}, ${at})` })
        .where(eq(teams.id, teamId))
        .run();
      this.#noted(lead, "map.gave_up", at, "grasp");
    });
  }

  /**
   * Someone's agreement's generation (`DrawInput.generation`): when they
   * last agreed, and how often something they approved stopped counting.
   * Null while nothing they agreed to counts.
   */
  #drawGeneration(person: string): string | null {
    const [state] = this.#db
      .select({
        agreedAt: interviewStates.agreedAt,
        revocations: interviewStates.revocations,
      })
      .from(interviewStates)
      .where(eq(interviewStates.person, person))
      .all();
    return state?.agreedAt === null || state === undefined
      ? null
      : `${state.agreedAt}|${state.revocations}`;
  }

  #agreedAt(person: string): string | null {
    const [state] = this.#db
      .select({ agreedAt: interviewStates.agreedAt })
      .from(interviewStates)
      .where(eq(interviewStates.person, person))
      .all();
    return state?.agreedAt ?? null;
  }

  /** The piece of work someone is asked about, in their team's language; empty before the map. */
  #workOf(person: string): string {
    const [row] = this.#db
      .select({ local: works.local, team: works.team })
      .from(askedAbout)
      .innerJoin(works, eq(works.id, askedAbout.work))
      .where(eq(askedAbout.person, person))
      .all();
    // A piece of a map that no longer stands is named to nobody (GRA-1987).
    return row === undefined || !this.#mapBacked(row.team) ? "" : row.local;
  }

  /** The language the teams speak: the first Stephen interviews in. */
  #teamLocale(): InterviewLocale {
    return (
      setupView(this.#stephen(), this.kickoff()).setup.languages[0] ?? "en"
    );
  }

  /** Sets the alarm to go at `time` at the latest, never later than it was. */
  async #alarmBy(time: number): Promise<void> {
    const set = await this.ctx.storage.getAlarm();
    if (set === null || set > time) {
      await this.ctx.storage.setAlarm(time);
    }
  }

  /**
   * The person whose interview `caller` asks for, when their link may be
   * used for `use` now: on the roster, sent, held by the caller
   * (`#heldAt`), counted within its limit; to open or save, also while the
   * interviews run; to save, also before they close. No interview of
   * theirs, an unknown link and a removed person's answer the same.
   */
  #onLink(
    /**
     * Who asks: the account signed in (interview-caller.ts), and, to open
     * an interview no account holds yet, the address the company's
     * sign-in verified for it.
     */
    caller: { account: string; address?: string },
    now: string,
    use: "open" | "save" | "delete",
    /** Whether it counts as a call on the link: a check again does not. */
    call = true
  ): LinkAnswer<{
    person: Roster["people"][number];
    link: typeof links.$inferSelect;
    roster: Roster;
    plan: Plan;
  }> {
    const roster = this.#roster();
    const id =
      roster === null ? undefined : this.#personAsked(caller, roster, use);
    const person = roster?.people.find((listed) => listed.id === id);
    if (roster === null || person === undefined) {
      return refused("interview.not_found");
    }
    const [link] = this.#db
      .select()
      .from(links)
      .where(eq(links.person, person.id))
      .all();
    // Someone else's interview answers as none at all: whose it is, and
    // whether it is open, paused, over or busy, is for its own person
    // alone. So only the calls of whoever holds it count against its limit:
    // nobody else can hold its person up.
    if (
      link === undefined ||
      link.erasedAt !== null ||
      this.#heldAt(link, person.email, caller, use === "open") === null
    ) {
      return refused("interview.not_found");
    }
    if (call && !this.#withinLimit(person.id, now)) {
      return refused("interview.limited");
    }
    const row = this.#row();
    if (row.plan === null) {
      return refused("interview.not_yet");
    }
    if (use !== "delete") {
      if (row.pausedAt !== null) {
        return refused("interview.paused");
      }
      if (!this.#interviewsAgreed(row.agreements)) {
        return refused("interview.not_yet");
      }
    }
    if (use === "save" && dayOf(now) > closesOn(row.plan)) {
      return refused("interview.closed");
    }
    // Once they approved what was read back, the link keeps working for
    // DELETE_DAYS days, as their mail, the page and the admin's count say:
    // to add something, change it or delete it. After that it still opens
    // to read, and nothing more is added or deleted through it.
    if (use !== "open" && this.#pastItsDays(person.id, now)) {
      return refused("interview.closed");
    }
    return answered({ person, link, roster, plan: row.plan });
  }

  /** Whether more than DELETE_DAYS days passed since `person` first approved what was read back. */
  #pastItsDays(person: string, now: string): boolean {
    const [state] = this.#db
      .select({ completedAt: interviewStates.completedAt })
      .from(interviewStates)
      .where(eq(interviewStates.person, person))
      .all();
    const completed = state?.completedAt ?? null;
    return (
      completed !== null && dayOf(now) > addDays(dayOf(completed), DELETE_DAYS)
    );
  }

  /**
   * The address under which `caller` holds `link` (GRA-1790), null when
   * they don't: the account it belongs to holds it; or, only to `open` one
   * that belongs to no account yet, an account whose verified address is
   * the one the link was last sent to (`listed`, the list's address, for a
   * link no mail carried), that no other link went to, and that holds no
   * other interview. A link with no address at all is held by nobody.
   */
  #heldAt(
    link: typeof links.$inferSelect,
    listed: string,
    caller: { account: string; address?: string },
    open: boolean
  ): string | null {
    if (caller.account === "") {
      return null;
    }
    if (link.account !== null) {
      return link.account === caller.account ? (link.sentTo ?? "") : null;
    }
    return open ? this.#heldByAddress(link, listed, caller) : null;
  }

  /**
   * For `#heldAt`, to open a link no person's account holds: the address
   * under which `caller` takes it, the one it was last sent to (`listed`,
   * the list's, for a link no mail carried), when the company's sign-in
   * verified it as theirs, no other link went to it, and their account
   * holds no other interview; null otherwise.
   */
  #heldByAddress(
    link: typeof links.$inferSelect,
    listed: string,
    caller: { account: string; address?: string }
  ): string | null {
    const address = foldedAddress(caller.address ?? "");
    const to = link.sentTo ?? foldedAddress(listed);
    if (to === "" || address !== to) {
      return null;
    }
    const others = this.#db
      .select({ person: links.person })
      .from(links)
      .where(
        and(
          ne(links.person, link.person),
          or(eq(links.sentTo, address), eq(links.account, caller.account))
        )
      )
      .all();
    const listedElsewhere = (this.#roster()?.people ?? []).some(
      ({ id, email }) => id !== link.person && foldedAddress(email) === address
    );
    return others.length === 0 && !listedElsewhere ? address : null;
  }

  /**
   * Whose interview `caller` asks for (`#onLink` checks it is theirs): the
   * one listed whose link their account holds; else, to open, the one
   * whose link went to the address the company's sign-in verified for them
   * (the list's address, for a link no mail carried).
   */
  #personAsked(
    caller: { account: string; address?: string },
    roster: Roster,
    use: "open" | "save" | "delete"
  ): string | undefined {
    if (caller.account === "") {
      return undefined;
    }
    const listed = new Set(roster.people.map(({ id }) => id));
    const held = this.#db
      .select({ person: links.person })
      .from(links)
      .where(eq(links.account, caller.account))
      .all()
      .find(({ person }) => listed.has(person))?.person;
    const address = foldedAddress(caller.address ?? "");
    if (held !== undefined || use !== "open" || address === "") {
      return held;
    }
    const addressed = new Map(
      this.#db
        .select({ person: links.person, sentTo: links.sentTo })
        .from(links)
        .all()
        .map(({ person, sentTo }) => [person, sentTo])
    );
    return roster.people.find(
      ({ id, email }) => (addressed.get(id) ?? foldedAddress(email)) === address
    )?.id;
  }

  /** Counts a call on someone's link; false past `linkCallsPerMinute`. */
  #withinLimit(person: string, now: string): boolean {
    // A local stack (`vp run dev`) has no limit: whoever tests clicks fast.
    if (import.meta.env.DEV && this.env.DEV_SKIP_ROUTER_SECRET === "true") {
      return true;
    }
    const minute = now.slice(0, 16);
    const calls = this.#calls.get(person);
    const count = calls?.minute === minute ? calls.count + 1 : 1;
    this.#calls.set(person, { minute, count });
    return count <= linkCallsPerMinute;
  }

  /**
   * What someone's interview holds now; none before a save, and none for
   * one that no longer reads as an interview: it gives nothing to a
   * drawing or a count, and its deletion takes it as stored, so nothing
   * stops on it.
   */
  #held(person: string): InterviewProgress | null {
    const stored = this.#interviewStored(person);
    return stored !== null && "progress" in stored ? stored.progress : null;
  }

  /**
   * Whether what someone says may be recorded or read by a model now
   * (GRA-329): they agreed to take part, to the notice as it is now, and
   * didn't withdraw. Null when it may; why not otherwise.
   */
  #participating(person: string): LinkRefusal | null {
    const taking = this.#participation(person);
    return taking.ok ? null : taking.code;
  }

  /** When they agreed to take part, or why that agreement no longer holds. */
  #participation(person: string): LinkAnswer<string> {
    const [held] = this.#db
      .select()
      .from(participations)
      .where(eq(participations.person, person))
      .all();
    if (held === undefined) {
      return refused("interview.not_participating");
    }
    if (held.withdrawnAt !== null) {
      return refused("interview.withdrawn");
    }
    return held.notice === participationNotice.version
      ? answered(held.at)
      : refused("interview.notice_changed");
  }

  /** When someone withdrew; null while they haven't. */
  #withdrawnAt(person: string): string | null {
    const [held] = this.#db
      .select({ withdrawnAt: participations.withdrawnAt })
      .from(participations)
      .where(eq(participations.person, person))
      .all();
    return held?.withdrawnAt ?? null;
  }

  /** Each of someone's facts' revision as last saved, by id. */
  #revisionsOf(person: string): Map<string, string> {
    const [row] = this.#db
      .select({ revisions: interviews.revisions })
      .from(interviews)
      .where(eq(interviews.person, person))
      .all();
    const parsed = revisionsSchema.safeParse(
      row === undefined ? {} : parsedJson(row.revisions)
    );
    return new Map(parsed.success ? Object.entries(parsed.data) : []);
  }

  /** When someone approved each fact revision they approved (ISO 8601), by `revisionKey`. */
  #approvedOf(person: string): Map<string, string> {
    return new Map(
      this.#db
        .select({
          fact: approvals.fact,
          revision: approvals.revision,
          at: approvals.at,
        })
        .from(approvals)
        .where(eq(approvals.person, person))
        .all()
        .map(({ fact, revision, at }) => [revisionKey(fact, revision), at])
    );
  }

  /**
   * The facts of someone's interview that count (GRA-329): not taken out,
   * and approved at the revision they stand at, while they take part and
   * didn't withdraw. A changed notice doesn't take back what was approved
   * under the one before; it only stops anything new being recorded.
   * Nothing else ever leaves the store for a drawing, a map or the brain.
   */
  #admitted(
    person: string,
    progress: InterviewProgress | null = this.#held(person),
    revisions: ReadonlyMap<string, string> = this.#revisionsOf(person),
    approved: ReadonlyMap<string, string> = this.#approvedOf(person)
  ): InterviewFact[] {
    const [held] = this.#db
      .select({ withdrawnAt: participations.withdrawnAt })
      .from(participations)
      .where(eq(participations.person, person))
      .all();
    if (progress === null || held === undefined || held.withdrawnAt !== null) {
      return [];
    }
    return progress.facts.filter(({ id, out }) => {
      const revision = revisions.get(id);
      return (
        out !== true &&
        revision !== undefined &&
        approved.has(revisionKey(id, revision))
      );
    });
  }

  /** What counts of someone's interview, as fact revisions (`revisionKey`). */
  #admittedKeys(
    person: string,
    progress: InterviewProgress | null = this.#held(person),
    revisions: ReadonlyMap<string, string> = this.#revisionsOf(person)
  ): string[] {
    return this.#admitted(person, progress, revisions).map(({ id }) =>
      revisionKey(id, revisions.get(id) ?? "")
    );
  }

  /**
   * Someone's interview as they read it back, and staff: whether they
   * read what this is (`told`) and which facts they agreed to (`agreed`)
   * as this store holds them, never as the page last said; and their
   * place in the read-back only when it was kept under the order its
   * parts are read in now (`readBackOrder`).
   */
  #forSpeaker(
    person: string,
    progress: InterviewProgress | null
  ): InterviewProgress | null {
    if (progress === null) {
      return null;
    }
    const revisions = this.#revisionsOf(person);
    const approved = this.#approvedOf(person);
    return {
      ...progress,
      // A place in the read-back kept under another order of its parts
      // points at another page: the read-back starts over, under this one.
      confirmed: progress.readBack === readBackOrder ? progress.confirmed : 0,
      readBack: readBackOrder,
      told: this.#participating(person) === null,
      facts: progress.facts.map(({ agreed: _agreed, ...fact }) => {
        const revision = revisions.get(fact.id);
        return revision !== undefined &&
          approved.has(revisionKey(fact.id, revision))
          ? { ...fact, agreed: true as const }
          : fact;
      }),
    };
  }

  /**
   * A new approval can leave the synthesized claims and their citations
   * unchanged. Check them and both sides of any standing difference again
   * on the next intake. Keep the review itself until that intake commits.
   * Other drawings depend only on their own evidence.
   */
  #invalidateTeamChecks(person: string): void {
    // The interview knows its original team even after a move or removal.
    const team = this.#db
      .select({ team: interviewStates.toldIn })
      .from(interviewStates)
      .where(eq(interviewStates.person, person));
    this.#db
      .update(brainTeams)
      .set({ verification: null })
      .where(inArray(brainTeams.team, team))
      .run();
    this.#db
      .update(drawnWorks)
      .set({ verification: null })
      .where(
        inArray(
          drawnWorks.work,
          this.#db
            .select({ work: checkedDifferences.work })
            .from(checkedDifferences)
            .innerJoin(works, eq(works.id, checkedDifferences.work))
            .where(inArray(works.team, team))
        )
      )
      .run();
  }

  /**
   * What follows what counts of someone's interview changing, in the
   * transaction it changed in. Something they had approved that stopped
   * counting (`lost`) makes every record the brain has resting on them
   * rest on someone gone, so it is taken out unless someone else's
   * approval keeps it, and what is drawn or given from before is thrown
   * away (`revokedAt`). While anything still counts (`counts`) it is
   * drawn and given to the brain again; once nothing does, it is as if
   * they never agreed. Its review is of what counted before, so it goes
   * either way, and is written again while anything counts (`reviewNext`).
   */
  #admissionChanged(
    person: Roster["people"][number],
    counts: boolean,
    lost: boolean,
    now: string
  ): void {
    this.#forgetReview(person.id);
    this.#invalidateTeamChecks(person.id);
    if (lost) {
      // Every drawing it was in goes, whatever still counts: one drawn
      // from what no longer does never comes back, even when drawing it
      // again fails. So does what their map says a team does, and the
      // deck, which may hold any of it.
      this.#forgetMapOf(person.id);
      this.#forgetDrawings(person.id, now);
      this.#forgetDeck();
      this.#db
        .update(interviewStates)
        .set({
          revokedAt: now,
          revocations: sql`${interviewStates.revocations} + 1`,
        })
        .where(eq(interviewStates.person, person.id))
        .run();
      const sent = this.#db
        .select()
        .from(brainSent)
        .where(eq(brainSent.person, person.id))
        .all();
      for (const row of sent) {
        this.#db
          .insert(brainSent)
          .values({ ...row, person: `${gonePrefix}${person.id}` })
          .onConflictDoNothing()
          .run();
      }
      this.#db.delete(brainSent).where(eq(brainSent.person, person.id)).run();
      this.#forgetOpinionsOf(person.id);
    }
    if (counts) {
      this.#db
        .update(interviewStates)
        .set({ agreedAt: now })
        .where(eq(interviewStates.person, person.id))
        .run();
      this.#brainDue(person.team, now);
    } else {
      this.#db
        .update(interviewStates)
        .set({ agreedAt: null, drawnAt: null })
        .where(eq(interviewStates.person, person.id))
        .run();
      if (lost) {
        this.#bumpDueIfPending(person.team, now);
      }
    }
    // A claim or drawing resting on them, or a team it left with nobody
    // who told its work, is out of use in the Brain before this transaction
    // commits (`#recountStanding`). Only a loss can take either down: a gain
    // never lowers backing, so it pays no recount, and going from counting
    // to not counting always loses something.
    if (lost) {
      this.#recountStanding([this.#teamOfPerson(person.id)]);
    }
  }

  #onRoster(person: string): boolean {
    return this.#db
      .select({ id: people.id })
      .from(people)
      .where(eq(people.id, person))
      .all()
      .some(({ id }) => id === person);
  }

  /**
   * Removes what someone said, where their interview stood and every
   * drawing it was in (`#erase`), and notes why.
   */
  #forget(person: string, now: string, what: string, by: string): string[] {
    const forgetting = this.#erase(person, now);
    const team = this.#teamOfPerson(person);
    // A claim or drawing resting on them, or a team it left with nobody
    // who told its work, is out of use in the Brain before this transaction
    // commits (`#recountStanding`). A roster save, which erases everyone it
    // takes off the list, recounts once for them all at the end of its
    // own transaction (`#writeRoster`).
    this.#recountStanding([team]);
    this.#bumpDueIfPending(team, now);
    this.#noted(person, what, now, by);
    return forgetting;
  }

  /**
   * Removes someone's interview, in the transaction it is called in: what
   * they said and agreed to, where it stood, and every drawing it was in (`#forgetDrawings`). From then on nothing
   * they agreed to counts (`#agreedAt` is null), which is how the claims
   * and drawings resting on them are found (`#recountStanding`,
   * `#toForget`). Everything the voice
   * was asked to say in it goes from the cache (`#queueSpokenOf`).
   */
  #erase(person: string, at: string): string[] {
    // The deck may hold what they told: put together again without them.
    this.#forgetDeck();
    const forgetting = this.#queueSpokenOf(person);
    this.#forgetMapOf(person);
    this.#invalidateTeamChecks(person);
    this.#forgetDrawings(person, at);
    this.#forgetOpinionsOf(person);
    this.#db.delete(interviews).where(eq(interviews.person, person)).run();
    this.#db
      .delete(interviewStates)
      .where(eq(interviewStates.person, person))
      .run();
    // Withdrawing is final (GRA-329): its mark outlives a delete and a new
    // start, so they never take part again while on the list. Nothing said
    // is in it; leaving the list takes it too (`#writeRoster`).
    this.#db
      .delete(participations)
      .where(
        and(
          eq(participations.person, person),
          isNull(participations.withdrawnAt)
        )
      )
      .run();
    this.#db.delete(approvals).where(eq(approvals.person, person)).run();
    this.#db.delete(readbacks).where(eq(readbacks.person, person)).run();
    this.#forgetReview(person);
    // A roster fix still to make from what they agreed to rests on it, and
    // goes with it, its tries too. A referral names nobody else: whom it
    // names is worked out from the roster only as it is made (`#referOne`).
    this.#db.delete(referrals).where(eq(referrals.person, person)).run();
    this.#db
      .delete(drawFailures)
      .where(eq(drawFailures.item, `refer:${person}`))
      .run();
    return forgetting;
  }

  /** `person`'s interview as stored, or null when there is none or it doesn't parse. */
  #storedProgress(person: string): InterviewProgress | null {
    const [stored] = this.#db
      .select({ progress: interviews.progress })
      .from(interviews)
      .where(eq(interviews.person, person))
      .all();
    if (stored === undefined) {
      return null;
    }
    const parsed = interviewProgressSchema.safeParse(
      JSON.parse(stored.progress)
    );
    return parsed.success ? parsed.data : null;
  }

  /**
   * Once the interviews closed (`closesOn`), nobody can finish one any
   * more: what was taken out of each in the read-back is erased, as
   * completing it erases it (`erasedBy`). Run by the alarm, which is set
   * for it while anything taken out is left (`#armErasure`), paused or
   * not, and sets it again a moment later while anything is left, as
   * after a failure. Each interview is read and written in one
   * transaction.
   * Returns how many it erased in.
   */
  async eraseTakenOutAfterClose(
    now: string = new Date().toISOString()
  ): Promise<number> {
    const { plan } = this.#row();
    if (plan === null || dayOf(now) <= closesOn(plan)) {
      return 0;
    }
    let erased = 0;
    const forgetting: string[] = [];
    for (const person of this.#interviewPeople()) {
      // Read and written in one transaction: nothing lands between.
      erased += this.ctx.storage.transactionSync(() => {
        const held = this.#storedProgress(person);
        const dropped = held === null ? [] : takenOut(held).map(({ id }) => id);
        if (held === null || dropped.length === 0) {
          return 0;
        }
        const revisions = this.#revisionsOf(person);
        for (const id of dropped) {
          revisions.delete(id);
        }
        this.#db
          .update(interviews)
          .set({
            progress: JSON.stringify(withTakenOutErased(held)),
            revisions: JSON.stringify(Object.fromEntries(revisions)),
          })
          .where(eq(interviews.person, person))
          .run();
        // A page's copy, with the words, is older from now on.
        this.#db
          .update(links)
          .set({ version: sql`${links.version} + 1` })
          .where(eq(links.person, person))
          .run();
        forgetting.push(
          ...this.#keepErased(person, { lines: 0, dropped }, now)
        );
        return 1;
      });
    }
    if (erased > 0) {
      await this.forgetLinesNow(forgetting);
    }
    return erased;
  }

  /**
   * Keeps what a save erases (`erasedBy`), in the transaction it is called
   * in: the approvals of the statements dropped, which are digests of
   * their words; and everything the voice said in the interview, to go
   * from the cache (`#queueSpokenOf`; a line being said as it goes is
   * taken out once kept, speech.ts `keepUnlessErased`). Nothing drawn
   * reads a line or a statement taken out, so no drawing is touched. A
   * removed line is noted only in the onboarding's own log, as a delete
   * from the link is: in the audit log its moment would tell the admin
   * whose interview it was.
   */
  #keepErased(
    person: string,
    erasing: { lines: number; dropped: string[] },
    now: string
  ): string[] {
    if (erasing.dropped.length > 0) {
      this.#db
        .delete(approvals)
        .where(
          and(
            eq(approvals.person, person),
            inList(approvals.fact, erasing.dropped)
          )
        )
        .run();
      // A deck may hold what was drawn from them while they counted.
      this.#forgetDeck();
    }
    const forgetting =
      erasing.lines > 0 || erasing.dropped.length > 0
        ? this.#queueSpokenOf(person)
        : [];
    if (erasing.lines > 0) {
      this.#noted(person, "interview.line_removed", now);
      // A review was read from the line too: written again without it.
      this.#forgetReview(person);
    }
    return forgetting;
  }

  /**
   * Forgets every drawing someone's interview was in, so each piece of
   * work is drawn again from who is left, or stays undrawn when nobody is:
   * one drawn from them or from whose agreements, and, when they lead a
   * team or gave its lead's interview, every one of that team, whose
   * drawings had their facts for context. A drawing under way is thrown
   * away as it ends (`#drawWork`). Each team that lost one and waits to be
   * given to the brain is due again (`#bumpDueIfPending`): its intake under
   * way may have been made from it, and someone who moved away since is
   * not of that team.
   */
  #forgetDrawings(person: string, at: string): void {
    const led = this.#ledBy(person);
    const teamOf = new Map(
      this.#db
        .select({ id: works.id, team: works.team })
        .from(works)
        .all()
        .map(({ id, team }) => [id, team])
    );
    const lost = new Set<string>();
    for (const row of this.#db.select(drawingColumns).from(drawnWorks).all()) {
      const drawn = drawingOf(row.drawn);
      // A drawing that no longer reads as one may still hold them: matched
      // by their id as JSON writes it, which may also take one they aren't
      // in, that reads as not drawn already.
      const held =
        drawn === null
          ? row.drawn?.includes(JSON.stringify(person)) === true
          : drawn.from.includes(person);
      const rests =
        held ||
        Object.hasOwn(agreedOf(row.agreed), person) ||
        led.has(teamOf.get(row.work) ?? "");
      if (rests) {
        const team = teamOf.get(row.work);
        if (team !== undefined) {
          lost.add(team);
        }
        this.#db.delete(drawnWorks).where(eq(drawnWorks.work, row.work)).run();
        // The ways of a difference checked in it hold their words too.
        this.#db
          .delete(checkedDifferences)
          .where(eq(checkedDifferences.work, row.work))
          .run();
        this.#db
          .delete(drawFailures)
          .where(eq(drawFailures.item, `work:${row.work}`))
          .run();
      }
    }
    for (const team of lost) {
      this.#bumpDueIfPending(team, at);
    }
  }

  /** The teams `person` leads or led in their interview, by its state, their link or the roster. */
  #ledBy(person: string): Set<string> {
    const [state] = this.#db
      .select({ leadOf: interviewStates.leadOf })
      .from(interviewStates)
      .where(eq(interviewStates.person, person))
      .all();
    const [link] = this.#db
      .select({ ledTeam: links.ledTeam })
      .from(links)
      .where(eq(links.person, person))
      .all();
    return new Set(
      [
        state?.leadOf,
        link?.ledTeam,
        ...(this.#roster()
          ?.teams.filter((team) => leadsOfTeam(team).includes(person))
          .map(({ id }) => id) ?? []),
      ].flatMap((team) => (team === undefined || team === null ? [] : [team]))
    );
  }

  /**
   * Takes what `person`'s map says a team they lead does (`mappedDoes`), a
   * model's answer from their interview, from staff too, in the
   * transaction of their withdrawal, delete or erasure, or of an approval
   * they took back (GRA-1748); a map drawn again gives it anew. The
   * team's pieces of work stay, kept for staff and for ids the company
   * settled or counted, but no longer stand (`#mapBacked`): nobody meets
   * them until the map is drawn again, which keeps only what it names
   * (GRA-1987).
   */
  #forgetMapOf(person: string): void {
    const led = [...this.#ledBy(person)];
    if (led.length > 0) {
      this.#db
        .update(teams)
        .set({ mappedDoes: null })
        .where(inArray(teams.id, led))
        .run();
    }
  }

  /**
   * Queues every text the voice was asked to say in `person`'s interview
   * to go from the cache (`#noteSpoken`), and forgets having said them, in
   * the transaction it is called in. A request for speech holds only its
   * text, never which line or statement it voices, so anything erased of
   * an interview takes all of its speech out: a cache, said again when
   * asked.
   */
  #queueSpokenOf(person: string): string[] {
    return this.#queueSpokenBy(eq(spokenKeys.who, `${linkWho}${person}`));
  }

  /**
   * Queues the keys noted (`#noteSpoken`) for whoever `who` matches, and
   * forgets them, in the transaction it is called in. Returns the keys.
   */
  #queueSpokenBy(who: SQL): string[] {
    const keys = this.#db
      .delete(spokenKeys)
      .where(who)
      .returning({ key: spokenKeys.key })
      .all()
      .map(({ key }) => key);
    this.#queueLines(keys);
    return keys;
  }

  /** Keeps the voice's lines `keys` waiting to go, in the transaction it is called in. */
  #queueLines(keys: readonly string[]): void {
    for (const key of keys) {
      // A number never given before (`queuedKey`), on a new row and on
      // one queued again: a take-out already under way for the key, which
      // read it with another, leaves it to be asked once more.
      const held = this.ctx.storage.kv.get(queuedKey);
      const queued = (typeof held === "number" ? held : 0) + 1;
      this.ctx.storage.kv.put(queuedKey, queued);
      this.#db
        .insert(linesToForget)
        .values({ key, queued })
        .onConflictDoUpdate({ target: linesToForget.key, set: { queued } })
        .run();
    }
  }

  /**
   * What follows someone's interview going, once it's gone here: what is
   * left of the work it was in is drawn again, whom the claims and
   * drawings it was behind rested on is forgotten (`#forgetFallen`), and so
   * are the lines said in it that were kept: `forgetting`, the keys the
   * erasing transaction queued (`#erase`), go before the caller answers,
   * never behind lines queued for anyone else (`forgetLinesNow`). What the
   * cache doesn't take is tried again by the alarm until done
   * (`#armDrawing`): the lines wait by their stored keys, hashes, never
   * what was said (`linesToForget`, GRA-329); one the voice says as it
   * goes is taken out once kept (speech.ts `keepUnlessErased`).
   */
  async #afterForget(forgetting: readonly string[]): Promise<void> {
    await this.#armDrawing();
    // What the new Brain holds of their interview is decided again: an
    // erasure owed, before anything else (`owedErasures`).
    this.#decideInterviews();
    this.#forgetFallen();
    await this.forgetLinesNow(forgetting);
  }

  /**
   * Takes the voice's lines kept by `stored` (hashes) out of the cache, now
   * or from the alarm until done: a line the voice said while what it
   * was said for was erased (speech.ts, `keepUnlessErased`).
   */
  async forgetSpoken(stored: readonly string[]): Promise<void> {
    this.ctx.storage.transactionSync(() => {
      this.#queueLines(stored);
    });
    await this.forgetLinesNow(stored);
    await this.#armDrawing();
  }

  /**
   * Whether any of the voice's lines waits to go from its cache
   * (`linesToForget`), whoever it was said for: a line queued to go names
   * no one. A person's formal erasure is done only once none does
   * (person-erasure.ts). While one does, the alarm is set for it: one
   * lost with an object that went mid-erasure is set again.
   */
  async linesWaiting(): Promise<boolean> {
    const waiting =
      this.#db
        .select({ key: linesToForget.key })
        .from(linesToForget)
        .limit(1)
        .all().length > 0;
    if (waiting) {
      await this.#alarmBy(Date.now() + purgeRetryMs);
    }
    return waiting;
  }

  /**
   * Most stored lines one try takes out of the cache: each is a line's
   * folder, listed before its objects go (speech-cache.ts).
   */
  static readonly #linesPerTry = 100;

  /** Most tries one call makes; the alarm takes the rest. */
  static readonly #triesPerCall = 5;

  /**
   * Takes the voice's lines still waiting (`linesToForget`) out of the
   * cache, a page at a time, each forgotten here once the cache confirms
   * it. An erasure passes the keys it queued (`only`), so its own go
   * before it answers whatever waits for anyone else; the alarm passes
   * none, and takes whatever waits. What fails, or is left past this
   * call's tries, waits for the alarm. Returns how many went.
   */
  async forgetLinesNow(only?: readonly string[]): Promise<number> {
    if (only?.length === 0) {
      return 0;
    }
    // No more than this call's tries take: the rest waits for the alarm.
    const asked = only === undefined ? [] : [...new Set(only)].toSorted();
    const mine =
      only === undefined
        ? undefined
        : asked.slice(0, Onboarding.#linesPerTry * Onboarding.#triesPerCall);
    const more = mine !== undefined && asked.length > mine.length;
    let gone = 0;
    for (let tries = 0; tries < Onboarding.#triesPerCall; tries += 1) {
      const page = this.#db
        .select({ key: linesToForget.key, queued: linesToForget.queued })
        .from(linesToForget)
        .where(mine === undefined ? undefined : inList(linesToForget.key, mine))
        .orderBy(asc(linesToForget.key))
        .limit(Onboarding.#linesPerTry)
        .all();
      if (page.length === 0) {
        if (more) {
          // Those past this call's tries wait for the alarm.
          // oxlint-disable-next-line no-await-in-loop -- once, as it stops
          await this.#alarmBy(Date.now() + purgeRetryMs);
        }
        return gone;
      }
      try {
        // oxlint-disable-next-line no-await-in-loop -- one page at a time
        await forgetStored(
          this.env,
          page.map(({ key }) => key)
        );
      } catch (error) {
        log.error("onboarding.lines_unforgotten", {
          error: error instanceof Error ? error.name : "unknown",
        });
        // oxlint-disable-next-line no-await-in-loop -- once, as it stops
        await this.#alarmBy(Date.now() + purgeRetryMs);
        return gone;
      }
      // Each as read: one queued again meanwhile is asked once more.
      this.ctx.storage.transactionSync(() => {
        for (const { key, queued } of page) {
          this.#db
            .delete(linesToForget)
            .where(
              and(
                eq(linesToForget.key, key),
                queued === null
                  ? isNull(linesToForget.queued)
                  : eq(linesToForget.queued, queued)
              )
            )
            .run();
        }
      });
      gone += page.length;
    }
    // More than one call takes: the alarm takes the rest.
    await this.#alarmBy(Date.now() + purgeRetryMs);
    return gone;
  }

  /**
   * Records what happened to someone's interview in the onboarding's own
   * log, which only Grasp's staff read: never in the audit log. `by` is
   * who did it, as the log names them: the interviewee themselves, unless
   * said otherwise.
   */
  #noted(
    person: string,
    what: string,
    at: string,
    by: string = interviewee
  ): void {
    this.#db.insert(events).values({ at, by, what, about: person }).run();
  }

  /**
   * Whose interview `person`'s is, as core counts what of it is shared
   * (`sharedWithTeam`): settled once they agreed (`#noteState`), else as
   * the list has them now. The page shows where each line goes by it.
   */
  #kindOf(person: string, roster: Roster): "own" | "lead" {
    const [held] = this.#db
      .select({
        kind: interviewStates.kind,
        completedAt: interviewStates.completedAt,
      })
      .from(interviewStates)
      .where(eq(interviewStates.person, person))
      .all();
    if (held !== undefined && held.completedAt !== null) {
      return held.kind;
    }
    return leads(roster, person) ? "lead" : "own";
  }

  #noteState(
    state: {
      person: string;
      kind: "own" | "lead";
      startedAt: string | null;
      completedAt: string | null;
    },
    updatedAt: string = new Date().toISOString()
  ): void {
    const [held] = this.#db
      .select({
        kind: interviewStates.kind,
        leadOf: interviewStates.leadOf,
        toldIn: interviewStates.toldIn,
        completedAt: interviewStates.completedAt,
      })
      .from(interviewStates)
      .where(eq(interviewStates.person, state.person))
      .all();
    // Once they agreed, whose interview it was, and of which team, is
    // settled: a lead named, moved or replaced afterwards changes nothing.
    // Before that, a lead's interview is of the team they lead now. So is
    // the team they told it in (GRA-1984): the one they are in on the list
    // as they agree, for which alone it counts.
    const roster = this.#roster();
    const settled =
      held === undefined || held.completedAt === null
        ? {
            kind: state.kind,
            leadOf:
              state.kind === "lead"
                ? (roster?.teams.find((team) =>
                    leadsOfTeam(team).includes(state.person)
                  )?.id ?? null)
                : null,
            toldIn:
              state.completedAt === null
                ? null
                : (roster?.people.find(({ id }) => id === state.person)?.team ??
                  null),
          }
        : { kind: held.kind, leadOf: held.leadOf, toldIn: held.toldIn };
    this.#db
      .insert(interviewStates)
      .values({ ...state, ...settled, updatedAt })
      .onConflictDoUpdate({
        target: interviewStates.person,
        set: {
          ...settled,
          startedAt: state.startedAt,
          completedAt: state.completedAt,
          updatedAt,
        },
      })
      .run();
    // Their agreement counts once ever, in the team they were asked in.
    const [asked] = this.#db
      .select()
      .from(countedPeople)
      .where(eq(countedPeople.person, state.person))
      .all();
    const { completedAt } = state;
    if (asked !== undefined && !asked.talked && completedAt !== null) {
      this.#db
        .update(countedPeople)
        .set({ talked: true })
        .where(eq(countedPeople.person, state.person))
        .run();
      this.#count(asked.team, completedAt, { talked: 1 });
    }
  }

  #row(): {
    plan: Plan | null;
    agreements: Agreements | null;
    pausedAt: string | null;
  } {
    const [row] = this.#db
      .select()
      .from(onboarding)
      .where(eq(onboarding.id, 1))
      .all();
    const plan = row?.plan ?? null;
    const agreements = row?.agreements ?? null;
    return {
      plan: plan === null ? null : planSchema.parse(JSON.parse(plan)),
      agreements:
        agreements === null
          ? null
          : agreementsSchema.parse(JSON.parse(agreements)),
      pausedAt: row?.pausedAt ?? null,
    };
  }

  /**
   * How much onboarding the company goes through, as kept (`storedFlowOf`):
   * null for one that can't be read. Read apart from `#row`, so the plan's
   * erasure, the close's cleanup and deleting an interview never wait on
   * it.
   */
  #storedFlow(): { flow: OnboardingFlow; set: boolean } | null {
    const [row] = this.#db
      .select({ flow: onboarding.flow })
      .from(onboarding)
      .where(eq(onboarding.id, 1))
      .all();
    return storedFlowOf(row?.flow ?? null);
  }

  /** The flow for what the company reads of it: refused while it can't be read (staff read `keptFlow`). */
  #flow(): { flow: OnboardingFlow; set: boolean } {
    const kept = this.#storedFlow();
    if (kept === null) {
      log.error("onboarding.flow_unreadable", {});
      throw onboardingErrors.create("onboarding.flow_unreadable");
    }
    return kept;
  }

  /** Whether the flow has the interviews: unreadable, it is never one without them. */
  #interviewsIn(): boolean {
    const kept = this.#storedFlow();
    return kept === null || flowInterviews(kept.flow);
  }

  /** When a piece of work counts as known here: staff's, or the starting values. */
  #rules(): OrgRules {
    const [row] = this.#db
      .select({ rules: onboarding.rules })
      .from(onboarding)
      .where(eq(onboarding.id, 1))
      .all();
    const stored = row?.rules ?? null;
    return stored === null
      ? STARTING_ORG_RULES
      : (orgRulesSchema.safeParse(JSON.parse(stored)).data ??
          STARTING_ORG_RULES);
  }

  /** The pieces of work Grasp counts as known by hand. */
  #countedWorks(): Set<string> {
    return new Set(
      this.#db
        .select({ work: countedWorks.work })
        .from(countedWorks)
        .all()
        .map(({ work }) => work)
    );
  }

  #stephen(): StephenSetup | null {
    const [row] = this.#db
      .select({ stephen: onboarding.stephen })
      .from(onboarding)
      .where(eq(onboarding.id, 1))
      .all();
    const stored = row?.stephen ?? null;
    return stored === null
      ? null
      : stephenSetupSchema.parse(JSON.parse(stored));
  }

  #roster(): Roster | null {
    const teamRows = this.#db
      .select()
      .from(teams)
      .orderBy(asc(teams.position))
      .all();
    if (teamRows.length === 0) {
      return null;
    }
    const listed = this.#db
      .select()
      .from(people)
      .orderBy(asc(people.position))
      .all()
      .map(({ id, name, email, team, title, away }) => ({
        id,
        name,
        email,
        team,
        title,
        away,
      }));
    const teamOf = new Map(listed.map(({ id, team }) => [id, team]));
    const coLeads = this.#db
      .select()
      .from(teamCoLeads)
      .orderBy(asc(teamCoLeads.position))
      .all();
    return {
      teams: teamRows.map(({ id, name, lead, does, off }) => ({
        id,
        name,
        lead,
        // As the list was saved, past what a release before co-leads
        // changed since (`teamCoLeads`): only someone still in the team,
        // not its lead, beside a lead.
        coLeads: coLeads
          .filter(
            ({ team, person }) =>
              team === id &&
              lead !== null &&
              person !== lead &&
              teamOf.get(person) === id
          )
          .map(({ person }) => person),
        does,
        off,
      })),
      people: listed,
    };
  }

  /** Adds to a team's tally for the day `at` falls on. */
  #count(
    team: string,
    at: string,
    add: { asked?: number; talked?: number }
  ): void {
    const asked = add.asked ?? 0;
    const talked = add.talked ?? 0;
    this.#db
      .insert(teamCounts)
      .values({ team, day: at.slice(0, 10), asked, talked })
      .onConflictDoUpdate({
        target: [teamCounts.team, teamCounts.day],
        set: {
          asked: sql`${teamCounts.asked} + ${asked}`,
          talked: sql`${teamCounts.talked} + ${talked}`,
        },
      })
      .run();
  }

  #counts(): TeamCount[] {
    return this.#db.select().from(teamCounts).all();
  }

  #interviews(): Map<string, InterviewState> {
    return new Map(
      this.#db
        .select({
          person: interviewStates.person,
          leadOf: interviewStates.leadOf,
          startedAt: interviewStates.startedAt,
          completedAt: interviewStates.completedAt,
          ledTeam: links.ledTeam,
        })
        .from(interviewStates)
        .leftJoin(links, eq(links.person, interviewStates.person))
        .all()
        .map(({ person, leadOf, startedAt, completedAt, ledTeam }) => [
          person,
          {
            person,
            startedAt,
            completedAt,
            // A lead's interview only if they led the team when their link
            // went out and talked as the lead of that same team: a lead
            // replaced or moved before they talked counts as nobody's lead.
            ...(ledTeam !== null && ledTeam === leadOf ? { ledTeam } : {}),
          },
        ])
    );
  }

  /**
   * Records a change in the log and stores its audit event in the outbox:
   * call it in the change's transaction, so both are kept or neither, then
   * `#deliverAudit`.
   */
  #changed(
    by: AuditActor,
    action: string,
    detail: Record<string, AuditDetailValue>,
    about: string | null = null
  ): void {
    const at = new Date().toISOString();
    // The onboarding's own log may name whom it was about; the audit log never does.
    this.#db
      .insert(events)
      .values({ at, by: whoIs(by), what: action, about })
      .run();
    const event = createAuditEvent(
      { actor: by, action, target, detail },
      "core"
    );
    this.#db
      .insert(auditOutbox)
      .values({
        id: event.id,
        event: JSON.stringify(event),
        createdAt: new Date(),
      })
      .run();
  }

  /** Delivers the outbox's events now, in the background; the alarm retries what is left. */
  #deliverAudit(): void {
    this.ctx.waitUntil(this.#drainAudit());
  }

  async #drainAudit(): Promise<void> {
    // Its events note nothing for the Brain: no note to try alone.
    const left = await drainObjectOutbox(this.env, this.ctx.storage.sql, 0);
    if (left === 0) {
      this.#auditRetryMs = auditRetryMs.first;
      return;
    }
    const retryMs = this.#auditRetryMs;
    this.#auditRetryMs = Math.min(retryMs * 2, auditRetryMs.most);
    await this.#alarmBy(Date.now() + retryMs);
  }
}
