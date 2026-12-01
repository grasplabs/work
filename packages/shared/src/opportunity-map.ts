import { z } from "zod";

import { interviewLocales } from "./onboarding.ts";
import { opportunityForms } from "./opportunities.ts";

// The opportunity map (the audit's report): what the company's kickoff and
// its interviews add up to, as a document and the deck Grasp presents to
// its leadership. Core writes it in the company's own Grasp
// (apps/core/src/onboarding/opportunity-map.ts) from what the company
// already reads of its interviews, never from anyone's interview, and
// staff alone ask for it. A model writes the words; every number on it is
// worked out in code from the routines' own figures, so the deck never
// says a figure the company's opportunities don't.

/** What an hour of work costs, in euros, for every euro on the map: one figure, footnoted, nobody enters it. */
export const mapHourlyCostEur = 40;

/** The weeks of work in a year, for a year's euros. */
export const mapWeeksPerYear = 46;

/** The euros a year that `hoursPerWeek` cost, to the nearest hundred. */
export const eurosPerYear = (hoursPerWeek: number): number =>
  Math.round((hoursPerWeek * mapHourlyCostEur * mapWeeksPerYear) / 100) * 100;

/** The hours a week as the map says them: one decimal under ten, whole above. */
export const mapHours = (hoursPerWeek: number): number =>
  hoursPerWeek < 10
    ? Math.round(hoursPerWeek * 10) / 10
    : Math.round(hoursPerWeek);

/** The most times the reviewer sends a draft back before the map is given up on. */
export const mapReviewRoundsMax = 3;

/** How much work a change takes, as the analyst judges it from its form, its setup and its approvals. */
export const mapEfforts = ["low", "medium", "high"] as const;
export type MapEffort = (typeof mapEfforts)[number];

/**
 * The deck's slides, in order: the answer first, then what leadership
 * asked for, where the time goes, the map, the largest in depth, where
 * leadership and the people who do the work see it differently, the first
 * ninety days, and how it was made.
 */
export const mapSlideKinds = [
  "summary",
  "asked",
  "time",
  "map",
  "deepDive",
  "gap",
  "roadmap",
  "method",
] as const;
export type MapSlideKind = (typeof mapSlideKinds)[number];

/**
 * What a line on the map rests on, by id: `opportunity:<routine>`,
 * `claim:<source>`, `opinion:<source>`, `kickoff:<field>`, `team:<id>`,
 * or `coverage`. The writer is shown each with its id, and the check
 * refuses one it wasn't shown.
 */
const sourceIdSchema = z.string().min(1).max(240);

const pointSchema = z.strictObject({
  text: z.string().trim().min(1).max(400),
  sources: z.array(sourceIdSchema).max(8),
});

/**
 * Words said, shown as said: from the kickoff (`kickoff`, its transcript
 * holds them word for word) or from an opinion the company holds
 * (`opinion:<source>`, its sentence holds them).
 */
const quoteSchema = z.strictObject({
  text: z.string().trim().min(1).max(400),
  from: sourceIdSchema,
});

export const mapSlideSchema = z.strictObject({
  kind: z.enum(mapSlideKinds),
  /** The slide's point as a sentence: a claim with its number, never a topic. */
  title: z.string().trim().min(1).max(160),
  points: z.array(pointSchema).max(8),
  quotes: z.array(quoteSchema).max(3),
});
export type MapSlide = z.infer<typeof mapSlideSchema>;

/** The analyst's answer: the themes the opportunities fall in, and the effort of each. */
export const mapAnalysisSchema = z.strictObject({
  themes: z
    .array(
      z.strictObject({
        title: z.string().trim().min(1).max(120),
        /** The theme's point as a sentence, tied to what leadership said it wants. */
        claim: z.string().trim().min(1).max(300),
        /** Its opportunities, by their ids (`opportunity:<routine>`). */
        opportunities: z.array(sourceIdSchema).min(1).max(40),
      })
    )
    .min(1)
    .max(6),
  efforts: z
    .array(
      z.strictObject({
        opportunity: sourceIdSchema,
        effort: z.enum(mapEfforts),
      })
    )
    .max(200),
});
export type MapAnalysis = z.infer<typeof mapAnalysisSchema>;

/** The writer's answer: the deck's headline and its slides. */
export const mapDraftSchema = z.strictObject({
  /** The one answer the deck gives, with its number. */
  headline: z.string().trim().min(1).max(200),
  slides: z.array(mapSlideSchema).min(1).max(12),
});
export type MapDraft = z.infer<typeof mapDraftSchema>;

/** The reviewer's answer: whether the draft is good enough to show leadership, and what to change if not. */
export const mapReviewSchema = z.strictObject({
  pass: z.boolean(),
  notes: z.array(z.string().trim().min(1).max(800)).max(12),
});
export type MapReview = z.infer<typeof mapReviewSchema>;

/** One opportunity on the map, its figures worked out in code. */
const mapOpportunitySchema = z.strictObject({
  /** `opportunity:<routine>`. */
  id: z.string(),
  name: z.string(),
  /** Its team's name as the map may say it; null when it counts only in the company's totals. */
  team: z.string().nullable(),
  hoursPerWeek: z.number().nullable(),
  eurosPerYear: z.number().nullable(),
  /** The lowest and highest of people's own counts, sized the same way. */
  hoursRange: z.strictObject({ low: z.number(), high: z.number() }).nullable(),
  /** How many people's own counts the hours rest on; null for a team lead's count of the whole team. */
  countFrom: z.int().nullable(),
  effort: z.enum(mapEfforts),
  form: z.enum(opportunityForms).nullable(),
});
export type MapOpportunity = z.infer<typeof mapOpportunitySchema>;

/** How many took part, as the map states it. */
const mapCoverageSchema = z.strictObject({
  talked: z.int(),
  asked: z.int(),
  /** Teams heard from, of the teams that take part. */
  teamsHeard: z.int(),
  teams: z.int(),
});
export type MapCoverage = z.infer<typeof mapCoverageSchema>;

/** The opportunity map, written. */
const opportunityMapSchema = z.strictObject({
  locale: z.enum(interviewLocales),
  headline: z.string(),
  themes: z.array(
    z.strictObject({
      title: z.string(),
      claim: z.string(),
      opportunities: z.array(mapOpportunitySchema),
      hoursPerWeek: z.number(),
      eurosPerYear: z.number(),
    })
  ),
  slides: z.array(mapSlideSchema),
  coverage: mapCoverageSchema,
  /** The footnote every euro rests on. */
  footnote: z.string(),
  /** When it was written (ISO 8601). */
  at: z.string(),
});
export type OpportunityMap = z.infer<typeof opportunityMapSchema>;

/** What asking for the map gives: the map, or why it was held back. */
export const opportunityMapResultSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("ready"),
    map: opportunityMapSchema,
    rounds: z.int(),
  }),
  z.strictObject({
    status: z.literal("blocked"),
    problems: z.array(z.string()),
    rounds: z.int(),
  }),
  z.strictObject({
    status: z.literal("too_early"),
    reason: z.enum(["no_kickoff", "no_opportunities"]),
  }),
]);
export type OpportunityMapResult = z.infer<typeof opportunityMapResultSchema>;
