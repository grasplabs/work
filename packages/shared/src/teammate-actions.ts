import { z } from "zod";

import { sha256Hex } from "./encoding.ts";
import { validTeammateHandle } from "./inbound-mail.ts";
import { canonicalJson } from "./json.ts";
import type { Json } from "./json.ts";
import { trustLevelSchema } from "./teammates.ts";

export const proposalHash = async (action: Json): Promise<string> =>
  await sha256Hex(canonicalJson(action));
export interface ShadowReceipt {
  state: "shadow";
  proposalHash: string;
}
export const palettes = [
  "dusk",
  "meadow",
  "ember",
  "amber",
  "ocean",
  "sage",
  "clay",
] as const;
const briefSchema = z.strictObject({
  focus: z.enum(["reply", "warm", "book"]),
  tone: z.enum(["warm", "direct", "formal"]),
});
export type Brief = z.infer<typeof briefSchema>;
const paletteSchema = z.enum(palettes);
export type Palette = z.infer<typeof paletteSchema>;
const personSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  email: z.string(),
});
const proposalSchema = z.strictObject({
  id: z.string(),
  digest: z.string(),
  at: z.int(),
  edited: z.boolean(),
  approvedByYou: z.boolean(),
  trust: trustLevelSchema,
  contact: z.string(),
  subject: z.string(),
  original: z.string(),
  body: z.string(),
  badge: z.enum(["verified", "outside", "unverified", "shared"]),
  status: z.enum([
    "held",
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
  principal: z.string().nullable(),
  brief: briefSchema,
  palette: paletteSchema,
  trust: trustLevelSchema,
  members: z.array(personSchema),
  manager: personSchema.nullable(),
  hired: z.boolean(),
  status: z.enum(["active", "paused", "revoked"]).nullable(),
  generation: z.int(),
  sponsor: z.boolean(),
  suffix: z.string(),
  suggestedHandle: z.string(),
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
  z.strictObject({
    type: z.literal("brief"),
    principal: z.string(),
    brief: briefSchema,
  }),
  z.strictObject({
    type: z.enum(["pause", "resume", "revoke"]),
    principal: z.string(),
    generation: z.int().positive(),
  }),
  z.strictObject({
    type: z.literal("reassignSponsor"),
    principal: z.string(),
    generation: z.int().positive(),
    sponsor: z.string(),
  }),
  z.strictObject({ type: z.literal("dismiss"), ...decision }),
  z.strictObject({ type: z.literal("retry"), ...decision }),
  z.strictObject({
    type: z.literal("hire"),
    sponsor: z.string(),
    brief: briefSchema,
    palette: paletteSchema,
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
    kind: z.enum(["reply", "hostile", "cc"]),
  }),
]);
export type TeammateAction = z.infer<typeof teammateActionSchema>;
