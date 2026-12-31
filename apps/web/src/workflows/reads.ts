import type { DecisionView } from "@grasp-os/shared/decisions";
import { workflowLabel } from "@grasp-os/shared/workflow-resources";
import type { WorkflowResourceVersion } from "@grasp-os/shared/workflow-resources";
import type {
  RunActivity,
  RunFilter,
  RunsPage,
  WorkflowSummary,
} from "@grasp-os/shared/workflows";

import type { Session } from "../core/core.ts";
import { nullIfRefused } from "../core/load-from-core.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
import { listedOrNone, readPeople } from "../directory.ts";
import type { VersionLabels } from "./activity-words.ts";

// Lists core refuses to the user role while sharing Apps is switched off:
// such a person has no App to list, so a refusal reads as none, not as
// a failure. Shared by the Workflows and Apps pages.

/** What `read` lists, or none when core refuses it to the person's role. */
export const noneIfRefused = async <T>(read: Promise<T[]>): Promise<T[]> =>
  (await nullIfRefused(read)) ?? [];

/** The workflows core lists for the person. */
export const listWorkflows = async (
  session: Session
): Promise<WorkflowSummary[]> =>
  await noneIfRefused(session.workflows.overview());

/**
 * Each workflow's title, by its ID, where the reader may read it
 * (`workflows.overview`). Anything else core names by its name, its slug,
 * for want of the title (core need 76).
 */
export const readWorkflowTitles = async (
  session: Session
): Promise<ReadonlyMap<string, string>> => {
  const listed = await listWorkflows(session);
  return new Map(
    listed.map((workflow) => [workflow.workflowId, workflowLabel(workflow)])
  );
};

/** `decision`, its workflow by the title the reader may read in `titles`. */
export const titledDecision = (
  decision: DecisionView,
  titles: ReadonlyMap<string, string>
): DecisionView => {
  const { workflowResource } = decision;
  const title = titles.get(workflowResource.id);
  return title === undefined
    ? decision
    : { ...decision, workflowResource: { ...workflowResource, name: title } };
};

/**
 * Who and what a workflow's runs name, by ID, for names only: people as
 * the directory lists them for an admin, with each workflow's owner beside
 * them (core names the owner to anyone who has the workflow, where the
 * directory is an admin's alone); and each workflow by the name people see
 * (`workflowLabel`). Either read refused or slow leaves its names out.
 */
export const readWorkflowNames = async (
  session: Session
): Promise<{
  people: ReadonlyMap<string, string>;
  workflows: ReadonlyMap<string, string>;
}> => {
  const [people, workflows] = await Promise.all([
    readPeople(session),
    listedOrNone(listWorkflows(session)),
  ]);
  const named = new Map(people);
  for (const { owner } of workflows) {
    if (owner.name !== null && !named.has(owner.userId)) {
      named.set(owner.userId, owner.name);
    }
  }
  return {
    people: named,
    workflows: new Map(
      workflows.map((workflow) => [
        workflow.workflowId,
        workflowLabel(workflow),
      ])
    ),
  };
};

/** The runs core lists for the person, as `filter` narrows them. */
export const listRuns = async (
  session: Session,
  filter: RunFilter
): Promise<RunsPage> =>
  (await nullIfRefused(session.workflows.runs(filter))) ?? {
    runs: [],
    next: null,
  };

/**
 * The runs core counted for the person over its default window
 * (`workflows.activity`); null where their role lists none.
 */
export const readActivity = async (
  session: Session
): Promise<RunActivity | null> =>
  await nullIfRefused(session.workflows.activity());

/**
 * Workflow `workflow`'s versions, newest first (`versions.list`), as a
 * workflow's: its kind's, though the shared list names both kinds.
 */
export const workflowVersions = async (
  session: Session,
  workflow: string
): Promise<WorkflowResourceVersion[]> => {
  const versions = await session.versions.list({
    kind: "workflow",
    id: workflow,
  });
  return versions.filter(
    (version): version is WorkflowResourceVersion => version.kind === "workflow"
  );
};

/**
 * Each published version's label, by its number, as History names it;
 * undefined when the versions couldn't be read.
 */
export const labelsOf = (
  versions: Loaded<WorkflowResourceVersion[]>
): VersionLabels =>
  versions.state === "ready"
    ? new Map(
        versions.data.flatMap(({ version, label }) =>
          label === null ? [] : [[version, label] as const]
        )
      )
    : undefined;
