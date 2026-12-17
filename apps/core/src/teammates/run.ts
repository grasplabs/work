import type { WorkflowStep } from "@grasp-os/workerflow/contracts";
import { and, eq, lt } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { teammateDecisions, teammateRuns } from "../db/core/schema.ts";
import { agentOffice } from "../durable-objects.ts";
import type { TeammateRunPin } from "../workflows/engine.ts";

export const projectTeammate = async (
  env: Env,
  id: string,
  status: string,
  sequence: number
) => {
  await drizzle(env.DB)
    .update(teammateRuns)
    .set({ status, sequence })
    .where(and(eq(teammateRuns.id, id), lt(teammateRuns.sequence, sequence)));
};

export const runTeammate = async (
  env: Env,
  pin: TeammateRunPin,
  step: WorkflowStep
) => {
  const { proposal, attempt } = pin;
  if (!pin.delivery) {
    const status = await step.do(
      "Draft reply",
      async () =>
        await agentOffice(env, pin.principal).draft(
          proposal,
          pin.generation,
          attempt
        )
    );
    if (status !== "pending" && status !== "approved") {
      return status;
    }
    await step.waitForEvent("Sponsor decision", {
      type: "decision",
      timeout: "30 days",
    });
  }
  const receipt = await step.do(
    "Deliver approved reply",
    async () =>
      await agentOffice(env, pin.principal).deliver(
        proposal,
        pin.generation,
        attempt
      )
  );
  await step.do("Record delivery", async () => {
    if (
      receipt === "sent" ||
      receipt === "unknown_outcome" ||
      receipt === "failed"
    ) {
      await drizzle(env.DB)
        .update(teammateDecisions)
        .set({ status: receipt })
        .where(
          and(
            eq(teammateDecisions.id, proposal),
            eq(teammateDecisions.generation, pin.generation),
            eq(teammateDecisions.status, "approved")
          )
        );
    }
    return receipt;
  });
  return receipt;
};
