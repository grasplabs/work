import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "fathom",
  name: "Fathom",
  catalog: { category: "Files and documents", tags: ["Meeting notes"] },
  mcp: { url: "https://api.fathom.ai/mcp", registration: "dcr" },
});
