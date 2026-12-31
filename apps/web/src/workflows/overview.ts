import type { MemberRole } from "@grasp-os/shared/subject-members";
import { workflowLabel } from "@grasp-os/shared/workflow-resources";
import type { ListedWorkflowResource } from "@grasp-os/shared/workflow-resources";
import type {
  TriggerKind,
  WorkflowTrigger,
} from "@grasp-os/shared/workflow-triggers";
import type { WorkflowSummary } from "@grasp-os/shared/workflows";

import type { CoreConnection } from "../core/core-connection.ts";
import { loadFromCore, orNull } from "../core/load-from-core.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
import { listWorkflows } from "./reads.ts";
import { triggerLabel } from "./trigger-description.ts";
import { awaitsApproval, blockOf, readinessOf } from "./trigger-readiness.ts";
import type {
  Blocked,
  ReadTrigger,
  StartedWorkflow,
} from "./trigger-readiness.ts";

// What the Workflows page shows (workflow-rows.tsx): every workflow the
// person has a role in, each in the phase it stands in. What is published is what runs, so a workflow runs once a
// version of it is live (`version`); whether it is paused, and what starts
// it, is on its own record.

/**
 * The phases a workflow stands in, in the order the page reads them: what
 * needs the reader first.
 */
const phases = ["needsYou", "running", "building"] as const;
export type Phase = (typeof phases)[number];

/**
 * The phase a workflow stands in. It needs attention while runs of it wait
 * for a decision or failed lately, and while a version of it is live that
 * can't run: its triggers can't start it, or something it uses has no
 * admin's approval. Otherwise it runs once a version of it is live, unless
 * it is paused; it doesn't run before ("building").
 */
export const phaseOf = (workflow: {
  live: boolean;
  waiting: number;
  failed: number;
  paused?: boolean;
  /** Whether its triggers can't start it (`TriggerBlock`). */
  blocked?: boolean;
  /** How many of the things it uses no admin approved. */
  unapproved?: number;
}): Phase => {
  const { blocked = false, paused = false, unapproved = 0 } = workflow;
  if (workflow.waiting > 0 || workflow.failed > 0) {
    return "needsYou";
  }
  if (!workflow.live || paused) {
    return "building";
  }
  return blocked || unapproved > 0 ? "needsYou" : "running";
};

/** Why a workflow's triggers start nothing: what keeps the first of them from it (`why`), by its kind. */
export interface TriggerBlock {
  kind: TriggerKind;
  /** `inboxlessWaiting`: no incoming email, and its email trigger still waits for an admin too. */
  why: Blocked | "inboxlessWaiting";
}

/** What of its workflow, besides whether that may run, its triggers' blocks rest on: undefined for what isn't known. */
export type StartsWith = Pick<StartedWorkflow, "inbox" | "args">;

/** One workflow on the page. */
export interface OverviewRow {
  id: string;
  name: string;
  phase: Phase;
  /** Whether someone paused it: it starts no runs. */
  paused: boolean;
  /**
   * Why its triggers start nothing, when it has triggers and none of them
   * can start it; null otherwise, and while they aren't read.
   */
  blocked: TriggerBlock | null;
  /** How many of the things its live version uses no admin approved: it can't run while there are any. */
  unapproved: number;
  /**
   * What starts it: its enabled triggers, oldest first, where the reader
   * manages them; null where they aren't read (core lists anyone else only
   * their own, which would read as nothing starting it).
   */
  triggers: readonly RowTrigger[] | null;
  /** The reader's role in it: a user sees only their own runs. Null where its record wasn't read. */
  role: MemberRole | null;
  /** Its owner's name, where core knows it. */
  owner: string | null;
  /** The runs it completed this week; null before its first run. */
  runs: number | null;
  /** When it was made, which tells apart drafts of one name. Null where its record wasn't read. */
  madeAt: string | null;
  /** The version new runs run; null before the first is published. */
  version: number | null;
  /** Its runs waiting for a decision now. */
  waiting: number;
  /** Its runs that failed lately. */
  failed: number;
  /** When its latest run began; null before its first. */
  lastRun: string | null;
}

/**
 * How a workflow stands, as its row's mark says it: what it needs of the
 * reader first (a failure before a decision), then that someone paused it,
 * then whether a version of it can run.
 */
export const states = [
  "failing",
  "waiting",
  "paused",
  "unapproved",
  "blocked",
  "live",
  "building",
] as const;
export type WorkflowState = (typeof states)[number];

/**
 * How a workflow stands: live only where it can run, so a live version
 * that uses something no admin approved is `unapproved`, and one whose
 * triggers can't start it `blocked`.
 */
export const stateOf = (
  row: Pick<
    OverviewRow,
    "failed" | "waiting" | "paused" | "version" | "unapproved" | "blocked"
  >
): WorkflowState => {
  if (row.failed > 0) {
    return "failing";
  }
  if (row.waiting > 0) {
    return "waiting";
  }
  if (row.paused) {
    return "paused";
  }
  if (row.version === null) {
    return "building";
  }
  if (row.unapproved > 0) {
    return "unapproved";
  }
  return row.blocked === null ? "live" : "blocked";
};

/** What starts a workflow's runs, as its row's route begins. */
export interface RowTrigger {
  kind: TriggerKind;
  /** An email trigger's name, its label (never its address); null for none, and for any other kind. */
  name: string | null;
  /** When a schedule trigger next starts a run; null for any other kind. */
  nextAt: string | null;
  /**
   * What of its own keeps it from starting its workflow; null for nothing
   * known.
   */
  blocked: TriggerBlock["why"] | null;
}

/**
 * A trigger as its workflow's row has it, blocked by the one assessment its
 * own row makes (trigger-readiness.ts), the workflow taken as live and
 * running: whether it is, is said of the workflow itself.
 */
const rowTrigger = (trigger: ReadTrigger, of: StartsWith): RowTrigger => {
  const readiness = readinessOf(trigger, {
    live: 1,
    paused: false,
    unapproved: 0,
    ...of,
  });
  const blocked = blockOf(readiness);
  return {
    kind: trigger.kind,
    name: triggerLabel(trigger),
    nextAt: trigger.nextAt,
    blocked:
      blocked === "inboxless" && awaitsApproval(trigger, readiness)
        ? "inboxlessWaiting"
        : blocked,
  };
};

/**
 * Why a workflow whose enabled triggers are `own` starts nothing: when it
 * has some and none of them can start it, by the first that waits for an
 * admin (allowing it would start the workflow), else by the first; null
 * otherwise.
 */
const blockOfRows = (own: readonly RowTrigger[]): TriggerBlock | null => {
  if (own.length === 0 || own.some(({ blocked }) => blocked === null)) {
    return null;
  }
  const named = own.find(({ blocked }) => blocked === "waiting") ?? own[0];
  return named === undefined || named.blocked === null
    ? null
    : { kind: named.kind, why: named.blocked };
};

/**
 * The page's rows, by phase and within one as core listed them (by name):
 * every workflow the person has a role in, each by the name people see
 * (`workflowLabel`). A live workflow with triggers none of which can start
 * it is blocked (by the first, as its row names it), and stands in the
 * phase that says so (`phaseOf`).
 */
const overviewRows = ({
  listed,
  resources,
  inbox,
}: {
  listed: readonly WorkflowSummary[];
  /** The workflows' own records, for whether each is paused and what starts it; none read without them. */
  resources: readonly ListedWorkflowResource[];
  inbox: StartsWith["inbox"];
}): OverviewRow[] => {
  const records = new Map(resources.map((each) => [each.id, each]));
  return listed
    .map((summary): OverviewRow => {
      const record = records.get(summary.workflowId);
      const paused = record?.paused ?? false;
      const triggers =
        record?.triggers?.map((trigger) =>
          rowTrigger(trigger, { inbox, args: record.args ?? undefined })
        ) ?? null;
      const blocked = blockOfRows(triggers ?? []);
      return {
        id: summary.workflowId,
        name: workflowLabel(summary),
        phase: phaseOf({
          live: summary.version !== null,
          waiting: summary.waiting,
          failed: summary.failed,
          paused,
          blocked: blocked !== null,
          unapproved: summary.unapproved,
        }),
        paused,
        blocked,
        unapproved: summary.unapproved,
        triggers,
        role: record?.role ?? null,
        owner: summary.owner.name,
        madeAt: record?.createdAt ?? null,
        runs: summary.lastRun === null ? null : summary.handled,
        version: summary.version,
        waiting: summary.waiting,
        failed: summary.failed,
        lastRun: summary.lastRun?.createdAt ?? null,
      };
    })
    .toSorted(
      (one, other) => phases.indexOf(one.phase) - phases.indexOf(other.phase)
    );
};

/**
 * Reads the page's rows: the
 * workflows core lists for the person, and their records beside them, for
 * whether each is paused and what starts it, left out if they can't be
 * read.
 */
export const readOverview = async (
  core: Pick<CoreConnection, "withSession">
): Promise<Loaded<OverviewRow[]>> =>
  await loadFromCore(core, async (session) => {
    const [listed, resources, organization] = await Promise.all([
      listWorkflows(session),
      orNull(async () => await session.workflowResources.list()),
      orNull(async () => await session.organization.get()),
    ]);
    return overviewRows({
      listed,
      resources: resources ?? [],
      inbox: organization?.inbox,
    });
  });

/** What starts a workflow whose triggers are `triggers`: those that are on, as its row has them. */
export const rowTriggersOf = (
  triggers: readonly WorkflowTrigger[],
  of: StartsWith
): RowTrigger[] =>
  triggers
    .filter(({ enabled }) => enabled)
    .map((trigger) => rowTrigger(trigger, of));

/** Why a workflow with `triggers` (all it has) starts nothing (`blockOfRows`). */
export const workflowBlock = (
  triggers: readonly WorkflowTrigger[],
  of: StartsWith
): TriggerBlock | null => blockOfRows(rowTriggersOf(triggers, of));
