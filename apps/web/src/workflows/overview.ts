import type { BusinessProcess } from "@grasp-os/shared/business-processes";
import type { MemberRole } from "@grasp-os/shared/subject-members";
import { workflowLabel } from "@grasp-os/shared/workflow-resources";
import type { ListedWorkflowResource } from "@grasp-os/shared/workflow-resources";
import type {
  ListedTrigger,
  TriggerKind,
  WorkflowTrigger,
} from "@grasp-os/shared/workflow-triggers";
import type { WorkflowSummary } from "@grasp-os/shared/workflows";

import type { CoreConnection } from "../core-connection.ts";
import { loadFromCore, orNull } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { listWorkflows } from "./reads.ts";
import { triggerLabel } from "./trigger-description.ts";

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
 * The phase a workflow stands in. It needs the reader while runs of it
 * wait for a decision or failed lately, or, for an admin, while its
 * trigger waits for an admin to allow it. Otherwise it runs once a version
 * of it is live, unless it is paused or its triggers can't start it; it
 * doesn't run before ("building", said "Not running").
 */
export const phaseOf = (workflow: {
  live: boolean;
  waiting: number;
  failed: number;
  paused?: boolean;
  /** Why its triggers can't start it (`TriggerBlock`), if they can't. */
  blocked?: TriggerBlock["why"] | null;
  /** Whether the reader is an admin, who allows a trigger. */
  admin?: boolean;
}): Phase => {
  const { blocked = null, paused = false } = workflow;
  if (workflow.waiting > 0 || workflow.failed > 0) {
    return "needsYou";
  }
  // Only a trigger waiting for one is an admin's to allow: a refused or
  // stopped one waits on its builders.
  if (blocked === "waiting" && workflow.admin === true && !paused) {
    return "needsYou";
  }
  return workflow.live && !paused && blocked === null ? "running" : "building";
};

/**
 * Why a workflow's triggers start nothing: the first of them waits for an
 * admin to allow it, or an admin refused it (`why`), by its kind.
 */
export interface TriggerBlock {
  kind: TriggerKind;
  why: "waiting" | "refused";
}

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
  /**
   * What starts it: its enabled triggers, oldest first, where the reader
   * manages them; null where they aren't read (core lists anyone else only
   * their own, which would read as nothing starting it).
   */
  triggers: readonly RowTrigger[] | null;
  /** The reader's role in it: a user sees only their own runs. Null where its record wasn't read. */
  role: MemberRole | null;
  /** The business process it serves, if a builder set one. */
  process: BusinessProcess | null;
  /** Its owner's name, where core knows it. */
  owner: string | null;
  /** The runs it completed this week; null before its first run. */
  runs: number | null;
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
 * then whether a version of it runs.
 */
export const states = [
  "failing",
  "waiting",
  "paused",
  "blocked",
  "live",
  "building",
] as const;
export type WorkflowState = (typeof states)[number];

/**
 * How a workflow stands: live only where something can start it, so a
 * live version whose triggers can't start it is `blocked`.
 */
export const stateOf = (
  row: Pick<
    OverviewRow,
    "failed" | "waiting" | "paused" | "version" | "blocked"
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
   * Why it starts nothing, if it can't: it waits for an admin to allow it,
   * or an admin refused it; null when it can start its workflow.
   */
  blocked: TriggerBlock["why"] | null;
}

/**
 * Why a trigger starts nothing (`RowTrigger.blocked`): a permission it
 * needs (its start on its workflow, a connection trigger's events too)
 * waits for an admin or was never asked for, or was refused or taken back;
 * a schedule that stopped, a deleted source, or one holding no start (it
 * asks for none, so no request waits), as refused: no admin allowing
 * anything makes it start. Null when it can start.
 */
const blockOf = ({
  start,
  events,
  stopped,
  source,
}: ListedTrigger): TriggerBlock["why"] | null => {
  const needs = events === null ? [start] : [start, events];
  if (stopped || source?.deleted === true || start === null) {
    return "refused";
  }
  if (needs.some((status) => status === "revoked")) {
    return "refused";
  }
  return needs.every((status) => status === "active") ? null : "waiting";
};

const rowTrigger = (trigger: ListedTrigger): RowTrigger => ({
  kind: trigger.kind,
  name: triggerLabel(trigger),
  nextAt: trigger.nextAt,
  blocked: blockOf(trigger),
});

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
 * phase that says so (`phaseOf`), needing an admin reading it.
 */
const overviewRows = ({
  listed,
  resources,
  admin,
}: {
  listed: readonly WorkflowSummary[];
  /** The workflows' own records, for the process each serves, whether it is paused and what starts it; none read without them. */
  resources: readonly ListedWorkflowResource[];
  /** Whether the reader is an admin, who allows a trigger. */
  admin: boolean;
}): OverviewRow[] => {
  const records = new Map(resources.map((each) => [each.id, each]));
  return listed
    .map((summary): OverviewRow => {
      const record = records.get(summary.workflowId);
      const paused = record?.paused ?? false;
      const triggers = record?.triggers?.map(rowTrigger) ?? null;
      const blocked = blockOfRows(triggers ?? []);
      return {
        id: summary.workflowId,
        name: workflowLabel(summary),
        phase: phaseOf({
          live: summary.version !== null,
          waiting: summary.waiting,
          failed: summary.failed,
          paused,
          blocked: blocked?.why ?? null,
          admin,
        }),
        paused,
        blocked,
        triggers,
        role: record?.role ?? null,
        process: record?.process ?? null,
        owner: summary.owner.name,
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
 * Reads the page's rows, for a reader who is an admin or not: the
 * workflows core lists for the person, and their records beside them, for
 * the process each serves, whether it is paused and what starts it, left
 * out if they can't be read.
 */
export const readOverview = async (
  core: Pick<CoreConnection, "withSession">,
  { admin }: { admin: boolean }
): Promise<Loaded<OverviewRow[]>> =>
  await loadFromCore(core, async (session) => {
    const [listed, resources] = await Promise.all([
      listWorkflows(session),
      orNull(async () => await session.workflowResources.list()),
    ]);
    return overviewRows({ listed, resources: resources ?? [], admin });
  });

/** Why a workflow with `triggers` (all it has) starts nothing (`blockOfRows`). */
export const workflowBlock = (
  triggers: readonly WorkflowTrigger[]
): TriggerBlock | null =>
  blockOfRows(triggers.filter(({ enabled }) => enabled).map(rowTrigger));
