import { draftErrors } from "@grasp-os/shared/drafts";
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
} from "@grasp-os/shared/workflow-resources";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";

import type { Acting } from "./auth/identity.ts";
import type { ChatWriter, Live, Who } from "./draft-store.ts";
import { callObject, draftWatch } from "./durable-objects.ts";
import { filesOfObject, writeToObject } from "./object-drafts.ts";
import type { Drafted, Publishable } from "./object-drafts.ts";
import { withCurrentFunctionNames } from "./workflow-app-functions.ts";
import type { PermittedFunctions } from "./workflow-app-functions.ts";
import { madeLiveOf } from "./workflow-publish.ts";
import {
  definitionProblems,
  requireWorkflowRole,
  workflowFile,
} from "./workflow-resources.ts";
import { applyStepEdit } from "./workflow-steps.ts";
import { drawnFor } from "./workflows/step-apps.ts";

// A workflow's draft as its editor and its builders' agents write it
// (platform specification 13.10 and 22.7): one file, `workflow.json`,
// kept in the workflow's own draft object (draft-watch.ts, the store
// draft-store.ts), whose revisions, conflicts, checkpoints and audit are
// the store's. Every call is let in here first (`workflowDrafted`), with
// what is live of the workflow as that check read it. Nothing runs a
// draft but a test run of an exact revision (workflows/candidate-runs.ts);
// a person publishes it (publish.ts, workflow-publish.ts).
//
// Threat model, and how each is closed:
//
// - Two editors, or an editor and an agent, at once: every edit names the
//   revision it read, and the second of two made from one read is
//   refused (`draft.conflict`), never merged (drafts.ts).
// - Text that doesn't pass: saved all the same, as a draft may be
//   incomplete, with what the profile and the catalog say of it, read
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
 * The draft of a workflow with no version that nobody wrote yet: one that
 * passes, with no steps.
 */
const starterDefinition = `${JSON.stringify(
  { $schema: workflowSchemaUrl, steps: [] },
  null,
  2
)}\n`;

/**
 * A workflow as its draft's object follows it (draft-store.ts `Live`):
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
export const draftedAt = (env: Env, id: string, live: Live): Publishable => {
  const subject = { kind: "workflow" as const, id };
  return {
    subject,
    live,
    object: () => draftWatch(env, subject.id),
    madeLive: (version, revision, by, made) =>
      madeLiveOf(env, id, version, revision, by, made),
  };
};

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
): Promise<Publishable> => {
  const workflow = await requireWorkflowRole(env, by, input, "builder");
  return draftedAt(env, workflow.id, liveOf(workflow));
};

/** The text of a workflow's draft: its `workflow.json`. */
const textOf = (files: Readonly<Record<string, string>>): string =>
  files[workflowFile] ?? starterDefinition;

/** The draft of `drafted` and its text. */
const readText = async (
  drafted: Drafted
): Promise<{ revision: number; source: string }> => {
  const { revision, files } = await filesOfObject(drafted);
  return { revision, source: textOf(files) };
};

/**
 * A written draft of workflow `id` passed its check with a step at least:
 * its draft's object keeps that it was ready once (draft-store.ts
 * `markReady`), so its page shows its canvas from now on, whatever a
 * later build leaves. One that couldn't be told is told by the next check
 * that passes.
 */
const markedReady = async (env: Env, id: string): Promise<void> => {
  try {
    await callObject(async () => {
      await draftWatch(env, id).markReady();
    });
  } catch (error) {
    log.warn("workflow.ready_untold", { workflow: id, ...errorFields(error) });
  }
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
  permitted?: PermittedFunctions | Error
): Promise<WorkflowDraft> => {
  let problems: WorkflowDefinitionProblem[];
  try {
    if (permitted instanceof Error) {
      throw permitted;
    }
    problems = boundedProblems(
      await definitionProblems(env, by, source, id, permitted)
    );
  } catch (error) {
    const slow = workflowResourceErrors.codeOf(error) === "workflow.build_slow";
    (slow ? log.warn : log.error)("workflow.draft_unchecked", {
      workflow: id,
      revision,
      ...errorFields(error),
    });
    problems = [uncheckedProblem];
  }
  const diagram =
    problems.length === 0 ? await drawnFor(env, by, id, source) : null;
  // Ready once it passes and does something: an empty one passes too.
  if (revision > 0 && diagram !== null && diagram.tasks.length > 0) {
    await markedReady(env, id);
  }
  return { revision, source, problems, diagram };
};

/**
 * The text of `workflow`'s draft, as `requireWorkflowRole` read it for
 * one of its builders, at exactly `revision`, for a test run of
 * it (workflows/candidate-runs.ts): `draft.conflict` once the draft moved
 * past it. Whether it passes is the run's to check.
 */
export const draftText = async (
  env: Env,
  workflow: Parameters<typeof liveOf>[0] & { id: string },
  revision: number
): Promise<string> => {
  const read = await readText(draftedAt(env, workflow.id, liveOf(workflow)));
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
  const { revision, source } = await readText(drafted);
  return await shown(env, by, drafted.subject.id, revision, source);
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
 * Saves `source` over `revision` into the draft of the workflow `input`
 * names for `by`: as their own checkpoint, or the turn of `chat`'s
 * agent's; a text that is the live version's again is no change
 * (draft-store.ts). The text is kept as written, problems and all. Who
 * may write it is checked last, right before the write is sent
 * (`workflowDrafted`), then `admit`, if given. Checked once saved, it
 * answers the draft as the editor shows it, and as its builders see it.
 */
const saveText = async (
  env: Env,
  by: Acting,
  input: unknown,
  { revision, source: given }: { revision: number; source: string },
  { chat, admit }: Edit
): Promise<WorkflowDraft> => {
  if (typeof input !== "string") {
    throw workflowResourceErrors.create("workflow.resource_unavailable");
  }
  // Each App function it calls named as its App names it now: the hint
  // its code's member is named by (workflow-app-functions.ts).
  const { source, permitted } = await withCurrentFunctionNames(env, by, given);
  const drafted = await workflowDrafted(env, by, input);
  // The chat's agent's turn and code step, before `admit`, which stays
  // the last check before the write.
  const writer = await chat?.({ kind: "workflow", id: drafted.subject.id });
  await admit?.();
  const draft = await writeToObject(drafted, by, {
    revision,
    changes: { [workflowFile]: source },
    ...(writer === undefined ? {} : { chat: writer }),
  });
  return await shown(env, by, input, draft.revision, source, permitted);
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
  return await saveText(env, by, workflowInput, edited, edit);
};

/**
 * Inserts or changes one step of workflow `id`'s draft for `by`, who may
 * write it (`workflowStepEditSchema`, workflow-steps.ts): applied to the
 * draft as it is at the revision they read, and saved exactly as
 * `editWorkflowDraft` saves an edit. A chat's agent edits a step through
 * this.
 */
export const editWorkflowStep = async (
  env: Env,
  by: Acting,
  workflowInput: unknown,
  input: unknown,
  edit: Edit = {}
): Promise<WorkflowDraft> => {
  const drafted = await workflowDrafted(env, by, workflowInput);
  const { revision, edit: step } = workflowResourceErrors.parse(
    "workflow.resource_invalid",
    workflowStepEditSchema,
    input
  );
  const read = await readText(drafted);
  if (read.revision !== revision) {
    throw draftErrors.create("draft.conflict");
  }
  return await saveText(
    env,
    by,
    drafted.subject.id,
    { revision, source: applyStepEdit(read.source, step) },
    edit
  );
};
