import { z } from "zod";

import { identifierSchema } from "./ids.ts";

// What could be automated or improved in how the company works (GRA-1750):
// each of a team's routines (GRA-1749) as an opportunity, ranked by
// feedback and evidence, with the evidence it rests on and the form Grasp
// proposes for it. For admins alone, as each may read the routines.

/** What an opportunity could become. */
export const opportunityForms = [
  "workflow",
  "app",
  "skill",
  "change",
  "connection",
] as const;
export type OpportunityForm = (typeof opportunityForms)[number];

/** Where an opportunity's evidence comes from: what people described in interviews, what was seen in activity, or both. */
export type OpportunityBasis = "described" | "observed" | "both";

/** A step of a routine seen in activity (GRA-1764). */
export interface SeenStep {
  /** The system it is in, by its catalog name. */
  system: string;
  /** What kind of step, as the system's tool names it. */
  step: string;
  /** How many hours after the step before it comes, as a team's people take it; none on the first. */
  hoursAfter: number | null;
  /** A step flagged for possible side effects in a different system than the previous step. */
  possibleCrossSystemEffect: boolean;
}

/**
 * At least five teammates completed the whole sequence. Each variant has
 * that support from the start through the alternative. Never who or how many.
 */
export interface SeenRoutine {
  /** At least five teammates completed the full sequence in two or more episodes each. */
  repeated: boolean;
  steps: SeenStep[];
  /** A step some take instead of the next one: after which step (from 0), and what. */
  variants: { after: number; system: string; step: string }[];
}

/** An opportunity, as an admin reads it. */
export interface Opportunity {
  /** The routine it is: the onboarding's id for the team's piece of work. */
  routine: string;
  /** The evidence it rests on now: dismissing it is at this evidence. */
  evidence: string;
  /** The routine's name, and in its people's language where that differs. */
  name: string;
  local?: string;
  /** The team that does it: by its id on the staff list when described, else by its id in Settings › Members. */
  team: string;
  /** The team's name, as it reads in Settings › Members or on the staff list; omitted when unknown. */
  teamName?: string;
  /** Its steps, in order, as described: none when it was only seen. */
  steps: string[];
  /** How many come in a week, for the whole team: none when nobody said. */
  casesPerWeek: number | null;
  /**
   * When it is sized from people's own counts (their middle, times how many do the work), the
   * range it lies in: going by the quietest person's count to the busiest's (`people`), or, for a
   * drawing whose counts weren't kept per person, by a quiet week to a busy one (`weeks`). None
   * otherwise.
   */
  casesRange?: {
    low: number;
    high: number;
    between: "people" | "weeks";
  } | null;
  /**
   * How many people's own counts the size rests on (for "based on 1 person"): none when it is a
   * count for the whole team, or nobody gave one.
   */
  countFrom?: number | null;
  /** The hours a week it takes, from interview estimates of volume and duration. */
  hoursPerWeek: number | null;
  /** Where its evidence comes from. */
  basis: OpportunityBasis;
  /** What was seen of it in activity: none when it was only described. */
  seen: SeenRoutine | null;
  /**
   * Where what was described and what was seen differ, by system: those
   * seen and not described, and those described and not seen, null until
   * a proposal says which systems the description names. None unless it
   * was both.
   */
  differs: { seenOnly: string[]; toldOnly: string[] | null } | null;
  /**
   * What Grasp proposes. Activity alone suggests exploring a workflow only
   * when shared connections offer every action. For interviews a model answers. It is asked apart
   * from any list, when the routine is noted, and tried again with
   * back-off; one given up is asked again once an admin lists.
   */
  form: OpportunityForm | null;
  /** A workflow proposal the organization's admins can track, even when paired with activity. */
  drawingSource?: string;
  /** A published App or workflow has shared grants for every observed action. Coverage is unconfirmed. */
  relatedAutomation?: true;
  /** An existing App that already covers it: then it points there, and proposes nothing new. */
  covers: { app: string; name: string } | null;
  /** Systems a step needs that aren't connected yet: each a setup step, never a lower rank. */
  setup: string[];
  /** The steps (from 1) that touch money, legal matters or customers: a person approves each. */
  personApproves: number[];
  /** Whether an admin dismissed it at this evidence: hidden for every admin until it changes, or until one restores it. */
  dismissed: boolean;
  /** The exact decision a company admin can undo on a hidden card. */
  dismissal?: OpportunityDecision;
  /** On changed evidence, the most recent solved decision still suppressing Home. */
  previouslySolved?: {
    id: string;
    evidence: string;
    solvedAt: number;
    count: number;
  };
}

/** An opportunity to dismiss or restore, at the evidence it was shown with. */
export const opportunityReferenceSchema = z.strictObject({
  routine: z.string().min(1).max(200),
  evidence: z.string().min(1).max(200),
});
export type OpportunityReference = z.infer<typeof opportunityReferenceSchema>;
const decisionSchema = z.strictObject({
  id: identifierSchema,
  reason: z.literal("solved").nullable(),
});
export type OpportunityDecision = z.infer<typeof decisionSchema>;
export const opportunityRestoreSchema = opportunityReferenceSchema.extend(
  decisionSchema.shape
);
export type OpportunityRestore = z.infer<typeof opportunityRestoreSchema>;
export const opportunityDismissalSchema = opportunityReferenceSchema.extend({
  reason: z.literal("solved").optional(),
});
export type OpportunityDismissal = z.infer<typeof opportunityDismissalSchema>;

export const workflowProposalSchema = z.strictObject({
  routine: opportunityDismissalSchema.shape.routine,
  drawingSource: opportunityDismissalSchema.shape.evidence,
});
export type WorkflowProposal = z.infer<typeof workflowProposalSchema>;

export const opportunityLinkSchema = workflowProposalSchema.extend({
  evidence: opportunityDismissalSchema.shape.evidence,
  workflowId: identifierSchema,
  version: z.int().positive(),
});
export type OpportunityLink = z.infer<typeof opportunityLinkSchema>;

export type OpportunityBaseline = Pick<
  Opportunity,
  "casesPerWeek" | "casesRange" | "hoursPerWeek"
>;

/** The most hands-on minutes an admin reports for one run: a week's worth around the clock. */
export const runMinutesMax = 7 * 24 * 60;

const minutesSchema = z.int().min(0).max(runMinutesMax);

/**
 * An organization admin's judgment of one finished run of the linked
 * workflow. `revision` is the opaque token read, or null for a run not
 * assessed yet: a correction made over another admin's is refused.
 */
export const runAssessmentSchema = workflowProposalSchema.extend({
  runId: identifierSchema,
  revision: identifierSchema.nullable(),
  useful: z.boolean(),
  /**
   * Hands-on minutes, both or none: comparable manual work (`manual`), and
   * what the run took of people, corrections, review and fallback
   * included (`actual`). Never how long the run itself took.
   */
  minutes: z
    .strictObject({ manual: minutesSchema, actual: minutesSchema })
    .nullable(),
});
export type RunAssessment = z.infer<typeof runAssessmentSchema>;

/** An assessment to withdraw, at the revision read. */
export const assessmentWithdrawalSchema = workflowProposalSchema.extend({
  runId: identifierSchema,
  revision: identifierSchema,
});
export type AssessmentWithdrawal = z.infer<typeof assessmentWithdrawalSchema>;

/** A later published version to track apart from the one linked first. */
export const versionTrackingSchema = workflowProposalSchema.extend({
  version: z.int().positive(),
});
export type VersionTracking = z.infer<typeof versionTrackingSchema>;

/** A page of finished runs to assess, after the run `after` named. */
export const assessableRunsSchema = workflowProposalSchema.extend({
  after: identifierSchema.nullable(),
});
export type AssessableRunsPage = z.infer<typeof assessableRunsSchema>;

/** One tracked version's runs since it was tracked, and what admins reported of them. */
export interface VersionOutcome {
  version: number;
  label: string | null;
  /** When its runs began to count. */
  since: string;
  runs: number;
  completed: number;
  failed: number;
  /** Runs where a person approved or rejected at least one decision. */
  reviewed: number;
  /** Finished runs (completed or failed) an admin assessed. */
  assessed: number;
  /** Of those, the ones an admin called useful. */
  useful: number;
  /** Of those, the ones an admin also reported both minutes for. */
  timed: number;
  /**
   * Manual minutes less actual minutes, summed over the timed runs alone:
   * negative is time lost, null when none is timed. Reported, not measured.
   */
  savedMinutes: number | null;
}

/** The interview estimate at adoption and the runs of each version tracked since. */
export interface WorkflowOutcome {
  workflowId: string;
  name: string;
  title: string | null;
  linkedAt: string;
  baseline: OpportunityBaseline;
  /** The version linked first. */
  linked: VersionOutcome;
  /** The one later version tracked after an improvement, if any. */
  improved: VersionOutcome | null;
  /** The version live now, when it is later than the one linked and none is tracked yet. */
  trackable: { version: number; label: string } | null;
}

/** One finished run of a tracked version, as an admin assesses it: never what it read or wrote. */
export interface AssessableRun {
  id: string;
  version: number;
  status: "completed" | "failed";
  startedAt: string;
  assessment: {
    /** Opaque, new on every write. */
    revision: string;
    useful: boolean;
    minutes: { manual: number; actual: number } | null;
  } | null;
}

/** Finished runs, the newest first; `next` names the last, while more follow. */
export interface AssessableRuns {
  runs: AssessableRun[];
  next: string | null;
}

export interface OpportunityHighlight extends Pick<
  Opportunity,
  "routine" | "name" | "local"
> {
  key: string;
  /** Only the reason to surface this routine. Hours measure work, never savings. */
  reason: "repeated" | "shared-system" | { hoursPerWeek: number };
}

export interface OpportunityDiscovery {
  pending: boolean;
  /** At most one workflow worth bringing to Home, keyed by its exact evidence. */
  highlight: OpportunityHighlight | null;
}

/** Opportunities over `/rpc` (`session.opportunities`): for admins alone. */
export interface OpportunitiesApi {
  discovery: (mode: "pending" | "highlight") => Promise<OpportunityDiscovery>;
  /** Every opportunity the admin may read, prioritized for action, the dismissed ones marked. */
  list: () => Promise<Opportunity[]>;
  /** Pins the version live now to a standing interview proposal, once. */
  linkWorkflow: (link: OpportunityLink) => Promise<void>;
  /** A single proposal's outcomes, or null until linked. Never for staff. */
  workflowOutcome: (
    proposal: WorkflowProposal
  ) => Promise<WorkflowOutcome | null>;
  /** Finished runs of the tracked versions, with what admins reported of each. */
  assessableRuns: (page: AssessableRunsPage) => Promise<AssessableRuns>;
  /** Records or corrects whether a run was useful, at the revision read. */
  assessRun: (assessment: RunAssessment) => Promise<void>;
  /** Withdraws an assessment, at the revision read. */
  withdrawAssessment: (withdrawal: AssessmentWithdrawal) => Promise<void>;
  /** Tracks the version live now apart from the one linked, once. */
  trackVersion: (tracking: VersionTracking) => Promise<void>;
  /** Hides an opportunity for every admin until its evidence changes. */
  dismiss: (dismissal: OpportunityDismissal) => Promise<OpportunityDecision>;
  /** Shows a dismissed opportunity again, for every admin. */
  restore: (reference: OpportunityRestore) => Promise<void>;
}
