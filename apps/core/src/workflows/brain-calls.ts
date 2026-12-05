import { delegateActorOf } from "@grasp-os/shared/audit";
import { permissionIdSchema } from "@grasp-os/shared/ids";
import type { Json } from "@grasp-os/shared/json";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import type { BrainAction } from "@grasp-os/workflow-schema/format";
import { drizzle } from "drizzle-orm/d1";

import { markBrainOutsideRead } from "../app-provenance.ts";
import {
  brainCardSchema,
  brainEntitiesSchema,
  brainPackSchema,
  brainSkillsSelectedSchema,
  brainSkillTextSchema,
  skillReadSchema,
  skillsSelectSchema,
} from "../brain-pack.ts";
import {
  entitiesCallFor,
  isBrainRecall,
  isCodeEntitiesRequest,
  recallFor,
  skillsCallFor,
} from "../brain-recall.ts";
import { brainDefaultReads } from "../db/core/schema.ts";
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
// person the run acts for (who started it, or the workflow's owner for a
// trigger's or a schedule's run), still a member, and of only what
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

/** What each action's request is, and what a test run says when it isn't. */
const requests: Readonly<
  Record<BrainAction, { valid: (input: unknown) => boolean; issue: string }>
> = {
  recall: {
    valid: isBrainRecall,
    issue:
      "arguments: Give a question of at most 2,000 characters, a budget of 1 to 32,000 tokens, and an ISO 8601 date-time with its offset as asOf if any.",
  },
  "skills.select": {
    valid: (input) => skillsSelectSchema.safeParse(input).success,
    issue: "arguments: Give a task of at most 2,000 characters.",
  },
  "skills.read": {
    valid: (input) => skillReadSchema.safeParse(input).success,
    issue:
      "arguments: Give a skill as a selection gave it: its scope, name and version.",
  },
  "entities.get": {
    valid: (input) => isCodeEntitiesRequest("entities.get", input),
    issue:
      "arguments: Give the entity's id, and asOf (an ISO 8601 date-time with its offset) and after (a page's next) if any.",
  },
  "entities.find": {
    valid: (input) => isCodeEntitiesRequest("entities.find", input),
    issue:
      "arguments: Give a kind, a name or an identifier, and after (a page's next) if any.",
  },
};

/** What each action answers, and what a test run says when it doesn't. */
const answers: Readonly<
  Record<BrainAction, { valid: (answer: unknown) => boolean; issue: string }>
> = {
  recall: {
    valid: (answer) => brainPackSchema.safeParse(answer).success,
    issue:
      "output: Answer a pack: items (each its source, version, position, text, whole and found), notFound and truncated.",
  },
  "skills.select": {
    valid: (answer) => brainSkillsSelectedSchema.safeParse(answer).success,
    issue:
      "output: Answer skills: each its scope, name, version and description.",
  },
  "skills.read": {
    valid: (answer) => brainSkillTextSchema.safeParse(answer).success,
    issue: "output: Answer a skill: its scope, name, version and text.",
  },
  "entities.get": {
    valid: (answer) => brainCardSchema.nullable().safeParse(answer).success,
    issue:
      "output: Answer a card (its entity, attributes, relations, notes and next), or null.",
  },
  "entities.find": {
    valid: (answer) => brainEntitiesSchema.safeParse(answer).success,
    issue: "output: Answer entities (each its id, kind and name) and next.",
  },
};

/**
 * Refuses, as `workflow.call_invalid`, a call that isn't one of the
 * Brain's actions with its request: what a test run checks before it
 * answers from its fixtures.
 */
export const requireBrainRequest = (call: BrainCall): void => {
  const request = Object.hasOwn(requests, call.operation)
    ? requests[call.operation]
    : undefined;
  if (request === undefined || !request.valid(call.arguments)) {
    throw workflowResourceErrors.create("workflow.call_invalid", {
      issues: [request?.issue ?? "operation: The Brain has no such action."],
    });
  }
};

/**
 * Refuses, as `workflow.call_invalid`, a test run's fixture answer to a
 * call of the Brain that isn't what its action answers.
 */
export const requireBrainAnswer = (call: BrainCall, answer: unknown): void => {
  const { valid, issue } = answers[call.operation];
  if (!valid(answer)) {
    throw workflowResourceErrors.create("workflow.call_invalid", {
      issues: [issue],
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
  if (target.kind !== "brain") {
    throw workflowResourceErrors.create("workflow.call_denied");
  }
  const authority = runAuthority(run);
  // What is read is pinned under the permission it came through: the
  // reserved one for the Brain's reads by default (GRA-2228).
  const permissionId = permissionIdSchema.parse(target.permissionId);
  // Which reads the Brain by default, with no grant, as the company alone:
  // the workflow marked first, for good, as an App is
  // (resource-brain.ts `brainByDefault`), so an App it reaches takes no
  // guests (app-provenance.ts `heldBy`).
  const byDefault = target.permissionId === brainDefaultId;
  if (byDefault) {
    await drizzle(env.DB)
      .insert(brainDefaultReads)
      .values({
        subjectType: "workflow",
        subjectId: run.workflowId,
        firstReadAt: new Date(),
      })
      .onConflictDoNothing();
  }
  const reader = byDefault
    ? { permissionId: null, byDefault: true as const }
    : { permissionId };
  // Marked, for good, when what it is handed rests on what the Brain kept
  // of a connection, so an App it writes to is too, through the grants
  // between them (app-provenance.ts `markBrainOutsideRead`, `heldBy`).
  const workflow = { type: "workflow" as const, id: run.workflowId };
  if (call.operation === "entities.get" || call.operation === "entities.find") {
    return await entitiesCallFor(
      env,
      {
        authority,
        context: runContext(run),
        ...reader,
        actor: delegateActorOf(authority),
        target: { type: "workflow_run", id: run.runId },
        // Pinned with the run before it gets them, as a recall's pack: each
        // version of a source, and each memory the answer rests on, so a
        // person's erasure of one (their card, their word) refuses the run
        // though the documents stay, and so does its writer retiring or
        // taking it back, as a chat withholds it (GRA-1985).
        keep: async ({ versions, memories }) => {
          await markBrainOutsideRead(env, workflow, versions);
          await recordRunVersions(env, run.runId, permissionId, versions);
          await recordRunMemories(
            env,
            run.runId,
            permissionId,
            memories.map(({ memory }) => memory)
          );
        },
      },
      call.operation,
      call.arguments
    );
  }
  if (call.operation !== "recall") {
    const answered = await skillsCallFor(
      env,
      {
        authority,
        context: runContext(run),
        ...reader,
        actor: delegateActorOf(authority),
        target: { type: "workflow_run", id: run.runId },
        // Pinned with the run as a recall's pack is, so the skills are
        // checked again before anything leaves the run.
        keep: async (versions) => {
          await recordRunVersions(env, run.runId, permissionId, versions);
        },
      },
      call.operation,
      call.arguments
    );
    // As JSON, which the run's journal keeps.
    return "skills" in answered
      ? { skills: answered.skills.map((skill) => ({ ...skill })) }
      : { ...answered };
  }
  const pack = await recallFor(
    env,
    {
      authority,
      context: runContext(run),
      ...reader,
      actor: delegateActorOf(authority),
      target: { type: "workflow_run", id: run.runId },
      // Pinned with the run before the run gets it, so what it recalled
      // is checked again before anything leaves the run
      // (resource-reads.ts).
      keep: async ({ items }) => {
        await markBrainOutsideRead(env, workflow, items);
        await recordRunVersions(env, run.runId, permissionId, items);
      },
    },
    call.arguments
  );
  // As JSON, which the run's journal keeps.
  return {
    items: pack.items.map(({ source, ...item }) => ({
      ...item,
      source: { ...source },
    })),
    notFound: [...pack.notFound],
    truncated: pack.truncated,
  };
};
