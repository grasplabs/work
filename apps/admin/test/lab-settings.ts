/** The lab in the admin's local Worker tests and browser journeys. */
export const labSettings = {
  LAB_ORIGIN: "https://research.test",
  LAB_ELEVENLABS_KEY: "local-research-key",
};

/** One agent in the local ElevenLabs workspace, for both admin test suites. */
export const researchAgents = (url: URL) => {
  if (url.origin !== "https://api.eu.residency.elevenlabs.io") {
    return null;
  }
  if (url.pathname === "/v1/convai/agents") {
    return Response.json({
      agents: [{ agent_id: "agent_trial", name: "Research interviewer" }],
      has_more: false,
    });
  }
  if (url.pathname === "/v1/convai/agents/agent_trial") {
    return Response.json({
      agent_id: "agent_trial",
      version_id: "version-1",
      conversation_config: {
        agent: { prompt: { llm: "claude-sonnet-4-5@20250929" } },
        tts: { voice_id: "voice-1" },
      },
      platform_settings: {
        privacy: {
          delete_transcript_and_pii: true,
          record_voice: false,
          retention_days: 7,
        },
      },
    });
  }
  throw new Error(`Unexpected ElevenLabs request to ${url.pathname}`);
};
