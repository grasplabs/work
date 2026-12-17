import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // A Fellow admin turns MCP on first, in the workspace's settings.
  id: "fellow",
  name: "Fellow",
  domain: "fellow.ai",
  catalog: { category: "Files and documents", tags: ["Meeting notes"] },
  mcp: { url: "https://fellow.app/mcp", registration: "dcr" },
});
