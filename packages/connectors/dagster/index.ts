import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Needs Dagster+. The US region's server: the EU region has its own,
  // mcp.agent.eu.dagster.cloud, and an entry holds one address. Runs it
  // launches spend Dagster+ credits; reading doesn't, by its pricing page.
  id: "dagster",
  name: "Dagster+",
  catalog: {
    category: "Data and analytics",
    tags: ["Data pipelines"],
    region: "US",
  },
  mcp: { url: "https://mcp.agent.dagster.cloud/mcp", registration: "dcr" },
});
