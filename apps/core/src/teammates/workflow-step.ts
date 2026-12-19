import { sha256Hex } from "@grasp-os/shared/encoding";
import { workflowIdSchema } from "@grasp-os/shared/ids";
import type { RunId, WorkflowResourceId } from "@grasp-os/shared/ids";
import { permissionErrors } from "@grasp-os/shared/permissions";
import {
  teammateErrors,
  teammateHandleSchema,
  teammateIdSchema,
} from "@grasp-os/shared/teammates";
import type {
  TeammateAudience,
  TeammateId,
  TeammateRequester,
  WorkflowTeammateStepResult,
} from "@grasp-os/shared/teammates";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import {
  permissions,
  teammateErasures,
  teammatePrincipals,
} from "../db/core/schema.ts";
import { agentOffice } from "../durable-objects.ts";
import { isErasedEmail } from "../erased-people.ts";
import { runEngine } from "../workflows/engine.ts";
import { draftTeammateReply } from "./draft.ts";
import {
  isActiveInternalMemberEmail,
  teammateMailDomainOf,
} from "./inbound-mail.ts";

// Workflows -> Teammates step invocation with strict permission intersection:
//
// When a workflow invokes a Teammate step:
// 1. Core reads active granted permissions for BOTH the calling workflow
//    (`subjectType: "workflow", subjectId: workflowId`) AND the target Teammate
//    (`subjectType: "agent", subjectId: teammateId`).
// 2. The effective capability set is strictly the INTERSECTION of their granted
//    `(connectionId, action)` pairs. Any required connection/action missing
//    from either side is refused (`permission.denied`).
// 3. All four actors are preserved: `principal` (`tm_*`), `sponsor` (teammate's
//    human sponsor), `requester: { type: "workflow", workflowId, runId }`, and
//    `audience`.
// 4. External writes are ALWAYS hold-by-default (`asks_first`, reason
//    `"workflow_external_write"`).

/** Input for invoking a Teammate as a step from a workflow run. */
export interface InvokeTeammateFromWorkflowInput {
  readonly workflowId: WorkflowResourceId;
  readonly workflowRunId: RunId;
  readonly teammateId: TeammateId;
  readonly task: string;
  readonly recipient: string;
  readonly subject: string;
  readonly threadId?: string;
  /** Optional connection actions required by this workflow step (checked against intersection). */
  readonly requiredGrants?: readonly {
    readonly connectionId: string;
    readonly action: string;
  }[];
  /** Deterministic step key so retries reuse the same proposal ID. */
  readonly stepKey?: string;
  /** Pinned generation from `WORKFLOW_RUNS` dispatch; mismatched generation fails closed. */
  readonly expectedGeneration?: number;
}

const parseActions = (raw: string): string[] => {
  try {
    return z.array(z.string()).parse(JSON.parse(raw));
  } catch {
    return [];
  }
};

/**
 * Computes the strict permission intersection between a workflow and a
 * Teammate: returns the set of `(connectionId, action)` pairs granted to BOTH
 * subjects, plus the intersecting connection IDs.
 */
export const intersectWorkflowAndTeammatePermissions = async (
  env: Pick<Env, "DB">,
  workflowId: string,
  teammateId: TeammateId
): Promise<{
  readonly connectionIds: ReadonlySet<string>;
  readonly grants: ReadonlyMap<string, ReadonlySet<string>>;
  readonly labels: readonly string[];
}> => {
  const db = drizzle(env.DB);
  const [workflowGrants, teammateGrants] = await db.batch([
    db
      .select({
        objectId: permissions.objectId,
        actions: permissions.actions,
      })
      .from(permissions)
      .where(
        and(
          eq(permissions.subjectType, "workflow"),
          eq(permissions.subjectId, workflowId),
          eq(permissions.objectType, "connection"),
          eq(permissions.status, "active")
        )
      ),
    db
      .select({
        objectId: permissions.objectId,
        actions: permissions.actions,
      })
      .from(permissions)
      .where(
        and(
          eq(permissions.subjectType, "agent"),
          eq(permissions.subjectId, teammateId),
          eq(permissions.objectType, "connection"),
          eq(permissions.status, "active")
        )
      ),
  ]);

  const byWorkflow = new Map<string, Set<string>>();
  for (const row of workflowGrants) {
    if (row.objectId === null) {
      continue;
    }
    const existing = byWorkflow.get(row.objectId) ?? new Set<string>();
    for (const action of parseActions(row.actions)) {
      existing.add(action);
    }
    byWorkflow.set(row.objectId, existing);
  }

  const intersected = new Map<string, Set<string>>();
  const labels: string[] = [];
  for (const row of teammateGrants) {
    if (row.objectId === null) {
      continue;
    }
    const wfActions = byWorkflow.get(row.objectId);
    if (wfActions === undefined) {
      continue;
    }
    const common = intersected.get(row.objectId) ?? new Set<string>();
    for (const action of parseActions(row.actions)) {
      if (wfActions.has(action)) {
        common.add(action);
        labels.push(`${row.objectId}:${action}`);
      }
    }
    if (common.size > 0) {
      intersected.set(row.objectId, common);
    }
  }

  return {
    connectionIds: new Set(intersected.keys()),
    grants: intersected,
    labels: [...new Set(labels)].toSorted(),
  };
};

/** Loads an active non-erased Teammate principal for a workflow step. */
const loadActiveTeammateForStep = async (
  env: Env,
  teammateId: TeammateId
): Promise<typeof teammatePrincipals.$inferSelect> => {
  const db = drizzle(env.DB);
  const [[erased], [teammate]] = await db.batch([
    db
      .select({ principal: teammateErasures.principal })
      .from(teammateErasures)
      .where(eq(teammateErasures.principal, teammateId)),
    db
      .select()
      .from(teammatePrincipals)
      .where(eq(teammatePrincipals.id, teammateId)),
  ]);
  if (erased !== undefined) {
    throw teammateErrors.create("teammate.erased");
  }
  if (teammate === undefined) {
    throw teammateErrors.create("teammate.not_found");
  }
  if (teammate.status !== "active") {
    throw teammateErrors.create("teammate.paused");
  }
  return teammate;
};

const assertRequiredGrants = (
  grants: ReadonlyMap<string, ReadonlySet<string>>,
  requiredGrants: InvokeTeammateFromWorkflowInput["requiredGrants"]
): void => {
  for (const req of requiredGrants ?? []) {
    const allowedActions = grants.get(req.connectionId);
    if (allowedActions === undefined || !allowedActions.has(req.action)) {
      throw permissionErrors.create("permission.denied", {
        action: req.action,
      });
    }
  }
};

const parseCalendarConnectionIds = (raw: string): string[] => {
  try {
    return z.array(z.string()).parse(JSON.parse(raw));
  } catch {
    return [];
  }
};

/**
 * Invokes an autonomous Teammate as a workflow step, honoring the strict
 * intersection of workflow and Teammate permissions and hold-by-default on
 * external writes.
 */
export const invokeTeammateFromWorkflow = async (
  env: Env,
  input: InvokeTeammateFromWorkflowInput
): Promise<WorkflowTeammateStepResult> => {
  const teammate = await loadActiveTeammateForStep(env, input.teammateId);
  if (
    input.expectedGeneration !== undefined &&
    teammate.generation !== input.expectedGeneration
  ) {
    throw teammateErrors.create("teammate.stale_generation");
  }

  // Compute strict permission intersection between calling workflow & Teammate.
  const intersection = await intersectWorkflowAndTeammatePermissions(
    env,
    input.workflowId,
    input.teammateId
  );
  assertRequiredGrants(intersection.grants, input.requiredGrants);

  const calendarConnectionIds = parseCalendarConnectionIds(
    teammate.calendarConnectionIds
  );

  const recipient = input.recipient.trim().toLowerCase();
  // Derive `external` strictly server-side from active member identity (never trust caller flag!).
  const external = !(await isActiveInternalMemberEmail(env, recipient));
  const requester: TeammateRequester = {
    type: "workflow",
    workflowId: workflowIdSchema.parse(input.workflowId),
    runId: input.workflowRunId,
  };
  const audience: TeammateAudience = external
    ? {
        type: "external",
        addresses: [recipient],
        policy: teammate.externalDisclosurePolicy,
      }
    : { type: "company" };

  const principalInfo = {
    id: teammateIdSchema.parse(teammate.id),
    name: teammate.name,
    handle: teammateHandleSchema.parse(teammate.handle),
    role: teammate.role,
    address: teammate.address,
    sponsor: teammate.sponsor,
    generation: teammate.generation,
    trustMode: teammate.trustMode,
    externalDisclosurePolicy: teammate.externalDisclosurePolicy,
    playbookSkillName: teammate.playbookSkillName,
    playbookVersion: teammate.playbookVersion,
    calendarConnectionIds,
  };

  const office = agentOffice(env, teammate.id);
  if (
    (await isErasedEmail(env, recipient)) ||
    (await office.isPersonErased(recipient))
  ) {
    throw teammateErrors.create("teammate.erased");
  }
  const threadHash = await sha256Hex(`${input.workflowRunId}:${recipient}`);
  const threadId =
    input.threadId ??
    `<wf-${threadHash.slice(0, 16)}@${teammateMailDomainOf(env)}>`;
  // Enforce thread contact ownership on BOTH reads and writes so a workflow
  // cannot read or target another contact's thread!
  await office.assertThreadOwner(threadId, recipient);
  const threadHistory = await office.getThreadMessages(threadId, recipient);
  const knownThread = await office.isKnownThread(threadId, recipient);

  const drafted = await draftTeammateReply(env, {
    teammate: principalInfo,
    requester,
    audience,
    threadId,
    threadHistory,
    latestMessage: {
      from: recipient,
      subject: input.subject,
      body: input.task,
      messageId: threadHistory.at(-1)?.messageId ?? null,
      badge: external ? "outside" : "verified",
    },
    knownThread,
    externalRecipient: external,
    taskInstruction: input.task,
    // Restrict calendar / connector reads strictly to the intersected action set!
    allowedConnectionActions: intersection.grants,
  });

  // External writes invoked from a workflow ALWAYS hold by default (`asks_first`).
  const effectiveTrustMode = external
    ? "asks_first"
    : drafted.effectiveTrustMode;
  const forcedAsksFirstReason = external
    ? (drafted.forcedAsksFirstReason ?? "workflow_external_write")
    : drafted.forcedAsksFirstReason;

  const proposalDigest = await sha256Hex(
    JSON.stringify([
      input.workflowId,
      input.workflowRunId,
      input.teammateId,
      input.stepKey ?? threadId,
    ])
  );
  const proposalId = `wftm_${proposalDigest.slice(0, 32)}`;

  const proposal = await office.createProposal({
    id: proposalId,
    principal: principalInfo,
    requester,
    audience,
    threadId,
    recipient,
    subject: drafted.subject,
    draftBody: drafted.body,
    effectiveTrustMode,
    forcedAsksFirstReason,
    evidence: drafted.evidence,
    triggerMessageId: threadHistory.at(-1)?.messageId ?? null,
    taskInstruction: input.task,
    allowedConnectionActions: intersection.grants,
  });

  return {
    teammateId: principalInfo.id,
    proposalId: proposal.id,
    status: proposal.status === "sent" ? "sent" : "pending",
    effectiveTrustMode,
    forcedAsksFirstReason,
    grantedIntersection: intersection.labels,
    requester,
    audience,
    draftBody: proposal.draftBody,
    proposalHash: proposal.proposalHash,
  };
};

/**
 * Schedules a durable Teammate workflow step on `WORKFLOW_RUNS` with an
 * explicit `workflow_step` pin bound to the Teammate's current generation.
 * Enforces active non-erased Teammate, person erasure, thread ownership, and
 * workflow-to-Teammate permission intersection before creating the run.
 */
export const scheduleTeammateWorkflowStep = async (
  env: Env,
  input: Omit<InvokeTeammateFromWorkflowInput, "expectedGeneration"> & {
    readonly stepRunId?: string;
  }
): Promise<{
  readonly runId: string;
  readonly teammateId: TeammateId;
  readonly generation: number;
}> => {
  const teammate = await loadActiveTeammateForStep(env, input.teammateId);
  const intersection = await intersectWorkflowAndTeammatePermissions(
    env,
    input.workflowId,
    input.teammateId
  );
  assertRequiredGrants(intersection.grants, input.requiredGrants);
  const recipient = input.recipient.trim().toLowerCase();
  const office = agentOffice(env, teammate.id);
  if (
    (await isErasedEmail(env, recipient)) ||
    (await office.isPersonErased(recipient))
  ) {
    throw teammateErrors.create("teammate.erased");
  }
  if (input.threadId !== undefined) {
    await office.assertThreadOwner(input.threadId, recipient);
  }

  const runDigest = await sha256Hex(
    JSON.stringify([
      input.workflowId,
      input.workflowRunId,
      input.teammateId,
      input.stepKey ?? input.threadId ?? recipient,
    ])
  );
  const runId = input.stepRunId ?? `tmwf_${runDigest.slice(0, 32)}`;
  await runEngine(env).createTeammate({
    id: runId,
    pinned: {
      principal: teammateIdSchema.parse(teammate.id),
      kind: "workflow_step",
      generation: teammate.generation,
    },
    input: {
      workflowId: input.workflowId,
      workflowRunId: input.workflowRunId,
      task: input.task,
      recipient,
      subject: input.subject,
      ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
      ...(input.requiredGrants === undefined
        ? {}
        : { requiredGrants: [...input.requiredGrants] }),
      ...(input.stepKey === undefined ? {} : { stepKey: input.stepKey }),
    },
  });
  return {
    runId,
    teammateId: teammateIdSchema.parse(teammate.id),
    generation: teammate.generation,
  };
};
