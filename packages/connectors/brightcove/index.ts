import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // The company asks its Brightcove account team to turn MCP on first.
  id: "brightcove",
  name: "Brightcove",
  catalog: { category: "Design and media", tags: ["Video"] },
  mcp: { url: "https://mcp.brightcove.com/mcp", registration: "dcr" },
});
