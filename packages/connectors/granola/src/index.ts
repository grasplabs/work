// Granola, through Granola's own MCP server: every tool comes from its
// tools/list, classed by the rules, and Granola registers Grasp itself, so
// no Grasp OAuth app is needed.
import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  name: "granola",
  title: "Granola",
  catalog: { group: "Files and documents", categories: ["Meeting notes"] },
  mcp: { url: "https://mcp.granola.ai/mcp", registration: "dcr" },
});
