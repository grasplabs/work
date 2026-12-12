/** The lab in the admin's local Worker tests and browser journeys. */
export const labSettings = {
  LAB_ORIGIN: "https://interviews.test",
  LAB_AGENTS: JSON.stringify({
    recordingEnabled: false,
    providerRetentionDays: 30,
    agents: { "Stephen v1": "agent_test" },
  }),
  LAB_ELEVENLABS_KEY: "test",
};
