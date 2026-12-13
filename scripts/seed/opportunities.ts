/**
 * Seeded opportunities for Noordkade Finance (scripts/seed/company.ts), so
 * Brain › Opportunities has a realistic set of routines across every team,
 * form and state on a local stack with no model key.
 *
 * In production, `brain_drawings` rows are synthesized from employee
 * interviews by a model (`onboarding/store.ts` `drawNext`) and
 * `opportunity_proposals` rows are proposed by a model
 * (`opportunities.ts` `propose`). Unlike `scripts/seed/chats.ts` and
 * `scripts/seed/runs.ts` (which create each entity through the API first),
 * this seed inserts those domain rows directly into local storage because
 * generating them through the real path requires a model key that a local
 * stack does not have, then dismisses hidden opportunities through the real
 * `session.opportunities.dismiss` RPC.
 *
 * Safe to run again on an already-seeded stack: `INSERT OR IGNORE` adds
 * missing drawings and proposals without touching existing ones, and
 * `dismiss` runs idempotently on every run so a partial prior run still
 * ends with the hidden opportunity dismissed.
 */
import type { DatabaseSync } from "node:sqlite";

import { brainRecordSchema } from "@grasp-os/shared/brain-records";
import type { WorkflowVersionRecord } from "@grasp-os/shared/brain-records";
import type { OpportunityForm } from "@grasp-os/shared/opportunities";

import type { TeamName } from "./company.ts";
import { localObject } from "./local.ts";
import type { Session } from "./local.ts";

interface StepSeed {
  text: string;
  who: string;
  tool: string;
  minutes: number;
}

interface ProposalSeed {
  form: OpportunityForm;
  /** Seeded App name (`scripts/seed/apps.ts`) when `form === "change"`. */
  coversAppName?: string;
  systems: string[];
  personApproves: number[];
}

export interface OpportunitySeed {
  /** Stable slug used for deterministic routine/evidence IDs. */
  slug: string;
  team: TeamName;
  /** Routine name in lowercase, matching `onboarding/team-map.ts`. */
  name: string;
  /** Optional local-language name shown in parentheses. */
  local?: string;
  starts: string;
  steps: StepSeed[];
  /** Whole-team weekly case count range (`low`–`high`). */
  casesPerWeek: [number, number];
  /** Whole-case duration in minutes (`quickest`–`longest`). */
  minutesPerCase: [number, number];
  /** Pre-computed proposal, or `null` to show an unproposed opportunity. */
  proposal: ProposalSeed | null;
  /** Hidden for every admin through `session.opportunities.dismiss`. */
  dismissed?: boolean;
}

export const opportunities: readonly OpportunitySeed[] = [
  {
    slug: "chasing-missing-mortgage-documents",
    team: "Client onboarding",
    name: "chasing missing mortgage documents",
    starts: "An application arrives without payslips or employer statements.",
    steps: [
      {
        text: "Check the intake folder in SharePoint against the required document list.",
        who: "Onboarding advisor",
        tool: "SharePoint",
        minutes: 8,
      },
      {
        text: "Draft a reminder email listing each missing document for the client.",
        who: "Onboarding advisor",
        tool: "Outlook",
        minutes: 7,
      },
      {
        text: "Confirm the deadline with the client before escalating stalled files.",
        who: "Head of client onboarding",
        tool: "Outlook",
        minutes: 7,
      },
    ],
    casesPerWeek: [55, 75],
    minutesPerCase: [18, 26],
    proposal: {
      form: "workflow",
      systems: ["SharePoint", "Outlook"],
      personApproves: [3],
    },
  },
  {
    slug: "matching-bank-statements",
    team: "Finance",
    name: "matching bank statements at month-end",
    local: "Maandafsluiting bankboek",
    starts: "Daily bank feeds arrive in Exact Online before month-end close.",
    steps: [
      {
        text: "Export unsettled commission entries from Exact Online.",
        who: "Finance assistant",
        tool: "Exact Online",
        minutes: 6,
      },
      {
        text: "Cross-check lender references against the commission schedule.",
        who: "Finance assistant",
        tool: "Excel",
        minutes: 9,
      },
      {
        text: "Flag unmatched amounts over €500 for controller review.",
        who: "Finance assistant",
        tool: "Exact Online",
        minutes: 4,
      },
      {
        text: "Approve adjustments and post the month-end accrual.",
        who: "Controller",
        tool: "Exact Online",
        minutes: 5,
      },
    ],
    casesPerWeek: [30, 40],
    minutesPerCase: [20, 28],
    proposal: {
      form: "workflow",
      systems: ["Exact Online", "Excel"],
      personApproves: [4],
    },
  },
  {
    slug: "tracking-open-mortgage-quotes",
    team: "Mortgage advice",
    name: "tracking open mortgage quotes",
    starts: "An adviser sends an interest rate offer to a client.",
    steps: [
      {
        text: "Log the offer expiry date and lender rate in HubSpot.",
        who: "Mortgage advisor",
        tool: "HubSpot",
        minutes: 5,
      },
      {
        text: "Review expiring quotes every Monday morning in a shared sheet.",
        who: "Team lead mortgage advice",
        tool: "Excel",
        minutes: 6,
      },
      {
        text: "Follow up with clients whose offer expires within five days.",
        who: "Mortgage advisor",
        tool: "Outlook",
        minutes: 5,
      },
    ],
    casesPerWeek: [38, 52],
    minutesPerCase: [12, 18],
    proposal: {
      form: "app",
      systems: ["HubSpot", "Excel", "Outlook"],
      personApproves: [],
    },
  },
  {
    slug: "preparing-kyc-renewal-checks",
    team: "Compliance",
    name: "preparing KYC renewal checks",
    starts: "A client's periodic KYC review comes due.",
    steps: [
      {
        text: "Pull the client's existing file and identity documents.",
        who: "Compliance officer",
        tool: "SharePoint",
        minutes: 10,
      },
      {
        text: "Check sanctions and PEP lists and record the screening result.",
        who: "Compliance officer",
        tool: "Compliance register",
        minutes: 10,
      },
      {
        text: "Request updated proof of identity from the client when expired.",
        who: "Compliance officer",
        tool: "Outlook",
        minutes: 5,
      },
      {
        text: "Sign off the renewal decision and archive the audit record.",
        who: "Head of compliance",
        tool: "Compliance register",
        minutes: 5,
      },
    ],
    casesPerWeek: [14, 22],
    minutesPerCase: [24, 36],
    proposal: {
      form: "app",
      systems: ["SharePoint", "Outlook"],
      personApproves: [3, 4],
    },
  },
  {
    slug: "reconciling-lender-commissions",
    team: "Finance",
    name: "reconciling lender commission statements",
    starts: "Monthly PDF commission statements arrive from each lender.",
    steps: [
      {
        text: "Download each lender's PDF statement from the portal.",
        who: "Finance assistant",
        tool: "Lender portal",
        minutes: 15,
      },
      {
        text: "Copy settled loan amounts into the monthly reconciliation sheet.",
        who: "Finance assistant",
        tool: "Excel",
        minutes: 20,
      },
      {
        text: "Investigate discrepancies with the lender's account desk.",
        who: "Controller",
        tool: "Outlook",
        minutes: 10,
      },
    ],
    casesPerWeek: [10, 14],
    minutesPerCase: [35, 45],
    // Unproposed: demonstrates the disabled Start action with hover/focus reason.
    proposal: null,
  },
  {
    slug: "answering-lender-requirement-questions",
    team: "Mortgage advice",
    name: "answering lender requirement questions",
    starts: "An adviser asks which lender accepts a non-standard income type.",
    steps: [
      {
        text: "Search the lender requirements document for the income rule.",
        who: "Mortgage advisor",
        tool: "SharePoint",
        minutes: 5,
      },
      {
        text: "Confirm recent policy updates with a senior adviser.",
        who: "Senior advisor",
        tool: "Microsoft Teams",
        minutes: 4,
      },
      {
        text: "Share the rule and required evidence in the client file.",
        who: "Mortgage advisor",
        tool: "Outlook",
        minutes: 2,
      },
    ],
    casesPerWeek: [35, 45],
    minutesPerCase: [7, 11],
    proposal: {
      form: "skill",
      systems: ["SharePoint", "Microsoft Teams"],
      personApproves: [],
    },
  },
  {
    slug: "coding-supplier-invoices",
    team: "Finance",
    name: "coding supplier invoices",
    starts: "A supplier invoice arrives in the finance inbox.",
    steps: [
      {
        text: "Match the invoice to a cost centre and general ledger code.",
        who: "Finance assistant",
        tool: "Exact Online",
        minutes: 3,
      },
      {
        text: "Check whether the amount sits above the team's approval limit.",
        who: "Finance assistant",
        tool: "Excel",
        minutes: 2,
      },
      {
        text: "Send invoices over €5,000 to the CFO for approval before payment.",
        who: "Controller",
        tool: "Outlook",
        minutes: 2,
      },
    ],
    casesPerWeek: [45, 65],
    minutesPerCase: [4, 7],
    proposal: {
      form: "change",
      coversAppName: "Purchase-to-Pay",
      systems: ["Exact Online", "Outlook"],
      personApproves: [3],
    },
  },
  {
    slug: "routing-incoming-client-complaints",
    team: "Customer service",
    name: "routing incoming client complaints",
    starts: "A client sends a complaint by email or phone.",
    steps: [
      {
        text: "Classify whether the complaint is operational or regulatory.",
        who: "Service desk",
        tool: "Outlook",
        minutes: 4,
      },
      {
        text: "Log the complaint and response deadline in the register.",
        who: "Service desk",
        tool: "SharePoint",
        minutes: 4,
      },
      {
        text: "Notify Compliance when regulatory reporting rules apply.",
        who: "Head of customer service",
        tool: "Microsoft Teams",
        minutes: 3,
      },
    ],
    casesPerWeek: [18, 26],
    minutesPerCase: [9, 13],
    proposal: {
      form: "skill",
      systems: ["Outlook", "SharePoint", "Microsoft Teams"],
      personApproves: [],
    },
  },
  {
    slug: "syncing-adviser-notes-to-crm",
    team: "Operations",
    name: "syncing adviser notes to HubSpot",
    starts: "An adviser finishes a client call and writes notes in email.",
    steps: [
      {
        text: "Copy the call summary from Outlook into the HubSpot deal timeline.",
        who: "Operations assistant",
        tool: "HubSpot",
        minutes: 4,
      },
      {
        text: "Update the deal stage in HubSpot when the client confirms next steps.",
        who: "Operations assistant",
        tool: "HubSpot",
        minutes: 2,
      },
      {
        text: "Notify the adviser if any client contact field is missing.",
        who: "Operations assistant",
        tool: "Microsoft Teams",
        minutes: 2,
      },
    ],
    casesPerWeek: [24, 36],
    minutesPerCase: [5, 7],
    proposal: {
      form: "connection",
      systems: ["HubSpot"],
      personApproves: [],
    },
  },
  {
    slug: "updating-broker-contact-details",
    team: "Operations",
    name: "updating broker contact details",
    starts: "A partner broker sends a change of email or phone number.",
    steps: [
      {
        text: "Verify the change against the broker's company domain.",
        who: "Operations assistant",
        tool: "Outlook",
        minutes: 3,
      },
      {
        text: "Update the broker's contact row in the partner directory.",
        who: "Operations assistant",
        tool: "SharePoint",
        minutes: 3,
      },
      {
        text: "Reply to confirm the updated details are on file.",
        who: "Operations assistant",
        tool: "Outlook",
        minutes: 2,
      },
    ],
    casesPerWeek: [2, 3],
    minutesPerCase: [6, 10],
    proposal: {
      form: "workflow",
      systems: ["Outlook", "SharePoint"],
      personApproves: [],
    },
    dismissed: true,
  },
];

const routineIdOf = (slug: string): string => `onb-seed-work-${slug}`;
const drawingSourceOf = (slug: string): string => `seed-drawing-${slug}`;
const drawingRecordIdOf = (slug: string): string => `onb-seed-draw-${slug}`;
const rosterSourceId = "src-roster";

/** Builds a schema-valid `WorkflowVersionRecord` for a seeded opportunity. */
export const drawingOf = (
  seed: OpportunitySeed,
  date: string
): WorkflowVersionRecord => {
  const workflowId = routineIdOf(seed.slug);
  const record: WorkflowVersionRecord = {
    type: "workflowVersion",
    id: drawingRecordIdOf(seed.slug),
    workflowId,
    sourceId: rosterSourceId,
    date,
    state: "complete",
    starts: seed.starts,
    steps: seed.steps.map(({ text, who, tool, minutes }) => ({
      text,
      who,
      tool,
      minutes: {
        quickest: Math.max(1, Math.round(minutes * 0.75)),
        normal: minutes,
        longest: Math.round(minutes * 1.35),
        basis: "estimated",
      },
      documented: true,
    })),
    waits: [],
    differently: [],
    decides: "",
    own: "",
    ai: "",
    right: "",
    ask: "",
    next: "",
    term: null,
    differs: null,
    volumes: [
      {
        of: "team",
        per: "week",
        low: seed.casesPerWeek[0],
        high: seed.casesPerWeek[1],
        basis: "estimated",
      },
    ],
    takes: {
      unit: "minutes",
      quickest: seed.minutesPerCase[0],
      longest: seed.minutesPerCase[1],
      basis: "estimated",
    },
    wrong: null,
    open: [],
  };
  const parsed = brainRecordSchema.parse(record);
  if (parsed.type !== "workflowVersion") {
    throw new Error(`Expected workflowVersion record for ${seed.slug}`);
  }
  return parsed;
};

/**
 * Seeds Noordkade Finance's opportunities into the local stack's Onboarding
 * Durable Object and core D1, then dismisses hidden ones through the real
 * `opportunities.dismiss` RPC. Returns how many new drawings were added.
 */
export const seedOpportunities = async (
  adminSession: Session,
  core: DatabaseSync
): Promise<number> => {
  const view = await adminSession.api.onboarding.view();
  const rosterTeams = view.roster?.teams ?? [];
  const [firstTeam] = rosterTeams;
  if (firstTeam === undefined) {
    return 0;
  }
  const teamIds = new Map(rosterTeams.map(({ id, name }) => [name, id]));
  const listedApps = await adminSession.api.apps.list();
  const appIds = new Map(listedApps.map(({ id, name }) => [name, String(id)]));

  const now = Date.now();
  const at = new Date(now).toISOString();
  const date = at.slice(0, 10);

  const onboarding = localObject("Onboarding", "teams", firstTeam.id);
  const insertDrawing = onboarding.prepare(
    `INSERT OR IGNORE INTO brain_drawings
       (source, record, workflow, team, name, local, drawing, at, erase)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`
  );
  const insertProposal = core.prepare(
    `INSERT OR IGNORE INTO opportunity_proposals
       (routine, evidence, proposal, created_at)
     VALUES (?, ?, ?, ?)`
  );

  const toDismiss: { routine: string; evidence: string }[] = [];
  let added = 0;

  try {
    for (const seed of opportunities) {
      const teamId = teamIds.get(seed.team);
      if (teamId === undefined) {
        continue;
      }
      const routine = routineIdOf(seed.slug);
      const evidence = drawingSourceOf(seed.slug);
      const drawing = drawingOf(seed, date);
      const inserted = insertDrawing.run(
        evidence,
        drawing.id,
        routine,
        teamId,
        seed.name,
        seed.local ?? null,
        JSON.stringify(drawing),
        at
      );
      if (Number(inserted.changes) > 0) {
        added += 1;
      }
      if (seed.dismissed === true) {
        toDismiss.push({ routine, evidence });
      }
      if (seed.proposal !== null) {
        const covers =
          seed.proposal.coversAppName === undefined
            ? null
            : (appIds.get(seed.proposal.coversAppName) ?? null);
        const form =
          seed.proposal.form === "change" && covers === null
            ? "app"
            : seed.proposal.form;
        insertProposal.run(
          routine,
          evidence,
          JSON.stringify({
            form,
            covers,
            systems: seed.proposal.systems,
            personApproves: seed.proposal.personApproves,
          }),
          now
        );
      }
    }
  } finally {
    onboarding.close();
  }

  // Dismiss through the real public RPC so audit log and dismissal table match production.
  for (const item of toDismiss) {
    // oxlint-disable-next-line no-await-in-loop -- one dismissal at a time
    await adminSession.api.opportunities.dismiss(item);
  }

  return added;
};
