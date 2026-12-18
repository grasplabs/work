import type { ConnectionOwner } from "@grasp-os/shared/connect";
import { isExpectedError } from "@grasp-os/shared/errors";
import { errorFields, log } from "@grasp-os/shared/log";
import type { ConnectionLabel, Permission } from "@grasp-os/shared/permissions";
import { isAdmin } from "@grasp-os/shared/roles";
import { drizzle } from "drizzle-orm/d1";

import { agentNamesOf } from "./agents.ts";
import { appsFoundBy, appsReadableBy } from "./app-access.ts";
import type { Member } from "./auth/identity.ts";
import { connectionOwnersOf } from "./connection-owners.ts";
import { workflowResources } from "./db/core/schema.ts";
import { inList } from "./db/d1.ts";
import { listPermissions } from "./permissions.ts";
import {
  requireTriggerManager,
  triggerSummaries,
} from "./trigger-resources.ts";
import { requireWorkflowRole } from "./workflow-resources.ts";

// The permissions a person may see: the one filter every reader of them
// goes by (the permissions API, a version's review), so none shows more
// than another.

/** Whether `check` lets `by` in: an expected refusal means it doesn't. */
const lets = async (check: () => Promise<unknown>): Promise<boolean> => {
  try {
    await check();
    return true;
  } catch (error) {
    if (isExpectedError(error)) {
      return false;
    }
    throw error;
  }
};

/** Each resource's answer, by its kind and ID, for one listing. */
type Answers = Map<string, Promise<boolean>>;

/**
 * Whether `by` may see the independent resources `permission` names (its
 * workflow or trigger subject; its workflow object): an admin sees
 * every one; anyone else those they have a role in or manage, each as its
 * own registry decides it. Each resource is asked once per listing
 * (`answers`), however many of its permissions are listed, revoked ones
 * included.
 */
const resourcesOpen = async (
  env: Env,
  by: Member,
  { subject, object }: Permission,
  answers: Answers
): Promise<boolean> => {
  if (isAdmin(by.role)) {
    return true;
  }
  const asked = async (
    key: string,
    check: () => Promise<unknown>
  ): Promise<boolean> => {
    let answer = answers.get(key);
    if (answer === undefined) {
      answer = lets(check);
      answers.set(key, answer);
    }
    return await answer;
  };
  const checks: Promise<boolean>[] = [];
  if (subject.type === "workflow") {
    checks.push(
      asked(
        `workflow:${subject.workflowId}`,
        async () =>
          await requireWorkflowRole(env, by, subject.workflowId, "user")
      )
    );
  }
  if (subject.type === "trigger") {
    checks.push(
      asked(
        `trigger:${subject.triggerId}`,
        async () => await requireTriggerManager(env, by, subject.triggerId)
      )
    );
  }
  if (object.type === "workflow") {
    checks.push(
      asked(
        `workflow:${object.workflowId}`,
        async () =>
          await requireWorkflowRole(env, by, object.workflowId, "user")
      )
    );
  }
  const open = await Promise.all(checks);
  return open.every(Boolean);
};

/** The independent workflows `permission` names: its subject, its object. */
const workflowsOf = ({ subject, object }: Permission): string[] => [
  ...(subject.type === "workflow" ? [subject.workflowId] : []),
  ...(object.type === "workflow" ? [object.workflowId] : []),
];

/** The agent `permission` names: its subject. */
const agentsOf = ({ subject }: Permission): string[] =>
  subject.type === "agent" ? [subject.agentId] : [];

/** The names of independent workflows `ids`, by ID. */
const namesOfWorkflows = async (
  env: Env,
  ids: readonly string[]
): Promise<Map<string, string>> => {
  if (ids.length === 0) {
    return new Map();
  }
  const rows = await drizzle(env.DB)
    .select({ id: workflowResources.id, name: workflowResources.name })
    .from(workflowResources)
    .where(inList(workflowResources.id, [...new Set(ids)]))
    .all();
  return new Map(rows.map(({ id, name }) => [id, name]));
};

/** The connections `permission` names: its object, its trigger's. */
const connectionsOf = ({ object, trigger }: Permission): string[] => [
  ...(object.type === "connection" ? [object.connectionId] : []),
  ...(trigger?.connection ? [trigger.connection.connectionId] : []),
];

/**
 * What connect says of connections `ids`, by ID (one it doesn't know is
 * left out); undefined when connect didn't answer. A connection's label is
 * only a label: a request lists, and is decided, without it.
 */
const ownersOf = async (
  env: Env,
  ids: readonly string[]
): Promise<Map<string, ConnectionOwner> | undefined> => {
  const unique = [...new Set(ids)];
  try {
    const owners = await connectionOwnersOf(env, unique);
    return new Map(owners.map((owner) => [owner.id, owner]));
  } catch (error) {
    log.warn("permissions.connections_unlabelled", {
      connections: unique.length,
      ...errorFields(error),
    });
    return undefined;
  }
};

/**
 * Connection `owner` (undefined: gone from connect) as `by` may see it in
 * a request `requestedBy` asked for (`ConnectionLabel`): by its provider
 * and its account as connect has them, the account null where it has
 * none, where connect lists it to them (`listConnections`: the shared
 * ones and their own), so the page names it by its integration and its
 * account.
 * Another person's own is never named by its account, which is usually
 * that person's address and which no page shows `by`, admins included;
 * its owner only when they asked for the request, which shows them.
 */
const labelOf = (
  owner: ConnectionOwner | undefined,
  by: Member,
  requestedBy: string
): ConnectionLabel => {
  if (owner === undefined || owner.status === "disconnected") {
    return { kind: "disconnected" };
  }
  if (owner.ownerUserId === null || owner.ownerUserId === by.userId) {
    return {
      kind: "named",
      provider: owner.provider,
      account: owner.accountName,
    };
  }
  return {
    kind: "personal",
    ownerUserId: owner.ownerUserId === requestedBy ? requestedBy : null,
  };
};

/**
 * The permissions `by` may see, of `subject` and in `status` when given
 * (`listPermissions`): each naming only Apps they have a role in
 * (`appsFoundBy`) and may open now: one that read what they can't read
 * (`app.unreadable`) shows none of its permissions either. Each App named
 * is checked once. One naming an independent workflow or trigger
 * only if they have a role in it or manage it (`resourcesOpen`). One a
 * live trigger holds carries what the trigger is (`trigger`), one
 * naming a workflow that workflow's name (`workflowNames`), one an agent
 * holds that agent's name as `by` may know it (`agentNames`), and one
 * naming a connection that connection as `by` may see it (`labelOf`), so
 * whoever decides it knows which trigger, workflow or agent asks and what
 * it reaches.
 */
export const permissionsOpenTo = async (
  env: Env,
  by: Member,
  subject?: unknown,
  status?: unknown
): Promise<Permission[]> => {
  const listed = await listPermissions(
    env,
    by,
    subject,
    appsFoundBy(env, by),
    status
  );
  const named = listed.flatMap(({ subject: of, object }) => [
    ...(of.type === "app" ? [of.appId] : []),
    ...(object.type === "app" ? [object.appId] : []),
  ]);
  // A permission is what manages an App, never its data: an admin or its
  // owner outside a team its Brain grant names still sees and decides it.
  const readable = await appsReadableBy(env, by, [...new Set(named)], {
    managing: true,
  });
  const open: Permission[] = [];
  const answers: Answers = new Map();
  for (const permission of listed) {
    const { subject: of, object } = permission;
    const appsOpen =
      (of.type !== "app" || readable.has(of.appId)) &&
      (object.type !== "app" || readable.has(object.appId));
    if (
      appsOpen &&
      // oxlint-disable-next-line no-await-in-loop -- each listed permission's own resources
      (await resourcesOpen(env, by, permission, answers))
    ) {
      open.push(permission);
    }
  }
  const [triggers, workflowNames, agentNames] = await Promise.all([
    triggerSummaries(
      env,
      open.flatMap(({ subject: of }) =>
        of.type === "trigger" ? [of.triggerId] : []
      )
    ),
    namesOfWorkflows(
      env,
      open.flatMap((permission) => workflowsOf(permission))
    ),
    agentNamesOf(
      env,
      by,
      open.flatMap((permission) => agentsOf(permission))
    ),
  ]);
  const described = open.map((permission) => {
    const { subject: of } = permission;
    const trigger =
      of.type === "trigger" ? triggers.get(of.triggerId) : undefined;
    return trigger === undefined ? permission : { ...permission, trigger };
  });
  // Connect is asked while the App registry is: neither waits on the other.
  const ownersAsked = ownersOf(
    env,
    described.flatMap((permission) => connectionsOf(permission))
  );
  // Imported here, not at the top: the App registry reaches back into
  // this module.
  const { currentFunctionNames } = await import("./app-function-bindings.ts");
  const functionApps = [
    ...new Set(
      open.flatMap(({ object }) =>
        object.type === "app" && object.function !== undefined
          ? [object.appId]
          : []
      )
    ),
  ];
  const [owners, ofApps] = await Promise.all([
    ownersAsked,
    Promise.all(
      functionApps.map(
        async (app) => [app, await currentFunctionNames(env, app)] as const
      )
    ),
  ]);
  const functionNames = new Map(ofApps);
  return described.map((permission) => {
    const { object } = permission;
    const functionName =
      object.type === "app" && object.function !== undefined
        ? functionNames.get(object.appId)?.get(object.function)
        : undefined;
    const ofWorkflows = workflowsOf(permission).flatMap((id) => {
      const name = workflowNames.get(id);
      return name === undefined ? [] : [[id, name] as const];
    });
    const ofAgents = agentsOf(permission).flatMap((id) => {
      const name = agentNames.get(id);
      return name === undefined ? [] : [[id, name] as const];
    });
    const ofConnections =
      owners === undefined
        ? []
        : connectionsOf(permission).map(
            (id) =>
              [id, labelOf(owners.get(id), by, permission.requestedBy)] as const
          );
    return {
      ...permission,
      ...(ofWorkflows.length === 0
        ? {}
        : { workflowNames: Object.fromEntries(ofWorkflows) }),
      ...(ofAgents.length === 0
        ? {}
        : { agentNames: Object.fromEntries(ofAgents) }),
      ...(ofConnections.length === 0
        ? {}
        : { connectionLabels: Object.fromEntries(ofConnections) }),
      ...(functionName === undefined ? {} : { functionName }),
    };
  });
};
