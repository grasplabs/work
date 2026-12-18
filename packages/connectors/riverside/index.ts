import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Needs Riverside's Grow plan or higher, at no extra cost.
  id: "riverside",
  name: "Riverside",
  catalog: { category: "Design and media", tags: ["Video", "Audio"] },
  mcp: { url: "https://mcp.riverside.com/mcp", registration: "dcr" },
});
