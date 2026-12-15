// Blitz API, through Blitz's own MCP server: every tool comes from its
// tools/list, classed by the rules, and Blitz registers Grasp itself, so
// no Grasp OAuth app is needed. Every lookup spends records of the
// company's Blitz plan.
import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  name: "blitz",
  title: "Blitz API",
  catalog: { group: "CRM", categories: ["Sales intelligence"] },
  mcp: { url: "https://api.blitz-api.ai/mcp", registration: "dcr" },
});
