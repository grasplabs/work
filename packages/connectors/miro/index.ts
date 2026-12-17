import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // On Enterprise plans a company admin turns MCP on at Miro first.
  id: "miro",
  name: "Miro",
  catalog: { category: "Design and media", tags: ["Whiteboard"] },
  mcp: { url: "https://mcp.miro.com/", registration: "dcr" },
});
