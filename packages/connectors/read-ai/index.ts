import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // In a Read AI workspace, an admin allows downloads of reports first.
  id: "read-ai",
  name: "Read AI",
  catalog: { category: "Files and documents", tags: ["Meeting notes"] },
  mcp: { url: "https://api.read.ai/mcp", registration: "dcr" },
});
