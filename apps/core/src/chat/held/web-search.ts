import { defineSignal } from "@earendil-works/pi-durable";
import { bool, obj } from "@earendil-works/pi-schema";
import { createAuditEvent } from "@grasp-os/shared/audit";
import { webSearchRequestSchema } from "@grasp-os/shared/capability";
import { z } from "zod";

import { agentCallEntry } from "../assistant/scope.ts";
import type { AgentScope } from "../assistant/scope.ts";

// pi stores the display and dispatch input together in the sleeping tool's
// checkpoint. Only this task can consume its decision, even after eviction.
export const WebSearchDecided = defineSignal({
  name: "grasp.web-search-decided",
  version: 1,
  schema: obj({ approve: bool() }),
});

export const heldWebSearchSchema = webSearchRequestSchema
  .pick({ queries: true, freshness: true })
  .extend({ id: z.uuid() });

export const webCheckpoint = z.object({
  search: heldWebSearchSchema,
  since: z.number(),
});

// Approval records the person's decision even if the resumed guard or
// provider subsequently refuses the search. Only the count reaches audit.
export const webDecisionEvent = (
  scope: Omit<AgentScope, "runId">,
  queries: number,
  approve: boolean
) =>
  createAuditEvent(
    agentCallEntry(
      scope,
      {
        method: "web.search",
        detail: { queries, decision: approve ? "approved" : "declined" },
      },
      approve ? undefined : { outcome: "refused", reason: "declined" }
    ),
    "core"
  );
