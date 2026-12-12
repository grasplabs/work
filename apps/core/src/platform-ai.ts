import { productionInterviewAgent } from "@grasp-os/shared/interview-context";
import type { Speaker } from "@grasp-os/shared/voice";

// Grasp's own AI features, the ones Grasp pays for, fixed in code:
// changing a provider, a model or a voice is a change here, released as
// any change is. Each goes through the model gateway (models.ts) with
// Grasp's own key for its provider, which connect holds, always at the
// provider's EU data residency host (`platformRouteOf`, @grasp-os/shared/
// ai-providers): keeping it in the EU is Grasp's to do, so no deployment
// turns a feature off for it. A provider Grasp has no key for leaves its
// feature unavailable, never served by another.

/**
 * Each speaker's voice in the admin's onboarding, by its ElevenLabs ID.
 * Stephen's is the interview agent's own voice, so he sounds the same to
 * the admin as to whoever he interviews (the owner's ask, 2026-11-27);
 * it is read from the agent when it can be (speech.ts), and this one is
 * kept for when it can't. Claire's is "Jessica": playful, bright and
 * warm. The sample speakers are ElevenLabs's own voices, each clearly
 * not Stephen. As before Grasp moved its speech to KugelAudio, then
 * Mistral.
 */
const onboardingVoices = {
  stephen: "3svOJAOhuPHXwQC2H5eq",
  claire: "r1KmysJdVYZjJCm4mL3b",
  lisa: "EXAVITQu4vr4xnSDxMaL",
  mark: "cjVigY5qzO86Huf0OWal",
  tim: "TX3LPaxmHKxFdv7VOQHJ",
} as const satisfies Record<Speaker, string>;

/**
 * Stephen's voice in an interview held with the ElevenLabs agent: the
 * agent's own voice, so the guide before it and anything said outside the
 * conversation sound like the one who talks with them (the owner's ask,
 * 2026-11-26). The sample speakers keep the admin's onboarding's.
 */
const agentVoices = {
  ...onboardingVoices,
  stephen: "3svOJAOhuPHXwQC2H5eq",
} as const satisfies Record<Speaker, string>;

/**
 * The longest one conversation with the interview agent (`platformAi.agent`)
 * runs, in seconds: what each one opened is charged at, against the link's
 * listening for the day, until ElevenLabs reports how long it really ran
 * (onboarding/voice.ts). It must equal the agent's
 * `conversation_config.conversation.max_duration_seconds` in ElevenLabs's
 * dashboard, or a conversation can run past what it was charged at. The
 * amount waits on Nick (review of #2669, 6.8).
 */
const maxConversationSeconds = 30 * 60;

/**
 * How many conversations one deployment holds open at once with the
 * interview agent: the agent holds 20 at once across every deployment
 * (`platform_settings.call_limits.agent_concurrency_limit` in ElevenLabs's
 * dashboard, which refuses one more), so one company can't take every one
 * of them. Counted as each opens (onboarding/store.ts `reserveListening`).
 * Both amounts wait on Nick (review of #2669, 6.8).
 */
const deploymentConversations = 10;

/**
 * Each feature's provider and model: OpenAI's GPT-4o Transcribe writes
 * down a recording, and Mistral's Voxtral realtime transcription speech as
 * it is said, live (`liveTranscription`: a dictation, the words over the
 * box in an interview); ElevenLabs's Eleven v4 says an interview's lines
 * outside its conversation (`speech`) and the admin's onboarding
 * (`onboardingSpeech`), each with its own voices. A live interview is a
 * conversation with Grasp's ElevenLabs agent (`agent`), which also writes
 * down what was said, as it talks.
 */
export const platformAi = {
  transcription: { provider: "openai", model: "gpt-4o-transcribe" },
  liveTranscription: {
    provider: "mistral",
    model: "voxtral-mini-transcribe-realtime-3",
  },
  /** An interview's lines: in the voice of the agent that holds it live. */
  speech: {
    provider: "elevenlabs",
    model: "eleven_v4",
    voices: agentVoices,
  },
  onboardingSpeech: {
    provider: "elevenlabs",
    model: "eleven_v4",
    voices: onboardingVoices,
  },
  /**
   * The opportunity map (onboarding/opportunity-map.ts), the audit's
   * report Grasp's staff ask for and Grasp pays for: OpenAI's GPT-5.5,
   * one of the two models Grasp's AI runs an organization's own work on
   * (`graspAi` in the shared ai-providers), and the one of them with an EU
   * data residency host. Which model writes it is the owner's to settle;
   * this is the one place it is set.
   */
  opportunityMap: { provider: "openai", model: "openai/gpt-5.5" },
  /**
   * The interview held as a live conversation with Grasp's ElevenLabs
   * agent (core's onboarding/voice.ts): who Stephen is, what he says
   * first, his voice, his ears and the model he answers with are the
   * agent's, as its dashboard sets them. The agent is Grasp's own; the
   * browser joins it with a token core asks for on Grasp's key. Nothing
   * in the repo pins its settings: its longest conversation is set there
   * to `maxConversationSeconds`.
   */
  agent: {
    provider: "elevenlabs",
    id: productionInterviewAgent,
    maxConversationSeconds,
    deploymentConversations,
  },
} as const;
