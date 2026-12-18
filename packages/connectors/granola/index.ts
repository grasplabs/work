import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "granola",
  name: "Granola",
  catalog: { category: "Files and documents", tags: ["Meeting notes"] },
  mcp: { url: "https://mcp.granola.ai/mcp", registration: "dcr" },
});
