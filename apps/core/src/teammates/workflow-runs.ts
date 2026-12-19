import { sha256Hex } from "@grasp-os/shared/encoding";
import { runIdSchema, workflowIdSchema } from "@grasp-os/shared/ids";
import {
  teammateHandleSchema,
  teammateIdSchema,
} from "@grasp-os/shared/teammates";
import { and, eq, lt } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import {
  teammateErasures,
  teammateFollowUpRuns,
  teammatePrincipals,
} from "../db/core/schema.ts";
import { agentOffice } from "../durable-objects.ts";
import { isErasedEmail } from "../erased-people.ts";
import type { TeammateRunPin } from "../workflows/engine.ts";
import { isTimeout } from "../workflows/host.ts";
import type { RunStep } from "../workflows/host.ts";
import { draftTeammateReply } from "./draft.ts";
import { isActiveInternalMemberEmail } from "./inbound-mail.ts";

// Durable Teammate multi-step responsibilities running on `WORKFLOW_RUNS`
// (`type: "teammate"`): e.g., a 4-day quote follow-up that waits on
// `step.waitForEvent("Wait for prospect reply", { type: "prospect_reply", timeout })`.

const loadedFollowUpSchema = z.object({
  threadId: z.string(),
  contact: z.string(),
  subject: z.string(),
  contextNote: z.string().nullable(),
  waitMs: z.number(),
});

/** Projects Workerflow status notifications onto `teammate_follow_up_runs`. */
export const projectTeammateFollowUp = async (
  env: Env,
  runId: string,
  status: string,
  sequence: number
): Promise<void> => {
  await drizzle(env.DB)
    .update(teammateFollowUpRuns)
    .set({ status, sequence, updatedAt: new Date() })
    .where(
      and(
        eq(teammateFollowUpRuns.id, runId),
        lt(teammateFollowUpRuns.sequence, sequence)
      )
    );
};

/** Executes a durable Teammate follow-up run on `WORKFLOW_RUNS`. */
export const runTeammateFollowUp = async (
  env: Env,
  pin: TeammateRunPin,
  runId: string,
  step: RunStep
): Promise<string> => {
  const db = drizzle(env.DB);
  const rawLoaded = await step.do(
    "load-follow-up",
    {
      retries: { limit: 2, delay: 1000, backoff: "constant" },
      timeout: 15_000,
    },
    async () => {
      const row = await db
        .select()
        .from(teammateFollowUpRuns)
        .where(eq(teammateFollowUpRuns.id, runId))
        .get();
      if (row === undefined) {
        return null;
      }
      return {
        threadId: row.threadId,
        contact: row.contact,
        subject: row.subject,
        contextNote: row.contextNote,
        waitMs: Math.max(
          1000,
          row.waitUntil.getTime() - row.createdAt.getTime()
        ),
      };
    }
  );
  const parsedLoaded = loadedFollowUpSchema.safeParse(rawLoaded);
  if (!parsedLoaded.success) {
    return "missing";
  }
  const runRow = parsedLoaded.data;

  // Durable wait for prospect reply: auto-cancels on `prospect_reply` event.
  let replied = false;
  try {
    await step.waitForEvent("Wait for prospect reply", {
      type: "prospect_reply",
      timeout: runRow.waitMs,
    });
    replied = true;
  } catch (error) {
    if (!isTimeout(error)) {
      throw error;
    }
    replied = false;
  }

  if (replied) {
    await step.do(
      "cancel-on-reply",
      {
        retries: { limit: 2, delay: 1000, backoff: "constant" },
        timeout: 15_000,
      },
      async () => {
        await db
          .update(teammateFollowUpRuns)
          .set({
            outcome: "cancelled_by_reply",
            updatedAt: new Date(),
          })
          .where(eq(teammateFollowUpRuns.id, runId));
        try {
          await agentOffice(env, pin.principal).setThreadFollowUpRun(
            pin.principal,
            runRow.threadId,
            null
          );
        } catch {
          // Office may have been erased meanwhile.
        }
        return "cancelled_by_reply";
      }
    );
    return "cancelled_by_reply";
  }

  // Timeout reached with no prospect reply: enforce generation fence + erasure check,
  // then draft a real follow-up proposal (hold-by-default).
  const outcome = await step.do(
    "draft-follow-up",
    {
      retries: { limit: 2, delay: 2000, backoff: "exponential" },
      timeout: 60_000,
    },
    async () => {
      const [erased, principal] = await Promise.all([
        db
          .select({ principal: teammateErasures.principal })
          .from(teammateErasures)
          .where(eq(teammateErasures.principal, pin.principal))
          .get(),
        db
          .select()
          .from(teammatePrincipals)
          .where(eq(teammatePrincipals.id, pin.principal))
          .get(),
      ]);

      if (erased !== undefined || principal === undefined) {
        await db
          .update(teammateFollowUpRuns)
          .set({ outcome: "erased", updatedAt: new Date() })
          .where(eq(teammateFollowUpRuns.id, runId));
        return "erased";
      }

      if (
        principal.status !== "active" ||
        principal.generation !== pin.generation
      ) {
        await db
          .update(teammateFollowUpRuns)
          .set({ outcome: "stale_generation", updatedAt: new Date() })
          .where(eq(teammateFollowUpRuns.id, runId));
        return "stale_generation";
      }

      let calendarConnectionIds: string[] = [];
      try {
        calendarConnectionIds = z
          .array(z.string())
          .parse(JSON.parse(principal.calendarConnectionIds));
      } catch {
        calendarConnectionIds = [];
      }

      const office = agentOffice(env, principal.id);
      if (
        (await isErasedEmail(env, runRow.contact)) ||
        (await office.isPersonErased(runRow.contact))
      ) {
        // Scrub plaintext PII immediately while intentionally preserving
        // `contactHash` so `person-erasure.ts` still finds and removes this
        // Workerflow run from `WORKFLOW_RUNS` immediately.
        await db
          .update(teammateFollowUpRuns)
          .set({
            contact: "erased",
            subject: "erased",
            contextNote: null,
            outcome: "erased",
            updatedAt: new Date(),
          })
          .where(eq(teammateFollowUpRuns.id, runId));
        return "erased";
      }
      const threadHistory = await office.getThreadMessages(
        runRow.threadId,
        runRow.contact
      );
      const latestMessageId = threadHistory.at(-1)?.messageId ?? null;
      const external = !(await isActiveInternalMemberEmail(
        env,
        runRow.contact
      ));
      const principalInfo = {
        id: teammateIdSchema.parse(principal.id),
        name: principal.name,
        handle: teammateHandleSchema.parse(principal.handle),
        role: principal.role,
        address: principal.address,
        sponsor: principal.sponsor,
        generation: principal.generation,
        trustMode: principal.trustMode,
        externalDisclosurePolicy: principal.externalDisclosurePolicy,
        playbookSkillName: principal.playbookSkillName,
        playbookVersion: principal.playbookVersion,
        calendarConnectionIds,
      };

      const requester = {
        type: "workflow" as const,
        workflowId: workflowIdSchema.parse("wf_teammate_followup"),
        runId: runIdSchema.parse(runId),
      };
      const audience = external
        ? {
            type: "external" as const,
            addresses: [runRow.contact],
            policy: principal.externalDisclosurePolicy,
          }
        : { type: "company" as const };

      const taskInstruction =
        runRow.contextNote ??
        "Follow up politely on our earlier message since the prospect has not replied yet.";
      const drafted = await draftTeammateReply(env, {
        teammate: principalInfo,
        requester,
        audience,
        threadId: runRow.threadId,
        threadHistory,
        latestMessage: {
          from: runRow.contact,
          subject: runRow.subject,
          body:
            runRow.contextNote ??
            "No reply received after waiting window. Draft a polite quote follow-up.",
          messageId: latestMessageId,
          badge: external ? "outside" : "verified",
        },
        knownThread: true,
        externalRecipient: external,
        taskInstruction,
      });

      const hash = await sha256Hex(`${runId}:${String(pin.generation)}`);
      const proposalId = `fup_${hash.slice(0, 32)}`;
      const proposal = await office.createProposal({
        id: proposalId,
        principal: principalInfo,
        requester,
        audience,
        threadId: runRow.threadId,
        recipient: runRow.contact,
        subject: drafted.subject,
        draftBody: drafted.body,
        effectiveTrustMode: "asks_first",
        forcedAsksFirstReason:
          drafted.forcedAsksFirstReason ?? "workflow_external_write",
        evidence: drafted.evidence,
        triggerMessageId: latestMessageId,
        taskInstruction,
      });

      await office.setThreadFollowUpRun(
        principalInfo.id,
        runRow.threadId,
        null
      );
      await db
        .update(teammateFollowUpRuns)
        .set({
          outcome: "drafted_follow_up",
          proposalId: proposal.id,
          updatedAt: new Date(),
        })
        .where(eq(teammateFollowUpRuns.id, runId));

      return "drafted_follow_up";
    }
  );

  return typeof outcome === "string" ? outcome : "done";
};
