import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // The US server, Axiom's default, which serves organizations in the EU too.
  // Queries spend the plan's query compute: its usage page has a line for
  // MCP, and its docs name no tool as free.
  id: "axiom",
  name: "Axiom",
  catalog: { category: "Developer tools", tags: ["Observability"] },
  mcp: { url: "https://mcp.axiom.co/mcp", registration: "dcr", paid: true },
});
