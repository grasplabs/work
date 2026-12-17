import { brainCatalog, isWorkflowBrainAction } from "@grasp-os/runtime/brain";
import { delegateActorOf } from "@grasp-os/shared/audit";
import { permissionIdSchema } from "@grasp-os/shared/ids";
import type { Json } from "@grasp-os/shared/json";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import type { BrainAction } from "@grasp-os/workflow-schema/format";

import { markBrainOutsideRead } from "../app-provenance.ts";
import { markBrainReadByDefault, readBoundBrain } from "../resource-brain.ts";
import {
  brainDefaultId,
  runAuthority,
  runContext,
} from "./resource-authority.ts";
import type { CallingRun, FrozenCatalogBinding } from "./resource-authority.ts";
import { recordRunMemories, recordRunVersions } from "./run-evidence.ts";

// A run's recall of the Brain (`ctx.brain.<alias>.recall`), and its
// skills (`ctx.brain.<alias>.skills.select` and `.read`), one of its
// named calls (resource-calls.ts, `makeCall`): its binding frozen at the
// start, its authority decided again first, its receipts kept. The
// binding names the workflow's own `{ type: "platform" }` permission to
// read the Brain, which `recallFor` checks again as it recalls, for the
// person the run acts for (who started it, or whoever created the trigger
// or schedule that started it), still a member, and of only what
// everyone in the company may read: the same request, checks and pack as
// an App's action (threat model on GRA-1731). What it hands the run is pinned with the run
// (run-evidence.ts). Its entities (`entities.get`, `entities.find`) are an
// App's too (threat model on GRA-1837): read as the company alone, the
// versions a card's memories and every name handed on rest on pinned with
// the run as a pack's are.

/** A brain call, as a run's step asks it. */
export interface BrainCall {
  readonly operation: BrainAction;
  readonly arguments: Json;
}

/** Reject an unknown operation before looking up its request or result. */
const workflowOperation = ({ operation }: BrainCall) => {
  if (!isWorkflowBrainAction(operation)) {
    throw workflowResourceErrors.create("workflow.call_invalid", {
      issues: ["operation: The Brain has no such action."],
    });
  }
  return brainCatalog[operation];
};

/** A test run checks the same request as the live operation before using a fixture. */
export const requireBrainRequest = (call: BrainCall): void => {
  const { input, inputIssue } = workflowOperation(call);
  if (!input.safeParse(call.arguments).success) {
    throw workflowResourceErrors.create("workflow.call_invalid", {
      issues: [inputIssue],
    });
  }
};

/** A fixture must return exactly what the SDK hands to a live caller. */
export const requireBrainAnswer = (call: BrainCall, answer: unknown): void => {
  const { output, outputIssue } = workflowOperation(call);
  if (!output.safeParse(answer).success) {
    throw workflowResourceErrors.create("workflow.call_invalid", {
      issues: [outputIssue],
    });
  }
};

/**
 * Makes call `call` of `run` through `binding`, its authority already
 * decided again (`makeCall`): what the Brain answers, as JSON.
 */
export const callBrain = async (
  env: Env,
  run: CallingRun,
  binding: FrozenCatalogBinding,
  call: BrainCall
): Promise<Json> => {
  const { target } = binding;
  if (target.kind !== "brain" || !isWorkflowBrainAction(call.operation)) {
    throw workflowResourceErrors.create("workflow.call_denied");
  }
  const authority = runAuthority(run);
  // What is read is pinned under the permission it came through: the
  // reserved one for the Brain's reads by default (GRA-2228).
  const permissionId = permissionIdSchema.parse(target.permissionId);
  // Which reads the Brain by default, with no grant, as the company alone:
  // the workflow marked first, as an App is, which widens what every App
  // holding its data may hold (resource-brain.ts `markBrainReadByDefault`).
  const byDefault = target.permissionId === brainDefaultId;
  if (byDefault) {
    await markBrainReadByDefault(
      env,
      { type: "workflow", id: run.workflowId },
      delegateActorOf(authority)
    );
  }
  const reader = byDefault
    ? { permissionId: null, byDefault: true as const }
    : { permissionId };
  // Marked, for good, when what it is handed rests on what the Brain kept
  // of a connection, so an App it writes to is too, through the grants
  // between them (app-provenance.ts `markBrainOutsideRead`, `heldBy`).
  const workflow = { type: "workflow" as const, id: run.workflowId };
  return await readBoundBrain(
    env,
    {
      authority,
      context: runContext(run),
      ...reader,
      actor: delegateActorOf(authority),
      target: { type: "workflow_run", id: run.runId },
      // Pin the sources and memories a run was handed so it can no longer
      // share its results once a source or memory is revoked or erased.
      keep: async (versions, memories) => {
        await markBrainOutsideRead(env, workflow, versions);
        await recordRunVersions(env, run.runId, permissionId, versions);
        await recordRunMemories(env, run.runId, permissionId, memories);
      },
      keepSkills: async (versions) => {
        await recordRunVersions(env, run.runId, permissionId, versions);
      },
    },
    call.operation,
    call.arguments
  );
};
