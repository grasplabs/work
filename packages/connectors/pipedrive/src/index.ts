// Pipedrive, through Pipedrive's own MCP server: every tool comes from its
// tools/list, classed by the rules, and Pipedrive registers Grasp itself,
// so no Grasp OAuth app is needed.
import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  name: "pipedrive",
  title: "Pipedrive",
  catalog: { group: "CRM", categories: ["CRM"] },
  mcp: { url: "https://mcp.pipedrive.ai/mcp", registration: "dcr" },
});
