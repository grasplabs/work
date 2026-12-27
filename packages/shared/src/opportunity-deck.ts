import { z } from "zod";

import { workflowDrawingLimits as drawn } from "./brain-records.ts";
import { identifierMaxLength } from "./identifier.ts";
import { interviewLocaleSchema } from "./onboarding.ts";
import { mapSlideKinds } from "./opportunity-map.ts";

// The opportunity deck (the audit's visual presentation): the opportunity
// map (opportunity-map.ts) together with every piece of work drawn the
// way its people do it today, what Grasp could take over, and the shorter
// flow once an agent does. Core puts it together in the company's own
// Grasp (apps/core/src/onboarding/opportunity-deck.ts) and keeps the last
// one; Grasp's staff ask for it from the admin, which draws it as one
// HTML file to present, or print to PDF. Nothing is ever sent to the
// company by it.
//
// What can go wrong, and what stops it:
//
// - Someone but the admin asking: only a request signed with this
//   company's own key for this purpose is taken (core's
//   http/console-signed.ts), as for the kickoff (core's staff/kickoff.ts).
// - Grasp acting where the company keeps its staff out: core checks the
//   company's Grasp staff access as the deck is asked for, again as the
//   alarm begins to put it together, and on every read of it.
// - Anyone's interview leaving the company: the deck holds pieces of work
//   as their team does them and the figures worked out from them, never
//   who said what, and no one on the staff list or team under five people
//   by name: every line is held to the map's name check, and a quote
//   from the kickoff that names someone is left out.

/** Where the admin asks a company's core for its opportunity deck. Behind the router-secret check. */
export const adminDeckPath = "/platform/admin/opportunity-deck";

/** The purpose the request's signing key is derived for (`hkdfHmacKey`). */
export const adminDeckPurpose = "grasp-os admin opportunity deck key";

/** How far from core's clock a request may have been sent. */
export const adminDeckMaxSkewMs = 5 * 60 * 1000;

/** The most bytes the admin's request may have. */
export const adminDeckMaxBytes = 4 * 1024;

/** What a step becomes once Grasp takes over: it runs by itself, a person approves what it prepared, or it stays with a person. */
export const deckFutures = ["auto", "assist", "person"] as const;
export type DeckFuture = (typeof deckFutures)[number];

const text = (max: number) => z.string().trim().min(1).max(max);

// Every list and line copied from a drawing takes as much as the drawing
// holds (`workflowDrawingLimits`): a drawing the Brain keeps is never one
// the deck can't.

const deckStepSchema = z.strictObject({
  /** The step as drawn. */
  text: text(drawn.stepText),
  /** At most 26 characters, verb first: what the drawing shows under its stop. */
  short: text(40),
  tool: z.string().max(drawn.fewWords).nullable(),
  future: z.enum(deckFutures),
  /** A normal one, in minutes, as people said; null when nobody did. */
  minutes: z.number().nullable(),
});

const deckProcessSchema = z.strictObject({
  title: text(160),
  /** Its team's name; null when the team is under five people. */
  team: z.string().max(160).nullable(),
  /** Hours a week, null when nobody gave enough to size it. */
  hours: z.number().nullable(),
  /** The quietest to the busiest of people's own counts, sized the same way. */
  range: z.tuple([z.number(), z.number()]).nullable(),
  /** "team" when a lead counted for the whole team, "people" when it rests on people's own counts. */
  basis: z.enum(["team", "people"]).nullable(),
  /** How many people's own counts it rests on; null for a lead's count. */
  basedOn: z.int().nullable(),
  /** Staff cost a year at the map's hourly rate; null when not sized. */
  euros: z.number().nullable(),
  /** Why it isn't sized: people gave how long but not how often. */
  timesOnly: z.boolean(),
  /** One figure came to more than a working week, so it was left out. */
  dropped: z.boolean(),
  /** What starts it, short. */
  trigger: z.string().max(80).nullable(),
  steps: z.array(deckStepSchema).min(1).max(drawn.steps),
  exceptions: z
    .array(
      z.strictObject({
        short: text(60),
        when: text(drawn.shortText),
        outOfTen: z.number().nullable(),
        /** The step (from 0) it follows. */
        after: z.int(),
      })
    )
    .max(drawn.differently),
  waits: z
    .array(z.strictObject({ short: text(80), text: text(drawn.shortText) }))
    .max(drawn.waits),
  /** A private list or notebook people keep for it, short. */
  own: z.string().max(80).nullable(),
  /** Named phases over its steps, from 1, in order, covering every step once. */
  phases: z
    .array(z.strictObject({ name: text(30), from: z.int(), to: z.int() }))
    .max(5),
  /**
   * The New flow's label for each run of steps an agent takes over, by
   * the run's first and last step (from 0) as "i-j".
   */
  agentLabels: z.record(z.string().max(16), text(40)),
});
export type DeckProcess = z.infer<typeof deckProcessSchema>;

/** One of the four cards on how the audit went. */
const deckCardSchema = z.strictObject({
  label: text(40),
  title: text(160),
  stat: z.tuple([text(24), text(80)]),
  points: z.array(text(400)).max(5),
});

/** One of the map's themes, with the hours a week and staff cost a year of its opportunities. */
const deckThemeSchema = z.strictObject({
  title: text(120),
  claim: text(300),
  hours: z.number(),
  euros: z.number(),
});

/** One of the map's slides, whole: its title, every point and every quote, as the map's checks passed them. */
const deckReportSlideSchema = z.strictObject({
  kind: z.enum(mapSlideKinds),
  title: text(160),
  points: z.array(text(400)).max(8),
  quotes: z.array(text(400)).max(3),
});

/** The opportunity deck, as core keeps it and the admin draws it. */
export const opportunityDeckSchema = z.strictObject({
  company: text(160),
  /** The company's language, which the deck's words are in: the page's `lang` and how it writes numbers. */
  locale: interviewLocaleSchema,
  /** As the cover says it, in the company's language. */
  date: text(40),
  talked: z.int(),
  asked: z.int(),
  /**
   * The hours a week and the staff cost a year of every process sized, as
   * the map says them: from the hours as they are, never added up from
   * the rounded ones.
   */
  total: z.strictObject({ hours: z.number(), euros: z.number() }),
  /**
   * How many pieces of work were drawn in all: the deck draws the largest
   * of them (`processes`), and says so when there are more.
   */
  drawnOf: z.int().min(1),
  /** The map's one answer, with its number. */
  headline: text(200),
  /** The map's themes, each drawn as a card on the answer's slides. */
  themes: z.array(deckThemeSchema).max(6),
  /** Every slide the map wrote, each drawn whole after the processes. */
  report: z.array(deckReportSlideSchema).max(12),
  summary: z.array(deckCardSchema).max(4),
  /** At least one: a deck with no work drawn is held back (core's `nothing_drawn`), never kept. */
  processes: z.array(deckProcessSchema).min(1).max(40),
  roadmap: z.array(text(600)).max(6),
  footnote: text(200),
  /** When it was put together (ISO 8601). */
  at: z.string(),
});
export type OpportunityDeck = z.infer<typeof opportunityDeckSchema>;

/**
 * What the admin asks: where the deck stands (`status`, none of it), the
 * deck core keeps (`read`, on the audit record), or a new one made
 * (`make`, none of it either).
 */
export const adminDeckAskSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("status") }),
  z.strictObject({ kind: z.literal("read") }),
  z.strictObject({ kind: z.literal("make") }),
]);
export type AdminDeckAsk = z.infer<typeof adminDeckAskSchema>;

/** The admin's request, as signed. */
export const adminDeckRequestSchema = z.strictObject({
  sentAt: z.iso.datetime(),
  staff: z.strictObject({
    email: z.email().max(identifierMaxLength).toLowerCase(),
  }),
  ask: adminDeckAskSchema,
});
export type AdminDeckRequest = z.input<typeof adminDeckRequestSchema>;

/**
 * Where the company's deck stands: none asked for yet, being made (since
 * when), the last one made (and whether a newer one is being made), or
 * why the last attempt held it back.
 */
export const adminDeckViewSchema = z.strictObject({
  making: z.string().nullable(),
  /** When the deck core keeps was put together, if it keeps one. */
  madeAt: z.string().nullable(),
  /** The deck itself: only for a `read`. */
  deck: opportunityDeckSchema.nullable(),
  /** Why the last attempt gave no deck: too early, or the map's own problems. */
  heldBack: z
    .strictObject({
      at: z.string(),
      reasons: z.array(z.string().max(800)).max(12),
    })
    .nullable(),
});
export type AdminDeckView = z.infer<typeof adminDeckViewSchema>;

/**
 * The tools the deck shows with their own logo, by the name it shows and
 * the company domain the logo is fetched for (logos.hunter.io), with what
 * a step's tool must say to be one. Microsoft's own apps have no domain of
 * their own there: the admin keeps their logos (null). A step that names Maersk and MSC both
 * shows the carriers' pill with both logos.
 */
export const deckBrands = [
  { name: "CargoWise", domain: "cargowise.com", match: /cargowise/iu },
  { name: "Excel", domain: null, match: /excel/iu },
  { name: "Word", domain: null, match: /\bword\b/iu },
  { name: "Outlook", domain: null, match: /outlook|mailbox|inbox/iu },
  { name: "Teams", domain: null, match: /\bteams\b/iu },
  { name: "HubSpot", domain: "hubspot.com", match: /hubspot/iu },
  { name: "Portbase", domain: "portbase.com", match: /portbase/iu },
  { name: "Exact Online", domain: "exact.com", match: /exact/iu },
  { name: "SharePoint", domain: null, match: /sharepoint/iu },
  { name: "Salesforce", domain: "salesforce.com", match: /salesforce/iu },
  { name: "SAP", domain: "sap.com", match: /\bsap\b/iu },
  { name: "Slack", domain: "slack.com", match: /\bslack\b/iu },
  { name: "Gmail", domain: "gmail.com", match: /gmail/iu },
  { name: "Maersk", domain: "maersk.com", match: /maersk/iu },
  { name: "MSC", domain: "msc.com", match: /\bmsc\b/iu },
] as const;
