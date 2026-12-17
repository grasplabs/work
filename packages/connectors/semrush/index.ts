import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Needs a plan with API units, which its reports spend (its MCP and API
  // units page). A few reports cost none, but one tool runs them all.
  id: "semrush",
  name: "Semrush",
  catalog: { category: "Marketing", tags: ["SEO"] },
  mcp: {
    url: "https://mcp.semrush.com/v2/mcp",
    registration: "dcr",
    paid: true,
  },
});
