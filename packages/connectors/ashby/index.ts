import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // An Ashby admin turns on MCP Server first, among its opt-in features.
  id: "ashby",
  name: "Ashby",
  catalog: { category: "HR", tags: ["Recruiting"] },
  mcp: { url: "https://mcp.ashbyhq.com/mcp/v1", registration: "dcr" },
});
