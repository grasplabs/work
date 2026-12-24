import { z } from "zod";

import { METER_PURPOSES } from "./admin/org-record.ts";
import { identifierMaxLength } from "./identifier.ts";
import {
  interviewFeedbackLimit,
  interviewPhases,
  personStates,
} from "./interview-links.ts";
import { reviewTotalsSchema } from "./interview-review.ts";
import { onboardingFlowSchema } from "./onboarding-flow.ts";
import { staffWorksSchema } from "./onboarding-staff.ts";
import {
  agreementsSchema,
  interviewerSchema,
  interviewKindSchema,
  planSchema,
  rosterPersonSchema,
  rosterTeamSchema,
} from "./onboarding.ts";
import { roleSchema } from "./roles.ts";

// What Grasp's admin works its pages out from for one client (core's
// admin-snapshot.ts): the prototype's staff snapshot (`StaffSnapshot` in
// ./admin/org-record.ts), from what core holds. For Grasp's staff only:
// the admin asks, signed with the key both derive from the client's
// admin call secret for this purpose alone, as it asks for the onboarding
// summary (`onboarding-summary.ts`), and names the staff member Cloudflare
// Access let in, whom core's audit log records as the reader. Unlike the
// summary it names people, so every read is in the company's audit log.
//
// Interviews are here as numbers only: what anyone said, the facts Stephen
// wrote down and the transcripts stay in the company's Grasp. Their
// reviews come only as the company's totals (`reviews`). The work
// drawn from them is
// here as the analyst drew it, for staff steer it from the admin: its
// steps, and what each person told of it as counts and yes or no, never
// the example they shared. Nor is any interview link here:
// a link is a credential. Nor any connection's: what the company connected
// comes without tokens or server URLs,
// and people's own connections, and chats' requests, only as counts by app.
//
// Objects in the answer are read with `z.object`, which drops what it
// doesn't name: core answers with what this schema keeps of what it
// built, so nothing it doesn't name ever leaves core. Every field it
// names is the current release's: an answer without one is refused.
//
// A newer core still reads here, as the admin and the cores deploy on
// their own (production's admin through Deploy platform, its cores'
// releases through Promote release): a field it adds is dropped, and a
// value of its own in a set that grows (a purpose AI use is counted
// under, a provider's id) reads as what it is, never as a known one, and
// is shown as one the admin doesn't know.

/** Where the admin asks core for the snapshot. Behind the router-secret check. */
export const adminSnapshotPath = "/platform/admin";

/** The purpose the request's signing key is derived for (`hkdfHmacKey`). */
export const adminSnapshotPurpose = "grasp-os admin snapshot key";

/** How far from core's clock a request may have been sent. */
export const adminSnapshotMaxSkewMs = 5 * 60 * 1000;

/** The most bytes a request's body may have. */
export const adminSnapshotMaxBytes = 1024;

/**
 * What the admin sends: when, so a request caught on its way can't be
 * sent later, and the staff member asking, as Cloudflare Access verified
 * them, for the audit log.
 */
export const adminSnapshotRequestSchema = z.strictObject({
  sentAt: z.iso.datetime(),
  staff: z.strictObject({
    email: z.email().max(identifierMaxLength).toLowerCase(),
  }),
});
export type AdminSnapshotRequest = z.input<typeof adminSnapshotRequestSchema>;

const isoTime = z.iso.datetime();
const count = z.int().min(0);

/** One person's link, and where they stand: never the link itself. */
export const adminLinkSchema = z.object({
  person: z.string(),
  /** When it went out; null while it waits for its moment, or for the lead. */
  sentAt: isoTime.nullable(),
  openedAt: isoTime.nullable(),
  remindedAt: isoTime.nullable(),
  /** When they deleted their interview, while their link stays theirs. */
  deletedAt: isoTime.nullable(),
  /** As the prototype's admin says it (`personStateOf`). */
  state: z.enum([...personStates, "waiting"]),
  /**
   * Their latest mail, when it failed for good: what staff can send again
   * once what stopped it is put right. The mail service's reason, never
   * the mail.
   */
  failedMail: z
    .object({
      kind: z.enum(["link", "reminder"]),
      reason: z.string().nullable(),
      at: isoTime,
    })
    .nullable(),
});
export type AdminLink = z.output<typeof adminLinkSchema>;

/** One person's interview, in numbers: nothing they said. */
export const adminInterviewSchema = z.object({
  person: z.string(),
  kind: interviewKindSchema,
  startedAt: isoTime.nullable(),
  /** When they agreed to what was read back; null before they did. */
  completedAt: isoTime.nullable(),
  updatedAt: isoTime,
  agreed: z.boolean(),
  /** The part it is in, or stopped in; null before anything was kept. */
  phase: z.enum(interviewPhases).nullable(),
  /** The part they left it in, while it is started and not agreed to. */
  stoppedAt: z.enum(interviewPhases).nullable(),
  /** From its start to its agreement, or to its last save; null before it started. */
  minutes: count.nullable(),
  /** Facts written down and kept, and those they took out in the read-back. */
  facts: count,
  out: count,
  /** Facts read back and agreed to. */
  confirmed: count,
  /**
   * Of the facts kept in, those the person chose to share with their team
   * as how they work (GRA-1987); the rest are only counted anonymously.
   */
  shared: count,
  /** From 1 to 5, when they gave one: it is theirs to give or not. */
  rating: z.int().min(1).max(5).nullable(),
  /**
   * What they wrote with their rating, about talking to Stephen: words for Grasp, to measure and
   * improve the interview by, never what they said about their work.
   */
  feedback: z.string().max(interviewFeedbackLimit).nullable(),
  typed: z.boolean(),
  interviewer: interviewerSchema.nullable(),
});
export type AdminInterview = z.output<typeof adminInterviewSchema>;

/** What the calls to one model took on one day, for one purpose. */
const meteredSchema = z.object({
  calls: count,
  tokensIn: count,
  /** Tokens read from what the model kept of an earlier call. */
  kept: count,
  tokensOut: count,
  /** Seconds of Stephen's voice. */
  seconds: z.number().min(0),
});

/** Whether `purpose` is one this admin counts AI use under. */
const isMeterPurpose = (
  purpose: string
): purpose is (typeof METER_PURPOSES)[number] =>
  METER_PURPOSES.some((known) => known === purpose);

/**
 * One day's AI use, by purpose then model: the prototype's `MeterDay`.
 * Use under a purpose this admin doesn't know, from a newer core, is
 * read as strictly, then kept out of `use` and named in `leftOut`, so
 * whatever adds up `use` says it leaves that out, never that it's all.
 */
export const adminUsageDaySchema = z
  .object({
    day: z.iso.date(),
    use: z.record(
      z.string().min(1).max(64),
      z.record(z.string(), meteredSchema)
    ),
  })
  .transform(({ day, use }) => {
    const known: Partial<
      Record<
        (typeof METER_PURPOSES)[number],
        Record<string, z.output<typeof meteredSchema>>
      >
    > = {};
    const leftOut: string[] = [];
    for (const [purpose, models] of Object.entries(use)) {
      if (isMeterPurpose(purpose)) {
        known[purpose] = models;
      } else {
        leftOut.push(purpose);
      }
    }
    return { day, use: known, ...(leftOut.length === 0 ? {} : { leftOut }) };
  });

// The roster, plan and agreements as the answer has them: their fields as
// onboarding.ts has them, but in objects that drop a key they don't know
// where onboarding.ts's `z.strictObject` refuses it, and without the
// roster's limits and checks, which core enforced when it kept them.
const rosterReadSchema = z.object({
  teams: z.array(z.object(rosterTeamSchema.shape)),
  people: z.array(z.object(rosterPersonSchema.shape)),
});
const planReadSchema = z.object(planSchema.shape);
const agreementsReadSchema = z.object(agreementsSchema.shape);

/** Stephen's setup as the answer has it: core checked its lines when it kept them. */
const setupReadSchema = z.object({
  languages: z.array(z.string()),
  limits: z.array(z.string()),
  terms: z.array(z.string()),
});

/**
 * Who carries out a connection's actions: a native connector, or a
 * connector made from a URL or built in (connect.ts `catalogSourceSchema`).
 */
const sourceSchema = z.enum(["native", "connector"]);

/**
 * How a connection stands: it `works`, or it needs someone at the company
 * to sign in `again`.
 */
export const adminConnectionStates = ["works", "again"] as const;

/**
 * One shared connection the company made: a service account, or an app an
 * admin consented to. What it is and how it stands, never its tokens or
 * its server's URL.
 */
export const adminConnectionSchema = z.object({
  source: sourceSchema,
  /** A native provider (`microsoft`), or a connector's ID. */
  provider: z.string(),
  state: z.enum(adminConnectionStates),
  /** An admin took it out of what the company's people may connect. */
  hidden: z.boolean(),
  /** Who connected it, by name, while they are a member. */
  connectedBy: z.string().nullable(),
  connectedAt: isoTime,
  /** The account at the provider, such as a service mailbox's address. */
  account: z.string().nullable(),
});
export type AdminConnection = z.output<typeof adminConnectionSchema>;

/** People's own connections to one app: how many, and how many stopped. */
export const adminPersonalConnectionsSchema = z.object({
  source: sourceSchema,
  provider: z.string(),
  people: count,
  again: count,
});

/**
 * Why a workflow can't run as it is: one of its current version's
 * connector bindings has no connection an admin approved (`unbound`), or
 * the approved one isn't connected any more (`missing`), stopped
 * (`stopped`: someone must sign in again), or is of an app an admin hid
 * (`hidden`).
 */
export const adminNeedStates = [
  "unbound",
  "missing",
  "stopped",
  "hidden",
] as const;

/** One connector binding of a workflow that no working connection serves. */
export const adminNeededSchema = z.object({
  workflow: z.object({ id: z.string(), name: z.string() }),
  /** The binding's alias in the workflow. */
  alias: z.string(),
  /** The app it was approved with; null while none was. */
  app: z.object({ source: sourceSchema, provider: z.string() }).nullable(),
  state: z.enum(adminNeedStates),
});
export type AdminNeeded = z.output<typeof adminNeededSchema>;

/**
 * Connections chats' agents asked for that wait on a decision, by app: on
 * the person in the chat for their own personal one, on an admin for a
 * shared one. Never what the agent said, whose chat, or who.
 */
export const adminConnectionRequestsSchema = z.object({
  source: sourceSchema,
  provider: z.string(),
  decidedBy: z.enum(["person", "admin"]),
  waiting: count,
  /** When the oldest of them was asked. */
  since: isoTime,
});

/** What the company connected, and what its workflows and chats still need. */
export const adminIntegrationsSchema = z.object({
  connected: z.array(adminConnectionSchema),
  personal: z.array(adminPersonalConnectionsSchema),
  needed: z.array(adminNeededSchema),
  requests: z.array(adminConnectionRequestsSchema),
});
export type AdminIntegrations = z.output<typeof adminIntegrationsSchema>;

/**
 * An app the company asked Grasp to add, as Grasp's catalog doesn't
 * have it (core's app-requests): the name it was asked by, and when. Never
 * why, its link, or who asked: what someone typed, and a person.
 */
export const adminAppAskedSchema = z.object({
  id: z.string(),
  name: z.string(),
  askedAt: isoTime,
});
export type AdminAppAsked = z.output<typeof adminAppAskedSchema>;

/**
 * A server the company added by its address and suggested to Grasp's
 * catalog (connect's connector-suggestions.ts, GRA-2641): its name and
 * stored address, and when. Only on the public internet, and only while
 * suggested. Never who suggested it, its credentials or its use. The name
 * and address are what an admin typed: shown as text, never as a link
 * followed for them.
 */
export const adminSuggestedServerSchema = z.object({
  name: z.string(),
  address: z.string(),
  suggestedAt: isoTime,
});
export type AdminSuggestedServer = z.output<typeof adminSuggestedServerSchema>;

/** What core doesn't hold yet: null. */
const notYetHeld = z.null();

/** Everything Grasp's admin reads of one client. */
/**
 * How Stephen fared in the chat apps over a window (core's
 * src/channels/signals.ts), every platform together: counts and answer
 * times only, never who wrote or what, for Grasp's admin to show on the
 * client's Setup (apps/admin/src/clients/stephen-signals.ts).
 */
export const adminStephenSignalsSchema = z.object({
  /** How long it covers, ending at the snapshot's `now`, in hours. */
  hours: z.int().positive(),
  /** Requests the door refused as not from the platform (401). */
  refused: z.int().nonnegative(),
  /** Turns answered. */
  answered: z.int().nonnegative(),
  /** Turns that ended in Stephen's line for a failure. */
  failed: z.int().nonnegative(),
  /** Turns refused as the model or the agent was busy. */
  busy: z.int().nonnegative(),
  /** Answers or lines the platform didn't take. */
  sendFailed: z.int().nonnegative(),
  /** Of those, the ones the platform refused with 403: the app uninstalled. */
  uninstalled: z.int().nonnegative(),
  /**
   * Answer times, from the person's message to the answer posted, in
   * milliseconds: the bucket's upper bound the median and the 90th
   * percentile fall in; null without an answer to time.
   */
  p50Ms: z.int().nonnegative().nullable(),
  p90Ms: z.int().nonnegative().nullable(),
});
export type AdminStephenSignals = z.output<typeof adminStephenSignalsSchema>;

/** What became of the drafts Souls wrote (`Became` in teammates.ts), however many Souls there are. */
const soulDraftsSchema = z.object({
  asWritten: z.int().nonnegative(),
  changed: z.int().nonnegative(),
  unused: z.int().nonnegative(),
  noAnswer: z.int().nonnegative(),
  unknown: z.int().nonnegative(),
});

/**
 * How the company's Souls fare, all of them together (core's
 * src/teammate-signals.ts): counts only, never which Soul, whose it is or
 * what a draft was about, for Grasp's admin to show on the client's Setup
 * (apps/admin/src/clients/soul-signals.ts).
 */
export const adminSoulSignalsSchema = z.object({
  /** How long `lately` and `unwritten` cover, ending at the snapshot's `now`, in days. */
  days: z.int().positive(),
  /** How long `before` covers, ending where `lately` starts, in days. */
  daysBefore: z.int().positive(),
  lately: soulDraftsSchema,
  before: soulDraftsSchema,
  /** Drafts that were written lately and wait for somebody to use them. */
  waiting: z.int().nonnegative(),
  /** Drafts that were never written, whether somebody gave up on them since or not. */
  unwritten: z.int().nonnegative(),
});
export type AdminSoulSignals = z.output<typeof adminSoulSignalsSchema>;

/**
 * One model staff can choose for the company's Grasp's AI, as its core's
 * catalog offers it (core's `graspAiModelsOf`): the admin offers what the
 * core it talks to can run, whichever release each is on.
 */
export const adminGraspAiModelSchema = z.object({
  /** `<provider>/<model>`, as the command names it. */
  model: z.string(),
  /** Its name for people, as the catalog has it. */
  name: z.string(),
  /**
   * Its provider, by id: one this admin doesn't know, which a newer core
   * offers, reads as its id (apps/admin's grasp-ai.tsx `providerName`).
   */
  provider: z.string().min(1).max(64),
  /** List prices, in US dollars per million tokens read and written. */
  inputUsd: z.number().min(0),
  outputUsd: z.number().min(0),
  /** Whether Grasp has a key here for its provider: without one it can't be chosen. */
  keyed: z.boolean(),
  /** Where its calls run, in plain words. */
  whereItRuns: z.string(),
});
export type AdminGraspAiModel = z.output<typeof adminGraspAiModelSchema>;

/** Grasp's AI for the company, as staff set it and as it runs now. */
export const adminGraspAiSchema = z.object({
  /** Only cores that accept staff changes to AI access report it. */
  access: z
    .object({ organization: z.boolean(), personal: z.boolean() })
    .optional(),
  /**
   * Whose key the company's AI runs on, as its admins chose: `grasp` while
   * it runs on Grasp's AI. Only `grasp` means anything here, so one this
   * admin doesn't know, from a newer core, reads as another's key.
   */
  source: z.string().min(1).max(64),
  /** The model staff chose; null while nobody did. */
  chosen: z.string().nullable(),
  /**
   * The model its calls on Grasp's AI go to now: the one chosen while
   * this deployment can run it, else the default rule's; null where Grasp
   * has no key here for any.
   */
  model: z.string().nullable(),
  /** The default rule's model here; null where Grasp has no key here for any. */
  defaultModel: z.string().nullable(),
  /** Its monthly limit in whole US dollars, and whether staff set it (else the default). */
  limitUsd: z.int().min(0),
  limitChosen: z.boolean(),
  /** What its use of Grasp's AI came to this month, in US dollars at list prices. */
  spentUsd: z.number().min(0),
  /**
   * What a chat's request, which names no cap on its answer, reserves on
   * `model` before it runs. It must fit in what the limit leaves after
   * spend and other reservations. Not spend. Absent where no model runs,
   * and from cores that don't reserve.
   */
  chatHoldUsd: z.number().nonnegative().optional(),
  meter: z
    .object({
      heldUsd: z.number().nonnegative(),
      reported: z.int().nonnegative(),
      hits: z.int().nonnegative(),
      inputTokens: z.int().nonnegative(),
      cacheReadTokens: z.int().nonnegative(),
      cacheWriteTokens: z.int().nonnegative(),
      review: z.int().nonnegative(),
    })
    .optional(),
  /** Every model staff can choose, by provider, each provider's by name. */
  models: z.array(adminGraspAiModelSchema),
});
export type AdminGraspAi = z.output<typeof adminGraspAiSchema>;

/**
 * A background job that fails run after run, or doesn't run on time: the
 * name the code gives it, and how often it failed in a row.
 */
export const adminFailingJobSchema = z.object({
  name: z.string().min(1).max(64),
  failures: z.int().min(0),
});
export type AdminFailingJob = z.infer<typeof adminFailingJobSchema>;

export const adminSnapshotSchema = z.object({
  /** Core's clock when it answered: what the admin counts days to. */
  now: isoTime,
  company: z.object({
    name: z.string(),
    timeZone: z.string(),
    /** Email domains its people sign in with. */
    signInDomains: z.array(z.string()),
    /** Where they sign in. */
    signIn: z.array(z.enum(["microsoft", "google"])),
    /** Who the deployment makes its admins when they first sign in. */
    admins: z.array(z.string()),
  }),
  /**
   * Who Grasp deals with there (sponsor, admin, billing, privacy): null
   * until core holds them, from Attio, with the issue that brings it.
   */
  contacts: notYetHeld,
  roster: rosterReadSchema.nullable(),
  plan: planReadSchema.nullable(),
  /** As staff last said; null before they said anything. */
  agreements: agreementsReadSchema.nullable(),
  /** All the agreements are in. */
  agreed: z.boolean(),
  paused: z.boolean(),
  /** The team is told: a link went out. */
  told: z.boolean(),
  /** Teams whose lead's map of the work is drawn. */
  mapped: z.array(z.string()),
  /** Everyone on the roster, with their link's standing. */
  links: z.array(adminLinkSchema),
  interviews: z.array(adminInterviewSchema),
  /**
   * Every piece of work as the team maps hold it, with its drawing from
   * the interviews (what each person told of it, as the analyst drew it),
   * the organization's rules for when one is known, and the pieces Grasp
   * counts as known by hand.
   */
  works: staffWorksSchema,
  /**
   * How Stephen is set up for this deployment, as staff steer it: what
   * holds, whether staff changed it, and what the kickoff suggests. Never
   * the kickoff's own words it rests on.
   */
  setup: z.object({
    setup: setupReadSchema,
    changed: z.boolean(),
    suggested: setupReadSchema,
  }),
  /**
   * How much onboarding the company goes through, and whether staff set
   * it. A null flow is one kept that can't be read: its interviews stay
   * closed until staff set it again.
   */
  flow: z.object({
    flow: onboardingFlowSchema.nullable(),
    changed: z.boolean(),
  }),
  /**
   * Where the company's admin is in their own onboarding: the screens
   * they finished, by name.
   */
  place: z.object({ done: z.array(z.string().max(64)).max(32) }),
  kickoff: z
    .object({
      at: isoTime,
      /** How much of what Stephen needs from it is in, 0 to 1. */
      known: z.number().min(0).max(1),
    })
    .nullable(),
  gate: z.object({
    open: z.boolean(),
    closedSince: isoTime.nullable(),
    threshold: z.int().min(0).max(100),
    /** How much Grasp knows, in percent. */
    known: z.int().min(0).max(100),
    ready: z.boolean(),
    over: z.boolean(),
    openedAt: isoTime.nullable(),
  }),
  /**
   * The contract and its papers: null until core holds them, with the
   * issue that brings them.
   */
  contract: notYetHeld,
  /** The organization's members, by name. */
  members: z.array(
    z.object({
      userId: z.string(),
      name: z.string(),
      email: z.string(),
      role: roleSchema,
      joinedAt: isoTime,
    })
  ),
  /**
   * What the company connected, and what its workflows still need: null
   * when connect didn't answer.
   */
  integrations: adminIntegrationsSchema.nullable(),
  /**
   * The apps the company asked Grasp to add, oldest first: what Grasp's
   * admin lists as apps asked for.
   */
  asked: z.array(adminAppAskedSchema),
  /**
   * The servers the company suggested to Grasp's catalog, oldest first:
   * null when connect didn't answer. A core older than the release that
   * sends it answers without it, read as none: the admin deploys before
   * the cores it reads. Remove the default in the first release after
   * this one is on every production core (GRA-2641).
   */
  suggested: z.array(adminSuggestedServerSchema).nullable().default([]),
  /** The AI the onboarding used, day by day, oldest first. */
  usage: z.array(adminUsageDaySchema),
  /**
   * How Stephen fared in the chat apps over the last day: null when core
   * couldn't read its counts.
   */
  stephen: adminStephenSignalsSchema.nullable(),
  /**
   * How the company's Souls fare: null when core couldn't read their
   * counts. A core older than the release that sends it answers without
   * it, read as null: the admin deploys before the cores it reads. Remove
   * the default in the first release after this one is on every production
   * core.
   */
  souls: adminSoulSignalsSchema.nullable().default(null),
  /**
   * The background jobs that don't do their work, core's and connect's; a
   * clock that didn't answer as `core.clock` or `connect.clock`. A core
   * older than the release that sends them answers without, read as none:
   * the admin deploys before the cores it reads. Remove the default in the
   * first release after this one is on every production core.
   */
  failingJobs: z.array(adminFailingJobSchema).default([]),
  /**
   * What the company's interview reviews come to (GRA-2604): totals only,
   * never one interview's; null while too few are reviewed to show any
   * (`minTeamShown`).
   */
  reviews: reviewTotalsSchema.nullable(),
  /**
   * Grasp's AI for the company, which staff set here: null when its core
   * couldn't read which keys Grasp has there now.
   */
  graspAi: adminGraspAiSchema.nullable(),
});
export type AdminSnapshot = z.output<typeof adminSnapshotSchema>;
