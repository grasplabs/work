import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // The company's Outreach instance must have its MCP server enabled.
  id: "outreach",
  name: "Outreach",
  domain: "outreach.ai",
  catalog: { category: "CRM", tags: ["Sales engagement"] },
  mcp: { url: "https://api.outreach.io/mcp", registration: "dcr" },
});
