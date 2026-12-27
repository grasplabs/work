import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineProject } from "vite-plus";

const scheduledDeletion = (days: number) => ({
  record_voice: false,
  delete_transcript_and_pii: true,
  retention_days: days,
});

// The outbound service recognizes only the study's test agents.
const agentPrivacy: Record<string, object | number> = {
  agent_archived: scheduledDeletion(0),
  agent_saved: scheduledDeletion(0),
  agent_test: scheduledDeletion(30),
  agent_unversioned: scheduledDeletion(7),
  agent_week: scheduledDeletion(7),
  agent_zero: { record_voice: true, zero_retention_mode: true },
  agent_recorded: { ...scheduledDeletion(0), record_voice: true },
  agent_forever: scheduledDeletion(-1),
  agent_ninety: scheduledDeletion(90),
  agent_scoped: 403,
  agent_denied: 401,
  agent_missing: 404,
  agent_outage: 503,
  agent_busy: 429,
  agent_redirect: 302,
  agent_unset: { record_voice: false, retention_days: 0 },
  agent_disabled: { ...scheduledDeletion(0), delete_transcript_and_pii: false },
  agent_incomplete: { record_voice: false, delete_transcript_and_pii: true },
  agent_default: { retention_days: 0, delete_transcript_and_pii: true },
  agent_invalid: scheduledDeletion(0.1),
};
const agentAnswer = (agentId: string) => {
  const privacy = agentPrivacy[agentId] ?? 404;
  return typeof privacy === "number"
    ? Response.json({ detail: { status: "refused" } }, { status: privacy })
    : Response.json({
        agent_id: agentId,
        version_id: agentId === "agent_unversioned" ? null : "agtvrsn_saved",
        name: "Private agent name",
        conversation_config: {
          agent: { prompt: { prompt: "Private prompt", llm: "gpt-4o-mini" } },
          tts: { voice_id: "voice_week" },
        },
        platform_settings: { privacy, archived: agentId === "agent_archived" },
      });
};

export default defineProject({
  test: {
    name: "@grasp-os/research:worker",
    fsModuleCache: false,
    setupFiles: ["../../scripts/test-runs/assert-workerd.ts"],
    include: ["test/**/*.workerd.test.ts"],
  },
  plugins: [
    cloudflareTest({
      main: "./src/index.ts",
      wrangler: { configPath: "./test/wrangler.test.jsonc" },
      remoteBindings: false,
      miniflare: {
        // The store's migrations as text, as the Worker imports them.
        modulesRules: [{ type: "Text", include: ["**/*.sql"] }],
        r2Buckets: ["RESEARCH_AUDIO"],
        durableObjects: { LAB: { className: "InterviewLab", useSQLite: true } },
        bindings: {
          DURABLE_OBJECT_JURISDICTION: "none",
          DEV_ACCESS_EMAIL: "researcher@grasp.test",
          LAB_ORIGIN: "https://interviews.test",
          LAB_ELEVENLABS_KEY: "research-key",
          LAB_MISTRAL_KEY: "  ",
        },
        serviceBindings: {
          ASSETS: () => new Response("Interview"),
          INTERVIEW_LAB: {
            name: "interview-lab-test",
            entrypoint: "LabAdmin",
          },
        },
        outboundService: (request) => {
          const url = new URL(request.url);
          if (
            url.origin === "https://api.elevenlabs.io" &&
            request.headers.get("xi-api-key") === "research-key"
          ) {
            if (
              url.pathname === "/v1/convai/conversation/token" &&
              request.method === "GET" &&
              Object.hasOwn(
                agentPrivacy,
                url.searchParams.get("agent_id") ?? ""
              )
            ) {
              return Response.json({
                token: "test-conversation",
                conversation_id: "conv_test",
              });
            }
            if (
              url.pathname === "/v1/convai/agents" &&
              request.method === "GET"
            ) {
              return url.searchParams.get("cursor") === "next+page="
                ? Response.json({
                    agents: [{ agent_id: "agent_zero", name: "Zero" }],
                    has_more: false,
                    next_cursor: null,
                  })
                : Response.json({
                    agents: [
                      {
                        agent_id: "agent_week",
                        name: "Week",
                        access_info: { creator_email: "private@example.test" },
                      },
                    ],
                    has_more: true,
                    next_cursor: "next+page=",
                  });
            }
            const agent = /^\/v1\/convai\/agents\/(?<agentId>[^/]+)$/u.exec(
              url.pathname
            );
            if (
              agent?.groups?.agentId !== undefined &&
              request.method === "GET"
            ) {
              return agentAnswer(agent.groups.agentId);
            }
            if (url.pathname.startsWith("/v1/text-to-speech/")) {
              return Response.json({
                audio_base64: "SUQz",
                alignment: {
                  characters: ["H", "i"],
                  character_start_times_seconds: [0, 0.1],
                  character_end_times_seconds: [0.1, 0.2],
                },
              });
            }
          }
          throw new Error("Unexpected network request from the interview lab");
        },
      },
    }),
  ],
});
