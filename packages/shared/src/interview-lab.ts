import { z } from "zod";

import { agentTokenQuery } from "./ai-providers.ts";
import { productionInterviewAgent } from "./interview-context.ts";
import type { InterviewProgress, InterviewSession } from "./interview-links.ts";
import type { InterviewReview } from "./interview-review.ts";
import { interviewKindSchema, interviewLocaleSchema } from "./onboarding.ts";
import type { ResearchMetrics } from "./research-metrics.ts";

export { researchMetricsSchema } from "./research-metrics.ts";
export type { ResearchMetrics } from "./research-metrics.ts";

// The lab's staff interface. Only the private service binding accepts these
// commands. A participant never sees a staff id, note or review.
// Keep the notice agreed to for existing data. New calls always require
// recording consent. Each notice has a second number for a guided role.
// "optional" left recording to a choice;
// "recorded" required it and keeps nothing once the interview is deleted;
// "benchmarked", the one new interviews agree to, also erases contact
// details within labContactRetentionDays and, once the interview expires,
// keeps its anonymous statistics (AnonymousBenchmark).
const labNotices = {
  optional: [6, 7],
  recorded: [8, 9],
  // Same statistics and retention, before explicit US voice disclosure.
  previousBenchmarked: [10, 11],
  // US voice processing disclosed, before optional Grasp audio training.
  usVoice: [12, 13],
  optionalTraining: [14, 15],
  // Earlier terms also allowed audio-only erasure while keeping the transcript.
  separateAudioDeletion: [16, 17],
  benchmarked: [18, 19],
} as const;
export type LabTerms = keyof typeof labNotices;
// Compare interviewer versions over several years. Invites without consent
// lapse sooner. Neither opening a link nor editing a transcript renews a
// deadline.
export const labRetentionDays = 1825;
export const labInviteDays = 30;
export const labContactRetentionDays = 30;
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
export const labNoticeFor = (
  persona: Pick<PersonaBrief, "factGuides"> | undefined,
  terms: LabTerms
): number => labNotices[terms][persona?.factGuides ? 1 : 0];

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

// Only public identifiers and revision labels: never a provider's raw
// settings, prompt or credentials. "unspecified" names what interviews
// issued before versions carried these labels didn't record.
const identifier = z
  .string()
  .max(128)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/ -]*$/u)
  .refine((value) => value === value.trim() && value !== "unspecified");

// ElevenLabs also returns date-pinned Claude models, e.g. claude-sonnet-4@20250514.
export const datedModelId = z
  .string()
  .max(128)
  .regex(/^claude-[a-zA-Z0-9.-]+@\d{8}$/u);

/**
 * Whether `agent` may run a research interview: an ElevenLabs agent ID the
 * token query takes as it is, and never the one client interviews use.
 */
export const researchAgent = (agent: string): boolean =>
  agent !== productionInterviewAgent &&
  agentTokenQuery.test(`?agent_id=${agent}`);

/**
 * An interviewer version as staff add it: its label, never reused, the
 * ElevenLabs agent it runs (never the one client interviews use) and the
 * public configuration labels. Research verifies them and the privacy
 * settings with ElevenLabs again before storing the version.
 */
export const interviewerVersionInputSchema = z.strictObject({
  label,
  agentId: z.string().refine(researchAgent),
  promptVersion: identifier,
  model: identifier.or(datedModelId),
  voice: identifier,
  conversationSettings: identifier,
  providerRecordingOff: z.literal(true),
  providerRetentionDays: z.int().min(0).max(30),
});
export type InterviewerVersionInput = z.infer<
  typeof interviewerVersionInputSchema
>;

/** Public configuration identifiers and the provider's privacy controls.
 * A retention of -1 is unlimited. Missing retention is never assumed safe. */
export interface AgentPrivacy {
  agentId: string;
  model: string;
  voice: string;
  promptVersion: string;
  conversationSettings: string;
  providerRecordingOff: boolean;
  providerRetentionDays: number | null;
  deleteTranscriptAndPii: boolean;
  zeroRetentionMode: boolean;
}

/**
 * The days ElevenLabs keeps the agent's conversations, if a version may
 * use it: zero retention mode, or voice recording off and deletion of
 * transcripts and derived personal data within 30 days.
 */
export const agentRetentionDays = (agent: AgentPrivacy): number | null => {
  if (agent.zeroRetentionMode) {
    return 0;
  }
  const days = agent.providerRetentionDays;
  return agent.providerRecordingOff &&
    agent.deleteTranscriptAndPii &&
    days !== null &&
    Number.isInteger(days) &&
    days >= 0 &&
    days <= 30
    ? days
    : null;
};

/**
 * What staff must change in ElevenLabs before a version may use the
 * agent, in words, or `null` when nothing.
 */
export const agentPrivacyProblem = (agent: AgentPrivacy): string | null => {
  if (agentRetentionDays(agent) !== null) {
    return null;
  }
  if (!agent.providerRecordingOff) {
    return "ElevenLabs records this agent’s conversations. Turn off voice recording in the agent’s privacy settings in ElevenLabs first.";
  }
  if (!agent.deleteTranscriptAndPii) {
    return "In ElevenLabs, open the agent’s data retention settings and turn on “Delete Transcript and Derived Fields (PII)”. Then check again.";
  }
  const days = agent.providerRetentionDays;
  if (days === null) {
    return "ElevenLabs didn’t report a retention period. Set retention to 0–30 days in the agent’s privacy settings and try again.";
  }
  if (days < 0) {
    return "ElevenLabs keeps this agent’s conversations without limit. Set retention to 0–30 days in the agent’s privacy settings in ElevenLabs first.";
  }
  return `ElevenLabs keeps this agent’s conversations ${days} days. Set retention to 0–30 days in the agent’s privacy settings in ElevenLabs first.`;
};

/** Build a version only from the settings the provider verified. */
export const agentVersionInput = (
  versionLabel: string,
  agent: AgentPrivacy
): InterviewerVersionInput | null => {
  const days = agentRetentionDays(agent);
  if (days === null) {
    return null;
  }
  return {
    label: versionLabel,
    agentId: agent.agentId,
    model: agent.model,
    voice: agent.voice,
    promptVersion: agent.promptVersion,
    conversationSettings: agent.conversationSettings,
    providerRecordingOff: true,
    providerRetentionDays: days,
  };
};

export const agentCursorSchema = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[!-~]+$/u);

/** An interviewer version as stored: immutable but for its archiving. */
export interface InterviewerVersion extends InterviewerVersionInput {
  createdAt: number;
  createdBy: string;
  archivedAt: number | null;
  archivedBy: string | null;
}

/**
 * The recorder's one format (apps/research's stereo-clips.ts writes it, the
 * lab's audio.ts accepts nothing else): 16-bit PCM WAV at 16 kHz, in two
 * channels (the participant left, the interviewer right), in clips of at
 * most ten seconds behind the canonical 44-byte header.
 */
export const labRecording = {
  sampleRate: 16_000,
  channels: 2,
  bitsPerSample: 16,
  clipMs: 10_000,
  headerBytes: 44,
} as const;
/** Bytes of one sample of every channel. */
export const labRecordingFrameBytes =
  (labRecording.channels * labRecording.bitsPerSample) / 8;
/** The most frames one clip holds. */
export const labRecordingClipFrames =
  (labRecording.sampleRate * labRecording.clipMs) / 1000;
/** The most bytes one clip's file takes. */
export const labRecordingMaxBytes =
  labRecording.headerBytes + labRecordingClipFrames * labRecordingFrameBytes;

export const interviewChoiceSchema = z.discriminatedUnion("role", [
  z.strictObject({
    locale: interviewLocaleSchema,
    role: z.literal("assigned"),
  }),
  z.strictObject({
    locale: interviewLocaleSchema,
    role: z.literal("self"),
    ...z
      .strictObject(profile)
      .partial({ company: true, team: true, title: true }).shape,
  }),
  z.strictObject({
    locale: interviewLocaleSchema,
    role: z.literal("persona"),
    personaId: id,
  }),
  z.strictObject({ locale: interviewLocaleSchema, role: z.literal("random") }),
]);
export type InterviewChoice = z.infer<typeof interviewChoiceSchema>;

export const staffInviteSchema = z.strictObject({
  name: profile.name.optional(),
  persona: personaRefSchema.optional(),
  version: label,
  retentionDays,
});
export type StaffInvite = z.infer<typeof staffInviteSchema>;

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
  z.strictObject({
    action: z.literal("savePersona"),
    // The page chooses a new persona's, so saving again after a lost
    // answer can't create it twice.
    id,
    /** The revision edited; none creates the persona. */
    version: version.optional(),
    persona: personaInputSchema,
  }),
  z.strictObject({ action: z.literal("archivePersona"), id, version }),
  z.strictObject({
    action: z.literal("settings"),
    settings: researchSettingsSchema,
    expected: researchSettingsSchema,
  }),
  z.strictObject({
    action: z.literal("addVersion"),
    version: interviewerVersionInputSchema,
    // At save, distinguish zero retention mode from scheduled deletion
    // after zero days. Both store the same effective retention.
    zeroRetentionMode: z.boolean().optional(),
  }),
  z.strictObject({ action: z.literal("archiveVersion"), label }),
  z.strictObject({
    action: z.literal("listAgents"),
    cursor: agentCursorSchema.optional(),
  }),
  z.strictObject({
    action: z.literal("inspectAgent"),
    agentId: z.string().refine(researchAgent),
  }),
  z.strictObject({
    action: z.literal("email"),
    invite: staffInviteSchema,
    emails: z.array(email).min(1).max(20),
    message: z.string().trim().max(2000),
  }),
  z.strictObject({ action: z.literal("resend"), id }),
  z.strictObject({ action: z.literal("list"), before: z.int().optional() }),
  z.strictObject({ action: z.literal("create"), invite: staffInviteSchema }),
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
  // Clips recorded before stereo was required may have one channel.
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
  /** Until chosen, locale is the mail language and an unassigned kind is a placeholder. */
  awaitingChoice?: true;
  weightedScore?: number;
  roleReview?: RoleReview;
  recordedMs?: number;
  recordingRequired?: boolean;
  metrics?: ResearchMetrics;
  email?: string;
  /**
   * Its invitation email: `sent` when the mail service acknowledged it,
   * `failed` when it never left, `unconfirmed` when the service's answer
   * was lost or named no message, so it may still arrive.
   */
  delivery?: "pending" | "sent" | "failed" | "unconfirmed";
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
/**
 * What a completed interview agreed to under the "benchmarked" terms leaves
 * once it expires: its scores, reviews and measurements, for comparing
 * interviewer versions over time. Nothing links it to the interview or the
 * participant: no id, name, contact, words, audio or notes, and of its time
 * only the UTC month it was invited in ("2026-12").
 */
export interface AnonymousBenchmark extends Pick<
  LabRow,
  | "version"
  | "locale"
  | "kind"
  | "persona"
  | "personaName"
  | "score"
  | "weightedScore"
  | "rating"
  | "facts"
  | "corrections"
  | "durationMs"
  | "review"
  | "roleReview"
  | "metrics"
> {
  month: string;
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
    // Grasp may use this audio to improve the current interviewer. Never providers.
    trainingAllowed: boolean;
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
      settings: ResearchSettings;
      benchmarks: AnonymousBenchmark[];
      /** Every interviewer version, archived ones included, oldest first. */
      versions: InterviewerVersion[];
      /** Whether this environment has what public enrollment needs. */
      enrollmentConfigured: boolean;
      /** Which services are configured for invitations and public sign-ups. */
      invitationSetup: {
        voice: boolean;
        audio: boolean;
        email: boolean;
        verification: boolean;
      };
    }
  | {
      type: "agents";
      agents: { agentId: string; name: string }[];
      nextCursor?: string;
    }
  | { type: "agent"; agent: AgentPrivacy }
  | {
      type: "delivery";
      sent: number;
      failed: number;
      failedAddresses: string[];
      /**
       * Interviews created whose email the mail service may or may not
       * have accepted: in neither `sent` nor `failed`.
       */
      unconfirmedAddresses: string[];
      cooldown: string[];
      limited: string[];
    }
  | {
      type: "list";
      rows: LabRow[];
      before: number | null;
    }
  | { type: "created"; id: string; url: string }
  | { type: "detail"; interview: LabDetail }
  | { type: "done" }
  /** Carried out, but whether its email went out is unknown. */
  | { type: "unconfirmed" }
  | { type: "error"; message: string; code?: "label_taken" };

/**
 * A participant's interview as their link opens it: the session, and the
 * call measurements their browser saved last, which it goes on from.
 */
export interface LabSession extends InterviewSession {
  metrics?: ResearchMetrics;
}

export interface LabService {
  manage: (accessToken: string, command: LabCommand) => Promise<LabResult>;
}

export const isLabService = (service: unknown): service is LabService =>
  typeof service === "object" &&
  service !== null &&
  typeof Reflect.get(service, "manage") === "function";
