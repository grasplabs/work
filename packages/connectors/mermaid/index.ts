import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Its AI features use AI credits (its account page), and its MCP page
  // doesn't say whether titles and summaries of diagrams do, so no tool is
  // named as free.
  id: "mermaid",
  name: "Mermaid",
  catalog: { category: "Design and media", tags: ["Diagrams"] },
  mcp: { url: "https://mcp.mermaid.ai/mcp", registration: "dcr", paid: true },
});
