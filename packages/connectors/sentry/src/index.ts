// Sentry, through Sentry's own MCP server: every tool comes from its
// tools/list, classed by the rules, and Sentry registers Grasp itself, so
// no Grasp OAuth app is needed.
import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  name: "sentry",
  title: "Sentry",
  catalog: { group: "Developer tools", categories: ["Error monitoring"] },
  mcp: { url: "https://mcp.sentry.dev/mcp", registration: "dcr" },
});
