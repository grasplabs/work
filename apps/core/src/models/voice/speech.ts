import type { SpeechSynthesis } from "@grasp-os/shared/voice";

import { platformAi } from "../../platform/platform-ai.ts";
import { models } from "../models.ts";
import type { SpeechCall } from "../models.ts";

// Speech synthesis as core implements it: Grasp's own speech feature,
// ElevenLabs for an interview's lines and for the admin's onboarding, both
// in Stephen's voice (platform/platform-ai.ts), through the model gateway
// (models/models.ts), which judges every line by the deployment's rules, meters
// and audits it, and reaches ElevenLabs, in the EU, through connect with
// Grasp's own key. Without that key, every line is refused (`model.not_allowed`).

/** Who says lines, and why: the gateway's audit and rules go by it. */
export type SpeechCaller = Omit<
  SpeechCall,
  "model" | "text" | "voice" | "language"
>;

/** The speech model, as the gateway names it. */
export const speechModel = `${platformAi.speech.provider}/${platformAi.speech.model}`;

/** Speech for `caller`: each line in the speech model, or the one the request names. */
export const platformSpeech = (
  env: Env,
  caller: SpeechCaller
): SpeechSynthesis => ({
  speak: async ({ text, voice, language, model }, signal) => {
    const named = model ?? speechModel;
    return await models(env).speak(
      { ...caller, model: named, text, voice, language },
      signal
    );
  },
});
