import { bindingTargetSchema } from "@grasp-os/shared/binding-approvals";
import type {
  ConnectionWorkflow,
  ConnectionWorkflows,
} from "@grasp-os/shared/workflows";
import { and, eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import type { Member } from "../auth/identity.ts";
import { servesRecordedBinding } from "../bindings/approvals.ts";
import {
  sdkResourceBindings,
  bindingApprovals,
  workflowResources,
} from "../db/core/schema.ts";
import { listWorkflowResources } from "../workflow-resources.ts";
import { connectionsOfPermissions } from "./step-apps.ts";

// Which independent workflows use each connection, for Integrations: each
// whose current version declares a connector binding that an active
// approval serves through the workflow's own active permission on it, as
// Grasp's admin reads what workflows need (staff/integrations.ts). Only the
// workflows the person can open (`listWorkflowResources`).

/** A binding the current version of a live workflow declares, with its approval's target, if any. */
export interface DeclaredBinding {
  workflowId: string;
  workflowName: string;
  alias: string;
  /** The approved target's permission; null while no approval serves it. */
  permissionId: string | null;
}

/**
 * Every connector binding the current version of each live workflow
 * declares, with the permission its active approval names, where an
 * admin approved one for that very declaration (`approvalServing`).
 */
export const connectorBindingsOf = async (
  env: Env
): Promise<DeclaredBinding[]> => {
  const rows = await drizzle(env.DB)
    .select({
      workflowId: workflowResources.id,
      workflowName: workflowResources.name,
      alias: sdkResourceBindings.alias,
      target: bindingApprovals.target,
    })
    .from(sdkResourceBindings)
    .innerJoin(
      workflowResources,
      and(
        eq(sdkResourceBindings.resourceId, workflowResources.id),
        eq(
          sdkResourceBindings.resourceVersion,
          workflowResources.currentVersion
        )
      )
    )
    .leftJoin(bindingApprovals, servesRecordedBinding("workflow"))
    .where(
      and(
        eq(sdkResourceBindings.kind, "connector"),
        isNull(workflowResources.deletedAt)
      )
    );
  return rows.map(({ target, ...binding }) => {
    const approved =
      target === null
        ? undefined
        : bindingTargetSchema.safeParse(JSON.parse(target)).data;
    return {
      ...binding,
      permissionId:
        approved?.kind === "connector" ? approved.permissionId : null,
    };
  });
};

/** The independent workflows that use each connection, by their IDs. */
const independentWorkflowUses = async (
  env: Env
): Promise<Map<string, Set<string>>> => {
  const bindings = await connectorBindingsOf(env);
  const connections = await connectionsOfPermissions(env, [
    ...new Set(bindings.flatMap(({ permissionId }) => permissionId ?? [])),
  ]);
  const uses = new Map<string, Set<string>>();
  for (const { workflowId, permissionId } of bindings) {
    const connectionId =
      permissionId === null ? undefined : connections.get(permissionId);
    if (connectionId !== undefined) {
      const using = uses.get(connectionId) ?? new Set();
      using.add(workflowId);
      uses.set(connectionId, using);
    }
  }
  return uses;
};

/**
 * Every connection a workflow `by` can open uses, with those workflows by
 * name.
 */
export const connectionWorkflows = async (
  env: Env,
  by: Member
): Promise<ConnectionWorkflows[]> => {
  const uses = await independentWorkflowUses(env);
  const resources = uses.size === 0 ? [] : await listWorkflowResources(env, by);
  return [...uses].flatMap(([connectionId, using]) => {
    const workflows: ConnectionWorkflow[] = resources
      .filter(({ id }) => using.has(id))
      .map(({ id, name, title }) => ({ id, name, title }));
    return workflows.length === 0 ? [] : [{ connectionId, workflows }];
  });
};
