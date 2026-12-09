// Canva, through Canva's own MCP server: every tool comes from its
// tools/list, classed by the rules. Each company's admin enters the
// client of a Canva integration they registered with Canva MCP turned on.
import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  name: "canva",
  title: "Canva",
  catalog: { group: "Design and media", categories: ["Design"] },
  mcp: { url: "https://api.canva.com/connect/v1/mcp", registration: "client" },
});
