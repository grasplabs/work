import type { StartVoiceField } from "@grasp-os/ui/components/prompt-input";

/**
 * The voice's hill (voice-hill.ts), fetched as a PromptInput's first voice
 * starts: its `voiceField`, wherever Grasp hears a voice in one.
 */
export const loadVoiceHill = async (): Promise<StartVoiceField> => {
  const { startVoiceHill } = await import("./voice-hill.ts");
  return startVoiceHill;
};
