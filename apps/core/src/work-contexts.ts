import { permissionErrors } from "@grasp-os/shared/permissions";
import type { Authority, WorkContext } from "@grasp-os/shared/permissions";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { chatAgentId } from "./agent-scope.ts";
import { memberMayAct } from "./auth/membership-sql.ts";
import {
  apps,
  teammateRuns,
  teammatePrincipals,
  workflowResourceRuns,
} from "./db/core/schema.ts";
import { conversation } from "./durable-objects.ts";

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
  | "DB"
  | "CHAT_SESSIONS"
  | "CHANNEL_CONVERSATIONS"
  | "DURABLE_OBJECT_JURISDICTION"
>;

const contextInvalid = () =>
  permissionErrors.create("permission.context_invalid");

const requireTeammateRun = async (
  env: WorkContextEnv,
  authority: Authority,
  id: string
) => {
  const { subject } = authority;
  const { autonomous } = authority;
  if (
    authority.mode !== "autonomous" ||
    !autonomous ||
    subject.type !== "agent" ||
    subject.agentId !== autonomous.principal.id
  ) {
    throw contextInvalid();
  }
  const found = await drizzle(env.DB)
    .select({ id: teammateRuns.id })
    .from(teammateRuns)
    .innerJoin(
      teammatePrincipals,
      eq(teammateRuns.principal, teammatePrincipals.id)
    )
    .where(
      and(
        eq(teammateRuns.id, id),
        eq(teammateRuns.principal, subject.agentId),
        eq(teammatePrincipals.sponsor, authority.onBehalfOf),
        memberMayAct(teammatePrincipals.sponsor),
        eq(teammatePrincipals.status, "active"),
        eq(teammateRuns.generation, autonomous.generation),
        eq(teammatePrincipals.generation, autonomous.generation),
        eq(teammateRuns.status, "running")
      )
    )
    .get();
  if (!found) {
    throw contextInvalid();
  }
};
/**
 * Refuses `context` as `permission.context_invalid` when `authority` can't
 * work in it, or it doesn't exist: an App that isn't the App `authority`
 * names or isn't in the registry, a run that isn't one of the workflow
 * `authority` names, or a chat its object doesn't hold, or for any agent
 * but the platform's assistant, whichever object holds it (a person's own,
 * say).
 */
export const requireWorkContext = async (
  env: WorkContextEnv,
  authority: Authority,
  context: WorkContext
): Promise<void> => {
  const { subject } = authority;
  if (context.type === "teammate") {
    await requireTeammateRun(env, authority, context.runId);
    return;
  }
  if (authority.mode === "autonomous") {
    throw contextInvalid();
  }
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
  // A person's Home is always there: only the platform's assistant works on
  // it, for them alone (home-calls.ts).
  if (context.type === "home") {
    if (subject.agentId !== chatAgentId) {
      throw contextInvalid();
    }
    return;
  }
  // Every chat runs as the platform's assistant, and no other agent works
  // in one (chat-turn.ts `turnScopeOf`).
  if (
    subject.agentId !== chatAgentId ||
    !(await conversation(env, context).holdsChat())
  ) {
    throw contextInvalid();
  }
};
