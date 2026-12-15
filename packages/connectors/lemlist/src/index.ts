// lemlist, through lemlist's own MCP server: every tool comes from its
// tools/list, classed by the rules, and lemlist registers Grasp itself, so
// no Grasp OAuth app is needed.
import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  name: "lemlist",
  title: "lemlist",
  catalog: { group: "CRM", categories: ["Sales engagement"] },
  mcp: { url: "https://app.lemlist.com/mcp", registration: "dcr" },
});
