import { z } from "zod";

import type { InterviewProgress } from "./interview-links.ts";
import type { InterviewReview } from "./interview-review.ts";
import { interviewKindSchema, interviewLocaleSchema } from "./onboarding.ts";

// The lab's staff interface. Only the private service binding accepts these
// commands. A participant never sees a staff id, note or review.
export const labNotice = 3;
// Compare changes across one annual cycle. Invites without consent lapse
// sooner. Neither opening a link nor editing a transcript renews a deadline.
export const labRetentionDays = 365;
export const labInviteDays = 30;
export const labInviteSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  company: z.string().trim().max(80),
  team: z.string().trim().max(80),
  title: z.string().trim().max(80),
  kind: interviewKindSchema,
  locale: interviewLocaleSchema,
  version: z.string().trim().min(1).max(64),
  retentionDays: z.int().min(1).max(labRetentionDays),
});
export type LabInvite = z.infer<typeof labInviteSchema>;

const id = z.uuid();
export const labCommandSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list"), before: z.number().optional() }),
  z.strictObject({ action: z.literal("create"), invite: labInviteSchema }),
  z.strictObject({ action: z.literal("read"), id }),
  z.strictObject({ action: z.literal("revoke"), id }),
  z.strictObject({ action: z.literal("delete"), id }),
  z.strictObject({ action: z.literal("review"), id }),
  z.strictObject({
    action: z.literal("note"),
    id,
    line: z.int().nonnegative().nullable(),
    text: z.string().trim().min(1).max(2000),
  }),
]);
export type LabCommand = z.infer<typeof labCommandSchema>;
export interface LabRow extends LabInvite {
  id: string;
  createdAt: number;
  expiresAt: number;
  status: "invited" | "opened" | "started" | "completed" | "revoked";
  completedAt: number | null;
  durationMs: number;
  rating: number | null;
  facts: number;
  corrections: number;
  turns: number;
  review: InterviewReview | null;
}
export interface LabDetail extends LabRow {
  grader: string | null;
  access: { at: number; staff: string; action: string }[];
  build: string;
  agent: string;
  consentAt: number | null;
  progress: InterviewProgress | null;
  feedback: string | null;
  notes: { line: number | null; text: string; author: string; at: number }[];
  corrected: string[];
  lineTimes: (number | null)[];
  findings: { line: number; suggestion: string }[];
  reviewStatus: "pending" | "ready" | "failed" | "unavailable";
}
export type LabResult =
  | { type: "list"; rows: LabRow[]; versions: string[]; before: number | null }
  | { type: "created"; id: string; url: string }
  | { type: "detail"; interview: LabDetail }
  | { type: "done" }
  | { type: "error"; message: string };

export interface LabService {
  manage: (accessToken: string, command: LabCommand) => Promise<LabResult>;
}

export const isLabService = (service: unknown): service is LabService =>
  typeof service === "object" &&
  service !== null &&
  typeof Reflect.get(service, "manage") === "function";
