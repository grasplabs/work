import type { AnyBinding } from "@grasp-os/runtime/app";
import { jsonSchemaOf, schemaFromDescriptor } from "@grasp-os/runtime/host";
import { bindingErrors } from "@grasp-os/shared/binding-approvals";
import type {
  BindingSubject,
  BindingTarget,
} from "@grasp-os/shared/binding-approvals";
import { connectErrors } from "@grasp-os/shared/connect";
import type { ConnectorContract } from "@grasp-os/shared/connect";
import { isExpectedError } from "@grasp-os/shared/errors";
import type { AppId } from "@grasp-os/shared/ids";
import { canonicalJson } from "@grasp-os/shared/json";
import { roleSchema } from "@grasp-os/shared/roles";
import { and, asc, eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { organizationId } from "./auth/auth.ts";
import { membersAmong, nameableRoleOf } from "./auth/identity.ts";
import { connectionAccessOf } from "./connection-owners.ts";
import { eventSources, permissions, teams } from "./db/core/schema.ts";
import { inList } from "./db/d1.ts";
import { modelSettings, usableAnswerTokens } from "./models.ts";
import { targetKindOf } from "./resource-adapter.ts";
import type {
  AppTargetKind,
  ContractAsks,
  DeclarationOf,
  ResourceAdapter,
  ServedBinding,
  unchecked,
} from "./resource-adapter.ts";
import { brainAdapter } from "./resource-brain.ts";
import { connectorAdapter } from "./resource-connector.ts";
import { modelAdapter, modelAnswers } from "./resource-model.ts";
import { resolveCatalogKeys } from "./workflow-catalog.ts";
import type { PinnedBinding } from "./workflow-definition-checks.ts";
import { envelopedSchemaText } from "./workflows/connector-schemas.ts";
import { outsideTypesOf } from "./workflows/event-waits.ts";
import type { EventListen } from "./workflows/event-waits.ts";

// Whether a target can serve a binding an App or a workflow declares,
// now: one check per kind (binding-approvals.ts names the threat model),
// the one answer approving and offering take, and a workflow's start or
// an App's request after them. An App's are its kind's adapter's
// (`appTargetServes`), as each of its requests binds them.
//
// - A binding to a resource its subject can't use: a connector, Brain or
//   connection-event target must be a permission the workflow itself
//   holds (`grantOf`: subject the workflow, active, no chat's), never
//   its owner's, an App's or another workflow's; a model one the
//   deployment allows; a decision's deciders people still in the
//   organization, its teams or roles.
// - A target that can't serve its contract: a connector's contract is
//   loaded as a call would load it, as connect generates it for that
//   connection now, and its shapes compared with the contract's exactly:
//   each action's input and output JSON Schemas must be the contract
//   descriptors' exact JSON Schemas, so a workflow never calls it with
//   what it doesn't take or reads back what it doesn't return.
// - A long read: what the organization allows (its models, its event
//   sources) is read once per answer that checks many targets
//   (`OrgReads`), never once per target.

/** What the organization offers every subject, read at most once per `OrgReads`. */
export interface OrgReads {
  /** The models the deployment allows now. */
  readonly models: () => Promise<readonly string[]>;
  /** The live webhook sources, oldest first. */
  readonly sources: () => Promise<readonly { id: string; name: string }[]>;
}

/** What the organization offers, each read the first time it is asked for. */
export const orgReads = (env: Env): OrgReads => {
  let models: Promise<readonly string[]> | undefined;
  let sources: Promise<readonly { id: string; name: string }[]> | undefined;
  return {
    models: async () => {
      models ??= (async () => {
        const { models: allowed } = await modelSettings(env);
        return allowed;
      })();
      return await models;
    },
    sources: async () => {
      sources ??= drizzle(env.DB)
        .select({ id: eventSources.id, name: eventSources.name })
        .from(eventSources)
        .where(isNull(eventSources.deletedAt))
        .orderBy(asc(eventSources.createdAt), asc(eventSources.id));
      return await sources;
    },
  };
};

/** `issue`, as the target's refusal. */
export const invalid = (issue: string) =>
  bindingErrors.create("binding.invalid", { issues: [issue] });

/**
 * An active permission `subject` itself holds outside any chat, if
 * `permissionId` names one.
 */
export const grantOf = async (
  env: Env,
  subject: BindingSubject,
  permissionId: string
) =>
  await drizzle(env.DB)
    .select()
    .from(permissions)
    .where(
      and(
        eq(permissions.id, permissionId),
        eq(permissions.subjectType, subject.type),
        eq(permissions.subjectId, subject.id),
        eq(permissions.status, "active"),
        isNull(permissions.chatId)
      )
    )
    .get();

/** The actions a permission row allows. */
export const actionsOf = (row: { actions: string }): string[] => {
  const parsed: unknown = JSON.parse(row.actions);
  return Array.isArray(parsed)
    ? parsed.filter((action): action is string => typeof action === "string")
    : [];
};

/** A workflow by ID, as the subject of its bindings. */
const workflowSubject = (id: string): BindingSubject => ({
  type: "workflow",
  id,
});

/**
 * Refuses a brain target unless it names a permission workflow `id`
 * itself holds, active, to read the Brain (`{ type: "platform" }`,
 * `brain`). Each recall checks it again, and reads as the person its run
 * acts for (workflows/brain-calls.ts).
 */
const requireBrainServes = async (
  env: Env,
  id: string,
  target: Extract<BindingTarget, { kind: "brain" }>
): Promise<void> => {
  const row = await grantOf(env, workflowSubject(id), target.permissionId);
  if (row?.objectType !== "platform" || !actionsOf(row).includes("brain")) {
    throw invalid(
      "target.permissionId: The workflow holds no permission to read the Brain."
    );
  }
};

/**
 * That a decision's deciders name people, teams and roles that exist: the
 * organization's members (never Grasp's staff, `nameableRole`), its
 * teams, and roles. Its teams and people each read at once, beside each
 * other, then each decider refused in its order.
 */
const requireDeciders = async (
  env: Env,
  deciders: readonly string[]
): Promise<void> => {
  const named = deciders.map((decider) => {
    const [type = "", id = ""] = decider.split(":", 2);
    return { type, id };
  });
  const teamIds = named.flatMap(({ type, id }) =>
    type === "team" ? [id] : []
  );
  const people = named.flatMap(({ type, id }) =>
    type === "team" || type === "role" ? [] : [id]
  );
  const [found, members] = await Promise.all([
    teamIds.length === 0
      ? []
      : drizzle(env.DB)
          .select({ id: teams.id })
          .from(teams)
          .where(
            and(
              inList(teams.id, teamIds),
              eq(teams.organizationId, organizationId)
            )
          ),
    membersAmong(env, people),
  ]);
  const teamsFound = new Set(found.map(({ id }) => id));
  for (const { type, id } of named) {
    if (type === "role") {
      if (!roleSchema.safeParse(id).success) {
        throw invalid("deciders: There's no such role.");
      }
      continue;
    }
    if (type === "team") {
      if (!teamsFound.has(id)) {
        throw invalid("deciders: There's no such team.");
      }
      continue;
    }
    const role = nameableRoleOf(members.get(id));
    if (role === "staff") {
      throw invalid(
        "deciders: Grasp's staff answer no decisions: name someone of this organization."
      );
    }
    if (role === undefined) {
      throw invalid("deciders: There's no such member of the organization.");
    }
  }
};

/** `descriptor` (its JSON text) as its exact JSON Schema. */
const schemaOfDescriptor = (
  descriptor: string | undefined
): string | undefined => {
  if (descriptor === undefined) {
    return undefined;
  }
  try {
    return canonicalJson(
      jsonSchemaOf(schemaFromDescriptor(descriptor).descriptor, {
        exact: true,
      })
    );
  } catch {
    return undefined;
  }
};

/**
 * A connector operation's shape as its exact JSON Schema: the connector's
 * own schema it holds (connector-schemas.ts), or its descriptor's.
 */
const connectorShapeOf = (text: string): string | undefined =>
  envelopedSchemaText(text) ?? schemaOfDescriptor(text);

/** That a JSON Schema (as data or JSON text) is exactly `expected`. */
const sameShape = (schema: unknown, expected: string | undefined): boolean => {
  if (expected === undefined) {
    return false;
  }
  try {
    const value: unknown =
      typeof schema === "string" ? JSON.parse(schema) : schema;
    return canonicalJson(z.json().parse(value)) === expected;
  } catch {
    return false;
  }
};

/** Whether `error` says a connection's server couldn't be reached now: it says nothing of its target, and passes. */
export const isUnreachable = (error: unknown): boolean =>
  connectErrors.codeOf(error) === "connect.server_unavailable";

/**
 * Refuses a connector target that can't serve the catalog contract `key`
 * now: the workflow's own connection permission, and the contract connect
 * generates for that connection (`target.contract`), read now as a call
 * reads it. Every operation the catalog contract names must be an action
 * of it, which the permission allows, of exactly the contract's input and
 * output shapes, and one the contract says only reads must only read. A
 * connection that is gone, or a contract it no longer serves, is refused,
 * and so is a server that can't list it now, as what it is
 * (`isUnreachable`): nothing is approved, or started, on a shape nobody
 * could read.
 */
const requireConnectorServes = async (
  env: Env,
  id: string,
  key: string,
  target: Extract<BindingTarget, { kind: "connector" }>
): Promise<void> => {
  const row = await grantOf(env, workflowSubject(id), target.permissionId);
  if (row?.objectType !== "connection") {
    throw invalid(
      "target.permissionId: The workflow holds no such connection permission."
    );
  }
  const contracts = await resolveCatalogKeys(env, [key]);
  const operations = Object.entries(
    contracts.get(key)?.contract.operations ?? {}
  );
  let served: ConnectorContract;
  try {
    served = await env.CONNECT.connectorContract({
      contract: target.contract,
      connectionId: row.objectId,
    });
  } catch (error) {
    if (isExpectedError(error) && !isUnreachable(error)) {
      throw invalid(
        "target.contract: The connection doesn't serve that contract now."
      );
    }
    throw error;
  }
  const allowed = actionsOf(row);
  const actions = Object.values(served.actions);
  const serves =
    operations.length > 0 &&
    operations.every(([operation, shape]) => {
      const action = actions.find(({ tool }) => tool === operation);
      return (
        action !== undefined &&
        allowed.includes(action.tool) &&
        sameShape(action.input, connectorShapeOf(shape.input)) &&
        sameShape(action.output, connectorShapeOf(shape.output)) &&
        // One the contract says only reads must still: a version's review
        // leaves it out of the writes a model may steer (GRA-718).
        (shape.readOnly !== true || action.readOnly) &&
        // A file answer, or attaching files (GRA-887), that the contract
        // records is the connector's too. One it doesn't record, the
        // connector may offer: the contract never asks for it (a call's
        // `into`, or `from`, is refused unless the sealed contract records
        // it, resource-calls.ts), and its shapes are compared above all
        // the same.
        (shape.answersFile !== true || action.answersFile === true) &&
        (shape.takesFiles !== true || action.takesFiles === true)
      );
    });
  if (!serves) {
    throw invalid(
      "target.contract: The connection's actions aren't the contract's operations, each of its exact shape, only reading where the contract says so, allowed by the permission."
    );
  }
};

/**
 * Refuses an event binding's target naming `source` unless it serves a
 * contract taking `sourced` from a webhook source: a live event source
 * for a contract that takes types from one, none for any other.
 */
const requireSourceServes = async (
  org: OrgReads,
  sourced: readonly string[],
  source: string | undefined
): Promise<void> => {
  if (sourced.length === 0) {
    if (source !== undefined) {
      throw invalid(
        "target.source: Its contract takes no events from a webhook source."
      );
    }
    return;
  }
  if (source === undefined) {
    throw invalid(
      "target.source: Name the webhook source whose events its contract takes."
    );
  }
  const sources = await org.sources();
  if (!sources.some(({ id }) => id === source)) {
    throw invalid("target.source: No such webhook source.");
  }
};

/**
 * Refuses an event binding's target naming grant `permissionId` unless it
 * serves a contract taking `types` from a connection: workflow `id`'s own
 * active grant on a connection that is connected and reports each type,
 * on a part of it exactly as the type has its events (the whole
 * connection, a part, or either) and one connect listens on for it
 * (`ConnectApi.listensOn`), allowing the read action whose data each type
 * carries. What connect said, which it then listens by: the
 * personal connection's owner, and each type's read action.
 */
const requireConnectionServes = async (
  env: Env,
  id: string,
  permissionId: string,
  types: readonly string[]
): Promise<EventListen> => {
  const held = await grantOf(env, workflowSubject(id), permissionId);
  if (held?.objectType !== "connection") {
    throw invalid(
      "target.permissionId: Not the workflow's own active grant on a connection."
    );
  }
  const [owner] = await connectionAccessOf(env, [held.objectId]);
  if (owner === undefined || owner.status === "disconnected") {
    throw invalid("target.permissionId: Its connection isn't connected.");
  }
  const reported = await env.CONNECT.connectionEvents(held.objectId);
  const allowed = actionsOf(held);
  const actions: Record<string, string> = {};
  for (const type of types) {
    const heard = reported.find((each) => each.type === type);
    if (heard === undefined) {
      throw invalid(
        `target.permissionId: Its connection reports no ${type} events.`
      );
    }
    if (heard.resource === "none" && held.resource !== null) {
      throw invalid(
        `target.permissionId: ${type} is an event of the whole connection, and the grant is on a part of it.`
      );
    }
    if (heard.resource === "required" && held.resource === null) {
      throw invalid(
        `target.permissionId: ${type} is an event of a part of the connection, such as a mailbox or a drive, and the grant is on all of it.`
      );
    }
    if (!allowed.includes(heard.action)) {
      throw invalid(
        `target.permissionId: The grant doesn't allow ${heard.action}, which reads what ${type} carries.`
      );
    }
    // What part each type's events come from is connect's to say (a
    // mailbox, a drive): one it would never listen on wakes no wait.
    // oxlint-disable-next-line no-await-in-loop -- a contract takes a few types
    if (!(await env.CONNECT.listensOn(held.objectId, type, held.resource))) {
      throw invalid(
        `target.permissionId: ${type} events don't come from the part of the connection the grant is on.`
      );
    }
    actions[type] = heard.action;
  }
  return { owner: owner.ownerUserId, actions };
};

/**
 * Refuses an event binding's target unless it serves `declared` for
 * workflow `id`: one whose contract takes types from a webhook source
 * names a live source, one whose contract takes a connection's events
 * names the workflow's grant on it (`requireConnectionServes`, what
 * connect said then), and any other names neither.
 */
const requireEventServes = async (
  env: Env,
  org: OrgReads,
  id: string,
  declared: PinnedBinding,
  target: Extract<BindingTarget, { kind: "event" }>
): Promise<EventListen | undefined> => {
  const outside = await outsideTypesOf(env, declared);
  if (outside?.ingress === "connector") {
    if (target.permissionId === undefined) {
      throw invalid(
        "target.permissionId: Name the workflow's grant on the connection whose events its contract takes."
      );
    }
    return await requireConnectionServes(
      env,
      id,
      target.permissionId,
      outside.types
    );
  }
  if (target.permissionId !== undefined) {
    throw invalid(
      "target.permissionId: Its contract takes no events from a connection."
    );
  }
  await requireSourceServes(
    org,
    outside?.ingress === "webhook" ? outside.types : [],
    target.source
  );
  return undefined;
};

/**
 * Refuses `target` unless it can serve `declared` for workflow `id` now
 * (`binding.invalid`, naming why): the one answer approving, offering and
 * starting all take, of what `org` read. For an event binding on a
 * connection's grant, what connect said of it (`EventListen`).
 */
export const requireTargetServes = async (
  env: Env,
  org: OrgReads,
  id: string,
  declared: PinnedBinding,
  target: BindingTarget
): Promise<EventListen | undefined> => {
  if (target.kind !== declared.kind) {
    throw invalid("target: Its kind isn't the binding's.");
  }
  switch (target.kind) {
    case "model": {
      const allowed = await org.models();
      if (!allowed.includes(target.model)) {
        throw invalid("target.model: The deployment doesn't allow it.");
      }
      break;
    }
    case "connector": {
      await requireConnectorServes(env, id, declared.contractId, target);
      break;
    }
    case "decision": {
      await requireDeciders(env, target.deciders);
      break;
    }
    case "event": {
      // An event's contract says which types it admits and with what
      // data, and every send is checked on its own. One whose contract
      // takes types from a webhook source names the live source whose
      // events reach it, one taking a connection's the workflow's grant
      // on it, and only such ones name either (event-waits.ts).
      return await requireEventServes(env, org, id, declared, target);
    }
    case "files": {
      // Nothing outside the run serves its own files (GRA-724).
      break;
    }
    case "brain": {
      await requireBrainServes(env, id, target);
      break;
    }
    default: {
      target satisfies never;
    }
  }
  return undefined;
};

/** Each kind's adapter, for an App's declarations. */
const adapters: {
  readonly [Kind in AppTargetKind]: ResourceAdapter<Kind>;
} = {
  model: modelAdapter,
  brain: brainAdapter,
  connector: connectorAdapter,
};

/**
 * `target` bound for App `app`'s `declaration`, by its kind's adapter:
 * undefined for a target of another kind. With a read's `asks`, sharing
 * and bounding what it asks connect.
 */
export const bindWith = async (
  env: Env,
  app: AppId,
  declaration: AnyBinding,
  target: BindingTarget,
  asks?: ContractAsks
): Promise<ServedBinding | undefined | typeof unchecked> => {
  const kind = targetKindOf(declaration);
  if (kind !== target.kind) {
    return undefined;
  }
  const adapter = adapters[kind];
  // SAFETY: the declaration's kind is the target's, checked above, and
  // `adapters` holds each kind's own adapter.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const loose = adapter as ResourceAdapter<AppTargetKind> | undefined;
  return await loose?.bind(env, app, declaration, target, asks);
};

/**
 * The longest single request an `ai` permission asks for: its whole bound,
 * as a request for text spends it (`tokensOfBound`), whoever uses it. A
 * request that asks for a value, and a workflow's AI step, ask for half.
 */
export const longestAsk = ({
  maxOutputTokens,
}: DeclarationOf<"model">): number => maxOutputTokens;

/**
 * Refuses `target` unless App `app` may bind it for `declaration` now, as
 * each of its requests binds it (`binding.invalid`): its own active grant,
 * serving the declared contract, or a model the deployment allows, which
 * can then give the declaration's longest request (`longestAsk`), by the
 * gateway's measure (`binding.model_too_small`): otherwise every such
 * request would be refused at run time (models.ts). What it serves now;
 * `unchecked` when a read's `asks` ran out first.
 */
export const appTargetServes = async (
  env: Env,
  app: AppId,
  declaration: AnyBinding,
  target: BindingTarget,
  asks?: ContractAsks
): Promise<ServedBinding | typeof unchecked> => {
  const served = await bindWith(env, app, declaration, target, asks);
  if (served === undefined) {
    throw invalid("target: The App can't use it for this.");
  }
  if (declaration["~binding"] === "model" && target.kind === "model") {
    const maxTokens = longestAsk(declaration);
    if (!modelAnswers(target.model, maxTokens)) {
      throw bindingErrors.create("binding.model_too_small", {
        maxTokens,
        usableTokens: usableAnswerTokens(target.model) ?? 0,
      });
    }
  }
  return served;
};
