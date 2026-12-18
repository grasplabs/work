import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Only writes cost: a build it starts or retries runs on the company's
  // agents.
  id: "buildkite",
  name: "Buildkite",
  catalog: { category: "Developer tools", tags: ["CI/CD"] },
  mcp: { url: "https://mcp.buildkite.com/mcp", registration: "dcr" },
});
