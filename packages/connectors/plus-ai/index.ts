import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Needs a Pro, Team, or Max plan. Creating and revising a deck uses the
  // company's AI credits. Its MCP page doesn't say which tools are free, so
  // none is named as such.
  id: "plus-ai",
  name: "Plus AI",
  catalog: { category: "Design and media", tags: ["Presentations"] },
  mcp: { url: "https://mcp.plusai.com/", registration: "dcr", paid: true },
});
