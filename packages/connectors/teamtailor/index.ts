import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // A Teamtailor company admin turns MCP on first, among its add-on features.
  id: "teamtailor",
  name: "Teamtailor",
  catalog: { category: "HR", tags: ["Recruiting"] },
  mcp: { url: "https://mcp.teamtailor.com/mcp", registration: "dcr" },
});
