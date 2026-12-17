import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // On Team and Enterprise plans a Lucid admin turns MCP on first.
  id: "lucid",
  name: "Lucid",
  catalog: {
    category: "Design and media",
    tags: ["Diagrams", "Whiteboard"],
  },
  mcp: { url: "https://mcp.lucid.app/mcp", registration: "dcr" },
});
