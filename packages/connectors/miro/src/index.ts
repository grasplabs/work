// Miro, through Miro's own MCP server: every tool comes from its
// tools/list, classed by the rules, and Miro registers Grasp itself, so
// no Grasp OAuth app is needed. On Miro's Enterprise plan, the company's
// Miro admin decides whether its people may use Miro's MCP server.
import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  name: "miro",
  title: "Miro",
  catalog: { group: "Design and media", categories: ["Whiteboard"] },
  mcp: { url: "https://mcp.miro.com/", registration: "dcr" },
});
