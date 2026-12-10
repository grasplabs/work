// Webflow, through Webflow's own MCP server: every tool comes from its
// tools/list, classed by the rules, and Webflow registers Grasp itself, so
// no Grasp OAuth app is needed. Most of its tools each run many actions
// under one name, which the rules can't read, so they reach others and
// stay off until an admin turns them on.
import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  name: "webflow",
  title: "Webflow",
  catalog: { group: "Design and media", categories: ["Website builder"] },
  mcp: { url: "https://mcp.webflow.com/mcp", registration: "dcr" },
});
