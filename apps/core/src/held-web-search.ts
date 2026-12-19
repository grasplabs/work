import { defineSignal } from "@earendil-works/pi-durable";
import { bool, obj } from "@earendil-works/pi-schema";
import { webSearchRequestSchema } from "@grasp-os/shared/capability";
import { z } from "zod";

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
