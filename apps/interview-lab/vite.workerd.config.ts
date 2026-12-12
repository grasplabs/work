import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineProject } from "vite-plus";

export default defineProject({
  test: {
    name: "@grasp-os/interview-lab:worker",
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
        durableObjects: { LAB: { className: "InterviewLab", useSQLite: true } },
        bindings: {
          DURABLE_OBJECT_JURISDICTION: "none",
          DEV_ACCESS_EMAIL: "researcher@grasp.test",
          LAB_ORIGIN: "https://interviews.test",
          LAB_AGENTS: JSON.stringify({ "Stephen v1": "agent_test" }),
          LAB_ELEVENLABS_KEY: "test",
        },
        serviceBindings: {
          ASSETS: () => new Response("Interview"),
          INTERVIEW_LAB: {
            name: "interview-lab-test",
            entrypoint: "LabAdmin",
          },
        },
        outboundService: () => {
          throw new Error("Unexpected network request from the interview lab");
        },
      },
    }),
  ],
});
