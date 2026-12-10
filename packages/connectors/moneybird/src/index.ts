// Moneybird, through Moneybird's own MCP server: every tool comes from its
// tools/list, classed by the rules, and Moneybird takes Grasp's client
// metadata document, so no Grasp OAuth app is needed. Its read-write
// server: the rules class each tool, so its read-only one adds nothing.
import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  name: "moneybird",
  title: "Moneybird",
  catalog: { group: "Finance and accounting", categories: ["Accounting"] },
  mcp: { url: "https://moneybird.com/mcp/v1/read_write", registration: "dcr" },
});
