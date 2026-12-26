import { bindingTargetSchema } from "@grasp-os/shared/binding-approvals";
import { isExpectedError } from "@grasp-os/shared/errors";
import { errorFields, log } from "@grasp-os/shared/log";
import type { Identity } from "@grasp-os/shared/rpc";
import type {
  DiagramApp,
  WorkflowDiagram,
} from "@grasp-os/shared/workflow-diagrams";
import type { WorkflowDocument } from "@grasp-os/workflow-schema/format";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { appFor } from "../apps.ts";
import type { Acting } from "../auth/identity.ts";
import { catalogListing } from "../connections/connections.ts";
import { connectionAccessOf } from "../connections/owners.ts";
import {
  permissions,
  bindingApprovals,
  workflowResources,
  workflowCatalogContracts,
} from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";
import { teammatesNow } from "../teammate-access.ts";
import { workflowDiagram } from "../workflow-diagram.ts";
import type { StepApps } from "../workflow-diagram.ts";

// Which app each `call` step of a workflow acts in, for the person
// reading its diagram: what its card shows the logo and name of. What
// could go wrong, and how it is closed:
//
// - Telling a reader more than they may read: a connection step says
//   only its connection's catalog entry (source and ID), never the
//   connection, its account, its owner or who approved it; and only an
//   entry the reader's own catalog lists (`connections.catalog`: one an
//   admin hid, to admins alone), of a shared connection or their own. A
//   step on someone else's personal connection names nothing. An App step
//   says its App's title only to someone who may open that App, as
//   opening it decides (`appFor`). A Soul's name and look are every
//   colleague's to see, and no guest's nor Grasp staff's, as on its page.
// - Naming an app that doesn't serve the step: a connection is the one an
//   admin's active approval of the step's declaration names, exactly as
//   a start reads it (`servesBinding`: alias, contract key and its
//   fingerprint), through the workflow's own active permission, while
//   connect still has the connection. A declaration nobody approved yet,
//   a revoked approval or permission, or a connection that is gone names
//   none: the card shows its kind. A contract key is the admin's to
//   choose and names no connector, so nothing is read off it.
// - A slow or failed read: connect out of reach draws the steps without
//   their connections' apps or the Apps' titles, never no diagram.

const none: StepApps = {
  connections: new Map(),
  apps: new Map(),
  teammates: new Map(),
};

/** Who reads a drawing: a member, or a guest (organization/guest-access.ts). */
type Reader = Acting & Pick<Identity, "guest">;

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
  by: Reader,
  id: string,
  declared: ReadonlyMap<string, string>,
  version?: number
): Promise<Map<string, DiagramApp>> => {
  // A guest is told no connection of the company's.
  if (declared.size === 0 || by.guest === true) {
    return new Map();
  }
  const approved = await drizzle(env.DB)
    .select({
      alias: bindingApprovals.alias,
      contractId: bindingApprovals.contractId,
      target: bindingApprovals.target,
    })
    .from(bindingApprovals)
    .innerJoin(
      workflowResources,
      and(
        eq(workflowResources.id, bindingApprovals.subjectId),
        eq(
          bindingApprovals.reviewedVersion,
          version ?? workflowResources.currentVersion
        )
      )
    )
    // The declaration's fingerprint is its key's: a key's contract never
    // changes (workflow-catalog.ts).
    .innerJoin(
      workflowCatalogContracts,
      and(
        eq(workflowCatalogContracts.key, bindingApprovals.contractId),
        eq(
          workflowCatalogContracts.fingerprint,
          bindingApprovals.declarationHash
        )
      )
    )
    .where(
      and(
        eq(bindingApprovals.subjectType, "workflow"),
        eq(bindingApprovals.subjectId, id),
        eq(bindingApprovals.kind, "connector"),
        // Written out, not bound, as `servesBinding` has it: the index of
        // active approvals is then used.
        eq(bindingApprovals.status, sql`'active'`),
        inList(bindingApprovals.alias, [...declared.keys()])
      )
    );
  const permissionOf = new Map<string, string>();
  for (const { alias, contractId, target } of approved) {
    const parsed = bindingTargetSchema.safeParse(JSON.parse(target));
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
  let listedTo;
  try {
    [owners, { listedTo }] = await Promise.all([
      connectionAccessOf(env, connectionIds),
      // As their catalog lists entries to them.
      catalogListing(env, by.role),
    ]);
  } catch (error) {
    log.warn("workflow.step_apps_unread", errorFields(error));
    return new Map();
  }
  const entryOf = new Map(
    owners
      .filter(
        ({ status, ownerUserId, source, provider }) =>
          status !== "disconnected" &&
          (ownerUserId === null || ownerUserId === by.userId) &&
          listedTo(source, provider)
      )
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

/**
 * The title of each App `document` calls, by alias, that `by` may open.
 * Each App is checked once, however many aliases name it, as opening it
 * checks it (`appFor`): the batched reads that list many Apps at once
 * (`appsFoundBy`, `appsReadableBy`) leave out a guest's rules.
 */
const appTitles = async (
  env: Env,
  by: Reader,
  document: WorkflowDocument
): Promise<Map<string, DiagramApp>> => {
  const called = Object.entries(document.bindings?.apps ?? {});
  const titleOf = new Map<string, DiagramApp>();
  await Promise.all(
    [...new Set(called.map(([, { app }]) => app))].map(async (app) => {
      try {
        const { name } = await appFor(env, by, app, "user");
        titleOf.set(app, { kind: "app", title: name });
      } catch (error) {
        // One they can't open, or that is gone, is not named; one not read
        // is not named either, and the drawing still comes.
        if (!isExpectedError(error)) {
          log.warn("workflow.step_app_title_unread", errorFields(error));
        }
      }
    })
  );
  const titles = new Map<string, DiagramApp>();
  for (const [alias, { app }] of called) {
    const title = titleOf.get(app);
    if (title !== undefined) {
      titles.set(alias, title);
    }
  }
  return titles;
};

/** The name and look of each Soul `document` asks, by alias, for a colleague. */
const teammatesOf = async (
  env: Env,
  by: Reader,
  document: WorkflowDocument
): Promise<Map<string, DiagramApp>> => {
  const asked = Object.entries(document.bindings?.teammates ?? {});
  if (asked.length === 0 || by.guest === true || by.staff) {
    return new Map();
  }
  const found = await teammatesNow(
    env,
    asked.map(([, { teammate }]) => teammate)
  );
  return new Map(
    asked.flatMap(([alias, { teammate }]) =>
      found.flatMap(({ teammateId, name, hue, shape, variant }) =>
        teammateId === teammate
          ? [
              [
                alias,
                { kind: "teammate", teammateId, name, hue, shape, variant },
              ],
            ]
          : []
      )
    )
  );
};

/**
 * The diagram of `document`, a checked document of workflow `id` (none for
 * text that doesn't pass the format), as `by` reads it: each `call` step
 * with the app it acts in, as far as they may know it.
 */
export const drawnFor = async (
  env: Env,
  by: Reader,
  id: string,
  document: WorkflowDocument | undefined,
  version?: number
): Promise<WorkflowDiagram> => {
  if (document === undefined) {
    return workflowDiagram(document, none);
  }
  const declared = new Map(
    Object.entries(document.bindings?.connectors ?? {}).map(
      ([alias, { contract }]) => [alias, contract]
    )
  );
  const [connections, apps, teammates] = await Promise.all([
    connectionApps(env, by, id, declared, version),
    appTitles(env, by, document),
    teammatesOf(env, by, document),
  ]);
  return workflowDiagram(document, { connections, apps, teammates });
};
