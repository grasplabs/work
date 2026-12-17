import { z } from "zod";

import { identifierSchema } from "./ids.ts";

export const teammateIdentitySchema = z.strictObject({
  type: z.literal("company"),
  id: identifierSchema.regex(/^tm_[a-z0-9-]+$/u),
  sponsor: identifierSchema,
});
export type TeammateIdentity = z.infer<typeof teammateIdentitySchema>;
export type OperationalPrincipal =
  | TeammateIdentity
  | { type: "person"; userId: string };
export const trustLevelSchema = z.enum([
  "shadow",
  "asks_first",
  "tells_you",
  "in_limits",
]);
export type TrustLevel = z.infer<typeof trustLevelSchema>;
export const autonomousContextSchema = z.strictObject({
  principal: teammateIdentitySchema,
  // The office fences this responsibility whenever its authority changes.
  responsibility: z.literal("reply"),
  generation: z.int().positive(),
  trust: trustLevelSchema,
  proposalHash: z.string().regex(/^[a-f0-9]{64}$/u),
  approvedHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/u)
    .optional(),
});
export type AutonomousContext = z.infer<typeof autonomousContextSchema>;
export interface TeammateMailbox {
  address: string;
  display: string;
}
export type ThreadBadge = "verified" | "outside" | "unverified" | "shared";
