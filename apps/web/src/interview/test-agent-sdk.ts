/**
 * ElevenLabs's SDK and its audio worklets, as the page loads them once a
 * conversation opens or is warmed (live.ts `loadAgentSdk`). A test file
 * awaits this at its top level: the modules are fetched while the file
 * loads, before any hook or test runs or any test's clock is faked, so none
 * of the time one is given goes to them, however busy the machine is.
 */
export const agentSdkLoaded = async (): Promise<void> => {
  await Promise.all([
    import("@elevenlabs/client"),
    import("@elevenlabs/client/worklets/rawAudioProcessor.js?url"),
    import("@elevenlabs/client/worklets/audioConcatProcessor.js?url"),
  ]);
};
