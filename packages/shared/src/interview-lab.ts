import { z } from "zod";

import type { InterviewProgress } from "./interview-links.ts";
import type { InterviewReview } from "./interview-review.ts";
import { interviewKindSchema, interviewLocaleSchema } from "./onboarding.ts";
import type { ResearchMetrics } from "./research-metrics.ts";

export { researchMetricsSchema } from "./research-metrics.ts";
export type { ResearchMetrics } from "./research-metrics.ts";

// The lab's staff interface. Only the private service binding accepts these
// commands. A participant never sees a staff id, note or review.
// Reserve the next revision for guided roles. Advance the base past both
// revisions when changing the notice shared by all participants.
export const labNotice = 6;
const guidedRoleNotice = labNotice + 1;
// Compare changes across one annual cycle. Invites without consent lapse
// sooner. Neither opening a link nor editing a transcript renews a deadline.
export const labRetentionDays = 365;
export const labInviteDays = 30;
const id = z.uuid();
const version = z.int().positive();
const label = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[^\p{Cc}]+$/u);
const retentionDays = z.int().min(1).max(labRetentionDays);
const profile = {
  name: z.string().trim().min(1).max(80),
  company: z.string().trim().max(80),
  team: z.string().trim().max(80),
  title: z.string().trim().max(80),
  kind: interviewKindSchema,
};

export const personaVariants = ["open", "reserved", "distracted"] as const;
export type PersonaVariant = (typeof personaVariants)[number];
export const personaRefSchema = z.strictObject({
  id,
  version,
  variant: z.enum(personaVariants),
});
export type PersonaRef = z.infer<typeof personaRefSchema>;
const text = z.string().trim().min(1);
export const personaTopics = [
  "responsibilities",
  "workflow",
  "tools",
  "handoffs",
  "exceptions",
  "workarounds",
  "knowledge",
  "friction",
  "improvements",
] as const;
export type PersonaTopic = (typeof personaTopics)[number];
export const factDepths = ["surface", "operational", "hidden"] as const;
export type FactDepth = (typeof factDepths)[number];
export const factWeights = {
  surface: 1,
  operational: 2,
  hidden: 3,
} as const satisfies Record<FactDepth, number>;
// These are editorial defaults. Staff can change the depth of any individual
// fact in a new revision without changing what older interviews measure.
export const topicDepths = {
  responsibilities: "surface",
  workflow: "operational",
  tools: "surface",
  handoffs: "operational",
  exceptions: "hidden",
  workarounds: "hidden",
  knowledge: "hidden",
  friction: "operational",
  improvements: "operational",
} as const satisfies Record<PersonaTopic, FactDepth>;

export const maxPersonaFacts = 30;
const factGuideSchema = z.strictObject({
  topic: z.enum(personaTopics),
  depth: z.enum(factDepths),
});
export type FactGuide = z.infer<typeof factGuideSchema>;

// The grader references facts by their position in this immutable revision.
// Older snapshots have no guides and keep their original, unweighted score.
export const personaInputSchema = z
  .strictObject({
    ...profile,
    background: text.max(4000),
    facts: z.array(text.max(500)).min(1).max(maxPersonaFacts),
    factGuides: z.array(factGuideSchema).max(maxPersonaFacts).optional(),
  })
  .refine(
    ({ facts, factGuides }) =>
      !factGuides || factGuides.length === facts.length,
    { path: ["factGuides"], message: "Give every fact a topic and a level." }
  );
export type PersonaInput = z.infer<typeof personaInputSchema>;
// Only guided roles add the private review of how the role was played.
// Other interviews keep their original consent and recordings.
export const labNoticeFor = (persona?: Pick<PersonaBrief, "factGuides">) =>
  persona?.factGuides ? guidedRoleNotice : labNotice;

export interface PersonaVersion extends PersonaInput {
  id: string;
  version: number;
  createdAt: number;
  archived: boolean;
}
export type PersonaOption = Pick<
  PersonaVersion,
  "id" | "version" | "name" | "title" | "company"
>;
export interface PersonaBrief extends Omit<PersonaVersion, "factGuides"> {
  factGuides?: Pick<FactGuide, "topic">[];
  variant: PersonaVariant;
}

export const researchContentSchema = z
  .strictObject({
    slug: z
      .string()
      .max(100)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u),
    kind: z.enum([
      "experiment",
      "paper",
      "study",
      "benchmark",
      "demo",
      "survey",
      "dataset",
    ]),
    title: text.max(160),
    description: text.max(500),
    body: z.string().trim().max(50_000),
    url: z.union([
      z.literal(""),
      z.url({ protocol: /^https$/u, hostname: z.regexes.domain }).max(2048),
    ]),
    minutes: z.int().min(0).max(1440),
    featured: z.boolean(),
    published: z.boolean(),
  })
  .refine(
    (content) => content.slug !== "interview" || content.kind === "experiment"
  );
export type ResearchContent = z.infer<typeof researchContentSchema>;
export const researchSettingsSchema = z.strictObject({
  paused: z.boolean(),
  publicRegistration: z.boolean(),
  versions: z
    .array(label)
    .max(50)
    .refine((values) => new Set(values).size === values.length),
  retentionDays,
  dailyLimit: z.int().positive(),
});
export type ResearchSettings = z.infer<typeof researchSettingsSchema>;
export interface ResearchCatalog {
  inviteDays: number;
  content: ResearchContent[];
  personas: PersonaOption[];
  registrationOpen: boolean;
  turnstileSiteKey: string | null;
}

const email = z.string().trim().max(254).pipe(z.email());
export const publicEnrollmentSchema = z
  .strictObject({
    email,
    locale: interviewLocaleSchema,
    turnstileToken: text.max(2048),
    role: z.enum(["self", "random", "persona"]),
    ...z.strictObject(profile).partial().shape,
    personaId: id.optional(),
  })
  .refine((input) => {
    if (input.role === "self") {
      return (
        input.name !== undefined &&
        input.kind !== undefined &&
        input.personaId === undefined
      );
    }
    return (
      (input.role === "persona") === (input.personaId !== undefined) &&
      Object.keys(profile).every((key) => !Object.hasOwn(input, key))
    );
  });
export type PublicEnrollment = z.infer<typeof publicEnrollmentSchema>;
export interface Assessment {
  work?: Pick<InterviewProgress["facts"][number], "tag" | "text">[];
  score: number | null;
  weightedScore?: number;
  discovered: string[];
  missed: string[];
  suggestions: string[];
  pending: boolean;
}

export const labInviteSchema = z.strictObject({
  ...profile,
  persona: personaRefSchema.optional(),
  locale: interviewLocaleSchema,
  version: label,
  retentionDays,
});
export type LabInvite = z.infer<typeof labInviteSchema>;

export const labCommandSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("research") }),
  z
    .strictObject({
      action: z.literal("savePersona"),
      id: id.optional(),
      version: version.optional(),
      persona: personaInputSchema,
    })
    .refine(
      (command) =>
        (command.id === undefined) === (command.version === undefined)
    ),
  z.strictObject({ action: z.literal("archivePersona"), id, version }),
  z.strictObject({
    action: z.literal("saveContent"),
    content: researchContentSchema,
    expected: researchContentSchema.nullable().optional(),
  }),
  z.strictObject({
    action: z.literal("settings"),
    settings: researchSettingsSchema,
    expected: researchSettingsSchema.optional(),
  }),
  z.strictObject({
    action: z.literal("email"),
    invite: labInviteSchema,
    emails: z.array(email).min(1).max(20),
    message: z.string().trim().max(2000),
  }),
  z.strictObject({ action: z.literal("resend"), id }),
  z.strictObject({ action: z.literal("list"), before: z.number().optional() }),
  z.strictObject({ action: z.literal("create"), invite: labInviteSchema }),
  z.strictObject({ action: z.literal("read"), id }),
  z.strictObject({ action: z.literal("audio"), id, clip: z.uuid() }),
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
export interface LabRecordingClip {
  id: string;
  at: number;
  durationMs: number;
  bytes: number;
  channels: 1 | 2;
}
export interface LabRecording {
  consentedAt: number;
  clips: LabRecordingClip[];
}
// Staff-only estimates. Never use these to grade or screen a participant.
export const roleFits = [
  "consistent",
  "mixed",
  "different",
  "unclear",
] as const;
export type RoleFit = (typeof roleFits)[number];
export interface RoleReview {
  adherence: RoleFit;
  consistency: RoleFit;
  // How each matched target first came up.
  volunteered: number;
  prompted: number;
  probed: number;
  unclassified: number;
  // How well the participant's words support the interviewer's statements.
  supported: number;
  unsupported: number;
  uncertain: number;
}
export interface LabRow extends LabInvite {
  weightedScore?: number;
  roleReview?: RoleReview;
  recordedMs?: number;
  metrics?: ResearchMetrics;
  email?: string;
  delivery?: "pending" | "sent" | "failed";
  returning?: boolean;
  personaName?: string;
  score?: number;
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
  recording?: LabRecording;
  configuration?: {
    promptVersion: string;
    model: string;
    voice: string;
    conversationSettings: string;
    rubricRevision: string;
    activeVersions: string[];
    assignmentMode: "manual" | "random" | "unspecified";
    recordingEnabled: boolean;
    trainingAllowed: false;
  };
  personaVersion?: PersonaVersion;
  assessment?: Assessment;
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
  | { type: "audio"; base64: string }
  | {
      type: "research";
      personas: PersonaVersion[];
      content: ResearchContent[];
      settings: ResearchSettings;
    }
  | { type: "delivery"; sent: number; failed: number }
  | {
      type: "list";
      rows: LabRow[];
      versions: string[];
      enrollmentConfigured: boolean;
      before: number | null;
    }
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
