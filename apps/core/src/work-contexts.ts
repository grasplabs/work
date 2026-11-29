import { permissionErrors } from "@grasp-os/shared/permissions";
import type { Authority, WorkContext } from "@grasp-os/shared/permissions";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { apps, workflowResourceRuns } from "./db/core/schema.ts";
import { workspace } from "./durable-objects.ts";

// Where an App, agent or workflow works (`WorkContext`): a chat, an App,
// or a run of an independent workflow. The host sets it, like the
// authority, and core checks it wherever it lets work out of core: where
// it makes the capability for connect (bindings.ts), in the model
// gateway (model-rules.ts), and before a held action is shown as safe to
// confirm (pending-actions.ts). Each kind is its own work's alone: a chat
// its agent's, an App its own, a run its workflow's.

/** What checking a context needs of core's env. */
export type WorkContextEnv = Pick<
  Env,
  "DB" | "WORKSPACES" | "DURABLE_OBJECT_JURISDICTION"
>;

const contextInvalid = () =>
  permissionErrors.create("permission.context_invalid");

/**
 * Refuses `context` as `permission.context_invalid` when `authority` can't
 * work in it, or it doesn't exist: an App that isn't the App `authority`
 * names or isn't in the registry, a run that isn't one of the workflow
 * `authority` names, or a chat that isn't the agent's of `authority`, as
 * the chat stored it, whichever object holds it (a person's own, say).
 */
export const requireWorkContext = async (
  env: WorkContextEnv,
  authority: Authority,
  context: WorkContext
): Promise<void> => {
  const { subject } = authority;
  if (context.type === "workflowRun") {
    if (
      subject.type !== "workflow" ||
      subject.workflowId !== context.workflowId
    ) {
      throw contextInvalid();
    }
    const found = await drizzle(env.DB)
      .select({ id: workflowResourceRuns.id })
      .from(workflowResourceRuns)
      .where(
        and(
          eq(workflowResourceRuns.id, context.runId),
          eq(workflowResourceRuns.workflowResourceId, context.workflowId)
        )
      )
      .get();
    if (found === undefined) {
      throw contextInvalid();
    }
    return;
  }
  if (context.type === "app") {
    if (subject.type !== "app" || subject.appId !== context.appId) {
      throw contextInvalid();
    }
    const found = await drizzle(env.DB)
      .select({ id: apps.id })
      .from(apps)
      .where(eq(apps.id, context.appId))
      .get();
    if (!found) {
      throw contextInvalid();
    }
    return;
  }
  if (subject.type !== "agent") {
    throw contextInvalid();
  }
  const chat = await workspace(env, context.workspaceId).chatState(
    context.chatId
  );
  if (chat === undefined || chat.agentId !== subject.agentId) {
    throw contextInvalid();
  }
};
