import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Not for LaunchDarkly's EU or federal instances. Only starting an AI
  // evaluation costs, as AI runs (its pricing page), and that is no read.
  id: "launchdarkly",
  name: "LaunchDarkly",
  catalog: {
    category: "Developer tools",
    tags: ["Feature flags"],
    region: "US",
  },
  mcp: { url: "https://mcp.launchdarkly.com/mcp", registration: "dcr" },
});
