import { z } from "zod";

import type { OnboardingDirectoryApi } from "./directory.ts";
import type { OnboardingPlacesApi } from "./document-places.ts";
import { defineErrorFamily } from "./errors.ts";
import type { OnboardingHrApi } from "./hr.ts";
import type { Campaign, Nudged } from "./onboarding-campaign.ts";
import type { OnboardingChoicesApi } from "./onboarding-choices.ts";
import type { OnboardingContext } from "./onboarding-context.ts";
import type { OnboardingDocumentsApi } from "./onboarding-documents.ts";
import type {
  OnboardingFlow,
  SetupPlace,
  SetupStepId,
} from "./onboarding-flow.ts";
import type { onboardingStages } from "./onboarding-summary.ts";

// The onboarding's interviews: Stephen talks with every team lead and
// then with everyone else, in the language they choose. Shared by core,
// which holds the interviews, and the web app, which shows them.

/** The languages an interview is held in: the ones the frontend speaks. */
export const interviewLocales = ["en", "nl", "de", "fr", "es"] as const;
export const interviewLocaleSchema = z.enum(interviewLocales);
export type InterviewLocale = z.infer<typeof interviewLocaleSchema>;

/**
 * Who an interview names as holding it. Stephen holds every one: core
 * says his text in his voice whoever is named. Claire stays here because
 * the onboarding's pages still offer and send her until they drop the
 * choice, and interviews kept from when she held them still name her.
 */
export const interviewers = ["stephen", "claire"] as const;
export const interviewerSchema = z.enum(interviewers);
export type Interviewer = z.infer<typeof interviewerSchema>;

/** What each is called: a name, the same in every language. */
export const interviewerNames: Record<Interviewer, string> = {
  stephen: "Stephen",
  claire: "Claire",
};

/**
 * What an interview is about: someone's own piece of work, or, with a team
 * lead, the work of their whole team.
 */
export const interviewKinds = ["own", "lead"] as const;
export const interviewKindSchema = z.enum(interviewKinds);
export type InterviewKind = z.infer<typeof interviewKindSchema>;

/** The mark of the text that spoke: its SHA-256, in hex. */
export const interviewerTextMarkSchema = z.string().regex(/^[0-9a-f]{64}$/u);

// The onboarding's store (core's onboarding/store.ts): one per deployment.
// Its admin gives it the people and the plan, and reads back numbers per
// team, never anyone's words. Who took part may be seen (Nick, 30 Nov
// 2026); what they said stays behind the rules below. Grasp's staff pause
// the interviews and mark the agreements in place.

/** The most people and teams one onboarding takes. */
export const onboardingPeopleMax = 2000;
export const onboardingTeamsMax = 120;

/**
 * The fewest people anything shown of what was said stands for: an
 * opinion, a team's claim, a week of what the Brain learned. Never a
 * limit on seeing who took part.
 */
export const minTeamShown = 5;

/**
 * A team's links go out once its lead has talked; after this many working
 * days without the lead they go out anyway.
 */
export const leadWaitWorkingDays = 3;

/**
 * Whoever hasn't finished this many working days after their link went
 * out gets one reminder, while the interviews run. Then nothing more.
 */
export const remindAfterWorkingDays = 3;

/** How long the interviews run, in days: by default, and at least and most. */
export const planDays = { usual: 14, least: 5, most: 42 } as const;

const nameSchema = z.string().trim().min(1).max(80);
const idSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,60}$/u, "Letters, digits, - and _ only");

/**
 * A team's name as people mean it, whichever way it is written: trimmed,
 * in one Unicode form (NFC) and lower case. Two names with the same key are
 * the same team, to the web's staff list and to core alike.
 */
export const teamNameKey = (name: string): string =>
  name.trim().normalize("NFC").toLowerCase();

/**
 * The id of the staff list's team for the people it gives no team, in
 * every language under whatever name the admin reads (GRA-2248). Only the
 * list and its interviews have that team: it is never a team in Settings ›
 * Members, which no directory ever fills.
 */
export const noTeamId = "no-team";

/**
 * What Settings › Members answers a team change the staff list stops
 * (GRA-2055), as Better Auth's error `code`: deleting a team the saved or
 * confirmed list names, or making one under a name the list gives a team
 * it hasn't made yet.
 */
export const staffListTeamRefusals = {
  onList: "STAFF_LIST_TEAM_ON_LIST",
  notMadeYet: "STAFF_LIST_TEAM_NOT_MADE_YET",
} as const;

/** A team, as the staff list and its admin have it. */
export const rosterTeamSchema = z.strictObject({
  /**
   * The members' team it is (GRA-2055): core saves a team under the id of
   * the members' team with this id or, failing that, with its name, and
   * makes a new one, under an id of its own, for any other.
   */
  id: idSchema,
  name: nameSchema,
  /**
   * Its lead, by person: someone in the team. With several leads, the first
   * marked: the one the team's map is drawn from and its links wait for.
   */
  lead: idSchema.nullable(),
  /**
   * Who else leads it, by person: each in the team, none its `lead`, and
   * none without a `lead`. They talk with Stephen about the whole team, as
   * the lead does, at the team's moment, waiting for no one. Left out, none.
   */
  coLeads: z.array(idSchema).max(20).optional(),
  /**
   * What it does, in the admin's own words: every member reads it once the
   * admin confirms the list. Never what a lead's map says (GRA-1748).
   */
  does: z.string().trim().max(200).default(""),
  /** Not taking part: nobody in it gets a link. */
  off: z.boolean().default(false),
});
export type RosterTeam = z.output<typeof rosterTeamSchema>;

/** Everyone who leads `team`: its lead first, then who else leads it. */
export const leadsOfTeam = (team: {
  lead: string | null;
  coLeads?: readonly string[] | undefined;
}): string[] =>
  team.lead === null ? [] : [team.lead, ...(team.coLeads ?? [])];

/** Someone who works there. */
export const rosterPersonSchema = z.strictObject({
  id: idSchema,
  /**
   * Empty once core erased them: their entry stays in its team, for the
   * counts, without their name, job or address.
   */
  name: z.string().trim().max(80),
  /**
   * Empty when they have none: their link can be handed to them on paper,
   * and opens once the list has an address they sign in with (GRA-1790).
   */
  email: z.union([z.literal(""), z.email().max(120)]).default(""),
  team: idSchema,
  title: z.string().trim().max(80).default(""),
  /** Away these weeks: they get no link, and nothing waits for them. */
  away: z.boolean().default(false),
});
export type RosterPerson = z.output<typeof rosterPersonSchema>;

/**
 * Who works where: every person in a team that exists, every lead in their
 * own team, and no more than the onboarding takes.
 */
export const rosterSchema = z
  .strictObject({
    teams: z.array(rosterTeamSchema).min(1).max(onboardingTeamsMax),
    people: z.array(rosterPersonSchema).min(1).max(onboardingPeopleMax),
  })
  .superRefine(({ teams, people }, context) => {
    const teamIds = new Set<string>();
    for (const [index, team] of teams.entries()) {
      if (teamIds.has(team.id)) {
        context.addIssue({
          code: "custom",
          path: ["teams", index, "id"],
          message: "Two teams have this ID",
        });
      }
      teamIds.add(team.id);
    }
    const teamOf = new Map<string, string>();
    for (const [index, person] of people.entries()) {
      if (teamOf.has(person.id)) {
        context.addIssue({
          code: "custom",
          path: ["people", index, "id"],
          message: "Two people have this ID",
        });
      }
      if (!teamIds.has(person.team)) {
        context.addIssue({
          code: "custom",
          path: ["people", index, "team"],
          message: "No such team",
        });
      }
      teamOf.set(person.id, person.team);
    }
    for (const [index, team] of teams.entries()) {
      if (team.lead !== null && teamOf.get(team.lead) !== team.id) {
        context.addIssue({
          code: "custom",
          path: ["teams", index, "lead"],
          message: "The lead is not in the team",
        });
      }
      const seen = new Set<string>(team.lead === null ? [] : [team.lead]);
      for (const [at, coLead] of (team.coLeads ?? []).entries()) {
        if (team.lead === null || seen.has(coLead)) {
          context.addIssue({
            code: "custom",
            path: ["teams", index, "coLeads", at],
            message: "A second lead needs a first, and leads once",
          });
        } else if (teamOf.get(coLead) !== team.id) {
          context.addIssue({
            code: "custom",
            path: ["teams", index, "coLeads", at],
            message: "The lead is not in the team",
          });
        }
        seen.add(coLead);
      }
    }
  });
export type Roster = z.output<typeof rosterSchema>;
export type RosterInput = z.input<typeof rosterSchema>;

/** Whose links the admin took to send, by person. */
export const linksTakenSchema = z.array(idSchema).max(onboardingPeopleMax);

/**
 * When the interviews run: from the start day, for so many days. The leads'
 * links go out at `at` (by default the start of the start day); a team in
 * `later` goes at its own moment, or waits while that is null.
 */
export const planSchema = z.strictObject({
  start: z.iso.date(),
  days: z
    .number()
    .int()
    .min(planDays.least)
    .max(planDays.most)
    .default(planDays.usual),
  at: z.iso.datetime().optional(),
  later: z
    .record(idSchema, z.iso.datetime().nullable())
    .refine((later) => Object.keys(later).length <= onboardingTeamsMax, {
      message: "Too many teams",
    })
    .optional(),
});
export type Plan = z.output<typeof planSchema>;
export type PlanInput = z.input<typeof planSchema>;

/**
 * The agreements that must be in place before any link opens or goes out:
 * the data processing agreement, the company's risk assessment, and the
 * works council's yes, or that the company has none. Each with the day it
 * was signed, signed off or heard, once it was (`…On`): optional, as
 * agreements kept before they had one have none.
 */
export const agreementsSchema = z.strictObject({
  processing: z.boolean(),
  assessment: z.boolean(),
  council: z.enum(["agreed", "none", "waiting"]),
  processingOn: z.iso.date().optional(),
  assessmentOn: z.iso.date().optional(),
  councilOn: z.iso.date().optional(),
});
export type Agreements = z.output<typeof agreementsSchema>;

/** One team as the company's admin sees it: how many were asked and talked. */
export interface TeamProgress {
  id: string;
  name: string;
  people: number;
  off: boolean;
  /** Whether the lead has talked. */
  leadTalked: boolean;
  /**
   * How many talked, and how many were asked, as of the start of today:
   * `null` for a team that doesn't take part (`off`).
   */
  talked: number | null;
  asked: number | null;
}

/** Where the interviews stand, as the company's admin may see it. */
export interface OnboardingProgress {
  teams: TeamProgress[];
  /** The teams that take part together, and the leads apart. */
  talked: number;
  asked: number;
  leadsTalked: number;
  leads: number;
  /** The day the numbers are of: they move at most once a day. */
  asOf: string;
}

/** The onboarding as its admin sees it. */
export interface OnboardingView {
  roster: Roster | null;
  plan: Plan | null;
  progress: OnboardingProgress | null;
  /** The agreements are in place: until then no link opens or goes out. */
  agreed: boolean;
  /** Grasp paused the interviews: no link opens and none goes out. */
  paused: boolean;
  /**
   * The kickoff: `in` while it is kept, which the admin can delete
   * (`deleteKickoff`); `erasing` once deleted while what it gave the brain
   * is still being erased, which finishes by itself; null without one.
   */
  kickoff: "in" | "erasing" | null;
  /**
   * The company's teams in the Brain (GRA-1748): `in` while it holds them,
   * which the admin can erase (`eraseTeamsFromBrain`); `erasing` once
   * erased while that is still under way, which finishes by itself; null
   * while it holds none.
   */
  teamsInBrain: "in" | "erasing" | null;
  /**
   * The sponsor's first name, when the kickoff named them; null before it
   * is in, or when it did not. The one word of the kickoff the admin sees.
   */
  sponsor: string | null;
  /**
   * What the kickoff told about the company that the onboarding speaks
   * of: its suites and places, and Stephen's words about its work. Empty
   * before the kickoff is in, or where it said nothing of it.
   */
  context: OnboardingContext;
  /**
   * How many who take part wait for the admin to confirm the organization
   * before their link can go out: new on a list saved while a plan was set.
   */
  waiting: number;
  /**
   * Whether the deployment can send mail where it runs: false where
   * nothing is bound to send it, as on hosting where mail isn't available
   * yet. Links then go out by hand alone.
   */
  mailSends: boolean;
  /**
   * The domain Grasp's mail comes from (`MAIL_FROM`'s address), for the
   * admin to let through their mail filter; null while no sender is set.
   */
  mailDomain: string | null;
  /** What holds Grasp's mail back now; null while nothing does. */
  mailHeld: MailHeld | null;
}

/**
 * What holds Grasp's mail to a company back: its day's limit, the rest
 * going out the next day (`limit`: how many a day, when known), or mail
 * Grasp's staff stopped (`stopped`): the links then go by hand alone.
 */
export type MailHeld =
  | { kind: "limit"; limit: number | null }
  | { kind: "stopped" };

/**
 * How the admin settles a piece of work its people told two ways, when
 * nobody could say why: both ways kept, or which way holds, the way most
 * told it (`first`) or the other.
 */
export const settleChoices = ["both", "first", "other"] as const;
export type SettleChoice = (typeof settleChoices)[number];

export const settleSchema = z.strictObject({
  work: z.string().min(1).max(64),
  holds: z.enum(settleChoices),
});

/**
 * A step of a piece of work that its people told two ways, and nobody
 * could say why: what only the admin can settle. Never who told which way.
 */
export interface Difference {
  /** The piece of work's id. */
  work: string;
  /** The piece of work, in the company's own words. */
  name: string;
  /** The team that does it. */
  team: string;
  /** The step as most told it. */
  way: string;
  /** The other way some told it. */
  other: string;
  /** How the admin settled it; null while it is open. */
  holds: SettleChoice | null;
}

/** What needs the admin once the interviews are done, and what Stephen thanks them with. */
export interface OnboardingReview {
  /** The differences nobody could explain, in the teams that take part. */
  differences: Difference[];
  /** How many pieces of work are drawn from what their people agreed to. */
  mapped: number;
}

/**
 * Someone's own link, as the company's admin takes it to send themselves:
 * from their own email or chat, or on paper to whoever has no address.
 * Grasp emails each link on its day as well; the admin's list is for
 * whoever they would rather reach themselves.
 */
export interface LinkToSend {
  person: string;
  name: string;
  /** Their team's name. */
  team: string;
  /** Empty when they have none. */
  email: string;
  /** The link's path (`interviewPagePath`, with its secret where it alone opens the interview); null while it isn't out. */
  path: string | null;
  /**
   * Out, and still the admin's to send: no mail of Grasp's carried it (it
   * went out where Grasp sent no email) and the admin never marked it
   * sent. Grasp never emails such a link by itself once it can: the admin
   * sends it (`correctAddress`) or marks it sent.
   */
  fresh: boolean;
  /**
   * Grasp's email with their link failed for good, and hasn't gone since:
   * their address wants putting right, or the admin hands them the link.
   * Nothing more: not which mail, why or when. A reminder goes only to
   * whoever hasn't finished, so one failing is never told here.
   */
  mailFailed: boolean;
}

/**
 * Someone's latest mail from Grasp (their link, or the reminder), when it
 * failed for good, as Grasp's staff see it: which, why as the mail
 * service said it, and when. Never its words or its address, and never to
 * the company's admin (`LinkToSend.mailFailed`). Staff send it again
 * (`sendMailAgain`) once what stopped it is put right.
 */
export interface FailedMail {
  kind: "link" | "reminder";
  /** The mail service's code, or core's own (`mail.unfilled`); null when it gave none. */
  reason: string | null;
  /** When it failed (ISO 8601). */
  at: string;
}

/** How many weeks the programme with Grasp runs. */
export const programmeWeeks = 8;

/** When the next weekly report is ready, and what it is about. */
export interface NextReport {
  /** Days from today until a report is ready; 0 on the day it is. */
  inDays: number;
  /** The week it is on: the one that just closed when it is ready, otherwise the one that runs. */
  week: number;
  /** How many of that week's seven days have passed, 0 to 7; 7 on the day it is ready. */
  through: number;
}

/** The days a weekly report is about, as run activity reads them. */
export interface ReportWindow {
  /** Its last day, `YYYY-MM-DD`. */
  to: string;
  /** How many days, up to and with `to`. */
  days: number;
}

/**
 * The programme with Grasp, as the inbox shows it to everyone signed
 * in: when it began, where the onboarding stands, and where today falls
 * in its weeks and its weekly reports, and the suites the company works
 * in, nothing more. It begins on the Monday (UTC) of the week the
 * interviews start, and runs in weeks from there; a week's report is
 * ready on the first day of the week after it. Core counts the days
 * (onboarding/cadence.ts), so every page says the same week.
 */
export interface Programme {
  /** Its first day, a Monday: `YYYY-MM-DD`. */
  start: string;
  weeks: typeof programmeWeeks;
  /**
   * Where the onboarding stands (`onboarding-summary.ts`): being prepared,
   * the interviews running, waiting for Grasp's go, or open; null when
   * none has begun.
   */
  stage: Exclude<(typeof onboardingStages)[number], "none"> | null;
  /** Today, as the programme counts days (UTC): `YYYY-MM-DD`. */
  today: string;
  /** The week today is in, from 1: week 1 before it begins, and on past its last. */
  week: number;
  /** Whether `week` is one of the programme's own, so the line counts it "of 8". */
  inProgramme: boolean;
  /** The next weekly report. */
  nextReport: NextReport;
  /** What the next weekly report is about: its week's days up to today. */
  reportWindow: ReportWindow;
  /**
   * The suites the kickoff says the company works in, so every member is
   * told why a connection is recommended; empty when it named none. The
   * one thing of the kickoff's context (`OnboardingContext`) a member
   * reads: its places and words are the admin's.
   */
  suites: OnboardingContext["suites"];
}

/**
 * The onboarding, for the client's admin (Grasp staff included); its
 * programme for everyone signed in.
 */
export interface OnboardingApi
  extends
    OnboardingDocumentsApi,
    OnboardingDirectoryApi,
    OnboardingChoicesApi,
    OnboardingPlacesApi,
    OnboardingHrApi {
  /** The programme, for the weekly report; null without a plan. Any role. */
  programme: () => Promise<Programme | null>;
  /**
   * Whether the company has its onboarding behind it (`onboardingBehind`,
   * onboarding-flow.ts): until it has, the platform waits. Any role, as
   * everyone signed in is held by it. Only that, never how far it is.
   */
  behind: () => Promise<boolean>;
  view: () => Promise<OnboardingView>;
  /**
   * Replaces who works where. While a plan is set, whoever is new on it
   * gets no link until the admin confirms the organization.
   */
  saveRoster: (roster: RosterInput) => Promise<OnboardingView>;
  /** Replaces who works where, as the admin confirmed it: nobody waits for that any more. */
  confirmRoster: (roster: RosterInput) => Promise<OnboardingView>;
  /** Sets when the interviews run; links go out by it. */
  savePlan: (plan: PlanInput) => Promise<OnboardingView>;
  /** What only the admin can settle, and how much of the work is mapped. */
  review: () => Promise<OnboardingReview>;
  /** Settles a piece of work told two ways: both kept, or which holds. */
  settle: (work: string, holds: SettleChoice) => Promise<OnboardingReview>;
  /** How much onboarding the company goes through, as Grasp's staff set it: the screens the admin gets come from it. */
  flow: () => Promise<OnboardingFlow>;
  /** Where the admin is in their onboarding: the screens they finished. */
  place: () => Promise<SetupPlace>;
  /** Notes screens the admin finished; never takes one away. */
  finishSteps: (steps: SetupStepId[]) => Promise<SetupPlace>;
  /** Everyone who takes part, with their link once it is out. */
  links: () => Promise<LinkToSend[]>;
  /** The admin took these people's links to send: they are new no more. */
  linksTaken: (people: string[]) => Promise<void>;
  /**
   * Sends a team's links now, without waiting for its lead's interview and map (it never comes,
   * or its map failed): how many went out.
   */
  openTeamLinks: (team: string) => Promise<number>;
  /**
   * How the interviews are going, for the page the admin watches them on:
   * numbers per team and per day, what needs them, and how much Grasp
   * knows against its go. Null before who works where and the plan are in.
   */
  campaign: () => Promise<Campaign | null>;
  /**
   * Sends Grasp's reminder to everyone in `team` who was asked and hasn't
   * finished: the admin's own doing, beside the one reminder Grasp sends
   * by itself, and at most once a day for a team.
   */
  nudge: (team: string) => Promise<Nudged>;
  /**
   * Puts `person`'s address on the staff list, theirs alone, and emails
   * their link to it where Grasp sends email: for a link mail that failed,
   * someone without an address, or a link out that no mail carried yet
   * (`LinkToSend.fresh`). Refused for anyone else (`onboarding.no_failed_mail`).
   */
  correctAddress: (person: string, email: string) => Promise<void>;
  /**
   * Deletes the kickoff for good, and everything drawn from it: what the
   * admin's onboarding, Stephen and the brain knew of it. Asked again, it
   * finishes what a failed delete left.
   */
  deleteKickoff: () => Promise<void>;
  /**
   * The admin erases the company's teams from the Brain (GRA-1748): every
   * version of what it was given of them, for everyone. The roster stays
   * as it is, and the next confirmed save gives the Brain the teams afresh.
   * Asked again, it finishes what a failed erase left.
   */
  eraseTeamsFromBrain: () => Promise<void>;
}

/** Why the onboarding refused something. */
export const onboardingErrors = defineErrorFamily({
  "onboarding.invalid": "That isn't something the onboarding takes.",
  "onboarding.no_roster": "Add your teams and people first.",
  "onboarding.kickoff_unfinished":
    "The kickoff is deleted. What was drawn from it is still being erased, and that finishes by itself.",
  "onboarding.teams_unfinished":
    "The teams are being erased from the Brain. That isn't finished yet, and it finishes by itself.",
  "onboarding.past": "Choose today or a later start date.",
  "onboarding.no_link": "This person hasn't been sent an interview link yet.",
  "onboarding.not_found": "This person is no longer on the list.",
  "onboarding.no_team": "This team is no longer on the list.",
  "onboarding.no_work": "This task is no longer part of their team's work.",
  "onboarding.not_now":
    "Interviews aren't running now: they aren't planned yet, they're paused, the agreements aren't in yet, or the interview period has ended.",
  "onboarding.no_failed_mail": "No email to this person failed.",
  "onboarding.nudged_today":
    "This team got your reminder today already. You can remind it again tomorrow.",
  "onboarding.nobody_to_nudge":
    "Nobody in this team is waiting for a reminder: nobody was asked yet, or everyone has finished.",
  "onboarding.no_mail":
    "Grasp sends no email here, so it can't send this reminder.",
  "onboarding.no_address":
    "This person has no email address now. An admin of the company needs to add one first.",
  "onboarding.reminder_not_owed":
    "This person's reminder failed, but they need none now: they finished, withdrew or deleted their interview.",
  "onboarding.no_difference": "Nothing about this task needs settling.",
  "onboarding.nothing_to_draw":
    "Nobody who does that work has agreed to anything yet.",
  "onboarding.agreements_kept":
    "The team is told: what was agreed stays as it was agreed.",
  "onboarding.interviews_kept":
    "The team is told: the interviews stay part of the onboarding.",
});
