import { z } from "zod";

import type { Need } from "./admin/onboarding-admin.ts";
import { onboardingStages } from "./onboarding-summary.ts";

// What the admin reads of every client for its sidebar and its Inbox
// (core's admin-summary.ts): how each one stands, in counts and dates
// only. No person, no name of a team, a workflow or an app, nothing
// anyone wrote: the admin holds no client data, and this keeps it so, as
// the onboarding summary does (`onboarding-summary.ts`). Only the admin
// reads it: the request is signed with the key both derive from the
// client's admin call secret for this purpose alone. Unlike the admin snapshot (`admin-snapshot.ts`)
// it names nobody, so no staff member is named in the request and no read
// is in the company's audit log.
//
// A newer core still reads here, as the admin and the cores deploy on
// their own (production's admin through Deploy platform, its cores'
// releases through Promote release): a field it adds is dropped, and a
// need of a kind this admin doesn't know is counted, never named
// (`unnamedNeeds`), so how many things need Grasp stays true.

/** Where the admin asks core for the summary. Behind the router-secret check. */
export const adminSummaryPath = "/platform/summary";

/** The purpose the request's signing key is derived for (`hkdfHmacKey`). */
export const adminSummaryPurpose = "grasp-os admin summary key";

/** How far from core's clock a request may have been sent. */
export const adminSummaryMaxSkewMs = 5 * 60 * 1000;

/** The most bytes a request's body may have. */
export const adminSummaryMaxBytes = 1024;

/** What the admin sends: when, so a request caught on its way can't be sent later. */
export const adminSummaryRequestSchema = z.strictObject({
  sentAt: z.iso.datetime(),
});
export type AdminSummaryRequest = z.infer<typeof adminSummaryRequestSchema>;

/** The days of workflow runs the summary counts, today's included. */
export const adminSummaryRunDays = 30;

/** The weeks of active people the summary counts, this one included. */
export const adminSummaryWeeks = 8;

/**
 * What the summary says for a week in which 1 to 4 people were active:
 * staff get no insight into one person, and in a company of one or two an
 * exact count would show a known person's activity. 0 and 5 or more are
 * exact.
 */
export const fewPeople = "1–4";

/** Fewer active people than this in a week, but some, are said as `fewPeople`. */
export const fewPeopleBelow = 5;

/**
 * The needs core can know: every kind the admin's view of a snapshot
 * gives (`adminViewOf`), which core works out as the admin does. Not
 * `overdue`, which the admin reads from Stripe. A kind added to `Need`
 * fails to compile here until it is named or left out on purpose.
 */
export const coreNeedKinds = {
  paused: "paused",
  go: "go",
  short: "short",
  ending: "ending",
  blocked: "blocked",
  lead: "lead",
  quiet: "quiet",
  transcript: "transcript",
  agreement: "agreement",
  contract: "contract",
  conflict: "conflict",
  ask: "ask",
  budget: "budget",
  signin: "signin",
  jobs: "jobs",
  split: "split",
  few: "few",
  read: "read",
} as const satisfies {
  [Kind in Exclude<Need["kind"], "overdue">]: Kind;
};
export type CoreNeedKind = keyof typeof coreNeedKinds;

const coreNeedKind = z.enum(coreNeedKinds);

/** Whether `kind` is one this admin names. */
const isCoreNeedKind = (kind: string): kind is CoreNeedKind =>
  coreNeedKind.safeParse(kind).success;

const isoTime = z.iso.datetime();
const count = z.int().min(0);

/** One client as the admin's sidebar and Inbox show it: counts and dates only. */
export const adminSummarySchema = z
  .object({
    /** Core's clock when it answered. */
    now: isoTime,
    /** Where its onboarding stands (`OnboardingSummary`, with the gate's figures). */
    onboarding: z.object({
      stage: z.enum(onboardingStages),
      /** The day of the interviews it is on, from 1; null outside them. */
      day: z.int().min(1).nullable(),
      /** How many days the interviews run; null without a plan. */
      days: z.int().min(1).nullable(),
      /** How much Grasp knows, in percent, and what it opens at. */
      known: z.int().min(0).max(100),
      threshold: z.int().min(0).max(100),
      /** The team is told: a link went out. */
      told: z.boolean(),
      paused: z.boolean(),
      /** Enough is known, or the interviews are over: it waits only for Grasp's go. */
      ready: z.boolean(),
      open: z.boolean(),
      openedAt: isoTime.nullable(),
    }),
    /**
     * What needs Grasp there, by kind: how many of each, never what each is
     * about (a team, a lead, a piece of work). Kinds with none are left out.
     */
    needs: z.array(
      z.object({ kind: z.string().min(1).max(64), count: z.int().min(1) })
    ),
    /**
     * How many things need Grasp there of kinds this admin doesn't name, from
     * a newer core; absent for none. Counted from `needs` as it's read, and
     * read back as kept (apps/admin's src/clients/summary.ts).
     */
    unnamedNeeds: z.int().min(1).optional(),
    /**
     * The company's shared connections by how they stand: working, or
     * waiting for someone to sign in again. Null when connect didn't answer.
     */
    connectors: z.object({ works: count, again: count }).nullable(),
    /**
     * Whether the company lets Grasp's staff in (core's staff-access.ts).
     * Off, its admins turned Grasp staff access off: Grasp's admin then gets
     * only what running the service needs (onboarding, needs, connectors),
     * and its snapshot, kickoff, commands and deck are refused.
     */
    staffAccess: z.enum(["on", "off"]),
    /** How many apps the company asked Grasp to add; null while `staffAccess` is off. */
    asked: count.nullable(),
    /** How the company uses Grasp; null while `staffAccess` is off, as `asked`. */
    activity: z
      .object({
        /** Workflow runs started on each of the last 30 UTC days, oldest first, as they stand now. */
        runs: z.array(
          z.object({ day: z.iso.date(), done: count, failed: count })
        ),
        /** Workflows published and not paused, Apps live, agents on. */
        workflowsLive: count,
        appsLive: count,
        agentsOn: count,
        /**
         * People who did something themselves in each of the last 8 weeks,
         * oldest first, each week from its Monday (UTC): 0, `fewPeople`
         * for 1 to 4, else how many.
         */
        activePeople: z.array(
          z.object({
            week: z.iso.date(),
            people: z.union([count, z.literal(fewPeople)]),
          })
        ),
      })
      .nullable(),
  })
  .transform(({ needs, unnamedNeeds = 0, ...summary }) => {
    const named = needs.flatMap(({ kind, count: many }) =>
      isCoreNeedKind(kind) ? [{ kind, count: many }] : []
    );
    const unnamed =
      unnamedNeeds +
      needs
        .filter(({ kind }) => !isCoreNeedKind(kind))
        .reduce((sum, { count: many }) => sum + many, 0);
    return {
      ...summary,
      needs: named,
      ...(unnamed === 0 ? {} : { unnamedNeeds: unnamed }),
    };
  });
export type AdminSummary = z.output<typeof adminSummarySchema>;
