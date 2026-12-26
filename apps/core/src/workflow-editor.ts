import { draftErrors } from "@grasp-os/shared/drafts";
import { canonicalText } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import type { ChatSubject } from "@grasp-os/shared/subject";
import {
  uncheckedProblemCode,
  workflowDraftEditSchema,
  workflowStepEditSchema,
  workflowResourceErrors,
} from "@grasp-os/shared/workflow-resources";
import type {
  WorkflowDefinitionProblem,
  WorkflowDraft,
  WorkflowDraftOutdated,
} from "@grasp-os/shared/workflow-resources";
import type { WorkflowDocument } from "@grasp-os/workflow-schema/format";

import { stateOfObject, writeToObject } from "./apps/drafts/object-drafts.ts";
import type { Drafted } from "./apps/drafts/object-drafts.ts";
import type { ChatWriter, Live, Who } from "./apps/drafts/store.ts";
import type { Acting } from "./auth/identity.ts";
import { draftWatch } from "./durable-objects.ts";
import { withCurrentFunctionNames } from "./workflow-app-functions.ts";
import type { PermittedFunctions } from "./workflow-app-functions.ts";
import { requireWorkflowRole } from "./workflow-resources.ts";
import { applyStepEdit } from "./workflow-steps.ts";
import type { StepEdit } from "./workflow-steps.ts";
import {
  definitionProblems,
  workflowDraftDefinition,
} from "./workflow-versions.ts";
import { drawnFor } from "./workflows/step-apps.ts";

// A workflow's draft as its editor and its builders' agents write it
// (platform specification 13.10 and 22.7): its definition, the draft's
// own as an App's is (apps/drafts/store.ts), kept in the workflow's own draft object (apps/drafts/watch.ts, the store
// apps/drafts/store.ts), whose revisions, conflicts, checkpoints and audit are
// the store's. Every call is let in here first (`workflowDrafted`), with
// what is live of the workflow as that check read it. Nothing runs a
// draft but a test run of an exact revision (workflows/candidate-runs.ts);
// a person publishes it (publish.ts, workflow-publish.ts).
//
// Threat model, and how each is closed:
//
// - Two editors, or an editor and an agent, at once: every edit names the
//   revision it read, and the second of two made from one read is
//   refused (`draft.conflict`), never merged (apps/drafts/drafts.ts).
// - Text that doesn't pass: saved all the same, as a draft may be
//   incomplete, with what the format and the catalog say of it, read
//   afresh each time (`definitionProblems`), and drawn as a diagram only
//   while it has no problems. A publish or a test run checks it again.
// - A check that can't run: the edit is saved first, and its check comes
//   after, so the edit is never refused or lost for it; nor is a read.
//   It is answered as saved and not checked yet, never as a verdict.
// - Disclosure: a definition can hold a sensitive parameter's default,
//   so only the workflow's builders read or edit its draft, as only they
//   read its published definitions (`workflowKind`).
// - Growth: an edit is bounded as a definition is (1 MiB), and its
//   problems as below.

/**
 * The most a draft's problems take as JSON: a problem's pointer escapes
 * characters of the text as two (`/` as `~1`), so a single one can
 * outgrow the text. Past this, they are answered as one short one.
 */
const maxProblemBytes = 256 * 1024;

/** `problems` within `maxProblemBytes`. */
const boundedProblems = (
  problems: WorkflowDefinitionProblem[]
): WorkflowDefinitionProblem[] => {
  const bytes = new TextEncoder().encode(JSON.stringify(problems)).byteLength;
  if (bytes <= maxProblemBytes) {
    return problems;
  }
  return [
    {
      code: "definition.problems_too_large",
      message: `The definition has ${problems.length} problems, too long together to show.`,
      pointer: "/",
      remedy:
        "Look for very long keys or values, shorten them, and check again.",
    },
  ];
};

/**
 * A workflow as its draft's object follows it (apps/drafts/store.ts `Live`):
 * made with no version, so a draft never written is over the version
 * live, if any.
 */
export const liveOf = (workflow: {
  currentVersion: number | null;
  draftGeneration: number;
  draftFromRevision: number | null;
  draftMadeLiveBy: Who | null;
}): Live => ({
  version: workflow.currentVersion,
  madeWith: null,
  generation: workflow.draftGeneration,
  fromRevision: workflow.draftFromRevision,
  by: workflow.draftMadeLiveBy,
});

/** Workflow `id`'s draft object, with `live` read of it. */
export const draftedAt = (env: Env, id: string, live: Live): Drafted => ({
  subject: { kind: "workflow", id },
  live,
  object: () => draftWatch(env, id),
});

/**
 * The workflow `input` names, whose draft `by` may read and write: one
 * they build that isn't deleted (`requireWorkflowRole`), with what is
 * live of it, checked once per call, right before its draft is read or
 * written.
 */
export const workflowDrafted = async (
  env: Env,
  by: Acting,
  input: unknown
): Promise<Drafted> => {
  const workflow = await requireWorkflowRole(env, by, input, "builder");
  return draftedAt(env, workflow.id, liveOf(workflow));
};

/**
 * The draft of `drafted` and its text: its definition, and whether it
 * starts from the starter in place of an outdated live version
 * (`workflowDraftDefinition`).
 */
const readText = async (
  env: Env,
  drafted: Drafted
): Promise<{
  revision: number;
  source: string;
  outdated?: WorkflowDraftOutdated;
}> => {
  const draft = await stateOfObject(drafted);
  return {
    revision: draft.revision,
    ...(await workflowDraftDefinition(env, drafted.subject.id, draft)),
  };
};

/**
 * `text` as a draft keeps it: its canonical JSON when it parses as JSON,
 * so equal definitions have one text, as a version's stored one does
 * (`CheckedWorkflow.text`); as written otherwise, problems
 * and all, for the agent to see and fix.
 */
const canonicalDraft = (text: string): string => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return text;
  }
  return canonicalText(parsed);
};

/** What a draft whose check couldn't run is answered with (`shown`). */
const uncheckedProblem: WorkflowDefinitionProblem = {
  code: uncheckedProblemCode,
  message: "Saved, but not checked yet: the check couldn't run just now.",
  pointer: "",
  remedy: "Read the draft again in a moment to check it.",
};

/**
 * `source`, at `revision`, as the editor shows it. `definitionProblems`
 * answers the definition's own faults as problems and throws only when
 * it couldn't check: then it is saved, not checked yet, and checked
 * again at the next read or write. A check that was slow to finish
 * (`workflow.build_slow`: the type checker away, stopped at a bound or
 * past its wait) is expected to pass in a moment; anything else (the
 * platform's scope failing, `workflow.build_failed`; the catalog or an
 * App unread, as the save read them already when `permitted` is why; a
 * fault of ours) may not, so it is logged as an error.
 */
const shown = async (
  env: Env,
  by: Acting,
  id: string,
  revision: number,
  source: string,
  {
    permitted,
    outdated,
  }: {
    permitted?: PermittedFunctions | Error;
    outdated?: WorkflowDraftOutdated;
  } = {}
): Promise<WorkflowDraft> => {
  let problems: WorkflowDefinitionProblem[];
  // Checked once: the diagram is drawn from the document the check passed.
  let document: WorkflowDocument | undefined;
  try {
    if (permitted instanceof Error) {
      throw permitted;
    }
    const checked = await definitionProblems(env, by, source, id, {
      read: permitted,
    });
    problems = boundedProblems(checked.problems);
    ({ document } = checked);
  } catch (error) {
    const slow = workflowResourceErrors.codeOf(error) === "workflow.build_slow";
    (slow ? log.warn : log.error)("workflow.draft_unchecked", {
      workflow: id,
      revision,
      ...errorFields(error),
    });
    problems = [uncheckedProblem];
  }
  return {
    revision,
    source,
    problems,
    diagram:
      document === undefined ? null : await drawnFor(env, by, id, document),
    ...(outdated === undefined ? {} : { outdated }),
  };
};

/**
 * The text of `workflow`'s draft, as `requireWorkflowRole` read it for
 * one of its builders, at exactly `revision`, for a test run of
 * it (workflows/candidate-runs.ts): `draft.conflict` once the draft moved
 * past it. It is the text the page and the agent read
 * (`workflowDraftDefinition`). Whether it passes is the run's to check.
 */
export const draftText = async (
  env: Env,
  workflow: Parameters<typeof liveOf>[0] & { id: string },
  revision: number
): Promise<string> => {
  const read = await readText(
    env,
    draftedAt(env, workflow.id, liveOf(workflow))
  );
  if (read.revision !== revision) {
    throw draftErrors.create("draft.conflict");
  }
  return read.source;
};

/** Workflow `id`'s draft, for `by`, who must build it (`WorkflowDraft`). */
export const workflowDraft = async (
  env: Env,
  by: Acting,
  input: unknown
): Promise<WorkflowDraft> => {
  const drafted = await workflowDrafted(env, by, input);
  const { revision, source, outdated } = await readText(env, drafted);
  return await shown(env, by, drafted.subject.id, revision, source, {
    outdated,
  });
};

/**
 * How an edit is written: by a chat's agent (`chat`, which names the turn
 * and code step for the workflow it writes), and admitted.
 */
interface Edit {
  chat?: (subject: ChatSubject) => Promise<ChatWriter>;
  admit?: () => Promise<void>;
}

/**
 * Saves `source` over `revision` into `drafted`, the draft of a workflow
 * `by` may write (`workflowDrafted`, checked by the caller before
 * anything of the text is read, and again right before the write): as their own checkpoint, or the turn of
 * `chat`'s agent's; a text that is the live version's again is no change
 * (apps/drafts/store.ts). The text is kept canonical (`canonicalDraft`), or as
 * written when it isn't JSON, problems and all. `admit`, if given, is
 * the last check before the write. Checked once saved, it answers the
 * draft as the editor shows it, and as its builders see it.
 */
const saveText = async (
  env: Env,
  by: Acting,
  drafted: Drafted,
  { revision, source: given }: { revision: number; source: string },
  { chat, admit }: Edit
): Promise<WorkflowDraft> => {
  // Each App function it calls named as its App names it now: the hint
  // its code's member is named by (workflow-app-functions.ts).
  const named = await withCurrentFunctionNames(env, by, given);
  // A step edit, or a rename, can take the text past what a whole edit
  // may be: refused as that is.
  const { source } = workflowResourceErrors.parse(
    "workflow.resource_invalid",
    workflowDraftEditSchema,
    { revision, source: canonicalDraft(named.source) }
  );
  // The chat's agent's turn and code step, before `admit`.
  const { id } = drafted.subject;
  const writer = await chat?.({ kind: "workflow", id });
  // Checked again right before the write: one who no longer builds it, or
  // a workflow deleted meanwhile, writes nothing.
  const writable = await workflowDrafted(env, by, id);
  await admit?.();
  const draft = await writeToObject(writable, by, {
    revision,
    changes: {},
    definition: source,
    ...(writer === undefined ? {} : { chat: writer }),
  });
  return await shown(env, by, id, draft.revision, source, {
    permitted: named.permitted,
  });
};

/**
 * Saves `input` (`workflowDraftEditSchema`) as workflow `id`'s draft for
 * `by`, who may write it (`workflowDrafted`), over the revision they read
 * (`draft.conflict` otherwise), as `saveText` saves it. Answers the draft
 * as saved.
 */
export const editWorkflowDraft = async (
  env: Env,
  by: Acting,
  workflowInput: unknown,
  input: unknown,
  edit: Edit = {}
): Promise<WorkflowDraft> => {
  const edited = workflowResourceErrors.parse(
    "workflow.resource_invalid",
    workflowDraftEditSchema,
    input
  );
  // Who may write it first: nothing of the text is read for anyone else.
  const drafted = await workflowDrafted(env, by, workflowInput);
  return await saveText(env, by, drafted, edited, edit);
};

/**
 * Inserts or changes one step of workflow `id`'s draft for `by`, who may
 * write it (`workflowStepEditSchema`, workflow-steps.ts): applied to the
 * draft as it is at the revision they read, and saved exactly as
 * `editWorkflowDraft` saves an edit. A chat's agent edits a step through
 * this. Answers the draft as saved, and the edit as parsed (`step`), for
 * its audit.
 */
export const editWorkflowStep = async (
  env: Env,
  by: Acting,
  workflowInput: unknown,
  input: unknown,
  edit: Edit = {}
): Promise<WorkflowDraft & { step: StepEdit }> => {
  const drafted = await workflowDrafted(env, by, workflowInput);
  const { revision, edit: step } = workflowResourceErrors.parse(
    "workflow.resource_invalid",
    workflowStepEditSchema,
    input
  );
  const read = await readText(env, drafted);
  if (read.revision !== revision) {
    throw draftErrors.create("draft.conflict");
  }
  const saved = await saveText(
    env,
    by,
    drafted,
    { revision, source: applyStepEdit(read.source, step) },
    edit
  );
  return { ...saved, step };
};
