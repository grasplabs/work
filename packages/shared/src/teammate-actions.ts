import { z } from "zod";

import { sha256Hex } from "./encoding.ts";
import { validTeammateHandle } from "./inbound-mail.ts";
import { canonicalJson } from "./json.ts";
import type { Json } from "./json.ts";

export const proposalHash = async (action: Json): Promise<string> =>
  await sha256Hex(canonicalJson(action));
export interface ShadowReceipt {
  state: "shadow";
  proposalHash: string;
}
const proposalSchema = z.strictObject({
  id: z.string(),
  digest: z.string(),
  contact: z.string(),
  subject: z.string(),
  original: z.string(),
  body: z.string(),
  badge: z.enum(["verified", "outside", "unverified"]),
  status: z.enum([
    "pending",
    "approved",
    "skipped",
    "sent",
    "unknown_outcome",
    "dismissed",
    "failed",
    "drafting",
  ]),
});
export type TeammateApprovalProposal = z.infer<typeof proposalSchema>;
export const teammatePageSchema = z.strictObject({
  hired: z.boolean(),
  status: z.enum(["active", "paused", "revoked"]).nullable(),
  generation: z.int(),
  sponsor: z.boolean(),
  suffix: z.string(),
  mailbox: z
    .strictObject({ address: z.string(), display: z.string() })
    .nullable(),
  items: z.array(proposalSchema),
  local: z.boolean(),
});
export type TeammatePage = z.infer<typeof teammatePageSchema>;
const decision = { id: z.string(), digest: z.string() };
export const teammateActionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("read") }),
  z.strictObject({ type: z.literal("hire") }),
  z.strictObject({
    type: z.enum(["pause", "resume", "revoke"]),
    generation: z.int().positive(),
  }),
  z.strictObject({
    type: z.literal("reassignSponsor"),
    generation: z.int().positive(),
    email: z.email(),
  }),
  z.strictObject({ type: z.literal("dismiss"), ...decision }),
  z.strictObject({ type: z.literal("retry"), ...decision }),
  z.strictObject({
    type: z.literal("setup"),
    handle: z.string().refine(validTeammateHandle),
    display: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .regex(/^[^\p{Cc}\u2028\u2029]+$/u),
  }),
  z.strictObject({
    type: z.literal("approve"),
    ...decision,
    body: z.string().min(1).max(20_000).regex(/\S/u),
  }),
  z.strictObject({ type: z.literal("skip"), ...decision }),
  z.strictObject({
    type: z.literal("simulate"),
    kind: z.enum(["reply", "hostile"]),
  }),
]);
export type TeammateAction = z.infer<typeof teammateActionSchema>;
