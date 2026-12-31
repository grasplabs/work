// Grasp's own AI features, the ones Grasp pays for, on its own keys: what
// the model gateway records each call on Grasp's key as, and what the
// admin's spend overview sums by. Which provider and model each uses is
// fixed in core's code (src/models/platform-ai.ts), always at the provider's EU
// data residency host.

/** Grasp's own AI features, as the gateway records them. */
export const platformAiFeatures = [
  /**
   * Grasp's own conversion of uploaded PDFs, which no release does any
   * more: its usage rows stay, so what it cost still reads by its name.
   */
  "conversion",
  "transcription",
  "speech",
  /** The onboarding interview's own turns: its lines, and what it writes down. */
  "interview",
  /** An interview held as one live conversation with Grasp's ElevenLabs agent. */
  "conversation",
  /** The opportunity map Grasp's staff ask for: the audit's report. */
  "opportunity_map",
  /**
   * Not a feature of Grasp's: the organization's own AI, where it runs on
   * Grasp's key (`graspAi`, @grasp-os/shared/ai-providers). Grasp pays the
   * provider and the organization pays Grasp, so it is told apart from
   * what Grasp's own features cost.
   */
  "organization",
] as const;

/** One of Grasp's own AI features. */
export type PlatformAiFeature = (typeof platformAiFeatures)[number];
