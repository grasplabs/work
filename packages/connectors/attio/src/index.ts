// Attio, through Attio's own MCP server: every tool comes from its
// tools/list, classed by the rules, and Attio registers Grasp itself, so
// no Grasp OAuth app is needed.
import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  name: "attio",
  title: "Attio",
  catalog: { group: "CRM", categories: ["CRM"] },
  mcp: { url: "https://mcp.attio.com/mcp", registration: "dcr" },
});
