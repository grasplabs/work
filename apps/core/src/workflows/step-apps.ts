import { isExpectedError } from "@grasp-os/shared/errors";
import { errorFields, log } from "@grasp-os/shared/log";
import type {
  DiagramApp,
  WorkflowDiagram,
} from "@grasp-os/shared/workflow-diagrams";
import { workflowBindingTargetSchema } from "@grasp-os/shared/workflow-resources";
import type { WorkflowDocument } from "@grasp-os/workflow-schema/format";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { appFor } from "../apps.ts";
import type { Acting } from "../auth/identity.ts";
import {
  permissions,
  workflowBindingApprovals,
  workflowCatalogContracts,
} from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";
import { checkedDocument, workflowDiagram } from "../workflow-diagram.ts";
import type { StepApps } from "../workflow-diagram.ts";

// Which app each `call` step of a workflow acts in, for the person
// reading its diagram: what its card shows the logo and name of. What
// could go wrong, and how it is closed:
//
// - Telling a reader more than they may read: a connection step says
//   only its connection's catalog entry (source and ID), never the
//   connection, its account, its owner or who approved it. Anyone who may
//   open the workflow learns that much already: Integrations lists the
//   connections their workflows use (connection-workflows.ts). An App
//   step says its App's title only to someone who may open that App.
// - Naming an app that doesn't serve the step: a connection is the one an
//   admin's active approval of the step's declaration names, exactly as
//   a start reads it (`servesBinding`: alias, contract key and its
//   fingerprint), through the workflow's own active permission, while
//   connect still has the connection. A declaration nobody approved yet,
//   a revoked approval or permission, or a connection that is gone names
//   none: the card shows its kind. A contract key is the admin's to
//   choose and names no connector, so nothing is read off it.
// - A slow or failed read: connect out of reach draws the steps without
//   their connections' apps, never no diagram.

const none: StepApps = { connections: new Map(), apps: new Map() };

/**
 * The connection each of the workflows' own active connection
 * permissions `ids` is on: a revoked one serves no start, so it serves
 * nothing here either.
 */
export const connectionsOfPermissions = async (
  env: Env,
  ids: readonly string[]
): Promise<Map<string, string>> => {
  if (ids.length === 0) {
    return new Map();
  }
  const rows = await drizzle(env.DB)
    .select({ id: permissions.id, connectionId: permissions.objectId })
    .from(permissions)
    .where(
      and(
        inList(permissions.id, ids),
        eq(permissions.subjectType, "workflow"),
        eq(permissions.objectType, "connection"),
        eq(permissions.status, "active")
      )
    );
  return new Map(rows.map(({ id, connectionId }) => [id, connectionId]));
};

/**
 * The catalog entry of the connection each of `declared`'s aliases (alias
 * to contract key) is served by in workflow `id`, as an admin approved it.
 */
const connectionApps = async (
  env: Env,
  id: string,
  declared: ReadonlyMap<string, string>
): Promise<Map<string, DiagramApp>> => {
  if (declared.size === 0) {
    return new Map();
  }
  const approved = await drizzle(env.DB)
    .select({
      alias: workflowBindingApprovals.alias,
      contractId: workflowBindingApprovals.contractId,
      target: workflowBindingApprovals.target,
    })
    .from(workflowBindingApprovals)
    // The declaration's fingerprint is its key's: a key's contract never
    // changes (workflow-catalog.ts).
    .innerJoin(
      workflowCatalogContracts,
      and(
        eq(workflowCatalogContracts.key, workflowBindingApprovals.contractId),
        eq(
          workflowCatalogContracts.fingerprint,
          workflowBindingApprovals.fingerprint
        )
      )
    )
    .where(
      and(
        eq(workflowBindingApprovals.workflowResourceId, id),
        eq(workflowBindingApprovals.kind, "connector"),
        // Written out, not bound, as `servesBinding` has it: the index of
        // active approvals is then used.
        eq(workflowBindingApprovals.status, sql`'active'`),
        inList(workflowBindingApprovals.alias, [...declared.keys()])
      )
    );
  const permissionOf = new Map<string, string>();
  for (const { alias, contractId, target } of approved) {
    const parsed = workflowBindingTargetSchema.safeParse(JSON.parse(target));
    if (
      declared.get(alias) === contractId &&
      parsed.data?.kind === "connector"
    ) {
      permissionOf.set(alias, parsed.data.permissionId);
    }
  }
  const connectionOf = await connectionsOfPermissions(env, [
    ...new Set(permissionOf.values()),
  ]);
  const connectionIds = [...new Set(connectionOf.values())];
  if (connectionIds.length === 0) {
    return new Map();
  }
  let owners;
  try {
    owners = await env.CONNECT.connectionOwners(connectionIds);
  } catch (error) {
    log.warn("workflow.step_apps_unread", errorFields(error));
    return new Map();
  }
  const entryOf = new Map(
    owners
      .filter(({ status }) => status !== "disconnected")
      .map(({ id: connection, source, provider }) => [
        connection,
        { kind: "connection", source, id: provider } as const,
      ])
  );
  const apps = new Map<string, DiagramApp>();
  for (const [alias, permission] of permissionOf) {
    const connection = connectionOf.get(permission);
    const entry =
      connection === undefined ? undefined : entryOf.get(connection);
    if (entry !== undefined) {
      apps.set(alias, entry);
    }
  }
  return apps;
};

/** The title of each App `document` calls, by alias, that `by` may open. */
const appTitles = async (
  env: Env,
  by: Acting,
  document: WorkflowDocument
): Promise<Map<string, DiagramApp>> => {
  const titles = new Map<string, DiagramApp>();
  await Promise.all(
    Object.entries(document.permissions?.apps ?? {}).map(
      async ([alias, { app }]) => {
        try {
          const { name } = await appFor(env, by, app, "user");
          titles.set(alias, { kind: "app", title: name });
        } catch (error) {
          // One they can't open, or that is gone: not named.
          if (!isExpectedError(error)) {
            throw error;
          }
        }
      }
    )
  );
  return titles;
};

/**
 * The diagram of `source`, a document of workflow `id`, as `by` reads it:
 * each `call` step with the app it acts in, as far as they may know it.
 */
export const drawnFor = async (
  env: Env,
  by: Acting,
  id: string,
  source: string
): Promise<WorkflowDiagram> => {
  const document = checkedDocument(source);
  if (document === undefined) {
    return workflowDiagram(document, none);
  }
  const declared = new Map(
    Object.entries(document.permissions?.connections ?? {}).map(
      ([alias, { contract }]) => [alias, contract]
    )
  );
  const [connections, apps] = await Promise.all([
    connectionApps(env, id, declared),
    appTitles(env, by, document),
  ]);
  return workflowDiagram(document, { connections, apps });
};
