import { bindings, defineConfig } from "cf/config";

import { stages } from "./stages.ts";

export const edgeWorker = (stage: keyof typeof stages) => ({
  name:
    stage === "staging" ? "grasp-research-edge-staging" : "grasp-research-edge",
  entrypoint: "index.ts",
  compatibilityDate: "2026-09-15",
  workersDev: false,
  previewUrls: false,
  domains: [stages[stage].domain],
  env: { STAGE: bindings.text(stage) },
  observability: {
    enabled: true,
    redactQueryString: true,
    logs: { invocationLogs: false },
  },
});

export default defineConfig(({ mode }) => ({
  worker: edgeWorker(mode === "staging" ? "staging" : "production"),
}));
