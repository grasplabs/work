import { typeCheckerName } from "@grasp-os/compiler";
import type { LiveVersion } from "@grasp-os/shared/drafts";
import type { Identity } from "@grasp-os/shared/rpc";
import type { WorkflowResourceVersion } from "@grasp-os/shared/workflow-resources";
import { env as testEnv } from "cloudflare:workers";

import type { Acting } from "../src/auth/identity.ts";
import { memberOf } from "../src/auth/identity.ts";
import { publish, restoreVersion } from "../src/publish.ts";
import { editWorkflowDraft, workflowDraft } from "../src/workflow-editor.ts";
import { workflowKind, workflowVersion } from "../src/workflow-resources.ts";

/**
 * A step that does nothing, a loop over no items: for a workflow that
 * only answers from its args, as a published workflow has a step after
 * its start.
 */
export const idleStep = {
  id: "idle",
  type: "forEach",
  items: { $expr: "[]" },
  do: [],
} as const;

/**
 * Publishes `definition` as workflow `id`'s next version for `by`, as a
 * person does in Grasp, in core: written into its draft over the
 * revision read, then the draft published (publish.ts). Answers the
 * version made live.
 */
export const publishDefinition = async (
  env: Env,
  by: Acting,
  id: string,
  definition: string
): Promise<WorkflowResourceVersion> => {
  // A person as a session names them: what publishing records.
  const person: Acting & Identity = {
    email: `${by.userId}@example.test`,
    name: by.userId,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    ...by,
  };
  const { revision } = await workflowDraft(env, person, id);
  await editWorkflowDraft(env, person, id, { revision, source: definition });
  const live = await publish(env, workflowKind, person, id, revision + 1);
  return await workflowVersion(env, person, id, live.version);
};

/**
 * Publishes `definition` as workflow `id`'s next version for the member
 * `userId` names, as `publishDefinition` does: for a person signed in in
 * a test, with their role and teams as core reads them.
 */
export const publishAs = async (
  { userId }: { userId: string },
  id: string,
  definition: string
): Promise<WorkflowResourceVersion> => {
  const by = await memberOf(testEnv, userId);
  if (by === undefined) {
    throw new Error(`Expected ${userId} to be a member`);
  }
  return await publishDefinition(testEnv, by, id, definition);
};

/**
 * Makes version `version` of workflow `id` live again as a person does in
 * Grasp: restored as the draft (`versions.restore`), then published as
 * the next version. Answers the version made live.
 */
export const republish = async (
  env: Env,
  by: Identity,
  id: string,
  version: number
): Promise<LiveVersion> => {
  const { revision } = await workflowDraft(env, by, id);
  const restored = await restoreVersion(
    env,
    workflowKind,
    by,
    id,
    version,
    revision
  );
  return await publish(env, workflowKind, by, id, restored.revision);
};

/**
 * Core's Loader with the type checker's isolate unable to start, every
 * other isolate as it is: the outside system a draft's check needs.
 */
export const checkerDown = (loader: Env["LOADER"]): Env["LOADER"] => ({
  get: (name, code) => {
    // Its name as the Loader is asked for it, quieted (shared/quiet-loader.ts).
    if (name?.startsWith(typeCheckerName) === true) {
      throw new Error("The type checker can't start");
    }
    return loader.get(name, code);
  },
  load: (code) => loader.load(code),
});
