import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineProject } from "vite-plus";

export default defineProject({
  test: {
    name: "@grasp-os/research:worker",
    fsModuleCache: false,
    setupFiles: ["../../scripts/assert-workerd.ts"],
    include: ["test/**/*.workerd.test.ts"],
  },
  plugins: [
    cloudflareTest({
      main: "./src/index.ts",
      wrangler: { configPath: "./test/wrangler.test.jsonc" },
      remoteBindings: false,
      miniflare: {
        r2Buckets: ["RESEARCH_AUDIO"],
        durableObjects: { LAB: { className: "InterviewLab", useSQLite: true } },
        bindings: {
          DURABLE_OBJECT_JURISDICTION: "none",
          DEV_ACCESS_EMAIL: "researcher@grasp.test",
          LAB_ORIGIN: "https://interviews.test",
          LAB_AGENTS: JSON.stringify({
            recordingEnabled: false,
            providerRetentionDays: 30,
            agents: { "Stephen v1": "agent_test" },
          }),
          LAB_ELEVENLABS_KEY: "test",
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
            url.hostname === "api.eu.residency.elevenlabs.io" &&
            request.headers.get("xi-api-key") === "test"
          ) {
            if (
              url.pathname === "/v1/convai/conversation/get-signed-url" &&
              url.searchParams.get("agent_id") === "agent_test"
            ) {
              return Response.json({
                signed_url:
                  "wss://api.eu.residency.elevenlabs.io/v1/convai/conversation?agent_id=agent_test&conversation_signature=signed",
              });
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
